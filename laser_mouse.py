"""Windows USB 摄像头激光鼠标。安装：py -m pip install opencv-python"""
import argparse
import ctypes
from ctypes import wintypes
import math

import time
import json
import threading
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from collections import deque

import cv2
import numpy as np


def detect(frame, previous, tolerance=25, projection_mask=None):
    # 容差以 8 位通道值为单位。青绿色核心和过曝白芯分别取掩膜，再合并。
    b, g, r = cv2.split(frame)
    color_mask = cv2.inRange(frame, (180-tolerance, 211-tolerance, max(0, 85-tolerance)),
                             (255, 255, min(255, 229+tolerance)))
    color_mask &= cv2.inRange(cv2.subtract(g, r), max(4, 20-tolerance//2), 255)
    color_mask &= cv2.inRange(cv2.subtract(b, r), max(2, 10-tolerance//3), 255)
    white = 255 - tolerance
    mask = color_mask | cv2.inRange(frame, (white, white, white), (255, 255, 255))
    if projection_mask is not None:
        cv2.bitwise_and(mask, projection_mask, dst=mask)
    # 暗幕布上亮点通常只占很小区域，避免给整帧分配连通域标签。
    left, top, mask_width, mask_height = cv2.boundingRect(mask)
    if mask_width * mask_height <= 25:
        return None
    frame = frame[top:top+mask_height, left:left+mask_width]
    mask = mask[top:top+mask_height, left:left+mask_width]
    count, labels, stats, centers = cv2.connectedComponentsWithStats(mask, connectivity=8)
    centers[:, 0] += left
    centers[:, 1] += top
    best_score = -1
    best = None
    for i in range(1, count):
        x, y, w, h, area = map(int, stats[i])
        if area <= 25 or min(w, h) / max(w, h) < 0.62:
            continue
        component = (labels[y:y+h, x:x+w] == i).astype(np.uint8)
        contours, _ = cv2.findContours(component, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        contour = max(contours, key=cv2.contourArea)
        perimeter = cv2.arcLength(contour, True)
        circularity = 4 * math.pi * cv2.contourArea(contour) / max(1, perimeter ** 2)
        if circularity < 0.62 or area / (w*h) < 0.55:
            continue
        color = cv2.mean(frame[y:y+h, x:x+w], mask=component)[:3]
        error = math.dist(color, (255, 255, 156))
        score = circularity + 1 / (1 + error / 50)
        if previous is not None:
            score += 1 / (1 + math.dist(centers[i], previous) / 40)
        if score > best_score:
            best_score = score
            best = centers[i].copy(), area
    return best


class Tracker:
    def __init__(self):
        self.pos = None
        self.pending = None
        self.last_seen = None
        self.trail = deque(maxlen=90)

    def update(self, raw, now, diagonal):
        if self.last_seen is not None and now - self.last_seen > 0.20:
            self.__init__()
        if raw is None:
            self.pending = None
            return None  # 丢点立即暂停鼠标，短暂保留滤波状态。
        jump = self.pos is None or math.dist(raw, self.pos) > diagonal * 0.12
        if jump:
            # 初次出现或突然远跳，要求连续两帧出现在相近位置。
            if self.pending is None or math.dist(raw, self.pending) > diagonal * 0.06:
                self.pending = raw.copy()
                return None
            self.pos = raw.copy()
            self.trail.clear()
        else:
            delta = raw - self.pos
            distance = float(np.linalg.norm(delta))
            if distance > 1.5:  # 在原图像素坐标下去抖，静止时保持输出。
                dt = max(0.001, min(now - self.last_seen, 0.1))
                tau = 0.075 / (1 + distance / 12)
                self.pos += (1 - math.exp(-dt / tau)) * delta
        self.pending = None
        self.last_seen = now
        self.trail.append(tuple(map(int, np.rint(self.pos))))
        return self.pos


def screen_point(pos, image_size, screen_size):
    return tuple(round(p * (s - 1) / (n - 1))
                 for p, n, s in zip(pos, image_size, screen_size))



UNIT_CORNERS = np.float32([(0, 0), (1, 0), (1, 1), (0, 1)])
MARKER_CENTERS = UNIT_CORNERS * 0.8 + 0.1


def display_rects(user32):
    # 矩形沿用 Windows 虚拟桌面坐标，扩展屏的原点可能为负。
    displays = []
    callback_type = ctypes.WINFUNCTYPE(
        wintypes.BOOL, wintypes.HANDLE, wintypes.HDC, ctypes.POINTER(wintypes.RECT),
        wintypes.LPARAM
    )

    @callback_type
    def collect(_monitor, _dc, rect, _data):
        r = rect.contents
        displays.append((r.left, r.top, r.right, r.bottom))
        return True

    user32.EnumDisplayMonitors(None, None, collect, 0)
    return sorted(displays, key=lambda r: ((r[0], r[1]) != (0, 0), r[1], r[0]))


class Projection:
    def __init__(self, corners, image_size):
        width, height = image_size
        corners = np.asarray(corners, dtype=np.float32)
        if (not np.isfinite(corners).all() or not cv2.isContourConvex(corners)
                or abs(cv2.contourArea(corners)) < width * height * 0.01
                or np.any(corners < -4) or np.any(corners > (width + 3, height + 3))):
            raise ValueError("需要让摄像头完整看到投影四角")
        self.corners = corners
        self.transform = cv2.getPerspectiveTransform(corners, UNIT_CORNERS)
        self.outline = np.rint(corners).astype(np.int32)
        self.mask = np.zeros((height, width), np.uint8)
        cv2.fillConvexPoly(self.mask, self.outline, 255)

    def target(self, point, screen):
        if cv2.pointPolygonTest(self.corners, tuple(map(float, point)), False) < 0:
            return None
        xy = np.asarray([[point]], dtype=np.float32)
        uv = cv2.perspectiveTransform(xy, self.transform)[0, 0]
        return tuple(round(float(value) * (size - 1))
                     for value, size in zip(np.clip(uv, 0, 1), screen))


class ProjectionMarkers:
    def __init__(self):
        dictionary = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50)
        parameters = cv2.aruco.DetectorParameters()
        parameters.cornerRefinementMethod = cv2.aruco.CORNER_REFINE_SUBPIX
        self.detector = cv2.aruco.ArucoDetector(dictionary, parameters)
        self.images = [cv2.imencode(".png", cv2.aruco.generateImageMarker(
            dictionary, marker_id, 120
        ))[1].tobytes() for marker_id in range(4)]

    def locate(self, frame):
        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        corners, ids, _ = self.detector.detectMarkers(gray)
        centers = {}
        if ids is None:
            return None
        for marker_id, quad in zip(ids.ravel(), corners):
            if not 0 <= marker_id < 4:
                continue
            if marker_id in centers:  # 同一编号出现两次时，无法可靠确定对应关系。
                return None
            transform = cv2.getPerspectiveTransform(UNIT_CORNERS, quad.reshape(4, 2))
            centers[marker_id] = cv2.perspectiveTransform(
                np.float32([[[0.5, 0.5]]]), transform
            )[0, 0]
        if len(centers) != 4:
            return None
        transform = cv2.getPerspectiveTransform(
            MARKER_CENTERS, np.float32([centers[i] for i in range(4)])
        )
        return cv2.perspectiveTransform(UNIT_CORNERS[None], transform)[0]


# 浏览器与摄像头预览各自独立。把页面随脚本打包，运行时无需安装前端工具。
BOARD_HTML = """<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>激光轨迹验收</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#101923;color:#ebf4f8;font:16px system-ui}
main{max-width:1280px;margin:auto;padding:4vh 4vw}header,footer{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
h1{font-size:clamp(22px,3vw,36px);margin:0}button{background:#203344;border:1px solid #526577;border-radius:6px;color:inherit;padding:8px 16px;cursor:pointer}
canvas{display:block;width:100%;background-color:#101f2d;background-image:linear-gradient(#223341 1px,transparent 1px),linear-gradient(90deg,#223341 1px,transparent 1px);background-size:5% 10%;border:1px solid #405568;margin:18px 0}
footer{color:#bcd0df;font-size:14px}output{font-variant-numeric:tabular-nums}
#pattern{margin:0;border:0;padding:0;background:white;color:#142537;width:100%;height:100%}
#pattern[hidden]{display:none}#pattern img{position:absolute;width:14vmin;height:14vmin;transform:translate(-50%,-50%);image-rendering:pixelated}
#pattern output{position:absolute;inset:42% 22% auto;text-align:center;padding:16px}
</style><main><header><h1>激光轨迹验收</h1><div>
<button id="calibrate" hidden>全屏标定投影</button> <button id="clear">清空笔迹</button></div></header>
<canvas id="board" aria-label="显示器坐标映射画布"></canvas><footer><output id="status">等待摄像头…</output><span>连续签名 · 笔迹保留至清空</span></footer></main>
<div id="pattern" hidden>
<img data-marker="0" style="left:10%;top:10%" alt="">
<img data-marker="1" style="left:90%;top:10%" alt="">
<img data-marker="2" style="left:90%;top:90%" alt="">
<img data-marker="3" style="left:10%;top:90%" alt="">
<output>正在查找四个角标<br>请让摄像头拍到完整投影 · Esc 取消</output>
</div>
<script>
const canvas=document.querySelector('canvas'),ctx=canvas.getContext('2d'),statusText=document.querySelector('output');
let cursor=0, samples=[], version=0;
function paint(sw,sh){
  canvas.style.aspectRatio=sw+'/'+sh;
  const w=Math.round(canvas.clientWidth*devicePixelRatio),h=Math.round(canvas.clientHeight*devicePixelRatio);
  if(canvas.width!==w || canvas.height!==h){canvas.width=w;canvas.height=h}
  ctx.clearRect(0,0,w,h);
  if(!samples.length)return;
  ctx.strokeStyle=ctx.fillStyle='#60edc2';ctx.lineWidth=3*devicePixelRatio;
  ctx.lineCap=ctx.lineJoin='round';
  const px=i=>samples[i][0]*(w-1)/(sw-1),py=i=>samples[i][1]*(h-1)/(sh-1);
  ctx.beginPath();
  ctx.arc(px(0),py(0),ctx.lineWidth/2,0,Math.PI*2);ctx.fill();
  ctx.beginPath();ctx.moveTo(px(0),py(0));
  for(let i=1;i<samples.length-1;i++){
    ctx.quadraticCurveTo(px(i),py(i),(px(i)+px(i+1))/2,(py(i)+py(i+1))/2);
  }
  ctx.lineTo(px(samples.length-1),py(samples.length-1));ctx.stroke();
}
const clearButton=document.querySelector('#clear');
const calibrateButton=document.querySelector('#calibrate'), pattern=document.querySelector('#pattern');
let calibrating=false, calibrationMessage='';
calibrateButton.onclick=async()=>{
  calibrationMessage='';
  pattern.hidden=false;
  try{
    await pattern.requestFullscreen();
    for(const img of pattern.querySelectorAll('img'))img.src='/marker/'+img.dataset.marker;
    const reply=await fetch('/calibration/start',{method:'POST'});
    if(!reply.ok)throw Error();
    calibrating=true;
    if(document.fullscreenElement!==pattern)endCalibration();
  }catch{
    calibrationMessage='无法开始全屏标定';
    if(document.fullscreenElement===pattern)await document.exitFullscreen();
    pattern.hidden=true;
  }
};
function endCalibration(){
  pattern.hidden=true;
  calibrating=false;
  fetch('/calibration/stop',{method:'POST',keepalive:true}).catch(()=>{});
}
document.addEventListener('fullscreenchange',()=>{
  if(document.fullscreenElement!==pattern && !pattern.hidden)endCalibration();
});
window.addEventListener('pagehide',()=>{if(calibrating)endCalibration()});
clearButton.onclick=async()=>{
  clearButton.disabled=true;version++;
  try{
    const r=await fetch('/clear',{method:'POST'});
    if(!r.ok)throw Error();
    cursor=(await r.json()).cursor;samples=[];
    ctx.clearRect(0,0,canvas.width,canvas.height);
  }catch{statusText.textContent='清空失败，请重试'}finally{clearButton.disabled=false}
};
async function refresh(){
  const current=version;
  try{
    if(!clearButton.disabled){
      const reply=await fetch('/trail?after='+cursor,{cache:'no-store'});
      if(!reply.ok)throw Error();
      const data=await reply.json();
      if(current===version){
        if(data.reset)samples=[];
        for(const p of data.points)samples.push(p);
        cursor=data.cursor;paint(...data.screen);
        calibrateButton.hidden=data.calibration===null;
        if(calibrating && data.calibration!=='searching'){
          calibrating=false;
          if(data.calibration==='timeout')calibrationMessage='未找齐四个角标，请检查投影是否完整入镜后重试';
          if(document.fullscreenElement===pattern)document.exitFullscreen().catch(()=>{});
        }
        const mode=data.calibration==='ready'?' · 投影已标定':
          data.calibration!==null?' · 请把本页移到投影屏并全屏标定':'';
        const position=data.point ? ' · '+data.point[0]+', '+data.point[1]+' px' : '';
        statusText.textContent=calibrationMessage ||'处理 '+data.rate[0].toFixed(1)+' 帧/秒 · 有效坐标 '+data.rate[1].toFixed(1)+' 点/秒'+mode+' · '+(data.point?'正在书写':'等待光点')+position;
      }
    }
  }catch{statusText.textContent='追踪程序已断开'}
  setTimeout(refresh,25);
}
refresh();
</script></html>"""


class TrailBoard:
    def __init__(self, screen=(1920, 1080), markers=None):
        self.lock = threading.Lock()
        self.points = []
        self.offset = 0
        self.rate = (0, 0)
        self.screen = screen
        self.calibration = "waiting" if markers else None
        self.calibration_deadline = 0.0
        self.calibration_run = 0
        self.point = None
        self.mouse = False

        board = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                if self.path == "/":
                    body = BOARD_HTML.encode("utf-8")
                    mime = "text/html; charset=utf-8"
                elif markers and self.path in ("/marker/0", "/marker/1", "/marker/2", "/marker/3"):
                    body = markers.images[int(self.path[-1])]
                    mime = "image/png"
                elif self.path.startswith("/trail?after=") and self.path[13:].isdecimal():
                    body = json.dumps(board.snapshot(int(self.path[13:]))).encode()
                    mime = "application/json"
                else:
                    self.send_error(404)
                    return
                self.send_response(200)
                self.send_header("Content-Type", mime)
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(body)

            def do_POST(self):
                if self.headers.get("Sec-Fetch-Site") == "cross-site":
                    self.send_error(403)
                    return
                if self.path == "/clear":
                    with board.lock:
                        board.offset += len(board.points)
                        board.points.clear()
                        board.point = None
                        body = json.dumps(dict(cursor=board.offset)).encode()
                elif markers and self.path in ("/calibration/start", "/calibration/stop"):
                    with board.lock:
                        if self.path.endswith("/start"):
                            board.calibration_run += 1
                            board.calibration = "searching"
                            board.calibration_deadline = time.monotonic() + 25
                        elif board.calibration == "searching":
                            board.calibration = "waiting"
                        body = b"{}"
                else:
                    self.send_error(404)
                    return
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *args):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        url = f"http://127.0.0.1:{self.server.server_port}/"
        print("轨迹画板", url, flush=True)
        webbrowser.open(url)

    def active_calibration(self):
        with self.lock:
            if self.calibration != "searching":
                return None
            if time.monotonic() > self.calibration_deadline:
                self.calibration = "timeout"
                return None
            return self.calibration_run

    def finish_calibration(self, run):
        with self.lock:
            if self.calibration != "searching" or self.calibration_run != run:
                return False
            self.calibration = "ready"
            return True

    def record(self, point, screen, mouse, rate):
        # 丢点时不推算位置。恢复后仍属于同一条签名曲线。
        with self.lock:
            if point is not None and (not self.points or point != self.points[-1]):
                self.points.append(point)
            self.point, self.screen, self.mouse, self.rate = point, screen, mouse, rate

    def snapshot(self, after):
        with self.lock:
            end = self.offset + len(self.points)
            reset = not self.offset <= after <= end
            start = 0 if reset else after - self.offset
            return dict(screen=self.screen, point=self.point, rate=self.rate,
                        cursor=end, reset=reset, points=self.points[start:],
                        calibration=self.calibration)

    def close(self):
        self.server.shutdown()
        self.server.server_close()


def open_camera(index, width, height, fps):
    # 优先尝试 MJPG。摄像头或驱动拒绝该模式时，恢复默认编码再试。
    for backend in (cv2.CAP_DSHOW, cv2.CAP_MSMF):
        for use_mjpg in (True, False):
            cam = cv2.VideoCapture(index, backend)
            if not cam.isOpened():
                cam.release()
                break
            try:
                if use_mjpg:
                    cam.set(cv2.CAP_PROP_FOURCC, cv2.VideoWriter_fourcc(*"MJPG"))
                cam.set(cv2.CAP_PROP_FRAME_WIDTH, width)
                cam.set(cv2.CAP_PROP_FRAME_HEIGHT, height)
                cam.set(cv2.CAP_PROP_FPS, fps)
                ok, frame = cam.read()
            except cv2.error:
                ok = False
            if ok:
                return cam, frame
            cam.release()
    raise SystemExit("无法读取摄像头。请检查摄像头权限、关闭占用程序，或尝试 --camera 1")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--camera", type=int, default=0, help="摄像头编号，默认 0")
    parser.add_argument("--mirror", action="store_true", help="水平翻转画面和控制方向")
    parser.add_argument("--roi", nargs=4, type=int, metavar=("X", "Y", "W", "H"),
                        help="只把幕布矩形映射到整个屏幕，使用翻转后的原图坐标")
    parser.add_argument("--tolerance", type=int, default=25, metavar="0..60", help="颜色容差，默认 25")
    parser.add_argument("--board", action="store_true", help="打开独立的浏览器留痕画板")
    parser.add_argument("--fps", type=int, default=30, help="请求的摄像头帧率，默认 30")
    parser.add_argument("--size", nargs=2, type=int, metavar=("WIDTH", "HEIGHT"),
                        help="采集分辨率，默认 1280x720，使用 --roi 时默认 1920x1080")
    parser.add_argument("--projector", nargs="?", const=0, type=int, metavar="DISPLAY",
                        help="启用四角投影标定，指定显示器编号，省略编号则使用主屏")
    parser.add_argument("--list-monitors", action="store_true", help="列出可映射的显示器和编号")
    args = parser.parse_args()
    if args.fps <= 0 or (args.size and min(args.size) < 2):
        parser.error("帧率必须为正数，宽度和高度至少为 2")
    if not 0 <= args.tolerance <= 60:
        parser.error("--tolerance 取值为 0 到 60")
    user32 = ctypes.windll.user32
    if not user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4)):
        user32.SetProcessDPIAware()
    displays = display_rects(user32)
    if args.list_monitors:
        for i, (left, top, right, bottom) in enumerate(displays):
            name = "主屏" if i == 0 else "扩展屏"
            print(f"{i}  {name}  {right-left}x{bottom-top}  原点 ({left}, {top})")
        return
    display = args.projector if args.projector is not None else 0
    if not 0 <= display < len(displays):
        parser.error("无此显示器编号，请运行 --list-monitors")
    left, top, right, bottom = displays[display]
    screen = (right-left, bottom-top)
    projector_mode = args.projector is not None
    if projector_mode and not hasattr(getattr(cv2, "aruco", None), "ArucoDetector"):
        raise SystemExit("投影标定需要带 ArUco 模块的 OpenCV。请更新 opencv-python。")
    markers = ProjectionMarkers() if projector_mode else None
    width, height = args.size or ((1920, 1080) if args.roi else (1280, 720))
    cam, first_frame = open_camera(args.camera, width, height, args.fps)
    title = "Laser Mouse"
    board = None
    try:
        reported_fps = cam.get(cv2.CAP_PROP_FPS)
        print(f"采集目标 {width}x{height} @ {args.fps} FPS，"
              f"驱动回报 {reported_fps:g} FPS。实际处理速度见画板。", flush=True)
        tracker = Tracker()
        enabled = False
        frames = valid = 0
        rate = (0.0, 0.0)
        if args.board or projector_mode:
            board = TrailBoard(screen, markers)
        if projector_mode:
            print(f"投影映射到显示器 {display}，请将画板移到投影屏后点击「全屏标定投影」。",
                  flush=True)
        projection = None
        calibration_run = None
        next_marker_scan = 0.0
        resume_at = 0.0
        cv2.namedWindow(title, cv2.WINDOW_NORMAL)
        cv2.resizeWindow(title, 960, 540)
        actual_height, actual_width = first_frame.shape[:2]
        print(f"实际画面 {actual_width}x{actual_height} ({cam.getBackendName()})", flush=True)
        since = time.monotonic()
        while True:
            ok, frame = cam.read()
            if not ok:
                raise SystemExit("摄像头读取中断，请检查 USB 连接后重新运行。")
            now = time.monotonic()
            height, width = frame.shape[:2]
            active_run = board.active_calibration() if projector_mode else None
            if active_run is not None and active_run != calibration_run:
                projection = None
                tracker = Tracker()
                enabled = False
                calibration_run = active_run
                next_marker_scan = 0.0
            if active_run is not None and now >= next_marker_scan:
                next_marker_scan = now + 0.12
                # 角标需在未镜像的画面中解码，再转到实际追踪使用的坐标系。
                corners = markers.locate(frame)
                if corners is not None:
                    if args.mirror:
                        corners[:, 0] = width - 1 - corners[:, 0]
                    try:
                        candidate = Projection(corners, (width, height))
                    except ValueError:
                        candidate = None
                    if candidate is not None and board.finish_calibration(active_run):
                        projection = candidate
                        resume_at = now + 0.6
                        print("投影四角标定完成，可以用激光验证位置。", flush=True)
            if args.mirror:
                frame = cv2.flip(frame, 1)
            x, y, w, h = args.roi or (0, 0, width, height)
            if min(x, y) < 0 or min(w, h) < 2 or x+w > width or y+h > height:
                raise SystemExit(f"幕布区域超出实际画面 {width} x {height}")
            roi = frame[y:y+h, x:x+w]
            hit = pos = target = None
            state = "CALIBRATING" if active_run is not None or projection is not None else "PROJECTOR NOT CALIBRATED"
            if not projector_mode or (projection is not None and now >= resume_at):
                mask = projection.mask[y:y+h, x:x+w] if projection is not None else None
                hit = detect(roi, tracker.pos, args.tolerance, mask)
                pos = tracker.update(hit[0] if hit else None, now, math.hypot(w, h))
                state = "LOST" if hit is None else "CONFIRMING"
                if pos is not None:
                    target = (projection.target(pos + (x, y), screen) if projection is not None
                              else screen_point(pos, (w, h), screen))
            if hit:
                center = tuple(map(int, np.rint(hit[0])))
                cv2.circle(roi, center, 13, (0, 190, 255), 2)
            if target is not None:
                if enabled and not user32.SetCursorPos(left + target[0], top + target[1]):
                    enabled = False
                    print("Windows 未接受移动请求，已切回预览。")
                state = (f"CAM {round(pos[0])+x},{round(pos[1])+y}   "
                         f"SCREEN {target[0]},{target[1]}   AREA {hit[1]} px")
            frames += 1
            valid += int(target is not None)
            now = time.monotonic()
            elapsed = now - since
            if elapsed >= 1:
                rate = (frames / elapsed, valid / elapsed)
                frames = valid = 0
                since = now
            if board:
                board.record(target, screen, enabled, rate)
            if len(tracker.trail) > 1:
                cv2.polylines(roi, [np.asarray(tracker.trail, np.int32)], False,
                              (255, 180, 0), 2, cv2.LINE_AA)
            cv2.rectangle(frame, (x, y), (x+w-1, y+h-1), (120, 120, 120), 1)
            if projection is not None:
                cv2.polylines(frame, [projection.outline], True, (69, 222, 124), 2, cv2.LINE_AA)
            line = f"{'MOUSE ON' if enabled else 'PREVIEW'}   {state}   FPS {rate[0]:.1f}   VALID/s {rate[1]:.1f}"
            for row, label in enumerate((line, "M: toggle mouse    Esc: quit")):
                cv2.putText(frame, label, (12, 34 + row*30), cv2.FONT_HERSHEY_SIMPLEX,
                            0.8, (245, 245, 245), 2, cv2.LINE_AA)
            cv2.imshow(title, frame)
            key = cv2.pollKey() & 255
            if key == 27 or (not projector_mode and user32.GetAsyncKeyState(0x1B) & 0x8000):
                break
            if cv2.getWindowProperty(title, cv2.WND_PROP_VISIBLE) < 1:
                break
            if key in (ord("m"), ord("M")) and (not projector_mode or projection is not None):
                enabled = not enabled
    finally:
        cam.release()
        cv2.destroyAllWindows()
        if board:
            board.close()


if __name__ == "__main__":
    main()

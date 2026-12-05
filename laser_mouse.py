"""Windows USB 摄像头激光鼠标。安装：py -m pip install opencv-python"""
import argparse
import ctypes
import math

import time
import json
import threading
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from collections import deque

import cv2
import numpy as np


def detect(frame, previous, tolerance=25):
    # 容差以 8 位通道值为单位。青绿色核心和过曝白芯分别取掩膜，再合并。
    b, g, r = cv2.split(frame)
    color_mask = cv2.inRange(frame, (180-tolerance, 211-tolerance, max(0, 85-tolerance)),
                             (255, 255, min(255, 229+tolerance)))
    color_mask &= cv2.inRange(cv2.subtract(g, r), max(4, 20-tolerance//2), 255)
    color_mask &= cv2.inRange(cv2.subtract(b, r), max(2, 10-tolerance//3), 255)
    white = 255 - tolerance
    mask = color_mask | cv2.inRange(frame, (white, white, white), (255, 255, 255))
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


# 浏览器与摄像头预览各自独立。把页面随脚本打包，运行时无需安装前端工具。
BOARD_HTML = """<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>激光轨迹验收</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#101923;color:#ebf4f8;font:16px system-ui}
main{max-width:1280px;margin:auto;padding:4vh 4vw}header,footer{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
h1{font-size:clamp(22px,3vw,36px);margin:0}button{background:#203344;border:1px solid #526577;border-radius:6px;color:inherit;padding:8px 16px;cursor:pointer}
canvas{display:block;width:100%;background-color:#101f2d;background-image:linear-gradient(#223341 1px,transparent 1px),linear-gradient(90deg,#223341 1px,transparent 1px);background-size:5% 10%;border:1px solid #405568;margin:18px 0}
footer{color:#bcd0df;font-size:14px}output{font-variant-numeric:tabular-nums}
</style><main><header><h1>激光轨迹验收</h1><button id="clear">清空笔迹</button></header>
<canvas id="board" aria-label="主屏坐标映射画布"></canvas><footer><output id="status">等待摄像头…</output><span>连续签名 · 笔迹保留至清空</span></footer></main>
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
const clearButton=document.querySelector('button');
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
        statusText.textContent='处理 '+data.rate[0].toFixed(1)+' 帧/秒 · 有效坐标 '+data.rate[1].toFixed(1)+' 点/秒 · '+(data.point?'正在书写':'等待光点');
      }
    }
  }catch{statusText.textContent='追踪程序已断开'}
  setTimeout(refresh,25);
}
refresh();
</script></html>"""


class TrailBoard:
    def __init__(self):
        self.lock = threading.Lock()
        self.points = []
        self.offset = 0
        self.rate = (0, 0)
        self.screen = (1920, 1080)
        self.point = None
        self.mouse = False

        board = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                if self.path == "/":
                    body = BOARD_HTML.encode("utf-8")
                    mime = "text/html; charset=utf-8"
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
                if self.path != "/clear" or self.headers.get("Sec-Fetch-Site") == "cross-site":
                    self.send_error(403)
                    return
                with board.lock:
                    board.offset += len(board.points)
                    board.points.clear()
                    board.point = None
                    body = json.dumps(dict(cursor=board.offset)).encode()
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
                        cursor=end, reset=reset, points=self.points[start:])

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
    args = parser.parse_args()
    if args.fps <= 0 or (args.size and min(args.size) < 2):
        parser.error("帧率必须为正数，宽度和高度至少为 2")
    if not 0 <= args.tolerance <= 60:
        parser.error("--tolerance 取值为 0 到 60")
    user32 = ctypes.windll.user32
    user32.SetProcessDPIAware()
    screen = (user32.GetSystemMetrics(0), user32.GetSystemMetrics(1))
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
        if args.board:
            board = TrailBoard()
        cv2.namedWindow(title, cv2.WINDOW_NORMAL)
        cv2.resizeWindow(title, 960, 540)
        actual_height, actual_width = first_frame.shape[:2]
        print(f"实际画面 {actual_width}x{actual_height} ({cam.getBackendName()})", flush=True)
        since = time.monotonic()
        while True:
            ok, frame = cam.read()
            if not ok:
                raise SystemExit("摄像头读取中断，请检查 USB 连接后重新运行。")
            if args.mirror:
                frame = cv2.flip(frame, 1)
            height, width = frame.shape[:2]
            x, y, w, h = args.roi or (0, 0, width, height)
            if min(x, y) < 0 or min(w, h) < 2 or x+w > width or y+h > height:
                raise SystemExit(f"幕布区域超出实际画面 {width} x {height}")
            roi = frame[y:y+h, x:x+w]
            hit = detect(roi, tracker.pos, args.tolerance)
            pos = tracker.update(hit[0] if hit else None, time.monotonic(), math.hypot(w, h))
            state = "LOST" if hit is None else "CONFIRMING"
            if hit:
                center = tuple(map(int, np.rint(hit[0])))
                cv2.circle(roi, center, 13, (0, 190, 255), 2)
            if pos is not None:
                target = screen_point(pos, (w, h), screen)
                if enabled and not user32.SetCursorPos(*target):
                    enabled = False
                    print("Windows 未接受移动请求，已切回预览。")
                state = (f"CAM {round(pos[0])+x},{round(pos[1])+y}   "
                         f"SCREEN {target[0]},{target[1]}   AREA {hit[1]} px")
            frames += 1
            valid += int(pos is not None)
            now = time.monotonic()
            elapsed = now - since
            if elapsed >= 1:
                rate = (frames / elapsed, valid / elapsed)
                frames = valid = 0
                since = now
            if board:
                board.record(target if pos is not None else None, screen, enabled, rate)
            if len(tracker.trail) > 1:
                cv2.polylines(roi, [np.asarray(tracker.trail, np.int32)], False,
                              (255, 180, 0), 2, cv2.LINE_AA)
            cv2.rectangle(frame, (x, y), (x+w-1, y+h-1), (120, 120, 120), 1)
            line = f"{'MOUSE ON' if enabled else 'PREVIEW'}   {state}   FPS {rate[0]:.1f}   VALID/s {rate[1]:.1f}"
            for row, label in enumerate((line, "M: toggle mouse    Esc: quit")):
                cv2.putText(frame, label, (12, 34 + row*30), cv2.FONT_HERSHEY_SIMPLEX,
                            0.8, (245, 245, 245), 2, cv2.LINE_AA)
            cv2.imshow(title, frame)
            key = cv2.pollKey() & 255
            if key == 27 or user32.GetAsyncKeyState(0x1B) & 0x8000:
                break
            if cv2.getWindowProperty(title, cv2.WND_PROP_VISIBLE) < 1:
                break
            if key in (ord("m"), ord("M")):
                enabled = not enabled
    finally:
        cam.release()
        cv2.destroyAllWindows()
        if board:
            board.close()


if __name__ == "__main__":
    main()


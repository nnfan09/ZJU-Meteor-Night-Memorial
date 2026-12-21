"use strict";
const http = require("node:http");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { randomBytes } = require("node:crypto");
const { spawn } = require("node:child_process");
const qrcode = require("./vendor/qrcode-generator.cjs");

const PORT = Number(process.env.PORT || 4173);
const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, "data");
const PHOTO_DIR = path.join(DATA_DIR, "photos");
const NOTES_FILE = path.join(DATA_DIR, "notes.json");
const MAX_BODY_BYTES = 6 * 1024 * 1024;
const SESSION_TTL = 20 * 60 * 1000;
const TOTAL_SLOTS = 162;
const INITIAL_SAMPLE_SLOTS = new Set([12, 27, 46, 68, 89, 111, 134, 152]);

fs.mkdirSync(PHOTO_DIR, { recursive: true });

// ---------------------------------------------------------------------------
// 智能局域网 IP 检测（优先真实 Wi-Fi / 以太网地址，过滤常见虚拟网卡）
// ---------------------------------------------------------------------------
const VIRTUAL_IFACE_RE = /(vethernet|wsl|docker|vmware|virtualbox|vbox|hyper-v|tailscale|zerotier|loopback|clash|tun|tap|utun|meta)/i;
const PRIVATE_IP_RE = /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/;

function listLanAddresses() {
  const ifaces = os.networkInterfaces();
  const candidates = [];
  for (const [name, entries] of Object.entries(ifaces)) {
    for (const item of entries || []) {
      if (item.family !== "IPv4" || item.internal) continue;
      if (!PRIVATE_IP_RE.test(item.address)) continue;
      let score = 0;
      let label = name;
      const isWinHotspot = item.address === "192.168.137.1";
      const isIphoneHotspot = item.address.startsWith("172.20.10.");
      if (isWinHotspot) { score += 90; label = "Windows 移动热点"; }
      else if (isIphoneHotspot) { score += 85; label = "手机热点 · " + name; }
      else {
        if (item.address.startsWith("192.168.")) score += 35;
        else if (item.address.startsWith("10.")) score += 18;
        else score += 10;
        if (/wi-?fi|wlan|wireless|无线|en0/i.test(name)) score += 38;
        if (/ethernet|以太网|eth0/i.test(name)) score += 12;
        if (VIRTUAL_IFACE_RE.test(name) || item.address.endsWith(".1")) score -= 45;
      }
      candidates.push({ name: label, address: item.address, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  const seen = new Set();
  return candidates.filter(c => {
    if (seen.has(c.address)) return false;
    seen.add(c.address);
    return true;
  });
}

function makeQrPayload(text) {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  return {
    qr: "data:image/svg+xml;charset=utf-8," + encodeURIComponent(qr.createSvgTag(6, 2)),
    qrGif: qr.createDataURL(6, 2)
  };
}

// ---------------------------------------------------------------------------
// 持久化笔记存储（data/notes.json + data/photos/*.jpg）
// ---------------------------------------------------------------------------
let persistedNotes = [];
function loadNotesFromDisk() {
  try {
    if (fs.existsSync(NOTES_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(NOTES_FILE, "utf8"));
      if (Array.isArray(parsed)) persistedNotes = parsed;
    }
  } catch {
    persistedNotes = [];
  }
}
function saveNotesToDisk() {
  const tmp = NOTES_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(persistedNotes, null, 2), "utf8");
  fs.renameSync(tmp, NOTES_FILE);
}
loadNotesFromDisk();

// 按均衡分散序列分配 162 颗测地线恒星节点（优先未占用的中纬度亮位）
const SLOT_ORDER = Array.from({ length: TOTAL_SLOTS }, (_, i) => (i * 37 + 19) % TOTAL_SLOTS);
function pickNextSlot(requestedSlot) {
  if (Number.isInteger(requestedSlot) && requestedSlot >= 0 && requestedSlot < TOTAL_SLOTS) {
    return requestedSlot;
  }
  const used = new Set(INITIAL_SAMPLE_SLOTS);
  for (const n of persistedNotes) used.add(n.slot);
  for (const s of SLOT_ORDER) {
    if (!used.has(s)) return s;
  }
  return SLOT_ORDER[persistedNotes.length % TOTAL_SLOTS];
}

// ---------------------------------------------------------------------------
// 配对会话与 SSE 实时推送
// ---------------------------------------------------------------------------
const sessions = new Map();
const sseClients = new Set();
const newToken = (bytes = 16) => randomBytes(bytes).toString("hex");
let activePort = PORT;
let tunnelProc = null;
let tunnelOrigin = "";
let tunnelStarting = null;

function stopTunnel() {
  tunnelOrigin = "";
  tunnelStarting = null;
  if (tunnelProc) {
    try { tunnelProc.kill(); } catch {}
    tunnelProc = null;
  }
}

function startSshTunnel(port) {
  if (tunnelOrigin && tunnelProc) return Promise.resolve(tunnelOrigin);
  if (tunnelStarting) return tunnelStarting;
  tunnelStarting = new Promise((resolve, reject) => {
    const proc = spawn("ssh", [
      "-o", "StrictHostKeyChecking=no",
      "-o", "UserKnownHostsFile=" + (process.platform === "win32" ? "NUL" : "/dev/null"),
      "-o", "ServerAliveInterval=30",
      "-o", "ExitOnForwardFailure=yes",
      "-o", "ConnectTimeout=10",
      "-R", `80:127.0.0.1:${port}`,
      "nokey@localhost.run"
    ], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    tunnelProc = proc;
    let settled = false;
    let buf = "";
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        stopTunnel();
        reject(new Error("公网穿透连接超时，请检查外网连接或改用热点"));
      }
    }, 15000);
    const onData = chunk => {
      buf += chunk.toString("utf8");
      const m = buf.match(/https:\/\/[a-z0-9.-]+\.(?:lhr\.life|localhost\.run)/i);
      if (m && !settled) {
        settled = true;
        clearTimeout(timer);
        tunnelOrigin = m[0];
        tunnelStarting = null;
        console.log("  ✦ 公网跨网手机地址已开启:", tunnelOrigin + "/mobile");
        resolve(tunnelOrigin);
      }
    };
    proc.stdout.on("data", onData);
    proc.stderr.on("data", onData);
    proc.on("error", err => {
      if (!settled) { settled = true; clearTimeout(timer); stopTunnel(); reject(err); }
    });
    proc.on("exit", () => {
      if (tunnelProc === proc) { tunnelProc = null; tunnelOrigin = ""; tunnelStarting = null; }
      if (!settled) { settled = true; clearTimeout(timer); reject(new Error("SSH 穿透通道已断开，请重试或改用热点")); }
    });
  });
  return tunnelStarting;
}
process.on("exit", stopTunnel);

setInterval(() => {
  const now = Date.now();
  for (const [id, s] of sessions) {
    if (now >= s.expires) sessions.delete(id);
  }
  for (const res of sseClients) {
    try { res.write(": ping\n\n"); } catch { sseClients.delete(res); }
  }
}, 20000).unref();

function broadcast(event, payload) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try { res.write(msg); } catch { sseClients.delete(res); }
  }
}

// ---------------------------------------------------------------------------
// 静态资源路由表
// ---------------------------------------------------------------------------
const STATIC_FILES = {
  "/": "index.html",
  "/index.html": "index.html",
  "/style.css": "style.css",
  "/wall.js": "wall.js",
  "/gesture.js": "gesture.js",
  "/mobile": "mobile.html",
  "/mobile/": "mobile.html",
  "/mobile.html": "mobile.html",
  "/mobile.css": "mobile.css",
  "/mobile.js": "mobile.js",
  "/assets/campus.webp": "assets/campus.webp",
  "/assets/song.woff": "assets/song.woff",
  "/assets/night-sky.webp": "assets/night-sky.webp"
};
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png"
};

function sendJson(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj), "utf8");
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(body.length),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  res.end(body);
}

async function readBody(req, limit = MAX_BODY_BYTES) {
  const contentLen = Number(req.headers["content-length"] || 0);
  if (contentLen > limit) throw Object.assign(new Error("Payload too large"), { status: 413 });
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limit) throw Object.assign(new Error("Payload too large"), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function sanitizeStrokes(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  let totalPts = 0;
  for (const line of raw.slice(0, 80)) {
    if (!Array.isArray(line) || line.length < 2) continue;
    const clean = [];
    for (const p of line) {
      if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
      clean.push({
        x: Math.round(Math.max(0, Math.min(1, p.x)) * 10000) / 10000,
        y: Math.round(Math.max(0, Math.min(1, p.y)) * 10000) / 10000
      });
      if (++totalPts >= 4000) break;
    }
    if (clean.length >= 2) out.push(clean);
    if (totalPts >= 4000) break;
  }
  return out;
}

function decodePhotoDataUrl(dataUrl) {
  if (typeof dataUrl !== "string" || !dataUrl) return null;
  const m = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!m) throw Object.assign(new Error("不支持的图片格式"), { status: 415 });
  const ext = m[1] === "png" ? ".png" : m[1] === "webp" ? ".webp" : ".jpg";
  const buf = Buffer.from(m[2], "base64");
  if (buf.length < 16 || buf.length > 4.5 * 1024 * 1024) {
    throw Object.assign(new Error("图片体积超出限制"), { status: 413 });
  }
  if (ext === ".jpg" && (buf[0] !== 0xff || buf[1] !== 0xd8)) {
    throw Object.assign(new Error("无效的 JPEG 图片"), { status: 415 });
  }
  if (ext === ".png" && (buf[0] !== 0x89 || buf[1] !== 0x50)) {
    throw Object.assign(new Error("无效的 PNG 图片"), { status: 415 });
  }
  return { buf, ext };
}

function resolveShareOrigin(req, requestedHost) {
  const lans = listLanAddresses();
  if (requestedHost === "__tunnel__" && tunnelOrigin) {
    return { origin: tunnelOrigin, lans, selectedHost: "__tunnel__" };
  }
  if (process.env.PUBLIC_ORIGIN) {
    return { origin: process.env.PUBLIC_ORIGIN.replace(/\/$/, ""), lans, selectedHost: null };
  }
  const hostHeader = req.headers.host || ("localhost:" + PORT);
  const parsed = new URL("http://" + hostHeader);
  const portPart = parsed.port ? ":" + parsed.port : "";
  if (requestedHost && lans.some(l => l.address === requestedHost)) {
    return { origin: `http://${requestedHost}${portPart}`, lans, selectedHost: requestedHost };
  }
  if (!requestedHost && tunnelOrigin) {
    return { origin: tunnelOrigin, lans, selectedHost: "__tunnel__" };
  }
  if (process.env.HOST_IP) {
    return { origin: `http://${process.env.HOST_IP}${portPart}`, lans, selectedHost: process.env.HOST_IP };
  }
  const isLoopback = ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
  if (isLoopback && lans.length > 0) {
    return { origin: `http://${lans[0].address}${portPart}`, lans, selectedHost: lans[0].address };
  }
  return { origin: parsed.origin, lans, selectedHost: parsed.hostname };
}

async function handle(req, res) {
  const url = new URL(req.url || "/", "http://localhost");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");

  // 1. 静态文件服务
  if (req.method === "GET" && Object.hasOwn(STATIC_FILES, url.pathname)) {
    const filePath = path.join(ROOT, STATIC_FILES[url.pathname]);
    const data = await fs.promises.readFile(filePath);
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(filePath)] || "application/octet-stream",
      "Content-Length": String(data.length),
      "Cache-Control": "no-store"
    });
    return res.end(data);
  }

  // 2. 已保存上传照片读取
  const photoMatch = /^\/data\/photos\/([a-f0-9]{16,32}\.(?:jpg|png|webp))$/.exec(url.pathname);
  if (req.method === "GET" && photoMatch) {
    const full = path.join(PHOTO_DIR, photoMatch[1]);
    if (!fs.existsSync(full)) { res.writeHead(404); return res.end(); }
    const data = await fs.promises.readFile(full);
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(full)] || "image/jpeg",
      "Content-Length": String(data.length),
      "Cache-Control": "public, max-age=86400"
    });
    return res.end(data);
  }

  // 3. SSE 实时事件流
  if (req.method === "GET" && url.pathname === "/api/events") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive"
    });
    res.write(`event: connected\ndata: ${JSON.stringify({ count: persistedNotes.length })}\n\n`);
    sseClients.add(res);
    req.on("close", () => sseClients.delete(res));
    return;
  }

  // 4. 创建手机扫码配对会话 + 离线生成二维码 SVG
  if (req.method === "POST" && url.pathname === "/api/sessions") {
    let body = {};
    try {
      const raw = await readBody(req, 16 * 1024);
      if (raw.length) body = JSON.parse(raw.toString("utf8"));
    } catch {}
    const { origin, lans, selectedHost } = resolveShareOrigin(req, body.host);
    const id = newToken(12);
    sessions.set(id, { id, expires: Date.now() + SESSION_TTL, opened: false });
    const mobileUrl = `${origin}/mobile#${id}`;
    const qrPayload = makeQrPayload(mobileUrl);
    return sendJson(res, 201, {
      id,
      url: mobileUrl,
      qr: qrPayload.qr,
      qrGif: qrPayload.qrGif,
      lanAddresses: lans,
      selectedHost,
      tunnelOrigin
    });
  }

  // 4b. 按需开启/关闭 5G 跨网公网 HTTPS 穿透通道
  if (url.pathname === "/api/tunnel" && req.method === "POST") {
    try {
      const origin = await startSshTunnel(activePort);
      return sendJson(res, 200, { origin });
    } catch (err) {
      return sendJson(res, 502, { error: err?.message || "无法建立公网穿透链接" });
    }
  }
  if (url.pathname === "/api/tunnel" && req.method === "DELETE") {
    stopTunnel();
    return sendJson(res, 200, { ok: true });
  }

  // 5. 手机打开扫码链接后上报在线状态
  const pingMatch = /^\/api\/sessions\/([a-f0-9]{24})\/ping$/.exec(url.pathname);
  if (req.method === "POST" && pingMatch) {
    const s = sessions.get(pingMatch[1]);
    if (s && s.expires > Date.now()) {
      s.opened = true;
      broadcast("session_opened", { sessionId: s.id });
      return sendJson(res, 200, { ok: true });
    }
    return sendJson(res, 200, { ok: true, direct: true });
  }

  // 6. 读取已保存的所有星辰笔记
  if (req.method === "GET" && url.pathname === "/api/notes") {
    return sendJson(res, 200, { notes: persistedNotes });
  }

  // 7. 提交新笔记与照片（手机端或本机端通用）
  if (req.method === "POST" && url.pathname === "/api/notes") {
    const raw = await readBody(req, MAX_BODY_BYTES);
    let payload;
    try { payload = JSON.parse(raw.toString("utf8")); }
    catch { return sendJson(res, 400, { error: "无效的请求数据" }); }

    const strokes = sanitizeStrokes(payload.strokes);
    const caption = typeof payload.caption === "string" ? payload.caption.trim().slice(0, 120) : "";
    const author = typeof payload.author === "string" ? payload.author.trim().slice(0, 24) : "";
    const decodedPhoto = decodePhotoDataUrl(payload.photoDataUrl);

    if (!strokes.length && !caption && !decodedPhoto) {
      return sendJson(res, 400, { error: "请至少输入手写笔迹、文字笔记或上传一张照片" });
    }

    const id = newToken(10);
    let photoUrl = "assets/campus.webp";
    let hasCustomPhoto = false;
    if (decodedPhoto) {
      const filename = id + decodedPhoto.ext;
      await fs.promises.writeFile(path.join(PHOTO_DIR, filename), decodedPhoto.buf);
      photoUrl = "/data/photos/" + filename;
      hasCustomPhoto = true;
    }

    const slot = pickNextSlot(payload.slot);
    const now = new Date();
    const createdAt = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")} ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;

    const note = {
      id,
      slot,
      strokes,
      caption: caption || (hasCustomPhoto ? "来自手机端的星辰照片与留念" : "来自手机端的手写星辰笔记"),
      author,
      photo: photoUrl,
      hasCustomPhoto,
      source: payload.source === "desktop" ? "desktop" : "mobile",
      sessionId: typeof payload.sessionId === "string" ? payload.sessionId : "",
      createdAt,
      sample: false
    };

    persistedNotes = persistedNotes.filter(n => n.slot !== slot);
    persistedNotes.push(note);
    saveNotesToDisk();
    broadcast("note", note);
    return sendJson(res, 201, { note });
  }

  res.writeHead(404);
  res.end("Not Found");
}

function startServer(port = PORT) {
  const server = http.createServer((req, res) => {
    handle(req, res).catch(err => {
      if (!res.headersSent) {
        sendJson(res, err?.status || 500, { error: err?.message || "服务器内部错误" });
      } else {
        res.end();
      }
    });
  });
  server.listen(port, "0.0.0.0", () => {
    activePort = server.address().port;
    const lans = listLanAddresses();
    console.log("");
    console.log("  ✦ 浙大灿若星辰塔 · 大屏与手机端联动服务已启动");
    console.log(`  大屏展示地址: http://localhost:${activePort}/`);
    if (lans.length) {
      for (const l of lans) {
        console.log(`  手机端地址 (${l.name}): http://${l.address}:${activePort}/mobile`);
      }
    } else {
      console.log(`  手机端地址: http://localhost:${activePort}/mobile`);
    }
    console.log("");
  });
  return server;
}

if (require.main === module) {
  startServer();
}

module.exports = { startServer, listLanAddresses };

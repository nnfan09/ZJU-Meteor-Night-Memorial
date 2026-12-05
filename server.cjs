"use strict";
const http = require("node:http");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { randomBytes } = require("node:crypto");
const qrcode = require("./vendor/qrcode-generator.cjs");

const port = Number(process.env.PORT || 4173);
const interfaces = Object.values(os.networkInterfaces()).flat();
const addresses = interfaces.filter(item => item.family === "IPv4" && !item.internal);
const lanAddress = addresses.find(item => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(item.address))?.address;
const lifetime = 5 * 60 * 1000;
const maxBytes = 3 * 1024 * 1024;
const pickups = new Map();
const uploads = new Map();
const token = () => randomBytes(20).toString("hex");

function remove(session) {
  pickups.delete(session.pickup);
  uploads.delete(session.upload);
}
setInterval(() => {
  for (const session of pickups.values()) if (Date.now() >= session.expires) remove(session);
}, 15000).unref();

const files = {
  "/": "index.html", "/index.html": "index.html", "/wall.js": "wall.js",
  "/style.css": "style.css", "/photo-link.js": "photo-link.js",
  "/upload": "upload.html", "/upload.js": "upload.js",
  "/assets/campus.webp": "assets/campus.webp", "/assets/song.woff": "assets/song.woff",
  "/assets/night-sky.webp": "assets/night-sky.webp"
};
const mime = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".webp": "image/webp", ".woff": "font/woff" };

async function handle(req, res) {
  const url = new URL(req.url, "http://localhost");
  const send = (status, data, type) => {
    if (type) res.setHeader("Content-Type", type);
    res.writeHead(status);
    res.end(data);
  };
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  const file = Object.hasOwn(files, url.pathname) && files[url.pathname];
  if (req.method === "GET" && file) {
    const data = await fs.promises.readFile(path.join(__dirname, file));
    return send(200, data, mime[path.extname(file)]);
  }
  if (req.method === "POST" && url.pathname === "/api/sessions") {
    if (pickups.size >= 32) return send(503);
    const origin = new URL("http://" + req.headers.host);
    if (["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname)) {
      if (!lanAddress && !process.env.PUBLIC_ORIGIN) return send(503);
      if (lanAddress) origin.hostname = lanAddress;
    }
    const session = { pickup: token(), upload: token(), expires: Date.now() + lifetime, photo: null };
    const shareUrl = new URL("/upload", process.env.PUBLIC_ORIGIN || origin);
    shareUrl.hash = session.upload;
    const qr = qrcode(0, "M");
    qr.addData(shareUrl.href);
    qr.make();
    pickups.set(session.pickup, session);
    uploads.set(session.upload, session);
    return send(201, JSON.stringify({
      pickup: "/api/pickup/" + session.pickup, url: shareUrl.href,
      qr: "data:image/svg+xml;charset=utf-8," + encodeURIComponent(qr.createSvgTag(6))
    }), "application/json");
  }
  const match = /^\/api\/(pickup|photo)\/([a-f0-9]{40})$/.exec(url.pathname);
  if (!match) return send(404);
  const isPickup = match[1] === "pickup";
  const session = (isPickup ? pickups : uploads).get(match[2]);
  if (!session || session.expires <= Date.now()) return send(410);
  if (isPickup && req.method === "DELETE") {
    remove(session);
    return send(204);
  }
  if (isPickup && req.method === "GET") {
    return session.photo ? send(200, session.photo, "image/jpeg") : send(204);
  }
  if (!isPickup && req.method === "HEAD") return send(session.photo ? 409 : 204);
  if (isPickup || req.method !== "PUT") return send(405);
  if (req.headers["content-type"] !== "image/jpeg") return send(415);
  if (Number(req.headers["content-length"]) > maxBytes) return send(413);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) return send(413);
    chunks.push(chunk);
  }
  const image = Buffer.concat(chunks);
  if (image.length < 4 || image.readUInt16BE(0) !== 0xffd8 || image.readUInt16BE(image.length - 2) !== 0xffd9) return send(415);
  if (!uploads.has(session.upload) || session.expires <= Date.now()) return send(410);
  if (session.photo) return send(409);
  session.photo = image;
  return send(201);
}

http.createServer((req, res) => handle(req, res).catch(() => {
  if (!res.headersSent) res.writeHead(500);
  res.end();
})).listen(port, "0.0.0.0", () => console.log("浙大流星之夜纪念  http://localhost:" + port));

"use strict";
(() => {
  const CDN_BASES = [
    "https://cdn.jsdelivr.net/npm/@mediapipe/hands@0.4.1675469240/",
    "https://unpkg.com/@mediapipe/hands@0.4.1675469240/"
  ];
  const BONES = [
    [0,1],[1,2],[2,3],[3,4],
    [0,5],[5,6],[6,7],[7,8],
    [5,9],[9,10],[10,11],[11,12],
    [9,13],[13,14],[14,15],[15,16],
    [13,17],[17,18],[18,19],[19,20],[0,17]
  ];

  let mpLoadPromise = null;
  let loadedBase = CDN_BASES[0];

  function loadScript(url) {
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = url;
      s.async = true;
      s.crossOrigin = "anonymous";
      s.onload = () => resolve();
      s.onerror = () => { s.remove(); reject(new Error("script load failed: " + url)); };
      document.head.appendChild(s);
    });
  }

  async function ensureMediaPipe() {
    if (window.Hands) return loadedBase;
    if (!mpLoadPromise) {
      mpLoadPromise = (async () => {
        for (const base of CDN_BASES) {
          try {
            await loadScript(base + "hands.js");
            if (window.Hands) { loadedBase = base; return base; }
          } catch {}
        }
        mpLoadPromise = null;
        throw new Error("无法加载手势模型，请检查网络连接");
      })();
    }
    return mpLoadPromise;
  }

  function dist2(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
  function unwrapAngle(prev, next) {
    let d = next - prev;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return d;
  }

  function classifyHand(lm) {
    const wrist = lm[0];
    const palmLen = dist2(wrist, lm[9]);
    const palmW = dist2(lm[5], lm[17]);
    const scale = (palmLen + palmW) * 0.5;
    let extended = 0;
    const fingers = [[8, 6], [12, 10], [16, 14], [20, 18]];
    for (const [tip, pip] of fingers) {
      if (dist2(lm[tip], wrist) > dist2(lm[pip], wrist) * 1.12) extended++;
    }
    if (dist2(lm[4], lm[17]) > dist2(lm[3], lm[17]) * 1.08) extended++;
    const roll = Math.atan2(lm[17].y - lm[5].y, lm[17].x - lm[5].x);
    const cx = (lm[0].x + lm[5].x + lm[9].x + lm[13].x + lm[17].x) / 5;
    const cy = (lm[0].y + lm[5].y + lm[9].y + lm[13].y + lm[17].y) / 5;
    const pose = extended <= 1 ? "fist" : extended >= 4 ? "open" : "neutral";
    return { scale, extended, roll, cx, cy, pose };
  }

  function createGestureController(opts) {
    const {
      video, skeleton, card, overlayText, footCn, footEn, statusEl, toggleBtn,
      gestureEls, onRotate, onZoom, onToast
    } = opts;
    const sctx = skeleton.getContext("2d");

    let running = false, busy = false, stream = null, hands = null, rafId = 0;
    let lastSeen = 0, lastPose = "", lastHandedness = "", poseSince = 0;
    let baseScale = 0, prevRoll = null, prevCx = null, prevCy = null;
    let activeGesture = "";

    function setGestureHighlight(name) {
      if (activeGesture === name) return;
      activeGesture = name;
      for (const [key, node] of Object.entries(gestureEls)) {
        if (node) node.classList.toggle("active", key === name);
      }
      if (!running) return;
      if (name === "rotate") { footCn.textContent = "转动手掌"; footEn.textContent = "ROTATING"; }
      else if (name === "fist") { footCn.textContent = "握拳远观"; footEn.textContent = "ZOOM OUT"; }
      else if (name === "open") { footCn.textContent = "张开绽放"; footEn.textContent = "BLOOM IN"; }
      else { footCn.textContent = "手势待命"; footEn.textContent = "TRACKING"; }
    }

    function clearSkeleton() {
      sctx.clearRect(0, 0, skeleton.width, skeleton.height);
    }

    function drawSkeleton(lm, gesture) {
      const W = skeleton.width, H = skeleton.height;
      clearSkeleton();
      const accent = gesture === "open" ? "#7ad7ff" : "#ffad5c";
      sctx.save();
      sctx.strokeStyle = gesture === "open" ? "rgba(122,215,255,.78)" : "rgba(255,173,92,.76)";
      sctx.lineWidth = 2.2;
      sctx.lineCap = "round";
      sctx.beginPath();
      for (const [a, b] of BONES) {
        sctx.moveTo(lm[a].x * W, lm[a].y * H);
        sctx.lineTo(lm[b].x * W, lm[b].y * H);
      }
      sctx.stroke();
      for (let i = 0; i < lm.length; i++) {
        const isTip = i === 4 || i === 8 || i === 12 || i === 16 || i === 20;
        sctx.fillStyle = isTip ? "#fff5e4" : accent;
        sctx.beginPath();
        sctx.arc(lm[i].x * W, lm[i].y * H, isTip ? 4.2 : 2.8, 0, Math.PI * 2);
        sctx.fill();
      }
      sctx.restore();
    }

    function resetCalibration() {
      lastPose = ""; lastHandedness = ""; poseSince = 0;
      baseScale = 0; prevRoll = null; prevCx = null; prevCy = null;
      setGestureHighlight("");
    }

    function onResults(res) {
      if (!running) return;
      const now = performance.now();
      const lms = res.multiHandLandmarks;
      if (!lms || !lms.length) {
        clearSkeleton();
        if (now - lastSeen > 320) resetCalibration();
        return;
      }
      const lm = lms[0];
      const handedness = res.multiHandedness?.[0]?.label || "Right";
      const h = classifyHand(lm);

      if (now - lastSeen > 320 || handedness !== lastHandedness || h.pose !== lastPose) {
        lastPose = h.pose;
        lastHandedness = handedness;
        poseSince = now;
        baseScale = h.scale;
        prevRoll = h.roll;
        prevCx = h.cx;
        prevCy = h.cy;
      }
      lastSeen = now;

      const held = now - poseSince;
      const dRoll = prevRoll === null ? 0 : unwrapAngle(prevRoll, h.roll);
      const dCx = prevCx === null ? 0 : h.cx - prevCx;
      const dCy = prevCy === null ? 0 : h.cy - prevCy;
      prevRoll = h.roll; prevCx = h.cx; prevCy = h.cy;

      let detected = "";
      if (held >= 150) {
        if (h.pose === "fist") {
          const pull = Math.max(0, baseScale - h.scale);
          if (pull > 0.012) {
            const norm = Math.min(1, (pull - 0.012) / 0.11);
            // 握拳向后收：先慢后快拉远至灿若星辰塔全貌
            onZoom(0.055 + Math.pow(norm, 1.65) * 0.38);
            detected = "fist";
          } else {
            // 轻微向后校准基线，防止手刚握拳时漂移
            baseScale = Math.max(baseScale, h.scale);
          }
        } else if (h.pose === "open") {
          const push = Math.max(0, h.scale - baseScale);
          if (push > 0.013) {
            const norm = Math.min(1, (push - 0.013) / 0.12);
            // 五指张开向前推：先快后慢拉近进入星辰绽放
            onZoom(-(0.065 + Math.pow(norm, 0.62) * 0.34));
            detected = "open";
          } else {
            baseScale = Math.min(baseScale, h.scale);
          }
        }

        // 转动手掌 / 掌心平移：顺逆 360° 环顾星辰塔
        if (!detected && (Math.abs(dRoll) > 0.014 || Math.abs(dCx) > 0.0045 || Math.abs(dCy) > 0.0045)) {
          const yawDelta = dRoll * 1.45 - dCx * 2.1;
          const pitchDelta = dCy * 1.35;
          onRotate(yawDelta, pitchDelta);
          detected = "rotate";
        }
      }
      setGestureHighlight(detected);
      drawSkeleton(lm, detected);
    }

    async function pump() {
      if (!running) return;
      if (!busy && video.readyState >= 2 && hands) {
        busy = true;
        try { await hands.send({ image: video }); } catch {}
        busy = false;
      }
      if (running) rafId = requestAnimationFrame(pump);
    }

    async function start() {
      if (running) { stop(); return; }
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        statusEl.textContent = "当前环境不支持摄像头 · 可使用鼠标或触屏探索";
        onToast("未检测到可用摄像头接口，可使用鼠标拖动与滚轮缩放体验。");
        return;
      }
      toggleBtn.disabled = true;
      toggleBtn.textContent = "正在启动...";
      overlayText.textContent = "正在连接摄像头与手势模型…";
      footCn.textContent = "加载中"; footEn.textContent = "LOADING";

      try {
        const [base, media] = await Promise.all([
          ensureMediaPipe(),
          navigator.mediaDevices.getUserMedia({
            video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
            audio: false
          })
        ]);
        stream = media;
        video.srcObject = stream;
        await video.play();

        hands = new window.Hands({ locateFile: f => base + f });
        hands.setOptions({
          maxNumHands: 1,
          modelComplexity: 1,
          minDetectionConfidence: 0.65,
          minTrackingConfidence: 0.60
        });
        hands.onResults(onResults);

        running = true;
        card.classList.add("live");
        toggleBtn.classList.add("active");
        toggleBtn.textContent = "关闭手势探索";
        footCn.textContent = "手势待命"; footEn.textContent = "TRACKING";
        statusEl.textContent = "手势传感器已连接 · 举起手掌即可控制";
        onToast("手势识别已开启：张开前推绽放星辰，握拳后收远观全塔。");
        rafId = requestAnimationFrame(pump);
      } catch (err) {
        stop(true);
        const denied = err && (err.name === "NotAllowedError" || err.name === "PermissionDeniedError");
        const missing = err && (err.name === "NotFoundError" || err.name === "DevicesNotFoundError");
        const msg = denied ? "未获得摄像头权限 · 可使用鼠标或触屏探索"
          : missing ? "没有检测到摄像头 · 可使用鼠标或触屏探索"
          : "手势模型加载失败 · 可使用鼠标或触屏探索";
        statusEl.textContent = msg;
        overlayText.textContent = denied ? "权限未开启" : missing ? "摄像头未连接" : "手势加载受限";
        onToast(msg);
      } finally {
        toggleBtn.disabled = false;
      }
    }

    function stop(silent = false) {
      running = false; busy = false;
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      if (hands && typeof hands.close === "function") { try { hands.close(); } catch {} }
      hands = null;
      if (stream) { for (const t of stream.getTracks()) t.stop(); stream = null; }
      video.srcObject = null;
      clearSkeleton();
      resetCalibration();
      card.classList.remove("live");
      toggleBtn.classList.remove("active");
      toggleBtn.textContent = "开启手势探索";
      overlayText.textContent = "摄像头未连接";
      footCn.textContent = "尚未连接"; footEn.textContent = "STANDBY";
      if (!silent) {
        statusEl.textContent = "点击开启手势探索 · 可随时使用鼠标或触屏";
        onToast("已关闭摄像头手势识别。");
      }
    }

    return {
      toggle: start,
      stop,
      isRunning: () => running
    };
  }

  window.createGestureController = createGestureController;
})();

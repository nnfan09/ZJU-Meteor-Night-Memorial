"use strict";
(() => {
  const el = id => document.getElementById(id);
  const pad = el("pad");
  const ctx = pad.getContext("2d");
  const placeholder = el("pad-placeholder");
  const undoBtn = el("undo-btn");
  const clearBtn = el("clear-btn");
  const authorInput = el("author");
  const captionInput = el("caption");
  const charCount = el("char-count");
  const photoPickerRow = el("photo-picker-row");
  const photoPreview = el("photo-preview");
  const previewImg = el("preview-img");
  const photoMeta = el("photo-meta");
  const feedback = el("feedback");
  const submitBtn = el("submit-btn");
  const submitLabel = el("submit-label");

  const sessionId = /^[a-f0-9]{24}$/.test(location.hash.slice(1)) ? location.hash.slice(1) : "";

  let w = 1, h = 1, dpr = 1;
  let strokes = [];
  let activeStroke = null;
  let drawingPointer = null;
  let photoDataUrl = "";
  let busy = false;

  // 通知大屏：手机端已扫码接入
  if (sessionId) {
    fetch("/api/sessions/" + sessionId + "/ping", { method: "POST" }).catch(() => {});
  }
  fetch("/api/notes", { cache: "no-store" })
    .then(r => { if (!r.ok) throw new Error(); })
    .catch(() => {
      el("conn-pill").classList.add("offline");
      el("conn-text").textContent = "连接已断开";
    });

  function resizePad() {
    const rect = pad.getBoundingClientRect();
    w = Math.max(1, rect.width);
    h = Math.max(1, rect.height);
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    pad.width = Math.round(w * dpr);
    pad.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    redrawPad();
  }

  function redrawPad() {
    ctx.clearRect(0, 0, w, h);
    const has = strokes.length > 0;
    placeholder.classList.toggle("hidden", has);
    undoBtn.disabled = !has;
    clearBtn.disabled = !has;
    if (!has) return;

    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    for (const line of strokes) {
      for (let i = 0; i < line.length; i++) {
        const px = line[i].x * w, py = line[i].y * h;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
    }
    ctx.shadowColor = "#ff9a50";
    ctx.shadowBlur = 11;
    ctx.strokeStyle = "rgba(255,176,104,.40)";
    ctx.lineWidth = 4.6;
    ctx.stroke();
    ctx.shadowBlur = 4;
    ctx.strokeStyle = "#fff2dc";
    ctx.lineWidth = 2.0;
    ctx.stroke();
    ctx.restore();
  }

  function padPoint(e) {
    const r = pad.getBoundingClientRect();
    return {
      x: Math.max(0.01, Math.min(0.99, (e.clientX - r.left) / w)),
      y: Math.max(0.01, Math.min(0.99, (e.clientY - r.top) / h))
    };
  }

  pad.addEventListener("pointerdown", e => {
    if (!e.isPrimary || (e.pointerType === "mouse" && e.button !== 0)) return;
    e.preventDefault();
    drawingPointer = e.pointerId;
    pad.setPointerCapture(e.pointerId);
    const p = padPoint(e);
    activeStroke = [p];
    strokes.push(activeStroke);
    feedback.textContent = "";
    redrawPad();
  });

  pad.addEventListener("pointermove", e => {
    if (drawingPointer !== e.pointerId || !activeStroke) return;
    e.preventDefault();
    const p = padPoint(e);
    const prev = activeStroke[activeStroke.length - 1];
    if (Math.hypot((p.x - prev.x) * w, (p.y - prev.y) * h) >= 1.6) {
      activeStroke.push(p);
      redrawPad();
    }
  });

  function endStroke(e) {
    if (drawingPointer !== e.pointerId) return;
    drawingPointer = null;
    if (activeStroke && activeStroke.length === 1) {
      const p = activeStroke[0];
      activeStroke.push({ x: Math.min(0.99, p.x + 0.002), y: p.y });
    }
    activeStroke = null;
    redrawPad();
  }
  pad.addEventListener("pointerup", endStroke);
  pad.addEventListener("pointercancel", endStroke);

  undoBtn.onclick = () => { strokes.pop(); redrawPad(); };
  clearBtn.onclick = () => { strokes = []; activeStroke = null; redrawPad(); };

  captionInput.addEventListener("input", () => {
    charCount.textContent = captionInput.value.length + " / 120";
  });

  // 照片选择与客户端压缩
  async function handlePhotoFile(file) {
    if (!file) return;
    feedback.textContent = "正在优化照片尺寸…";
    const objUrl = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = objUrl;
      await img.decode();
      const maxEdge = 1400;
      const scale = Math.min(1, maxEdge / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(img.naturalWidth * scale));
      c.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const cctx = c.getContext("2d");
      cctx.fillStyle = "#080b12";
      cctx.fillRect(0, 0, c.width, c.height);
      cctx.drawImage(img, 0, 0, c.width, c.height);
      photoDataUrl = c.toDataURL("image/jpeg", 0.84);
      const kb = Math.round((photoDataUrl.length * 3) / 4 / 1024);
      previewImg.src = photoDataUrl;
      photoMeta.textContent = `${c.width}×${c.height} · 约 ${kb} KB`;
      photoPickerRow.hidden = true;
      photoPreview.hidden = false;
      feedback.textContent = "";
    } catch {
      feedback.textContent = "未能读取这张照片，请换一张 JPG/PNG 或重新拍照。";
    } finally {
      URL.revokeObjectURL(objUrl);
    }
  }

  function clearPhoto() {
    photoDataUrl = "";
    previewImg.removeAttribute("src");
    photoPreview.hidden = true;
    photoPickerRow.hidden = false;
  }

  el("take-photo").onclick = () => el("input-camera").click();
  el("pick-photo").onclick = () => el("input-gallery").click();
  el("replace-photo").onclick = () => el("input-gallery").click();
  el("remove-photo").onclick = clearPhoto;

  for (const inputId of ["input-camera", "input-gallery"]) {
    el(inputId).addEventListener("change", e => {
      const f = e.target.files?.[0];
      e.target.value = "";
      if (f) handlePhotoFile(f);
    });
  }

  // 提交笔记与照片到大屏灿若星辰塔
  submitBtn.onclick = async () => {
    if (busy) return;
    const caption = captionInput.value.trim();
    const author = authorInput.value.trim();
    const validStrokes = strokes.filter(l => l.length >= 2);
    if (!validStrokes.length && !caption && !photoDataUrl) {
      feedback.textContent = "请至少书写光迹笔迹、输入文字笔记或上传一张照片。";
      return;
    }

    busy = true;
    submitBtn.disabled = true;
    submitLabel.textContent = "正在凝结星光并发送…";
    feedback.textContent = "";

    try {
      const res = await fetch("/api/notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          strokes: validStrokes,
          caption,
          author,
          photoDataUrl: photoDataUrl || null,
          sessionId,
          source: "mobile"
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "发送失败，请稍后重试");
      const note = data.note;
      el("success-title").textContent = `已点亮灿若星辰塔 · 恒星 #${String((note.slot ?? 0) + 1).padStart(3, "0")}`;
      const sPhoto = el("success-photo");
      if (photoDataUrl) { sPhoto.src = photoDataUrl; sPhoto.hidden = false; }
      else { sPhoto.hidden = true; }
      el("success-caption").textContent = (author ? author + "：" : "") + (note.caption || "手写星辰笔记已融入恒星");
      el("editor-view").hidden = true;
      el("success-view").hidden = false;
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (err) {
      feedback.textContent = err.message || "网络异常，请确认手机与大屏处于同一局域网。";
    } finally {
      busy = false;
      submitBtn.disabled = false;
      submitLabel.textContent = "点亮恒星 · 发送至灿若星辰塔";
    }
  };

  el("again-btn").onclick = () => {
    strokes = []; activeStroke = null;
    authorInput.value = "";
    captionInput.value = "";
    charCount.textContent = "0 / 120";
    clearPhoto();
    feedback.textContent = "";
    el("success-view").hidden = true;
    el("editor-view").hidden = false;
    resizePad();
  };

  window.addEventListener("resize", resizePad);
  resizePad();
})();

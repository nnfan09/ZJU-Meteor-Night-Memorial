"use strict";
(() => {
  const el = id => document.getElementById(id);
  const status = el("phone-status");
  const preview = el("preview-photo");
  const actions = el("phone-actions");
  const token = location.hash.slice(1);
  const endpoint = "/api/photo/" + token;
  let jpeg;
  let previewUrl;

  function expired() {
    actions.hidden = true;
    status.textContent = "这次留念已结束，请扫描投影上的新二维码。";
  }
  async function select(file) {
    if (!file) return;
    actions.hidden = true;
    status.textContent = "正在准备照片…";
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      const scale = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", .84));
      if (!blob) throw new Error();
      jpeg = blob;
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      previewUrl = URL.createObjectURL(blob);
      preview.src = previewUrl;
      preview.hidden = false;
      el("send-photo").hidden = false;
      status.textContent = "确认后，这张照片会随签名一起显示在投影上。";
    } catch {
      status.textContent = "未能读取这张照片，请选择 JPG、PNG 或重新拍照。";
    } finally {
      URL.revokeObjectURL(url);
      actions.hidden = false;
    }
  }
  for (const [button, input] of [["pick-photo", "gallery"], ["take-photo", "camera"]]) {
    el(button).onclick = () => el(input).click();
    el(input).onchange = event => {
      const file = event.target.files[0];
      event.target.value = "";
      select(file);
    };
  }
  el("send-photo").onclick = async () => {
    actions.hidden = true;
    status.textContent = "照片上传中…";
    try {
      const response = await fetch(endpoint, { method: "PUT", headers: { "Content-Type": "image/jpeg" }, body: jpeg });
      if (response.status === 410) return expired();
      if (response.status === 409) { status.textContent = "这颗流星已收到照片，可以回到投影前了。"; return; }
      if (!response.ok) throw new Error();
      status.textContent = "照片已收到。回到投影前，按住你的流星即可重温。";
    } catch {
      status.textContent = "上传中断，请检查网络后再次确认上传。";
      actions.hidden = false;
    }
  };
  if (!/^[a-f0-9]{40}$/.test(token)) return expired();
  fetch(endpoint, { method: "HEAD" }).then(response => {
    if (response.ok) actions.hidden = false;
    else if (response.status === 409 || response.status === 410) expired();
    else throw new Error();
  }).catch(() => {
    status.textContent = "无法连接投影电脑，请检查网络并刷新页面。";
  });
})();

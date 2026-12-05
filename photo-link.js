"use strict";
function chooseMemorialPhoto(onComplete) {
  const dialog = document.getElementById("photo-choice");
  const link = document.getElementById("photo-link");
  const status = document.getElementById("link-status");
  const retry = document.getElementById("retry-link");
  let active = true;
  let pickup = null;
  let timer;

  function discard(path) {
    if (path) fetch(path, { method: "DELETE", keepalive: true }).catch(() => {});
  }
  function finish(photo) {
    if (!active) return;
    active = false;
    clearTimeout(timer);
    discard(pickup);
    dialog.close();
    onComplete(photo);
  }
  function unavailable(message) {
    link.hidden = true;
    status.textContent = message;
    retry.hidden = false;
  }
  async function check() {
    try {
      const response = await fetch(pickup, { signal: AbortSignal.timeout(8000) });
      if (!active) return;
      if (response.status === 410) return unavailable("二维码已失效，可以重新生成。");
      if (response.status === 200) {
        const blob = await response.blob();
        if (active) finish(URL.createObjectURL(blob));
        return;
      }
      if (response.status !== 204) throw new Error();
      status.textContent = "等待照片 · 二维码 5 分钟内有效";
    } catch {
      if (active) status.textContent = "正在重新连接照片服务…";
    }
    if (active) timer = setTimeout(check, 900);
  }
  async function create() {
    link.hidden = true;
    retry.hidden = true;
    status.textContent = "正在准备二维码…";
    try {
      if (location.protocol === "file:") {
        status.textContent = "请通过投影电脑的本地服务打开页面以使用扫码上传。";
        return;
      }
      const response = await fetch("/api/sessions", { method: "POST", signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw new Error();
      const session = await response.json();
      if (!active) return discard(session.pickup);
      pickup = session.pickup;
      link.href = session.url;
      document.getElementById("qr").src = session.qr;
      link.hidden = false;
      await check();
    } catch {
      if (active) unavailable("照片服务暂时无法连接，可以重试或仅用签名留念。");
    }
  }
  retry.onclick = create;
  document.getElementById("skip-photo").onclick = () => finish(null);
  dialog.oncancel = event => { event.preventDefault(); finish(null); };
  dialog.showModal();
  create();
}

// config.js 在下载时按当前工作台地址生成。匹配规则不区分端口，这里再核对完整来源。
if (location.origin === WORKBENCH && window === window.top) {
  window.addEventListener("message", async (event) => {
    const data = event.data;
    if (event.source !== window || event.origin !== WORKBENCH || data?.channel !== "samz.listing.request"
        || typeof data.id !== "string" || !["ping", "read"].includes(data.action)) return;
    const { id, action, asin, marketplace } = data;
    let response;
    try {
      response = await chrome.runtime.sendMessage({ action, asin, marketplace });
    } catch {
      response = { ok: false, error: "插件连接已断开，请刷新工作台后重试。" };
    }
    window.postMessage({ channel: "samz.listing.reply", id, response }, WORKBENCH);
  });
}

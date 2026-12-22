importScripts("config.js", "extract.js");

let reading = false;

async function readProduct(asin, origin) {
  const tab = await chrome.tabs.create({ url: origin + "/dp/" + asin, active: false });
  let keepOpen = false;
  try {
    // 长尾资源可能一直加载。等页面主体就绪后，解析函数还会等待动态商品字段。
    const deadline = Date.now() + 18000;
    while (Date.now() < deadline) {
      const current = await chrome.tabs.get(tab.id);
      if (current.status === "complete" && current.url !== "about:blank") break;
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id }, func: extractProduct, args: [asin, origin],
    });
    keepOpen = !!result?.keepOpen;
    return result || { ok: false, error: "未能读取商品，请检查站点与 ASIN。" };
  } catch {
    return { ok: false, error: "商品页已关闭或无法访问，请检查网络和插件的 Amazon 站点权限。" };
  } finally {
    // 仅回收自己新建的商品页。验证页、已由用户接手或跳到其他站点的标签页留给用户。
    const current = await chrome.tabs.get(tab.id).catch(() => null);
    if (!keepOpen && current && !current.active && current.url?.startsWith(origin + "/dp/" + asin)) {
      await chrome.tabs.remove(tab.id).catch(() => {});
    }
  }
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== chrome.runtime.id || sender.origin !== WORKBENCH || sender.frameId !== 0) return;
  if (msg.action === "ping") {
    reply({ ok: true });
    return;
  }
  if (msg.action !== "read" || typeof msg.asin !== "string" || !/^[A-Z0-9]{10}$/.test(msg.asin)
      || typeof msg.marketplace !== "string" || !Object.hasOwn(STORES, msg.marketplace)) {
    reply({ ok: false, error: "站点或 ASIN 无效。" });
    return;
  }
  if (reading) {
    reply({ ok: false, error: "插件正在读取其他商品，请稍后重试。" });
    return;
  }
  reading = true;
  readProduct(msg.asin, STORES[msg.marketplace])
    .catch(() => ({ ok: false, error: "无法打开 Amazon 商品页。" }))
    .finally(() => { reading = false; })
    .then(reply);
  return true;
});

/** 在 client 下运行 node e2e/product-workflows.mjs。只使用验证台的商品和会话接口。 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { WsCDP, chromeArgs, click, evaluate, waitFor } from "./cdp.mjs";
import { ORIGIN, startHarness } from "./harnessServer.mjs";

async function verify(cdp) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const send = (method, params) => cdp.send(method, params, sessionId);
  const read = (expr) => evaluate(send, expr);
  const errors = [];
  const consoleUrls = [];
  cdp.on("Runtime.exceptionThrown", (event, sid) => {
    if (sid === sessionId) errors.push(event.exceptionDetails.exception?.description || event.exceptionDetails.text);
  });
  // 同时检查中途的跳转，以免在预填后才清除带有商品资料的查询串。
  cdp.on("Page.navigatedWithinDocument", ({ url }, sid) => {
    if (sid === sessionId && new URL(url).pathname === "/console") consoleUrls.push(url);
  });
  await Promise.all([send("Page.enable"), send("Runtime.enable")]);
  await send("Emulation.setDeviceMetricsOverride", { width: 1680, height: 1000, deviceScaleFactor: 1, mobile: false });

  const cards = ".wf-board [data-workflow]";
  const preview = "document.querySelector('.wf-preview')?.value";
  async function openBoard(params = "") {
    await send("Page.navigate", { url: ORIGIN + "/?r=/tools" + params });
    await waitFor(send, `document.querySelectorAll('${cards}').length === 5`, "五个工作流入口", 60_000);
  }
  async function press(selector) {
    await waitFor(send, `!!document.querySelector('${selector}:not(:disabled)')`, selector);
    await read(`document.querySelector('${selector}').scrollIntoView({ block: 'center', behavior: 'instant' })`);
    await read("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
    await click(send, selector);
  }
  async function fill(selector, text) {
    await press(selector);
    await read(`document.querySelector('${selector}').select()`);
    await send("Input.insertText", { text });
  }

  await openBoard("&as=user&menus=tools,console");
  await press("[data-workflow=diagnosis]");
  await fill(".wf-product", "只根据本次手填的产品资料诊断");
  await waitFor(send, `${preview}?.includes('本次手填')`, "手填资料进入预览");
  assert.equal(await read("document.querySelector('.wf-console').disabled"), false, "可跳过采集继续诊断");
  await fill(".wf-asin", "B0DEMO0002");
  assert.equal(await read("document.querySelector('.wf-collect').disabled"), true, "无 Listing 权限时有效 ASIN 也不能采集");

  await openBoard();
  const layout = await read(`(() => {
    const list = [...document.querySelectorAll('${cards}')];
    return {
      ids: list.map(el => el.dataset.workflow).sort(),
      display: getComputedStyle(list[0].parentElement).display,
      overflow: list.some(el => el.scrollWidth > el.clientWidth + 1 || el.getBoundingClientRect().right > innerWidth),
    };
  })()`);
  assert.deepEqual(layout.ids, ["ads", "diagnosis", "full", "variant", "visual"]);
  assert.equal(layout.display, "grid");
  assert.equal(layout.overflow, false);
  await press("[data-workflow=ads]");
  await press(".wf-back");
  await press("[data-workflow=full]");
  await waitFor(send, "document.querySelectorAll('.wf-steps li').length === 11", "完整优化的 11 步");
  await fill(".wf-asin", "B0DEMO0003");
  await press(".wf-collect");
  await waitFor(send, "document.querySelector('.wf-board .lst-job-failed')?.textContent.includes('未采到')", "显示采集错误");
  assert.equal(await read("document.querySelector('.wf-console').disabled"), false, "采集失败时可以继续手填");
  await fill(".wf-asin", "B0DEMO0001");
  await press(".wf-use-saved");
  await waitFor(send, `${preview}?.includes('便携旅行收纳箱')`, "载入既有 Listing 项目");
  await press(".wf-board .xsel-wrap");
  await press(".xsel-dropdown .xsel-option:nth-of-type(2)");
  await waitFor(send, `!${preview}?.includes('便携旅行收纳箱') && ${preview}?.includes('UK')`, "切换站点移除旧资料");
  await press(".wf-board .xsel-wrap");
  await press(".xsel-dropdown .xsel-option:first-of-type");
  await fill(".wf-asin", "B0DEMO0002");
  await press(".wf-collect");
  await waitFor(send, `!!document.querySelector('.wf-result') && ${preview}?.includes('户外壁灯样品')`, "新采集结果");
  await fill(".wf-product", "材料".repeat(10000));
  assert.equal(await read("document.querySelector('.wf-console').disabled"), true, "超出任务台上限时不能截断提交");
  await fill(".wf-competitors", "B0DEMO0002");
  await fill(".wf-product", "本次复核光控条件");
  assert.equal(await read("document.querySelector('.wf-console').disabled"), true, "竞品不得包含本品");
  await press(".wf-profile [role=tab]:nth-of-type(2)");
  await waitFor(send, `${preview}?.includes('LHB')`, "工矿灯模板");
  await press(".wf-profile [role=tab]:nth-of-type(3)");
  await fill(".wf-competitors", "B0COMP0003");
  await waitFor(send, `${preview}?.includes('B0COMP0003')`, "竞品进入预览");
  const prompt = await read(preview);
  for (const part of ["B0DEMO0002", "户外壁灯样品", "哑光外壳", "WP", "本次复核光控条件"]) {
    assert.ok(prompt.includes(part), "任务预览缺少 " + part);
  }
  assert.doesNotMatch(prompt, /便携旅行收纳箱|B0DEMO0001|硬壳防摔|LHB/, "预览混入旧项目或其他产品线");
  await press(".wf-console");
  await waitFor(send, "location.pathname === '/console' && !!document.querySelector('.cc-input')?.value", "预填新任务", 30_000);
  assert.equal(await read("document.querySelector('.cc-input').value"), prompt);
  assert.equal(await read("!!window.__lastChatBody"), false, "应由使用者确认发送");
  assert.ok(consoleUrls.length && consoleUrls.every(url => url === ORIGIN + "/console"), "任务内容不应经过 URL");
  assert.deepEqual(errors, []);
  console.log("工作流卡片、采集与手填、模板切换、权限和任务台预填检查通过");
}

const harness = await startHarness();
const profile = await mkdtemp(path.join(os.tmpdir(), "ivyea-workflows-"));
let browser;
try {
  browser = await WsCDP.launch(chromeArgs(profile));
  await verify(browser.cdp);
} finally {
  browser?.chrome.kill("SIGKILL");
  harness.kill("SIGTERM");
  await rm(profile, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
}

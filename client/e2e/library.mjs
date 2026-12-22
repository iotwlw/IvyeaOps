// 在 client 下运行 node e2e/library.mjs。验证台使用真实路由、菜单和任务台，数据仅存在页面内。
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { WsCDP, chromeArgs, click, delay, evaluate, waitFor } from "./cdp.mjs";
import { ORIGIN, startHarness } from "./harnessServer.mjs";

const server = await startHarness();
const profile = await mkdtemp(path.join(os.tmpdir(), "samz-library-"));
let browser;
try {
  const { chrome, cdp } = await WsCDP.launch(chromeArgs(profile));
  browser = chrome;
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const send = (method, params) => cdp.send(method, params, sessionId);
  const read = expr => evaluate(send, expr);
  const wait = expr => waitFor(send, expr, expr, 30000);
  const ready = selector => wait(`!!document.querySelector("${selector}")`);
  const tap = async selector => { await ready(selector); await click(send, selector); };
  const fill = async (selector, text) => {
    await read(`document.querySelector("${selector}").select()`);
    await send("Input.insertText", { text });
  };
  const open = async (route, selector, extra = "") => {
    await send("Page.navigate", { url: ORIGIN + "/?r=/" + route + extra });
    await ready(selector);
    await delay(350);
  };
  const fit = async selector => {
    for (const part of selector.split(", ")) await ready(part);
    const layout = await read(`Array.from(document.querySelectorAll("${selector}"), el => ({
      display: getComputedStyle(el).display, width: el.clientWidth, overflow: el.scrollWidth - el.clientWidth,
    }))`);
    assert.ok(layout.length && layout.every(l => l.width && l.display !== "none" && l.overflow <= 1),
      JSON.stringify(layout));
  };
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await open("prompts", ".lib-title", "&t=zhumo-light");
  assert.equal(await read('document.documentElement.dataset.theme'), "zhumo-light");
  await fit(".lib-grid, .lib-card, .lib-filters");
  await tap(".lib-page .dsx-head-actions .primary");
  await fill(".lib-name input", "商品资料核对");
  await fill(".lib-field input[name=category]", "测试分类");
  await fill(".lib-field textarea", "保留原样  检查型号。");
  await tap(".lib-form button.primary");
  await wait('document.querySelector(".lib-title")?.textContent === "商品资料核对"');
  await fill(".lib-filters input", "检查型号");
  await wait('document.querySelectorAll(".lib-card").length === 1');
  await tap(".lib-title");
  assert.equal(await read('document.querySelector(".lib-field textarea").value'), "保留原样  检查型号。");
  await fill(".lib-name input", "修改标题");
  await tap(".lib-form button.primary");
  await ready(".lib-title[title='修改标题']");
  await tap(".lib-card .lib-actions button[title='删除']");
  await tap(".confirm-ok-danger");
  await wait('!document.querySelector(".lib-title[title=修改标题]")');
  await tap(".lib-page .dsx-tabs button:last-child");
  await wait('document.querySelector(".lib-image")?.naturalWidth > 0');
  await fit(".lib-grid, .lib-card");
  await tap(".lib-page .dsx-head-actions .primary");
  await ready(".lib-drop input");
  await read(`(() => {
    const input = document.querySelector(".lib-drop input");
    const dt = new DataTransfer();
    dt.items.add(new File(["demo"], "附件.txt", {type: "text/plain"}));
    dt.items.add(new File([], "空白.txt", {type: "text/plain"}));
    input.files = dt.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await tap(".lib-form button.primary");
  await ready(".lib-queue [role=alert]");
  assert.equal(await read('document.querySelectorAll(".lib-queue li").length'), 1);
  await tap(".lib-dialog-head button");
  await tap(".lib-title[title='附件.txt']");
  await fill(".lib-name input", "新名称");
  await tap(".lib-form button.primary");
  await ready(".lib-title[title='新名称.txt']");
  await tap(".lib-card .lib-actions button[title='删除']");
  await tap(".confirm-ok-danger");
  await wait('document.querySelectorAll(".lib-card").length === 2');

  await open("console", ".cc-chip-library");
  await fill(".cc-input", "原有草稿");
  await tap(".cc-chip-library");
  await fit(".lib-dialog, .lib-picker-head");
  await tap(".lib-row button");
  await wait('document.querySelector(".cc-input").value.startsWith("原有草稿\\n按花费")');
  for (const [index, expected] of [[2, ".cc-doc"], [1, ".cc-img img"]]) {
    await tap(".cc-chip-library");
    await tap(".lib-picker-head [role=tab]:last-child");
    await ready(".lib-row .lib-file-icon");
    await tap(`.lib-row:nth-child(${index}) button`);
    await ready(expected);
  }
  assert.match(await read('document.querySelector(".cc-doc").textContent'), /包装说明.txt/);
  assert.equal(await read('document.querySelectorAll(".cc-bubble").length'), 0);
  await open("console", ".cc-input", "&as=user");
  assert.equal(await read('!!document.querySelector(".cc-chip-library")'), false);
  await open("console", ".cc-chip-library", "&as=user&menus=console,materials&t=quiet-dark");
  assert.equal(await read('document.documentElement.dataset.theme'), "quiet-dark");
  await tap(".cc-chip-library");
  await ready(".lib-row .lib-file-icon");
  assert.equal(await read('!!document.querySelector(".lib-picker-head [role=tab]")'), false);
  await fit(".lib-dialog, .lib-row");
  console.log("提示词、素材文件、附件复用和菜单可见性验证通过");
} finally {
  browser?.kill();
  server.kill();
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }).catch(() => {});
}

// 在 client 下运行 node e2e/listing-extension.mjs。需可解析的 playwright-core 和配套 Chromium。
// 真实验证台、插件下载与后台标签页。Amazon 及项目 API 仅使用本地样例，避免写入真实项目。
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import JSZip from "jszip";
import { createServer } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright-core");
const tmp = await mkdtemp(path.join(os.tmpdir(), "samz-extension-"));
const unpacked = path.join(tmp, "extension");
const port = Number(process.env.HARNESS_PORT || 5267);
const origin = "http://127.0.0.1:" + port;
const url = origin + "/?r=/listing";
const vite = await createServer({
  configFile: "vite.harness.config.ts",
  server: { port, strictPort: true, hmr: false },
  plugins: [{
    // 仅本用例将 Listing 请求交给浏览器的本地路由，其余请求继续复用验证台的模拟数据。
    name: "listing-fixture",
    enforce: "pre",
    transform(code, id) {
      if (!id.endsWith("/harness/main.tsx")) return;
      return code.replace("installMockApi();", `
        import axios from "axios";
        installMockApi();
        const mock = axios.defaults.adapter;
        axios.defaults.adapter = config => config.baseURL === "/api/listing"
          ? axios.getAdapter("xhr")(config) : mock(config);
      `);
    },
  }],
});
const launch = (withExtension) => chromium.launchPersistentContext(path.join(tmp, withExtension ? "reader" : "setup"), {
  channel: "chromium", headless: true, viewport: { width: 1440, height: 900 },
  args: [
    "--no-proxy-server", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    ...(withExtension ? ["--disable-extensions-except=" + unpacked, "--load-extension=" + unpacked] : []),
  ],
});
const projects = [{ id: "old", asin: "B0DEMO0001", marketplace: "US", active_jobs: [], status: "created" }];
const saved = [];
const visits = [];
const unexpected = [];
const firstImage = "https://m.media-amazon.com/images/I/61AA.jpg";
let mode = "normal";

async function routeRequest(route) {
  const request = route.request();
  const target = new URL(request.url());
  if (target.origin === origin) {
    if (!target.pathname.startsWith("/api/listing")) return route.continue();
    const [, id, action] = target.pathname.match(/^\/api\/listing\/projects(?:\/([^/]+)(?:\/(.+))?)?$/) || [];
    if (request.method() === "GET") {
      if (!id) return route.fulfill({ json: projects });
      if (action === "jobs") return route.fulfill({ json: { jobs: [], active: [] } });
      if (action === "reference-images") return route.fulfill({ json: { scraped: [], uploaded: [] } });
      return route.fulfill({ json: projects.find((p) => p.id === id) });
    }
    if (request.method() === "POST" && !id && target.pathname === "/api/listing/projects") {
      const created = { ...request.postDataJSON(), id: "new" + projects.length, status: "created", active_jobs: [] };
      projects.unshift(created);
      return route.fulfill({ json: created });
    }
    if (request.method() === "POST" && action === "extension-scrape") {
      const detail = request.postDataJSON();
      saved.push({ id, detail });
      const project = projects.find((p) => p.id === id);
      project.status = "scraped";
      project.scrape_data = JSON.stringify({ ...detail, reference_images: detail.images, scrape_source: "extension" });
      return route.fulfill({ json: { ok: true } });
    }
    unexpected.push(target.pathname);
    return route.abort();
  }
  if (target.hostname.startsWith("www.amazon.") && request.isNavigationRequest()) {
    visits.push(target.href);
    if (mode === "captcha") return route.fulfill({ contentType: "text/html", body: '<input id="captchacharacters">' });
    const asin = mode === "variant" ? "B0OTHER000" : "B0DEMO0002";
    return route.fulfill({ contentType: "text/html; charset=utf-8", body:
      '<h1 id="productTitle">Desk Lamp</h1><input id="ASIN" value="' + asin + '">' +
      '<a id="bylineInfo">Visit the Sample Store</a><div id="priceblock_ourprice">$19.99</div>' +
      '<span id="acrPopover" title="4.5 out of 5"></span><span id="acrCustomerReviewText">100 ratings</span>' +
      '<div id="feature-bullets"><ul><li>Metal</li><li>USB</li><li>USB</li></ul></div>' +
      '<div id="productDescription">Adjustable</div><img id="landingImage" src="' + firstImage + '">' +
      '<div id="altImages"><img src="https://m.media-amazon.com/images/I/61AA._AC_SL50_.jpg">' +
      '<img src="https://m.media-amazon.com/images/I/72BB._SL30_.jpg"><img src="https://example.org/invalid.jpg"></div>',
    });
  }
  return route.abort();
}

let ctx;
try {
  await vite.listen();
  ctx = await launch(false);
  await ctx.route("**/*", routeRequest);
  const setup = ctx.pages()[0];
  await setup.goto(url);
  await setup.getByText("未连接插件", { exact: false }).first().waitFor();
  await setup.locator(".lst-extension summary").click();
  const downloading = setup.waitForEvent("download");
  await setup.getByRole("button", { name: "下载插件" }).click();
  const file = await downloading;
  assert.equal(file.suggestedFilename(), "Samz-Listing.zip");
  const archive = await JSZip.loadAsync(await readFile(await file.path()));
  await mkdir(unpacked);
  for (const name of ["manifest.json", "config.js", "bridge.js", "worker.js", "extract.js"]) {
    await writeFile(path.join(unpacked, name), await archive.file(name).async("nodebuffer"));
  }
  const manifest = JSON.parse(await readFile(path.join(unpacked, "manifest.json"), "utf8"));
  assert.deepEqual(manifest.permissions, ["scripting"]);
  assert.deepEqual(manifest.content_scripts[0].matches, ["http://127.0.0.1/*"]);
  await ctx.close();
  ctx = await launch(true);
  await ctx.route("**/*", routeRequest);
  const page = ctx.pages()[0];
  await page.goto(url);
  await page.getByText("新建时用插件读取 Amazon 详情").waitFor();
  // 扩展创建标签时首个请求可能早于 Playwright 接管。仅在本地测试中先建空白页，
  // 等测试路由接管再访问原始 URL。浏览器禁止外部域名解析，避免样例 ASIN 外发。
  await ctx.serviceWorkers()[0].evaluate(() => {
    const create = chrome.tabs.create.bind(chrome.tabs);
    chrome.tabs.create = async ({ url, ...options }) => {
      const tab = await create({ ...options, url: "about:blank" });
      await new Promise((resolve) => setTimeout(resolve, 300));
      return chrome.tabs.update(tab.id, { url });
    };
  });
  await page.locator(".lst-rail-create .xsel-wrap").click();
  await page.getByRole("option", { name: /CA.*加拿大/ }).click();
  const input = page.getByLabel("商品 ASIN");
  await input.fill("bad");
  await input.press("Enter");
  await page.getByText(/请填写 10 位 ASIN/).waitFor();
  assert.equal(projects.length, 1);
  await input.fill(" b0demo0002 ");
  await input.press("Enter");
  await page.locator(".lst-scrape-result").getByText("来源 Chrome 插件").waitFor();
  assert.deepEqual(visits, ["https://www.amazon.ca/dp/B0DEMO0002"]);
  assert.deepEqual(saved, [{ id: "new1", detail: {
    asin: "B0DEMO0002", marketplace: "CA", title: "Desk Lamp", description: "Adjustable",
    price: "$19.99", brand: "Sample", rating: "4.5 out of 5", review_count: "100 ratings",
    bullets: ["Metal", "USB"], images: [firstImage, "https://m.media-amazon.com/images/I/72BB.jpg"],
  } }]);
  assert.equal(await page.locator(".lst-form-grid textarea").first().inputValue(), "Desk Lamp");
  assert.equal(await page.locator(".lst-thumb-grid img").count(), 2);
  const layout = await page.locator(".lst-rail").evaluate((el) => ({
    display: getComputedStyle(el).display, overflow: el.scrollWidth - el.clientWidth,
    buttonHeight: parseFloat(getComputedStyle(el.querySelector(".lst-rail-create button")).height),
  }));
  assert.notEqual(layout.display, "none");
  assert.ok(layout.overflow <= 1 && layout.buttonHeight > 0, JSON.stringify(layout));
  const retry = page.getByRole("button", { name: "插件读取详情" });
  mode = "variant";
  await retry.click();
  await page.locator(".lst-callout[role=alert]").filter({ hasText: "变体" }).waitFor();
  mode = "captcha";
  await retry.click();
  await page.locator(".lst-callout[role=alert]").filter({ hasText: "验证" }).waitFor();
  assert.equal(saved.length, 1);
  assert.equal(await page.locator(".lst-form-grid textarea").first().inputValue(), "Desk Lamp");
  assert.ok(ctx.pages().some((tab) => tab.url() === visits[0]));
  mode = "normal";
  await retry.click();
  await page.locator(".lst-project-card").filter({ hasText: "B0DEMO0001" }).click();
  await page.locator(".lst-project-running").waitFor({ state: "hidden" });
  assert.equal(saved.length, 2);
  assert.equal(saved[1].id, "new1");
  assert.equal(await page.locator(".lst-form-grid textarea").first().inputValue(), "");
  await page.locator(".lst-extension input").uncheck();
  await input.fill("B0DEMO0003");
  await input.press("Enter");
  await page.locator(".lst-project-card.active").filter({ hasText: "B0DEMO0003" }).waitFor();
  assert.equal(visits.length, 4);
  assert.deepEqual(unexpected, []);
  console.log("Samz 插件验证通过", { layout, visits: visits.length, saved: saved.length });
} finally {
  await ctx?.close();
  await vite.close();
  await rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}

/// <reference types="vite/client" />
import JSZip from "jszip";
import { amazonDp, MARKETPLACES } from "../../../../lib/marketplaces";
import bridge from "./bridge.js?raw";
import worker from "./worker.js?raw";
import extract from "./extract.js?raw";

/** 安装包绑定下载时的工作台来源，支持内网部署，避免对任意网页开放插件。 */
export async function downloadExtension() {
  const stores = Object.fromEntries(MARKETPLACES.map(({ code }) => [code, new URL(amazonDp("", code)).origin]));
  const manifest = {
    manifest_version: 3,
    name: "Samz 商品详情助手",
    description: "从 Amazon 商品详情页读取公开商品资料，回填到 " + location.origin + " 的 Listing 工作台。",
    version: "1.0.0",
    permissions: ["scripting"],
    host_permissions: Object.values(stores).map((origin) => origin + "/*"),
    background: { service_worker: "worker.js" },
    content_scripts: [{
      matches: [location.protocol + "//" + location.hostname + "/*"],
      js: ["config.js", "bridge.js"],
      run_at: "document_start",
    }],
  };
  const zip = new JSZip();
  zip.file("manifest.json", JSON.stringify(manifest, null, 2));
  zip.file("config.js", "const WORKBENCH = " + JSON.stringify(location.origin)
    + ";\nconst STORES = " + JSON.stringify(stores) + ";\n");
  zip.file("bridge.js", bridge);
  zip.file("worker.js", worker);
  zip.file("extract.js", extract);
  const link = document.createElement("a");
  link.href = URL.createObjectURL(await zip.generateAsync({ type: "blob" }));
  link.download = "Samz-Listing.zip";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

import type { ExtensionDetail } from "../../../../types/listing";
import { MARKETPLACES } from "../../../../lib/marketplaces";

interface Reply {
  ok: boolean;
  error?: string;
  detail?: Omit<ExtensionDetail, "marketplace">;
}

function request(action: "ping" | "read", asin?: string, marketplace?: string): Promise<Reply> {
  // 局域网 HTTP 页面没有 randomUUID，仍可使用 getRandomValues。
  const id = crypto.getRandomValues(new Uint32Array(4)).join("-");
  return new Promise((resolve, reject) => {
    const finish = (response?: Reply) => {
      window.removeEventListener("message", receive);
      clearTimeout(timer);
      if (response?.ok) resolve(response);
      else reject(new Error(response?.error || "插件未响应，请检查扩展是否启用，刷新工作台后重试。"));
    };
    const receive = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== location.origin
          || event.data?.channel !== "samz.listing.reply" || event.data.id !== id) return;
      finish(event.data.response);
    };
    const timer = setTimeout(finish, action === "ping" ? 1800 : 28000);
    window.addEventListener("message", receive);
    window.postMessage({ channel: "samz.listing.request", id, action, asin, marketplace }, location.origin);
  });
}

export const detectExtension = () => request("ping").then(() => true, () => false);

export async function readExtensionDetail(asin: string, marketplace: string): Promise<ExtensionDetail> {
  if (!/^[A-Z0-9]{10}$/.test(asin)) throw new Error("ASIN 应为 10 位英文字母或数字。");
  if (!MARKETPLACES.some(({ code }) => code === marketplace)) throw new Error("插件暂不支持这个站点。");
  const { detail } = await request("read", asin, marketplace);
  if (!detail?.title?.trim() || detail.asin !== asin) throw new Error("商品标题缺失或 ASIN 不符，本次未保存。");
  return { ...detail, marketplace };
}

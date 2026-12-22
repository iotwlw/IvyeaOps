import type { AxiosRequestConfig } from "axios";

const limits = {
  max_bytes: 50 * 1024 * 1024, quota_bytes: 1024 ** 3, max_items: 1000,
  extensions: [".jpg", ".jpeg", ".png", ".gif", ".webp", ".txt", ".md", ".csv", ".xlsx",
               ".docx", ".pdf", ".pptx", ".mp4", ".mov", ".zip"],
};

function fail(status: number, detail: string): never {
  throw Object.assign(new Error(detail), { isAxiosError: true, response: { status, data: { detail } } });
}

/** 同次打开验证台时，管理页和任务台共用数据。?library=empty 从空库开始。 */
export function createLibraryMock(empty: boolean) {
  const now = () => Math.floor(Date.now() / 1000);
  const prompts = empty ? [] : [
    { id: "p1", title: "搜索词复盘", category: "广告", updated_at: now() - 3600,
      content: "按花费从高到低列出没有转化的搜索词，标注点击次数和建议处理方式。" },
    { id: "p2", title: "商品五点改写", category: "文案", updated_at: now() - 7200,
      content: "从买家的使用场景出发，改写商品五点描述。保留原始尺寸和材质，缺少的信息请单独列出。" },
    { id: "p3", title: "主图检查", category: "图片", updated_at: now() - 86400,
      content: "核对主图中的商品数量、颜色和配件，逐项列出与包装说明不一致的地方。" },
  ];
  const note = new Blob(["包装内含折叠椅一把、收纳袋一个。"], { type: "text/plain" });
  const assets = empty ? [] : [
    { id: "a1", name: "场景参考.png", category: "图片", size: 2283021, mime: "image/png", updated_at: now() - 1800 },
    { id: "a2", name: "包装说明.txt", category: "产品资料", size: note.size, mime: note.type, updated_at: now() - 3600 },
  ];
  const files = new Map<string, Blob>(empty ? [] : [["a2", note]]);
  let seq = 0;

  return async (path: string, { method, data }: AxiosRequestConfig) => {
    const [, , kind, id, action] = path.split("?", 1)[0].split("/");
    const body = typeof data === "string" ? JSON.parse(data) : data;
    const isPrompt = kind === "prompts";
    const rows = isPrompt ? prompts : assets;
    if (!id && method === "get") return isPrompt ? { items: [...prompts] } : { items: [...assets], ...limits };
    const index = rows.findIndex((item) => item.id === id);
    if (id && index < 0) fail(404, "该条目已删除");
    if (id && method === "delete") {
      rows.splice(index, 1);
      files.delete(id);
      return { ok: true };
    }
    if (!isPrompt && method === "get" && action === "download") {
      // 仅在下载时才读取示例图。用户上传的原件始终以 Blob 保留。
      if (id === "a1") return (await fetch("/art/bg.png")).blob();
      return files.get(id) ?? fail(404, "找不到素材文件");
    }
    if (method === "post" || (method === "put" && id)) {
      const meta = { id: id || "demo-" + ++seq, updated_at: now() };
      if (isPrompt) {
        const item = { ...body, ...meta };
        if (id) prompts.splice(index, 1);
        prompts.unshift(item);
        return item;
      }
      if (id) {
        const item = { ...assets[index], ...body, ...meta };
        assets.splice(index, 1);
        assets.unshift(item);
        return item;
      }
      const file = body.get("file");
      if (!(file instanceof File) || !file.size) fail(400, "请选择非空文件");
      if (file.size > limits.max_bytes) fail(413, "单个文件最大 50 MB");
      if (!limits.extensions.some((ext) => file.name.toLowerCase().endsWith(ext))) fail(400, "不支持该文件格式");
      const item = { ...meta, name: file.name, size: file.size, mime: file.type, category: String(body.get("category") || "") };
      files.set(item.id, file);
      assets.unshift(item);
      return item;
    }
    fail(404, "没有对应的模拟接口");
  };
}

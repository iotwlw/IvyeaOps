import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../../App";
import { deleteItem, materialFile, previewUrl, type LibraryItem, type LibraryKind } from "../../api/library";
import { useConfirm } from "../../components/ConfirmDialog";
import { Button, Card, EmptyState, MetaItem, PageHeader, Pill } from "../../components/ds";
import { ToastProvider, useToast } from "../../components/toast";
import {
  isImage, itemName, LibraryBrowser, MaterialThumb, sizeText, useLibrary,
} from "../../components/library/LibraryBrowser";
import { LibraryEditor, UploadDialog } from "../../components/library/LibraryEditor";
import { menuVisible } from "../../lib/navRegistry";
import { errText } from "../../lib/errText";
import { openLightbox } from "../../lib/lightbox";
import { saveBlob } from "../../lib/saveBlob";

const tabs = [{ key: "prompts", label: "提示词" }, { key: "materials", label: "素材文件" }] as const;
const date = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });

// 部分局域网 HTTP 入口没有 Clipboard API。
async function copyPrompt(content: string) {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(content);
  const field = document.createElement("textarea");
  field.value = content;
  field.style.position = "fixed";
  field.style.opacity = "0";
  document.body.appendChild(field);
  try {
    field.select();
    if (!document.execCommand("copy")) throw new Error("请手动复制");
  } finally {
    field.remove();
  }
}

function LibraryPage({ kind }: { kind: LibraryKind }) {
  const prompts = kind === "prompts";
  const { role, menuKeys } = useAuth();
  const nav = useNavigate();
  const notify = useToast();
  const confirm = useConfirm();
  const library = useLibrary(kind);
  const { items, rules } = library;
  const [editing, setEditing] = useState<LibraryItem | "new" | null>(null);
  const [pending, setPending] = useState("");
  const both = tabs.every(t => menuVisible({ isAdmin: role === "admin", menuKeys }, t.key));
  const used = items.reduce((n, i) => n + ("size" in i ? i.size : 0), 0);

  async function remove(item: LibraryItem) {
    if (!await confirm({ title: prompts ? "删除提示词" : "删除素材", danger: true, confirmText: "删除",
      message: `确定删除「${itemName(item)}」？删除后无法恢复。` })) return;
    try {
      await deleteItem(item);
      library.remove(item.id);
      notify("success", "已删除");
    } catch (e) {
      notify("error", errText(e, "删除失败，请重试"));
    }
  }

  async function useItem(item: LibraryItem) {
    setPending(item.id);
    try {
      if ("content" in item) {
        await copyPrompt(item.content);
        notify("success", "已复制提示词");
      } else {
        saveBlob(await materialFile(item), item.name);
      }
    } catch (e) {
      notify("error", "content" in item ? "无法访问剪贴板，请在编辑窗口手动复制。" : errText(e, "下载失败"));
    } finally {
      setPending("");
    }
  }

  function render(item: LibraryItem) {
    const title = itemName(item);
    const prompt = "content" in item;
    return <Card key={item.id} className="lib-card">
      {!prompt && (isImage(item)
        ? <button className="lib-thumb" aria-label={"预览 " + title}
            onClick={() => openLightbox({ src: previewUrl(item), alt: title })}>
            <MaterialThumb item={item} />
          </button>
        : <div className="lib-thumb"><MaterialThumb item={item} /></div>)}
      <div className="lib-card-head">
        <button type="button" className="lib-title" title={title} onClick={() => setEditing(item)}>{title}</button>
        <Pill title={item.category || "未分类"}>{item.category || "未分类"}</Pill>
      </div>
      {prompt && <p className="lib-excerpt">{item.content}</p>}
      <small>{prompt ? item.content.length + " 字" : sizeText(item.size)} · {date.format(item.updated_at * 1000)}</small>
      <div className="lib-actions">
        <Button size="sm" kind="ghost" icon="edit" onClick={() => setEditing(item)}>编辑</Button>
        <Button size="sm" kind="ghost" icon="trash" aria-label={"删除 " + title} title="删除" onClick={() => void remove(item)} />
        <Button size="sm" icon={prompt ? "copy" : "download"} disabled={!!pending} onClick={() => void useItem(item)}>
          {pending === item.id ? "处理中…" : prompt ? "复制" : "下载"}
        </Button>
      </div>
    </Card>;
  }
  const editorProps = {
    categories: library.categories,
    initialCategory: library.category.slice(1),
    onSave: library.save,
    onClose: () => setEditing(null),
  };
  const createButton = <Button kind="primary" icon="plus" disabled={library.loading || !!library.error}
    onClick={() => setEditing("new")}>{prompts ? "新建提示词" : "上传素材"}</Button>;
  return <div className="lib-page dsx-enter">
    <PageHeader<LibraryKind> title={prompts ? "提示词管理" : "素材文件"}
      meta={<MetaItem>仅自己可见{rules && ` · 已用 ${sizeText(used)} / ${sizeText(rules.quota_bytes)}`}</MetaItem>}
      tabs={both ? [...tabs] : undefined} tab={kind} onTab={key => nav("/" + key)}
      actions={createButton} />
    <LibraryBrowser library={library} render={render} grid empty={
      <Card><EmptyState icon={prompts ? "tool-write" : "tool-files"}
        title={prompts ? "还没有提示词" : "还没有素材文件"}
        desc={prompts ? "保存常用指令后，点任务台输入框旁的书本图标即可插入。"
          : "上传图片、文档、视频或压缩包。可在任务台选用图片和支持的文档。"}
        action={createButton} /></Card>} />
    {editing && (editing === "new" && rules
      ? <UploadDialog rules={rules} {...editorProps} />
      : <LibraryEditor item={editing === "new" ? undefined : editing} {...editorProps} />)}
  </div>;
}

export default function Library({ kind }: { kind: LibraryKind }) {
  return <ToastProvider><LibraryPage kind={kind} /></ToastProvider>;
}

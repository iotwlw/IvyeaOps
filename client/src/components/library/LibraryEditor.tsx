import { useId, useState, type FormEvent } from "react";
import { renameMaterial, savePrompt, uploadMaterial, type AssetRules, type LibraryItem } from "../../api/library";
import { errText } from "../../lib/errText";
import Icon from "../Icon";
import { Button, Notice } from "../ds";
import { LibraryDialog, sizeText } from "./LibraryBrowser";

type EditorProps = {
  categories: string[];
  initialCategory: string;
  onClose: () => void;
  onSave: (item: LibraryItem) => void;
};

function CategoryInput({ categories, initialCategory }: Pick<EditorProps, "categories" | "initialCategory">) {
  const id = useId();
  return <label className="lib-field">分类
    <input className="dsx-input" name="category" maxLength={40} list={id} defaultValue={initialCategory}
      placeholder="输入新分类或选择已有分类（可选）" />
    <datalist id={id}>{categories.filter(Boolean).map(c => <option key={c} value={c} />)}</datalist>
  </label>;
}

export function LibraryEditor({ item, onClose, onSave, categories, initialCategory }: EditorProps & { item?: LibraryItem }) {
  const asset = item && "name" in item ? item : undefined;
  const prompt = item && "title" in item ? item : undefined;
  const suffix = asset ? asset.name.slice(asset.name.lastIndexOf(".")) : "";
  const [name, setName] = useState(asset ? asset.name.slice(0, -suffix.length) : prompt?.title ?? "");
  const [content, setContent] = useState(prompt?.content ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const category = String(new FormData(e.currentTarget).get("category") || "").trim();
    setSaving(true);
    try {
      const saved = asset
        ? await renameMaterial(asset.id, name.trim() + suffix, category)
        : await savePrompt({ title: name.trim(), content, category }, prompt?.id);
      onSave(saved);
      onClose();
    } catch (e) {
      setError(errText(e, "保存失败，请重试"));
      setSaving(false);
    }
  }
  return <LibraryDialog title={asset ? "编辑素材" : prompt ? "编辑提示词" : "新建提示词"} onClose={onClose} locked={saving}>
    <form onSubmit={save} className="lib-form">
      <fieldset disabled={saving}>
        <label className="lib-field">{asset ? "文件名" : "标题"}
          <span className="lib-name">
            <input className="dsx-input" value={name} required maxLength={asset ? 180 - suffix.length : 120}
              placeholder={asset ? "文件名" : "给提示词起一个便于查找的标题"}
              onChange={e => setName(e.target.value)} />
            {suffix && <span>{suffix}</span>}
          </span>
        </label>
        <CategoryInput categories={categories} initialCategory={item?.category ?? initialCategory} />
        {!asset && <label className="lib-field">
          <span>提示词正文 <small>{content.length} / 20000</small></span>
          <textarea className="dsx-input" required value={content} maxLength={20000}
            placeholder="输入要在任务台复用的指令…" onChange={e => setContent(e.target.value)} />
        </label>}
      </fieldset>
      {error && <Notice tone="bad">{error}</Notice>}
      <div className="lib-actions">
        <Button disabled={saving} onClick={onClose}>取消</Button>
        <Button type="submit" kind="primary" disabled={saving || !name.trim() || (!asset && !content.trim())}>
          {saving ? "保存中…" : "保存"}
        </Button>
      </div>
    </form>
  </LibraryDialog>;
}

type Upload = { file: File; error?: string };

export function UploadDialog({ rules, onClose, onSave, categories, initialCategory }: EditorProps & { rules: AssetRules }) {
  const [queue, setQueue] = useState<Upload[]>([]);
  const [progress, setProgress] = useState("");
  const [done, setDone] = useState(0);

  function add(files: FileList | null) {
    if (!files) return;
    setQueue(prev => [...prev, ...Array.from(files, file => ({ file }))]);
  }
  async function upload(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const category = String(new FormData(e.currentTarget).get("category") || "").trim();
    const failed: Upload[] = [];
    for (const [i, { file }] of queue.entries()) {
      setProgress(`正在上传 ${i + 1} / ${queue.length}`);
      try {
        if (!file.size) throw new Error("文件为空");
        if (file.size > rules.max_bytes) throw new Error("超过单文件大小上限");
        if (!rules.extensions.some(ext => file.name.toLowerCase().endsWith(ext))) throw new Error("不支持该格式");
        onSave(await uploadMaterial(file, category));
        setDone(n => n + 1);
      } catch (e) {
        failed.push({ file, error: errText(e, "上传失败") });
      }
    }
    if (!failed.length) return onClose();
    // 成功的已写入库，重试时只提交还留在队列里的文件。
    setQueue(failed);
    setProgress("");
  }
  return <LibraryDialog title="上传素材" onClose={onClose} locked={!!progress}>
    <form className="lib-form" onSubmit={upload}>
      <fieldset disabled={!!progress}>
        <label className="lib-drop" onDragOver={e => e.preventDefault()}
          onDrop={e => { e.preventDefault(); if (!progress) add(e.dataTransfer.files); }}>
          <Icon name="tool-files" size={25} />
          选择文件或拖放到这里，可多选
          <small>每份最多 {sizeText(rules.max_bytes)} · {rules.extensions.map(ext => ext.slice(1)).join("、")}</small>
          <input type="file" aria-label="选择素材文件" multiple accept={rules.extensions.join(",")}
            onChange={e => { add(e.target.files); e.target.value = ""; }} />
        </label>
        {!!queue.length && <ul className="lib-queue">{queue.map(({ file, error }, i) => (
          <li key={i}>
            <span>{file.name} <small>{sizeText(file.size)}</small>
              {error && <span role="alert">{error}</span>}
            </span>
            <Button size="sm" kind="ghost" icon="x" aria-label={"移除 " + file.name}
              onClick={() => setQueue(prev => prev.filter((_, j) => j !== i))} />
          </li>
        ))}</ul>}
        <CategoryInput categories={categories} initialCategory={initialCategory} />
      </fieldset>
      <div className="lib-actions">
        <small aria-live="polite">{progress || (done > 0 && `已成功上传 ${done} 份`)}</small>
        <Button disabled={!!progress} onClick={onClose}>{done ? "关闭" : "取消"}</Button>
        <Button type="submit" kind="primary" disabled={!!progress || !queue.length}>
          {progress ? "上传中…" : queue.length ? `上传 ${queue.length} 份` : "上传"}
        </Button>
      </div>
    </form>
  </LibraryDialog>;
}

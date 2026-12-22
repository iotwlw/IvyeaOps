import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { previewUrl, readLibrary, type AssetRules, type LibraryItem, type LibraryKind, type Material } from "../../api/library";
import { errText } from "../../lib/errText";
import Icon from "../Icon";
import { Button, EmptyState, Notice, Skeleton } from "../ds";
import "./library.css";

export const itemName = (item: LibraryItem) => "title" in item ? item.title : item.name;
export const isImage = (item: Material) => item.mime.startsWith("image/");
export function sizeText(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${Math.ceil(bytes / 1024)} KB`;
  return `${Number((bytes / 1024 ** 2).toFixed(1))} MB`;
}

// 页面和任务台选择器都在切换类型时重新挂载，账号内容只存于当前组件。
export function useLibrary(kind: LibraryKind) {
  const [items, setItems] = useState<LibraryItem[]>([]);
  const [rules, setRules] = useState<AssetRules>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("*");
  const [limit, setLimit] = useState(24);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setError("");
    readLibrary(kind, signal).then(({ items, rules }) => {
      if (!signal.aborted) {
        setItems(items);
        setRules(rules);
      }
    }).catch(e => {
      if (!signal.aborted) setError(errText(e, "读取失败，请重试"));
    }).finally(() => { if (!signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [kind, revision]);

  const categories = useMemo(() => [...new Set(items.map(i => i.category))].sort((a, b) =>
    a.localeCompare(b, "zh-CN")), [items]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter(i => {
      if (category !== "*" && category !== "=" + i.category) return false;
      return !q || [itemName(i), i.category, "content" in i ? i.content : ""]
        .some(s => s.toLowerCase().includes(q));
    });
  }, [items, category, query]);

  function reset() {
    setQuery("");
    setCategory("*");
    setLimit(24);
  }
  function save(item: LibraryItem) {
    setItems(prev => [item, ...prev.filter(i => i.id !== item.id)]);
    reset();
  }
  function remove(id: string) {
    setItems(prev => prev.filter(i => i.id !== id));
    if (category !== "*" && !items.some(i => i.id !== id && "=" + i.category === category)) reset();
  }

  return {
    kind, items, rules, categories, filtered, loading, error, reset, save, remove,
    reload: () => setRevision(v => v + 1), query, setQuery, category, setCategory, limit, setLimit,
  };
}

export function LibraryBrowser({ library, render, empty, grid = false }: {
  library: ReturnType<typeof useLibrary>;
  render: (item: LibraryItem) => ReactNode;
  empty: ReactNode;
  grid?: boolean;
}) {
  const { kind, items, filtered, query, category, categories, error, loading, limit, setLimit } = library;
  if (loading) return <Skeleton rows={4} />;
  if (error) return <Notice tone="bad" action={<Button onClick={library.reload}>重试</Button>}>{error}</Notice>;
  if (!items.length) return <>{empty}</>;
  const placeholder = kind === "prompts" ? "搜索标题、正文或分类" : "搜索文件名或分类";
  return <>
    <div className="lib-filters">
      <label className="dsx-search">
        <Icon name="search" size={15} />
        <input type="search" className="dsx-input" value={query} placeholder={placeholder} aria-label={placeholder}
          onChange={e => { library.setQuery(e.target.value); setLimit(24); }} />
      </label>
      <select className="dsx-input" value={category} aria-label="筛选分类"
        onChange={e => { library.setCategory(e.target.value); setLimit(24); }}>
        <option value="*">全部分类</option>
        {categories.map(c => <option key={c} value={"=" + c}>{c || "未分类"}</option>)}
      </select>
      <span className="lib-count" aria-live="polite">{filtered.length} / {items.length} {kind === "prompts" ? "条" : "份"}</span>
    </div>
    {!filtered.length
      ? <EmptyState compact title="没有匹配的结果" action={<Button onClick={library.reset}>清空筛选</Button>} />
      : <div className={grid ? "lib-grid" : "lib-rows"}>{filtered.slice(0, limit).map(render)}</div>}
    {filtered.length > limit && <div className="lib-more">
      <Button onClick={() => setLimit(limit + 24)}>加载更多（还剩 {filtered.length - limit}）</Button>
    </div>}
  </>;
}

export function MaterialThumb({ item }: { item: Material }) {
  const [failed, setFailed] = useState(false);
  if (isImage(item) && !failed) {
    return <img className="lib-image" loading="lazy" alt={item.name}
      src={previewUrl(item)} onError={() => setFailed(true)} />;
  }
  return <span className="lib-file-icon">
    <Icon name={isImage(item) ? "imagegen" : "report"} size={24} />
    {item.name.split(".").pop()?.toUpperCase()}
  </span>;
}

export function LibraryDialog({ title, onClose, locked, children }: {
  title: string; onClose: () => void; locked?: boolean; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return createPortal(
    <dialog className="lib-dialog" ref={ref} aria-labelledby={id}
      onCancel={e => { e.preventDefault(); if (!locked) onClose(); }}>
      <div className="lib-dialog-head">
        <h2 id={id}>{title}</h2>
        <Button size="sm" icon="x" kind="ghost" aria-label="关闭" disabled={locked} onClick={onClose} />
      </div>
      <div className="lib-dialog-body">{children}</div>
    </dialog>, document.body,
  );
}

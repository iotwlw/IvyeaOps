import { useLayoutEffect, useRef, useState } from "react";
import { adminSetUserMenus, type ManagedUser } from "../../api/client";
import { Button, Notice } from "../../components/ds";
import { errText } from "../../lib/errText";
import { MENU_GROUPS } from "../../lib/navRegistry";
import "./UserMenuDialog.css";

const ALL_KEYS = MENU_GROUPS.flatMap((g) => g.items.map((m) => m.key));

export default function UserMenuDialog({ user, defaultKeys, onClose, onSaved }: {
  user: ManagedUser;
  defaultKeys?: string[];
  onClose: () => void;
  onSaved: (keys: string[]) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [selected, setSelected] = useState(() => new Set(user.menu_keys ?? []));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useLayoutEffect(() => {
    const node = dialog.current!;
    // 系统配置的 AppDialog 在 document 捕获 Esc。先截住冒泡路径，保留浏览器
    // 的原生 cancel 行为，防止关闭本层时连同外层一起关掉。
    const capture = (event: KeyboardEvent) => {
      if (event.key === "Escape") event.stopPropagation();
    };
    node.showModal();
    window.addEventListener("keydown", capture, true);
    return () => {
      window.removeEventListener("keydown", capture, true);
      node.close();
    };
  }, []);

  function toggle(keys: string[], checked: boolean) {
    setSelected((current) => {
      const next = new Set(current);
      for (const key of keys) {
        if (checked) next.add(key);
        else next.delete(key);
      }
      return next;
    });
  }

  async function save() {
    setError("");
    setSaving(true);
    try {
      const keys = await adminSetUserMenus(user.id, ALL_KEYS.filter((key) => selected.has(key)));
      onSaved(keys);
    } catch (e) {
      setError(errText(e, "保存菜单失败，请重试。"));
      setSaving(false);
    }
  }

  return (
    <dialog
      ref={dialog} className="usx-menus" aria-label="菜单配置"
      onCancel={(e) => { e.preventDefault(); if (!saving) onClose(); }}
      onMouseDown={(e) => { if (!saving && e.target === e.currentTarget) onClose(); }}
    >
      <div className="usx-menus-head">
        <div className="usx-menus-row">
          <h2>菜单配置</h2>
          <span className="usx-menus-email" title={user.email}>{user.email}</span>
          <Button kind="ghost" size="sm" icon="x" disabled={saving} aria-label="关闭菜单配置" onClick={onClose} />
        </div>
        <p>只调整菜单显示，不改变接口权限。隐藏菜单后仍可通过原链接打开页面。</p>
        <div className="usx-menus-row">
          <span className="dsx-num" aria-live="polite">已选 {selected.size} / {ALL_KEYS.length} 项</span>
          <Button size="sm" disabled={saving} onClick={() => setSelected(new Set(ALL_KEYS))}>全选</Button>
          <Button size="sm" disabled={saving} onClick={() => setSelected(new Set())}>清空</Button>
          <Button size="sm" disabled={saving || !defaultKeys} onClick={() => setSelected(new Set(defaultKeys))}>恢复默认</Button>
        </div>
      </div>

      <div className="usx-menus-scroll scroll-thin">
        {MENU_GROUPS.map(({ title, items }) => {
          const count = items.filter(({ key }) => selected.has(key)).length;
          return (
            <fieldset key={title} disabled={saving}>
              <legend>
                <label>
                  <input
                    type="checkbox" aria-label={`全选${title}`}
                    ref={(el) => { if (el) el.indeterminate = count > 0 && count < items.length; }}
                    checked={count === items.length}
                    onChange={(e) => toggle(items.map((m) => m.key), e.target.checked)}
                  />
                  {title}
                  <span className="dsx-num">{count} / {items.length}</span>
                </label>
              </legend>
              <div className="usx-menus-grid">
                {items.map(({ key, label }) => (
                  <label key={key}>
                    <input type="checkbox" checked={selected.has(key)} onChange={(e) => toggle([key], e.target.checked)} />
                    {label}
                  </label>
                ))}
              </div>
            </fieldset>
          );
        })}
      </div>

      <div className="usx-menus-foot">
        {error && <Notice tone="bad">{error}</Notice>}
        <div className="usx-menus-row">
          <span>{selected.size === 0 ? "当前未选中任何菜单，仍可退出登录。" : "用户刷新页面后生效。"}</span>
          <Button disabled={saving} onClick={onClose}>取消</Button>
          <Button kind="primary" disabled={saving} onClick={save}>{saving ? "保存中…" : "保存菜单"}</Button>
        </div>
      </div>
    </dialog>
  );
}

import { useState } from "react";
import { materialFile, type LibraryItem, type LibraryKind, type Material } from "../../api/library";
import { errText } from "../../lib/errText";
import { Button, EmptyState, Notice, Segmented } from "../ds";
import Icon from "../Icon";
import { isImage, itemName, LibraryBrowser, LibraryDialog, MaterialThumb, sizeText, useLibrary } from "./LibraryBrowser";

type PickerProps = {
  allowPrompts: boolean;
  allowAssets: boolean;
  imagesFull: boolean;
  docsFull: boolean;
  busy: boolean;
  onInsert: (content: string) => void;
  onAttach: (file: File) => void;
  onClose: () => void;
};

// 素材库可以保留视频、压缩包等原件。会话只接收图片和能抽取正文的文档。
function unavailable(item: Material, props: PickerProps) {
  if (props.busy) return "当前任务或附件处理完成后可用";
  if (isImage(item)) return props.imagesFull ? "图片已满" : "";
  if (!/\.(txt|md|csv|pdf|docx|xlsx)$/i.test(item.name)) return "仅可在素材页下载";
  if (item.size > 10 * 1024 ** 2) return "超过会话文档上限 10 MB";
  return props.docsFull ? "文档已满" : "";
}

export default function LibraryPicker(props: PickerProps) {
  const [kind, setKind] = useState<LibraryKind>(props.allowPrompts ? "prompts" : "materials");
  const [pending, setPending] = useState("");
  return <LibraryDialog title="从个人库选用" onClose={props.onClose} locked={!!pending}>
    <div className="lib-picker-head">
      {props.allowPrompts && props.allowAssets && !pending &&
        <Segmented<LibraryKind> value={kind} onChange={setKind}
          options={[{ value: "prompts", label: "提示词" }, { value: "materials", label: "素材文件" }]} />}
      <a href={"/" + kind} target="_blank" rel="noopener noreferrer">
        {kind === "prompts" ? "管理提示词" : "管理素材"} <Icon name="external" size={14} />
      </a>
    </div>
    <PickerList key={kind} kind={kind} props={props} pending={pending} setPending={setPending} />
  </LibraryDialog>;
}

function PickerList({ kind, props, pending, setPending }: {
  kind: LibraryKind; props: PickerProps; pending: string; setPending: (id: string) => void;
}) {
  const library = useLibrary(kind);
  const [error, setError] = useState("");
  async function choose(item: LibraryItem) {
    if ("content" in item) {
      props.onInsert(item.content);
      return;
    }
    setPending(item.id);
    setError("");
    try {
      props.onAttach(await materialFile(item));
    } catch (e) {
      setError(errText(e, "读取素材失败，请重新打开选择器后再试"));
    } finally {
      setPending("");
    }
  }
  return <>
    {error && <Notice tone="bad">{error}</Notice>}
    <LibraryBrowser library={library}
      empty={<EmptyState compact title={kind === "prompts" ? "还没有保存提示词" : "还没有上传素材"}
        desc="可在上方打开管理页，保存后重新打开选择器。" />}
      render={item => {
        const reason = "name" in item ? unavailable(item, props) : "";
        return <div className="lib-row" key={item.id}>
          {"name" in item && <MaterialThumb item={item} />}
          <div className="lib-summary">
            <strong>{itemName(item)}</strong>
            <small>{item.category || "未分类"}{"size" in item && " · " + sizeText(item.size)}</small>
            {"content" in item && <p className="lib-excerpt">{item.content}</p>}
          </div>
          {reason ? <small>{reason}</small> : <Button size="sm" disabled={!!pending} onClick={() => void choose(item)}>
            {pending === item.id ? "读取中…" : "title" in item ? "插入" : "添加附件"}
          </Button>}
        </div>;
      }} />
  </>;
}

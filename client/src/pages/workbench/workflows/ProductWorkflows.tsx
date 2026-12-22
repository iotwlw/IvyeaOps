import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { CloudDownload, Loader2 } from "lucide-react";
import { useAuth } from "../../../App";
import { copyTextToClipboard } from "../../../agents/utils/clipboard";
import { useConfirm } from "../../../components/ConfirmDialog";
import Icon from "../../../components/Icon";
import SheetSelect from "../../../components/SheetSelect";
import { Button, Notice, Pill, Segmented } from "../../../components/ds";
import { marketplaceOptions } from "../../../lib/marketplaces";
import { menuVisible } from "../../../lib/navRegistry";
import { asinList } from "../insight/DeepTool";
import JobProgress from "../listing/JobProgress";
import { buildWorkflowPrompt, PROFILES, WORKFLOWS, type ProfileId, type WorkflowId } from "./templates";
import { useWorkflowScrape, validAsin } from "./useWorkflowScrape";
import "../listing/listing.css";
import "./workflows.css";

const ICONS: Record<WorkflowId, string> = {
  full: "step-plan", diagnosis: "an-audit", variant: "diff", visual: "imagegen", ads: "an-adterms",
};
// 对齐服务端 listing.scrape 的域名表，避免未知站点被采成美国站。
const SITES = marketplaceOptions(["US", "UK", "DE", "JP", "FR", "IT", "ES", "CA", "AU", "MX", "IN", "NL", "SE", "PL", "AE", "SG"]);
const EMPTY = { asin: "", site: "US", store: "", sku: "", period: "", product: "", banned: "", competitors: "" };
const MAX_MESSAGE = 20_000; // agent_console.ChatBody.message

export default function ProductWorkflows() {
  const [flow, select] = useState<typeof WORKFLOWS[number]>();
  const [profile, setProfile] = useState<ProfileId>("general");
  const [form, setForm] = useState(EMPTY);
  const [notes, setNotes] = useState<Partial<Record<WorkflowId, string>>>({});
  const [copyStatus, setCopyStatus] = useState("");
  const confirm = useConfirm();
  const navigate = useNavigate();
  const { role, permissions, menuKeys } = useAuth();
  const isAdmin = role === "admin";
  const canCollect = isAdmin || permissions.includes("listing");
  const canUseConsole = menuVisible({ isAdmin, menuKeys }, "console");
  const { asin, site } = form;
  const { capture, busy, load, job, error, detach } = useWorkflowScrape(asin, site, canCollect);
  const summary = capture?.summary;
  const competitors = asinList(form.competitors);
  const requirements = flow ? notes[flow.id] || "" : "";
  const prompt = flow ? buildWorkflowPrompt({ ...form, workflow: flow.id, profile, requirements, competitors, scrape: summary }) : "";
  const length = Array.from(prompt).length;
  const invalid = asin && !validAsin(asin) ? "ASIN 需为 10 位字母或数字"
    : competitors.some((a) => !validAsin(a)) ? "请检查竞品 ASIN，每个应为 10 位字母或数字"
    : competitors.includes(asin) ? "竞品里包含本品 ASIN，请移除"
    : !asin && !form.product.trim() ? "填写 ASIN 或产品信息即可开始"
    : busy ? "正在读取采集结果…" : "";

  useEffect(() => { setCopyStatus(""); }, [prompt]);
  function change(key: keyof typeof EMPTY, value: string) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }
  async function reset() {
    if (!await confirm({ title: "清空本次产品资料？", message: "清空五个流程共用的产品资料和各自的补充要求，保留 Listing 项目和已发送的会话。", confirmText: "清空" })) return;
    setForm(EMPTY);
    setNotes({});
    setProfile("general");
    detach();
  }

  if (!flow) return (
    <section className="tlx-deep wf-board">
      <div className="capx-section-hd">
        <div>
          <h2>常用工作流</h2>
          <p>选择任务，采集 ASIN 或补充产品资料，在任务台生成可审核的草稿</p>
        </div>
      </div>
      <div className="tlx-grid">
        {WORKFLOWS.map((item) => (
          <button type="button" key={item.id} data-workflow={item.id} className="dsx-card tlx-tool" onClick={() => select(item)}>
            <i className="da-ic tlx-tool-ic"><Icon name={ICONS[item.id]} size={19} /></i>
            <span className="tlx-tool-title">{item.title}</span>
            <span className="tlx-tool-desc">{item.desc}</span>
            <span className="tlx-tool-go">查看 {item.steps.length} 步流程 <Icon name="arrow-right" size={14} /></span>
          </button>
        ))}
      </div>
    </section>
  );

  return (
    <section className="tlx-deep wf-board">
      <div className="capx-section-hd">
        <div><h2>{flow.title}</h2><p>{flow.desc}</p></div>
        <div className="wf-row">
          <Button kind="ghost" disabled={busy} onClick={reset}>清空资料</Button>
          <Button kind="ghost" icon="chev-left" className="wf-back" onClick={() => select(undefined)}>返回工作流</Button>
        </div>
      </div>
      <div className="wf-layout">
        <div className="wf-main">
          <section className="dsx-card tlx-card">
            <div className="wf-row">
              <h3>ASIN 采集</h3>
              <SheetSelect className="inp" style={{ width: 92 }} value={site} options={SITES} flags title="站点" ariaLabel="站点"
                onChange={(s) => change("site", s)} />
              <input className="inp wf-asin" value={asin} placeholder="本品 ASIN" aria-label="本品 ASIN" spellCheck={false}
                onChange={(e) => change("asin", e.target.value.trim().toUpperCase())} />
              <Button className="wf-use-saved" disabled={!canCollect || !validAsin(asin) || busy} onClick={() => load(true)}>
                载入已有采集
              </Button>
              <Button kind="primary" className="wf-collect" disabled={!canCollect || !validAsin(asin) || busy} onClick={() => load(false)}>
                {busy ? <Loader2 className="spin" size={15} /> : <CloudDownload size={15} />}
                {summary ? "重新采集" : "采集 ASIN 数据"}
              </Button>
            </div>
            {error && <Notice tone="bad">{error}</Notice>}
            <JobProgress job={job} />
            {summary && capture ? (
              <div className="wf-result">
                <div className="wf-row">
                  <Pill tone="good">{capture.fromProject ? "已有项目" : "本次采集"} · {site} · {asin}</Pill>
                  <span>五点 {summary.bullets.length}　图片 {summary.images.length}　{summary.source}</span>
                  <Button size="sm" kind="ghost" onClick={detach}>移除采集资料</Button>
                </div>
                <strong>{summary.title || "未采到标题"}</strong>
                {capture.fromProject && <p className="wf-guide">重新采集会单独建项目，必要时使用 Sorftime 额度。</p>}
                <details>
                  <summary>查看五点、描述和参考图</summary>
                  <ol>{summary.bullets.map((b, i) => <li key={i}>{b}</li>)}</ol>
                  <p>{summary.description}</p>
                  <div className="wf-row">{summary.images.map((url, i) => (
                    <img key={i} loading="lazy" referrerPolicy="no-referrer" src={url} alt={"参考图 " + (i + 1)} />
                  ))}</div>
                </details>
              </div>
            ) : !busy && (
              <div className="wf-empty">{canCollect
                ? "采集会新建 Listing 项目，必要时使用 Sorftime 额度。也可载入同站点的已有采集，或在下方手填。"
                : "当前账号没有 Listing 采集权限，可直接在下方手填产品信息。"}</div>
            )}
          </section>

          <section className="dsx-card tlx-card">
            <div className="wf-row wf-profile">
              <h3>产品资料</h3>
              <Segmented value={profile} onChange={setProfile}
                options={PROFILES.map(({ id, title }) => ({ value: id, label: title }))} />
            </div>
            <p className="wf-guide">{PROFILES.find((p) => p.id === profile)?.desc}</p>
            <div className="wf-fields">
              <label>店铺<input className="inp" value={form.store} placeholder="店铺名称或编号" onChange={(e) => change("store", e.target.value)} /></label>
              <label>SKU<input className="inp" value={form.sku} placeholder="父 SKU 或子 SKU" onChange={(e) => change("sku", e.target.value)} /></label>
              <label>分析周期<input className="inp" value={form.period} placeholder="如最近 30 个完整自然日" onChange={(e) => change("period", e.target.value)} /></label>
            </div>
            <label>产品信息
              <textarea className="inp wf-product" rows={3} value={form.product} onChange={(e) => change("product", e.target.value)}
                placeholder="产品名称、规格、包装清单、原文案或对采集结果的纠正。可在任务台追加文件。" />
            </label>
            <div className="wf-fields">
              <label>竞品 ASIN<input className="inp wf-competitors" value={form.competitors} placeholder="多个用空格或逗号分隔"
                onChange={(e) => change("competitors", e.target.value)} /></label>
              <label>本次禁用词<input className="inp" value={form.banned} placeholder="按当前品类和站点填写"
                onChange={(e) => change("banned", e.target.value)} /></label>
            </div>
            <label>补充要求
              <textarea className="inp" rows={2} value={requirements} placeholder={flow.placeholder}
                onChange={(e) => setNotes({ ...notes, [flow.id]: e.target.value })} />
            </label>
            <p className="wf-guide">切换工作流时共用产品资料，各自保留补充要求。换产品前请清空资料，刷新页面会清除手填内容。</p>
          </section>
        </div>

        <aside className="dsx-card tlx-card">
          <div className="wf-row"><h3>执行步骤</h3><Pill>{flow.steps.length} 步</Pill></div>
          <ol className="wf-steps" key={flow.id}>
            {flow.steps.map((step, i) => (
              <li key={step.title}>
                <details>
                  <summary><span>{String(i + 1).padStart(2, "0")}</span>{step.title}<Icon name="chev-down" size={14} /></summary>
                  <p>{step.detail}</p>
                </details>
              </li>
            ))}
          </ol>
          <p className="wf-guide">{canUseConsole
            ? "在任务台补充附件，核对内容并选择只读模式后发送。结果保存在会话中。"
            : "可复制提示词使用。当前账号未显示任务台入口。"}</p>
          {invalid && <span className="wf-guide" role="status">{invalid}</span>}
          {length > MAX_MESSAGE && <Notice tone="warn">提示词超过任务台 20,000 字上限，请精简内容或改用附件。</Notice>}
          <div className="wf-actions">
            <Button icon="copy" disabled={!!invalid} onClick={async () => {
              setCopyStatus(await copyTextToClipboard(prompt) ? "已复制提示词" : "复制失败，请展开下方预览手动复制");
            }}>复制提示词</Button>
            {canUseConsole && <Button kind="primary" icon="arrow-right" className="wf-console"
              disabled={!!invalid || length > MAX_MESSAGE}
              onClick={() => navigate("/console", { state: { workflowDraft: prompt } })}>去任务台</Button>}
          </div>
          {copyStatus && <span role="status">{copyStatus}</span>}
          <details className="wf-prompt">
            <summary>预览完整提示词 <span>{length.toLocaleString()} 字</span></summary>
            <textarea readOnly className="inp wf-preview" aria-label="完整提示词" value={prompt} rows={14} />
          </details>
        </aside>
      </div>
    </section>
  );
}

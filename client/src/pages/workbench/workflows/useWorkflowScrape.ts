import { useEffect, useRef, useState } from "react";
import * as listing from "../../../api/listing";
import type { Job, ScrapeSummary } from "../../../types/listing";
import { parseScrape } from "../listing/useListingProject";

export const validAsin = (value: string) => /^[A-Z0-9]{10}$/.test(value);

type Capture = { summary: ScrapeSummary; fromProject: boolean };

const SOURCES: Record<string, string> = {
  native: "亚马逊商品页", browser: "浏览器采集", sorftime: "Sorftime", extension: "浏览器扩展",
};

// 工作流只读取旧项目的公开商品资料。重新采集只写本次新建的项目，避免改掉已有项目的进度。
export function useWorkflowScrape(asin: string, site: string, allowed: boolean) {
  const [capture, setCapture] = useState<Capture>();
  const [job, setJob] = useState<Job>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ownProject = useRef("");
  const version = useRef(0);
  const unwatch = useRef<(() => void) | undefined>();

  useEffect(() => {
    ownProject.current = "";
    setCapture(undefined);
    setJob(undefined);
    setBusy(false);
    setError("");
    return () => {
      version.current++;
      unwatch.current?.();
    };
  }, [asin, site, allowed]);

  async function load(fromProject: boolean) {
    if (!allowed || !validAsin(asin) || busy) return;
    const request = ++version.current;
    const current = () => version.current === request;
    setBusy(true);
    setJob(undefined);
    setCapture(undefined);
    setError("");

    function fail(e: unknown) {
      if (!current()) return;
      setBusy(false);
      setError(listing.messageOf(e));
    }

    async function read(id: string) {
      const project = await listing.getProject(id);
      if (!current()) return;
      if (project.asin.trim().toUpperCase() !== asin || project.marketplace.toUpperCase() !== site) {
        throw new Error("项目与当前 ASIN 或站点不一致，未载入资料。");
      }
      const { summary } = parseScrape(project);
      if (!summary.title && !summary.bullets.length && !summary.description && !summary.images.length) {
        throw new Error("项目中还没有商品资料，请采集或手动填写。");
      }
      const origin = SOURCES[summary.source] || summary.source || "来源未标注";
      const source = fromProject ? origin + "（已有项目，采集时间待核）" : origin;
      setCapture({ summary: { ...summary, source }, fromProject });
      setBusy(false);
    }

    try {
      if (fromProject) {
        const projects = await listing.listProjects();
        if (!current()) return;
        // 接口按最后更新时间倒序。最近的项目还在采集时接回进度。
        const match = projects.find((p) => p.asin.trim().toUpperCase() === asin
          && p.marketplace.toUpperCase() === site && (p.status !== "created" || p.active_jobs.includes("scrape")));
        if (!match) throw new Error("找不到该站点和 ASIN 的采集记录，请采集或手动填写。");
        if (match.active_jobs.includes("scrape")) {
          const { active } = await listing.getProjectJobs(match.id);
          if (!current()) return;
          const live = active?.find((j) => j.kind === "scrape");
          if (live) { follow(live); return; }
        }
        await read(match.id);
        return;
      }
      if (!ownProject.current) {
        const { id } = await listing.createProject(asin, site);
        if (!current()) return;
        ownProject.current = id;
      }
      const next = await listing.startScrape(ownProject.current);
      if (current()) follow(next);
    } catch (e) { fail(e); }

    function follow(initial: Job) {
      const update = (next: Job) => {
        if (!current()) return;
        setJob(next);
        if (next.status === "done") void read(next.project_id).catch(fail);
        if (next.status === "failed") setBusy(false);
      };
      update(initial);
      if (initial.status === "running") unwatch.current = listing.watchJob(initial.id, update);
    }
  }

  return { capture, job, busy, error, load, detach: () => setCapture(undefined) };
}

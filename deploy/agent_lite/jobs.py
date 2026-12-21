# -*- coding: utf-8 -*-
"""单进程内存队列，身份由受信入口绑定。"""
from __future__ import annotations

import asyncio
from collections import deque
from dataclasses import dataclass, field
import logging
from pathlib import Path
import secrets
import time
from typing import Callable

import worker

log = logging.getLogger("agent")
ACTIVE = ("queued", "running")
TTL = 3600


@dataclass
class Job:
    owner: str
    prompt: str
    csv_text: str
    history: str = ""
    id: str = field(default_factory=lambda: secrets.token_hex(16))
    state: str = "queued"
    answer: str = ""
    error: str = ""
    updated: float = field(default_factory=time.monotonic)
    task: asyncio.Task | None = None

    def result(self) -> dict:
        result = {"task_id": self.id, "status": self.state}
        if self.state == "done":
            result["answer"] = self.answer
        elif self.error:
            result["error"] = self.error
        elif self.state in ACTIVE:
            result["next"] = "用 codex_status 查询相同 task_id，可等待 20 秒，不要重复提交。"
        return result


class Jobs:
    def __init__(self, root: Path, model: str, authorized: Callable[[str], bool]) -> None:
        self.root, self.model, self.authorized = root, model, authorized
        self.items: dict[str, Job] = {}
        self.times: dict[str, deque] = {}
        self.slot = asyncio.Semaphore(1)

    def purge(self) -> None:
        """定期清除过期结果，撤销身份后停止任务并清除其历史。"""
        now = time.monotonic()
        for key, job in list(self.items.items()):
            if not self.authorized(job.owner) or (job.state not in ACTIVE and now - job.updated >= TTL):
                if job.task and not job.task.done():
                    job.task.cancel()
                del self.items[key]

    def get(self, owner: str, task_id: str) -> Job:
        self.purge()
        job = self.items.get(task_id)
        if not job or job.owner != owner:
            raise ValueError("任务不存在或已过期。")
        return job

    def submit(self, owner: str, prompt: str, csv_text: str = "", parent: str = "") -> Job:
        self.purge()
        history = ""
        if not self.authorized(owner):
            raise ValueError("凭证已撤销。")
        if not prompt.strip() or len(prompt) > 12000 or len(csv_text) > 60000:
            raise ValueError("任务需 1 至 12000 字符，CSV 最多 60000 字符。")
        if parent:
            prev = self.get(owner, parent)
            if prev.state != "done":
                raise ValueError("仅能续问已完成的任务。")
            history = (prev.history + "\n用户：" + prev.prompt + "\n助手：" + prev.answer)[-16000:]
            csv_text = prev.csv_text
        active = [job for job in self.items.values() if job.state in ACTIVE]
        if any(job.owner == owner for job in active):
            raise ValueError("已有任务在进行中，请先查询进度或取消。")
        if len(active) >= 10:
            raise ValueError("队列已满，请稍后提交。")
        recent = self.times.setdefault(owner, deque())
        while recent and recent[0] < time.monotonic() - 3600:
            recent.popleft()
        if len(recent) >= 60:
            raise ValueError("每人每小时最多提交 60 次。")
        recent.append(time.monotonic())
        if len(self.items) >= 256:
            expired = min((job for job in self.items.values() if job.state not in ACTIVE),
                          key=lambda job: job.updated)
            del self.items[expired.id]
        job = Job(owner, prompt, csv_text, history)
        self.items[job.id] = job
        job.task = asyncio.create_task(self._perform(job))
        return job

    async def _perform(self, job: Job) -> None:
        try:
            async with self.slot:
                if not self.authorized(job.owner):
                    job.state = "cancelled"
                    return
                job.state = "running"
                text = job.prompt
                if job.history:
                    text = "本会话此前内容：" + job.history + "\n用户本轮任务：" + text
                async with asyncio.timeout(300):
                    answer = await worker.run(self.root, self.model, text, job.csv_text)
                if self.authorized(job.owner):
                    job.answer, job.state = answer, "done"
                else:
                    job.state = "cancelled"
        except asyncio.CancelledError:
            job.state = "cancelled"
        except TimeoutError:
            job.state, job.error = "failed", "任务超过 5 分钟，请缩小范围后重试。"
        except worker.RunError as exc:
            job.state, job.error = "failed", str(exc)
        except Exception as exc:
            job.state, job.error = "failed", "执行器异常，请联系管理员。"
            log.error("worker error: %s", type(exc).__name__)
        finally:
            job.updated = time.monotonic()
            log.info("key=%s job=%s state=%s", job.owner[:8], job.id[:8], job.state)

    async def status(self, owner: str, task_id: str, wait: int) -> dict:
        job = self.get(owner, task_id)
        if job.state in ACTIVE and job.task and wait > 0:
            await asyncio.wait({job.task}, timeout=min(20, wait))
        return self.get(owner, task_id).result()

    async def cancel(self, owner: str, task_id: str) -> dict:
        job = self.get(owner, task_id)
        if job.task and job.state in ACTIVE:
            job.task.cancel()
            await asyncio.gather(job.task, return_exceptions=True)
            job.state = "cancelled"
        return job.result()

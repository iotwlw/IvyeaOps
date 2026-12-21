# -*- coding: utf-8 -*-
"""Ivyea 智能体精简版的唯一 HTTPS 入口。"""
import asyncio
from contextlib import asynccontextmanager
import hashlib
import ipaddress
import json
import logging
from logging.handlers import RotatingFileHandler
from pathlib import Path
import re
import site
import sys

APP = Path(__file__).resolve().parent
ROOT = APP.parent
site.addsitedir(str(ROOT / "deps"))
sys.path.insert(0, str(APP))

import uvicorn
from mcp.server.fastmcp import Context, FastMCP
from mcp.server.transport_security import TransportSecuritySettings
from starlette.requests import Request
from starlette.responses import Response

from jobs import Jobs


def digest(header: str) -> str:
    """服务端只持有随机凭证的摘要。"""
    if not re.fullmatch(r"Bearer [0-9a-f]{64}", header):
        return ""
    return hashlib.sha256(header[7:].encode("ascii")).hexdigest()


def enabled(identity: str) -> bool:
    return bool(identity) and (ROOT / "keys" / (identity + ".key")).is_file()


def owner(ctx: Context) -> str:
    key = digest(ctx.request_context.request.headers.get("authorization", ""))
    if not enabled(key):
        raise ValueError("凭证无效。")
    return key


def create_app(config: dict):
    jobs = Jobs(ROOT, config["model"], enabled)
    networks = tuple(ipaddress.ip_network(n) for n in config["networks"])
    authority = f'{config["host"]}:{config["port"]}'
    mcp = FastMCP("Ivyea Agent Lite", stateless_http=True, json_response=True,
                  log_level="WARNING", max_request_body_size=512000,
                  transport_security=TransportSecuritySettings(
                      allowed_hosts=[authority], allowed_origins=[]))

    @mcp.tool()
    async def codex_run(ctx: Context, prompt: str, csv_text: str = "") -> dict:
        """委托内网 Codex 处理文本或分析 CSV。可附有表头的 CSV 原文，不接受文件路径。返回任务编号，随后用 codex_status 等待。"""
        return jobs.submit(owner(ctx), prompt, csv_text).result()

    @mcp.tool()
    async def codex_status(ctx: Context, task_id: str, wait_seconds: int = 15) -> dict:
        """等待任务并返回最终答复。queued 或 running 时请继续用原编号查询，单次最多等 20 秒。"""
        return await jobs.status(owner(ctx), task_id, wait_seconds)

    @mcp.tool()
    async def codex_continue(ctx: Context, task_id: str, prompt: str) -> dict:
        """接着自己的已完成任务追问，保留最近对话和本次表格，返回新任务编号。"""
        return jobs.submit(owner(ctx), prompt, parent=task_id).result()

    @mcp.tool()
    async def codex_cancel(ctx: Context, task_id: str) -> dict:
        """取消自己的排队中或执行中的任务。"""
        return await jobs.cancel(owner(ctx), task_id)

    @mcp.tool()
    async def codex_files(ctx: Context, task_id: str) -> dict:
        """取回已完成任务的 Markdown 报告文件名和 UTF-8 正文，供客户端保存。"""
        job = jobs.get(owner(ctx), task_id)
        if job.state != "done":
            raise ValueError("任务没有可交付的报告。")
        return {"filename": f"ivyea-{job.id}.md", "content": job.answer}

    @mcp.tool()
    async def codex_list(ctx: Context) -> dict:
        """列出自己最近 20 个任务编号和状态，便于断线后找回任务。"""
        user = owner(ctx)
        jobs.purge()
        return {"tasks": [{"task_id": j.id, "status": j.state, "title": j.prompt[:40]}
                          for j in reversed(jobs.items.values()) if j.owner == user][:20]}

    app = mcp.streamable_http_app()

    async def sweep() -> None:
        while True:
            await asyncio.sleep(15)
            jobs.purge()

    original = app.router.lifespan_context

    @asynccontextmanager
    async def lifespan(instance):
        async with original(instance) as state:
            cleanup = asyncio.create_task(sweep())
            try:
                yield state
            finally:
                tasks = [cleanup] + [j.task for j in jobs.items.values() if j.task]
                for task in tasks:
                    task.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)

    app.router.lifespan_context = lifespan

    async def secured(scope, receive, send):
        if scope["type"] == "http":
            req = Request(scope)
            if (not req.client or not any(ipaddress.ip_address(req.client.host) in n for n in networks)
                    or req.headers.get("host") != authority or "origin" in req.headers):
                return await Response(status_code=403)(scope, receive, send)
            if (len(req.headers.getlist("authorization")) != 1
                    or not enabled(digest(req.headers["authorization"]))):
                return await Response(status_code=401)(scope, receive, send)
        return await app(scope, receive, send)

    return secured


if __name__ == "__main__":
    config = json.loads((ROOT / "server.json").read_text(encoding="utf-8"))
    handler = RotatingFileHandler(ROOT / "logs" / "service.log", maxBytes=1000000,
                                  backupCount=3, encoding="utf-8")
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
    logging.basicConfig(level=logging.WARNING, handlers=[handler], force=True)
    logging.getLogger("agent").setLevel(logging.INFO)
    logging.getLogger("uvicorn.error").setLevel(logging.INFO)
    uvicorn.run(create_app(config), host=config["host"], port=config["port"],
                ssl_keyfile=str(ROOT / "tls.key"), ssl_certfile=str(ROOT / "tls.crt"),
                access_log=False, proxy_headers=False, ws="none", log_config=None,
                limit_concurrency=48, timeout_keep_alive=5)

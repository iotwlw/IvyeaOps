# -*- coding: utf-8 -*-
"""通过真实客户端和两把不同凭证检查 MCP、CSV、续问、权限及取消。"""
import asyncio
from contextlib import asynccontextmanager
import json
from pathlib import Path
import sys

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client


@asynccontextmanager
async def connect(exe: Path):
    async with stdio_client(StdioServerParameters(command=str(exe), args=["--stdio"])) as pipes:
        async with ClientSession(*pipes) as client:
            await client.initialize()
            tools = (await client.list_tools()).tools
            assert {tool.name for tool in tools} == {
                "codex_run", "codex_status", "codex_cancel", "codex_continue",
                "codex_list", "codex_files"}
            yield client


async def call(client: ClientSession, name: str, reject: bool = False, **kwargs) -> dict:
    result = await client.call_tool("codex_" + name, kwargs)
    assert bool(result.isError) == reject, result.content[0].text[:200]
    return {} if reject else json.loads(result.content[0].text)


async def finish(client: ClientSession, task_id: str) -> str:
    async with asyncio.timeout(330):
        while True:
            result = await call(client, "status", task_id=task_id, wait_seconds=15)
            if result["status"] in ("queued", "running"):
                continue
            assert result["status"] == "done", result
            return result["answer"]


async def main(first: Path, second: Path) -> None:
    async with connect(first) as a, connect(second) as b:
        print("两个 MCP stdio 客户端已完成握手，均发现六个工具。", flush=True)
        task = await call(a, "run", prompt="用工具求销售额合计，仅输出两位小数的数字。",
                          csv_text="商品,销售额\n桌布,107.35\n纽扣,27.50\n包装,2.01")
        tid = task["task_id"]
        await call(a, "run", reject=True, prompt="不要并发")
        await call(b, "status", reject=True, task_id=tid)
        await call(b, "files", reject=True, task_id=tid)
        await call(b, "cancel", reject=True, task_id=tid)
        await call(b, "continue", reject=True, task_id=tid, prompt="接着说")
        assert all(j["task_id"] != tid for j in (await call(b, "list"))["tasks"])
        pending = await call(b, "run", prompt="排队测试")
        cancelled = await call(b, "cancel", task_id=pending["task_id"])
        assert cancelled["status"] == "cancelled"
        print("跨用户访问、重复提交已拒绝，第二人的排队任务可取消。", flush=True)
        answer = await finish(a, tid)
        assert "136.86" in answer, answer[:100]
        report = await call(a, "files", task_id=tid)
        assert report["content"] == answer and report["filename"].endswith(".md")
        await call(b, "files", reject=True, task_id=tid)
        print("表格统计与报告一致，销售额为 136.86。", flush=True)
        next_job = await call(a, "continue", task_id=tid, prompt="把上轮合计加 1，只输出数字。")
        answer = await finish(a, next_job["task_id"])
        assert "137.86" in answer, answer[:100]
        print("续问已得到 137.86。", flush=True)
        active = await call(b, "run", prompt="运行中取消测试")
        await asyncio.sleep(0.6)
        cancelled = await call(b, "cancel", task_id=active["task_id"])
        assert cancelled["status"] == "cancelled"
        print("运行中取消成功。", flush=True)


if __name__ == "__main__":
    asyncio.run(main(*[Path(p).resolve() for p in sys.argv[1:]]))

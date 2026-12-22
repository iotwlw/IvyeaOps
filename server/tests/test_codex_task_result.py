"""用内存中的 Codex JSON 行测试任务正文和工具记录，Windows 下也不需要真实命令行。"""
from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace

import pytest

from app.services.agent_backends import codex
from app.services.agent_backends.protocol import TaskRequest


def _message(text):
    return {"type": "agent_message", "text": text}


def _tool(name):
    return {"type": "mcp_tool_call", "server": "samz", "tool": name, "status": "completed", "result": "ok"}


_SEARCH = _tool("samz_knowledge_search")
_CARD = _tool("samz_knowledge_card")
_REPORT = "商品复核报告" + "\n已检查包装数量、商品颜色和配件。" * 10


@pytest.mark.parametrize(("items", "expected"), [
    ([_message("准备读取知识库并核实商品数量。"), _SEARCH, _message("  两件。  ")], "两件。"),
    ([_SEARCH, _message("已找到资料，正在查阅卡片。"), _CARD, _message("一致。")], "一致。"),
    ([_SEARCH, _message(_REPORT), _message("已完成。")], _REPORT),
    ([_message("已整理好结果。"), _CARD, _message("  ")], "已整理好结果。"),
    ([_message(_REPORT), _message("已完成。")], _REPORT),
    ([_SEARCH], ""),
])
def test_codex_task_text_and_tool_history(monkeypatch, tmp_path, items, expected):
    async def lines():
        yield json.dumps({"type": "thread.started", "thread_id": "thread-test"})
        for item in items:
            yield json.dumps({"type": "item.completed", "item": item})
        yield json.dumps({"type": "turn.completed"})

    # 只替换进程和外部配置，保留 run_task、_run、事件解析和结果组装。
    monkeypatch.setattr(codex.locate, "find", lambda _: "codex")
    monkeypatch.setattr(codex, "_model", lambda: "")
    monkeypatch.setattr(codex.ops_port, "shared_server", lambda *_: None)
    monkeypatch.setattr(codex.ops_port, "guide", lambda system, **_: system)
    monkeypatch.setattr(codex, "build_env", lambda *_args, **_kwargs: {})
    run = SimpleNamespace(lines=lines, returncode=0)
    monkeypatch.setattr(codex, "CliRun", lambda *_args, **_kwargs: run)

    request = TaskRequest(prompt="核对商品", cwd=str(tmp_path))
    result = asyncio.run(codex.CodexBackend().run_task(request))

    assert result.text == expected
    assert result.session_id == "thread-test"
    calls = [item["tool"] for item in items if item["type"] == "mcp_tool_call"]
    assert [e["type"] for e in result.events] == ["tool_use", "tool_result"] * len(calls)
    assert [e["name"] for e in result.events[::2]] == [f"samz.{name}" for name in calls]
    assert [e["content"] for e in result.events[1::2]] == ["ok"] * len(calls)

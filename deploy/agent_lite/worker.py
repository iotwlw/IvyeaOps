# -*- coding: utf-8 -*-
"""从 IvyeaOps 的 CodexBackend 裁剪的本地执行器。"""
from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
import sys
import tempfile


class RunError(Exception):
    """仅携带可对外展示的信息。"""


def final_text(output: bytes, require_table: bool = False) -> str:
    """只返回工具调用后的最终答复，不公开推理、环境和错误原文。"""
    messages = []
    complete = False
    table_ok = False
    for line in output.splitlines():
        if not line.startswith(b"{"):
            continue
        event = json.loads(line)
        kind = event.get("type")
        if kind == "turn.completed":
            complete = True
        elif kind == "turn.failed":
            raise RunError("Codex 执行失败，请检查本地模型服务。")
        elif kind == "item.completed":
            item = event.get("item") or {}
            typ = item.get("type") or item.get("item_type")
            if typ in ("agent_message", "assistant_message"):
                if text := (item.get("text") or "").strip():
                    messages.append(text)
            elif typ == "mcp_tool_call":
                messages.clear()
                if (item.get("server") == "table" and item.get("tool") == "summarize_csv"
                        and item.get("status") == "completed" and not item.get("error")):
                    table_ok = True
            elif typ == "command_execution":
                raise RunError("发现非预期的工具调用，已停止交付。")
    if not complete or not messages:
        raise RunError("未收到 Codex 完整答复，请联系管理员。")
    if require_table and not table_ok:
        raise RunError("没有成功读取本轮 CSV，请检查表头、列数和数值格式后重试。")
    return messages[-1][:32000]


def command(binary: Path, work: Path, model: str, table: bool) -> list[str]:
    """固定命令和模型，调用者只能从标准输入传入内容。"""
    args = [
        str(binary), "exec", "--json", "--ephemeral", "--skip-git-repo-check",
        "--ignore-user-config", "--ignore-rules", "--color", "never",
        "-s", "read-only", "-C", str(work), "--oss", "--local-provider", "ollama",
        "-m", model, "-c", 'model_reasoning_effort="low"', "-c", 'web_search="disabled"',
        "-c", 'approval_policy="never"', "-c", "project_doc_max_bytes=0",
        "-c", "model_instructions_file=" + json.dumps(str(Path(__file__).with_name("prompt.txt"))),
    ]
    for feature in ("shell_tool", "unified_exec", "multi_agent", "plugins", "shell_snapshot"):
        args.extend(("--disable", feature))
    tools = "{}"
    if table:
        exe = json.dumps(sys.executable)
        script = json.dumps(str(Path(__file__).with_name("table.py")))
        tools = ('{table={command=' + exe + ',args=["-I","-S",' + script +
                 '],required=true,startup_timeout_sec=30,'
                 'enabled_tools=["summarize_csv"],tools={summarize_csv={approval_mode="approve"}}}}')
    return [*args, "-c", "mcp_servers=" + tools, "-"]


async def run(root: Path, model: str, prompt: str, csv_text: str) -> str:
    """分配独立主目录和工作目录，取消、超时均回收本轮进程。"""
    with tempfile.TemporaryDirectory(dir=root / "work", ignore_cleanup_errors=True) as wd:
        base = Path(wd)
        home, work = base / "home", base / "task"
        home.mkdir()
        work.mkdir()
        if csv_text:
            (work / "input.csv").write_text(csv_text, encoding="utf-8")
            prompt = "已附本轮 CSV，请先调用 summarize_csv 获取实际统计数据。\n" + prompt
        env = {key: os.environ[key] for key in ("SystemRoot", "WINDIR", "COMSPEC", "OS")
               if key in os.environ}
        env.update(PATH=os.path.join(os.environ["SystemRoot"], "System32"),
                   HOME=wd, USERPROFILE=wd, APPDATA=wd, LOCALAPPDATA=wd, CODEX_HOME=str(home),
                   TEMP=str(base / "temp"), TMP=str(base / "temp"),
                   OLLAMA_HOST="http://127.0.0.1:11434", CODEX_OSS_PORT="11434",
                   PYTHONUTF8="1", NO_PROXY="127.0.0.1,localhost")
        (base / "temp").mkdir()
        args = command(root / "bin" / "codex.exe", work, model, bool(csv_text))
        proc = await asyncio.create_subprocess_exec(
            *args, env=env, cwd=work, stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
        )
        try:
            output, _ = await proc.communicate(prompt.encode("utf-8"))
        finally:
            if proc.returncode is None:
                proc.kill()
                await proc.wait()
        if proc.returncode:
            raise RunError(f"Codex 执行退出（{proc.returncode}），请联系管理员。")
        return final_text(output, bool(csv_text))

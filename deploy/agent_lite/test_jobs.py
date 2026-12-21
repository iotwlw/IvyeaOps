# -*- coding: utf-8 -*-
"""用内存替身验证权限、过期、执行参数和结果过滤，不连接真实模型。"""
import asyncio
import json
from pathlib import Path
import unittest
from unittest.mock import patch

from jobs import Jobs, TTL
import worker


class QueueTests(unittest.IsolatedAsyncioTestCase):
    async def test_revocation(self) -> None:
        users = {"one", "two"}
        jobs = Jobs(Path("."), "model", users.__contains__)
        running = asyncio.Event()

        async def wait(*args) -> str:
            running.set()
            await asyncio.Event().wait()
            return "unreachable"

        with patch("worker.run", wait):
            first = jobs.submit("one", "a")
            await running.wait()
            second = jobs.submit("two", "b")
            with self.assertRaises(ValueError):
                jobs.get("two", first.id)
            with self.assertRaises(ValueError):
                jobs.submit("two", "c")
            users.remove("one")
            jobs.purge()
            await first.task
            self.assertEqual(first.state, "cancelled")
            self.assertNotIn(first.id, jobs.items)
            await jobs.cancel("two", second.id)
            self.assertEqual(second.state, "cancelled")

    async def test_continue_expiry(self) -> None:
        jobs = Jobs(Path("."), "model", lambda _: True)
        with patch("worker.run", return_value="answer") as run:
            first = jobs.submit("one", "p", "表头\n1")
            await first.task
            with self.assertRaises(ValueError):
                jobs.submit("two", "followup", parent=first.id)
            child = jobs.submit("one", "followup", parent=first.id)
            await child.task
            self.assertIn("answer", run.call_args.args[2])
            self.assertEqual(run.call_args.args[3], first.csv_text)
            child.updated -= TTL + 1
            with self.assertRaises(ValueError):
                jobs.get("one", child.id)

    def test_only_final(self) -> None:
        lines = [{"type": "item.completed", "item": {"type": t, "text": t}}
                 for t in ("reasoning", "agent_message")]
        output = "\n".join(map(json.dumps, lines)).encode()
        with self.assertRaises(worker.RunError):
            worker.final_text(output)
        output += b'\n{"type":"turn.completed"}'
        self.assertEqual(worker.final_text(output), "agent_message")
        with self.assertRaises(worker.RunError):
            worker.final_text(output, True)

    def test_constrained_exec(self) -> None:
        args = worker.command(Path("codex.exe"), Path("."), "model", False)
        self.assertIn("mcp_servers={}", args)
        for option in ("read-only", "--ignore-user-config", "--ephemeral", "--oss", "ollama"):
            self.assertIn(option, args)
        self.assertEqual(args[-1], "-")
        self.assertEqual(args[args.index("shell_tool") - 1], "--disable")


if __name__ == "__main__":
    unittest.main()

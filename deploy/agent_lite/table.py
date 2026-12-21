# -*- coding: utf-8 -*-
"""只读当前任务提供的 CSV，无路径、表达式及外部数据源参数。"""
import csv
from decimal import Decimal
import json
from pathlib import Path
import re
import site
from decimal import getcontext

site.addsitedir(str(Path(__file__).resolve().parent.parent / "deps"))
getcontext().prec = 50
from mcp.server.fastmcp import FastMCP
from mcp.types import ToolAnnotations

server = FastMCP("table")
NUMBER = re.compile(r"[+-]?[0-9]{1,24}(?:\.[0-9]{1,10})?")


def summarize(path: Path) -> dict:
    """统计非空行及纯数值列。"""
    with path.open("r", encoding="utf-8-sig", newline="") as file:
        rows = [row for row in csv.reader(file, strict=True) if row]
    if len(rows) < 2 or not (1 <= len(rows[0]) <= 40):
        raise ValueError("请提交带表头、1 至 40 列、至少一行数据的 CSV。")
    headers, data = rows[0], rows[1:]
    if len(set(headers)) != len(headers) or any(not h.strip() or len(h) > 100 for h in headers):
        raise ValueError("列名须唯一、非空，长度不超过 100 字符。")
    if any(len(row) != len(headers) for row in data):
        raise ValueError("存在列数与表头不一致的行。")
    result = {"rows": len(data), "columns": headers, "numbers": {}, "sample": data[:5]}
    for key, column in zip(headers, zip(*data)):
        cells = [s.strip() for s in column if s.strip()]
        if cells and all(NUMBER.fullmatch(s) for s in cells):
            values = list(map(Decimal, cells))
            result["numbers"][key] = {"count": len(values), "sum": str(sum(values)),
                                       "min": str(min(values)), "max": str(max(values))}
    if len(json.dumps(result, ensure_ascii=False)) > 10000:
        result.pop("sample")
    return result


@server.tool(annotations=ToolAnnotations(readOnlyHint=True, destructiveHint=False, openWorldHint=False))
def summarize_csv() -> str:
    """统计本次上传 CSV 的总行数、数值列之和、最小值和最大值，并示例前五行。"""
    return json.dumps(summarize(Path("input.csv")), ensure_ascii=False)


if __name__ == "__main__":
    server.run(transport="stdio")

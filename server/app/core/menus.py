"""普通用户的导航偏好。键名对应前端 navRegistry，不参与业务接口鉴权。"""
from __future__ import annotations

import json
from typing import Optional


DEFAULT_MENU_KEYS = ("console", "workspace")
MENU_KEYS = (
    "console", "capabilities", "inbox", "approvals", "automation",
    "bi", "dashboard", "store", "market", "playbook", "keywords", "listing",
    "image-translate", "tools", "brain", "prompts", "materials", "terminal", "servmon", "agents",
    "workspace", "new-task", "pinned-tools", "theme", "appearance", "layout",
    "settings", "manual", "tour", "version",
)


def decode_menu_keys(raw: Optional[str]) -> list[str]:
    """NULL 是还没配置，[] 是管理员明确清空。下线的菜单不影响其他勾选项。"""
    if raw is not None:
        try:
            keys = json.loads(raw)
        except (TypeError, ValueError):
            keys = None
        if isinstance(keys, list):
            return list(dict.fromkeys(key for key in keys if key in MENU_KEYS))
    return list(DEFAULT_MENU_KEYS)

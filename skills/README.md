# 内置技能

Samz 的 ASIN 审计、广告报告审计和 Listing 分析依赖以下技能。每次启动服务时，系统会将缺少的技能复制到 `SKILLS_ROOT`（默认 `~/.hermes/skills/`）。已有技能和在「技能中心」编辑的版本会保留。实现见 `server/app/core/skill_paths.py::seed_bundled_skills`。

目录结构与 `SKILLS_ROOT` 一致，按 `<分类>/<技能名>/SKILL.md` 组织，资源文件放在同一技能目录下。

| 技能 | 使用位置 |
|---|---|
| `amazon/amazon-asin-cosmo-rufus-audit` | 分析工具 → ASIN 审计；Listing 分析 |
| `amazon/zach-search-term-report-analyzer` | 分析工具 → 广告审计 |
| `amazon/amazon-listing-creative` | Listing 工作台 → AI 分析/文案/图片提示词 |
| `amazon/amazon-ad-campaign-optimization-xlsx` | 广告优化（xlsx 批量表） |

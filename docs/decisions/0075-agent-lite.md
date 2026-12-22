# ADR-0075 · 独立运行内网智能体精简版

- **日期** 2026-12-21
- **状态** 已采纳，限内网试用
- **依据** 先让其他 AI 工具能委托任务，保留直接对话的入口

## 背景与决策

同事需要从自己的 AI 工具调用服务器上的 Codex。完整工作台还有账号、终端、广告和店铺等能力。试用只需要提交文本或 CSV、查询、续问、取消和交付结果。

[精简版](../../deploy/agent_lite/)沿用原 IvyeaOps 项目的 `codex exec --json`、标准输入、结果过滤及 MCP 工具调用方式。它单独安装和运行，无须启动 Samz 主应用。员工只拿到 Windows 客户端和个人随机凭证。客户端既可以直接对话，也可以把本机 stdio 转为内网 HTTPS MCP 请求。服务只对指定有线网卡地址和网段开放，入口先验凭证，禁止代理头和浏览器跨域请求。证书在服务端生成，客户端核对地址、有效期和证书指纹。

## 使用方法

1. 管理员在自己的电脑运行 `Manage.cmd`，选择 1 并输入唯一员工编号。只向本人交付对应的 `Clients\编号.zip`。凭证相当于密码。员工不需要 SSH 权限，也不需要管理员的模型账号。
2. 员工将整个包解压到个人可写目录。双击 `Samz.exe` 可以直接提问，输入 `/mcp` 显示本机 MCP 配置。其他工具选择本地 stdio，命令填程序绝对路径，参数填 `--stdio`。已有 MCP 配置只合并 `samz-lite` 一项。
3. 例如请求“使用 samz-lite 分析这几行 CSV，持续查询到完成，给出合计”。`codex_run` 接受 `prompt` 及可选的 `csv_text` 原文，返回 `task_id`。`codex_status` 每次最多等 20 秒。`codex_continue` 接收父任务编号与新问题，返回新编号。`codex_list` 找回最近任务，`codex_cancel` 取消任务，`codex_files` 返回 Markdown 文件名和正文。
4. 直接对话支持 `/csv 文件路径`、`/save` 和 `/new`。CSV 为 UTF-8 逗号分隔文本，最多 60000 字符、40 列，表头非空且唯一。统计工具对整列非空值均为普通十进制数的列求和、计数、求最大最小值，示例至多五行。带货币符号、百分号或千分位的值需先转换。模型不会看到全部逐行明细。
5. 撤销时运行 `Manage.cmd` 选择 2，按编号撤销。选择 3 列出当前授权。撤销后每次新请求立即重新验权，后台每 15 秒清理已撤销任务。重新签发使用新编号。已下载的文件由使用人保管。

## 权限与限制

- 模型通过 Codex CLI 的 `--oss --local-provider ollama` 在服务器本地运行。不同任务使用空白主目录和临时目录。关闭通用命令执行、用户插件、用户配置、联网搜索和子智能体。只在提交 CSV 时给本轮的只读统计工具授权。不得挂载管理员的登录目录或共享后台令牌。
- 服务使用 Windows 的 LOCAL SERVICE。隔离边界是应用授权、固定工具与临时目录，所有任务使用相同低权限系统身份。未实现每人独立虚拟机、长期记忆、ERP 授权或通用终端。不要开放给不可信网络。客户端所在的外部 AI 工具可能把输入及结果送往自己的云服务。
- 单进程内存队列只运行一个 Codex，每人最多一个活动任务，每小时 60 次。队列上限 10，执行超时 5 分钟。任务完成后最多保留 1 小时，最多 256 条，重启会清空。续问携带最近 16000 字符及原表。答复最多返回 32000 字符。服务日志记录凭证和任务编号的短前缀及状态。
- Windows 计划任务负责开机启动精简版。Ollama 必须另行保持可用，首次加载模型会较慢。模型与本机其他负载共享显存。

## 复现部署

在 Windows 服务器准备 Python 3.13、Codex CLI 的原生可执行文件及已下载的 Ollama 模型。验证过的组合为 Codex CLI 0.169.0、Ollama 0.40.25 和 Qwen 3.8 27B。先运行 `ollama list` 确认模型标签。下面的变量分别由部署者提供绝对路径、内网地址、允许的网段列表和模型名。不要把真实主机信息或凭证放入代码库。

```powershell
# 在管理员 PowerShell 内进入 deploy\agent_lite
$root = 'C:\ProgramData\SamzAgentLite'
$python = (Get-Command python.exe).Source
.\prepare.ps1 -CodexExe $codexExe -BindAddress $address -Networks $networks -Model $model
Copy-Item -LiteralPath .\server.py,.\jobs.py,.\worker.py,.\table.py,.\prompt.txt,.\cert.py -Destination "$root\app"
& $python -m pip install --target "$root\deps" --only-binary=:all: -r .\requirements.txt
& $python -I -S -B "$root\app\cert.py"
.\install.ps1 -Python $python
```

单独执行 `Start-ScheduledTask -TaskName 'Samz Agent Lite'`。在另一次操作中检查计划任务、端口、日志以及 HTTPS 入口。无凭证请求须返回 401。确认进程路径后单独执行 `.\allow_lan.ps1 -Python $python`。入口默认为 `https://主机内网地址:18791/mcp`。

管理机应有已核对主机指纹的 SSH 管理连接、Python 3.10 以上及 .NET Framework。使用仅本人可访问的本地目录 `$admin`。在精简版源码目录运行下列命令。管理员的 `admin.json` 存放在该私有目录内，字段为 `ssh`、`endpoint`、`pin`，依次对应 SSH 目标、完整 HTTPS 地址和生成证书时显示的 SHA-256 指纹。证书有效期一年，更换时需同步更新客户端的指纹。

```powershell
& "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /codepage:65001 /optimize+ /target:exe /reference:System.Web.Extensions.dll /out:"$admin\Samz.exe" .\Client.cs
Copy-Item -LiteralPath .\Manage.cmd,.\manage.py -Destination $admin
Copy-Item -LiteralPath .\client.txt -Destination "$admin\使用说明.txt"
```

## 从旧安装迁移

原先的 Ivyea Agent Lite 是独立部署的服务。迁移前请备份旧安装目录、管理员配置和密钥，核对计划任务与端口，待任务完成后停用旧服务。请按上面的部署步骤在新目录安装 Samz Agent Lite，使用新证书指纹更新管理员配置，重新签发客户端包。客户端把旧的精简版 MCP 配置替换为 `samz-lite`，保留工作台和其他服务的配置。旧目录和旧客户端包不会自动删除。

## 校验与停用

在含上述依赖的 Python 3.13 环境运行 `python test_jobs.py`。使用两个独立的试用编号，运行 `python check_client.py 第一个程序路径 第二个程序路径` 验证端到端调用。完成后撤销试用编号，再确认旧凭证被拒。

停用时先禁用本服务的入站规则 `Disable-NetFirewallRule -Name Samz-Agent-Lite-HTTPS`，核对任务名、进程、端口和运行中的工作，待空闲后单独执行 `Stop-ScheduledTask -TaskName 'Samz Agent Lite'`。核实端口已释放后执行 `Disable-ScheduledTask -TaskName 'Samz Agent Lite'`。此操作不会停止系统原有的 Ollama 或其他 Codex 进程。

# Pi Workbench 0.3

Pi Workbench 是建立在 [Pi Coding Agent](https://github.com/badlogic/pi-mono) 上的本地、单用户自治工作台。它把一个长期 Goal 拆成受控的 Supervisor / Worker 串行闭环，并把 Core Goal、Direction、Brief、Handoff、Approval、Context Ref 与唯一 Managed Process Slot 持久化为可审计状态。

当前实现锁定以下运行基线：

- Linux x86_64 / arm64；
- Node.js `>=24 <25`；
- `@earendil-works/pi-coding-agent` 精确版本 `0.85.1`；
- bubblewrap（无人值守运行必需）；
- Chrome/Chromium（仅浏览器工具需要）。

## 快速开始

```bash
git clone <本仓库地址> pi-workbench
cd pi-workbench
./scripts/install.sh
```

安装器会从当前 `PATH` 自动找到 npm 安装的 `pi`，解析其真实 npm 包、全局 prefix 和 `~/.pi/agent`（或 `PI_CODING_AGENT_DIR`），并在该 npm prefix 可写时把 `pi-work` 安装到同一个 `bin/`。屏幕会先打印全部探测结果；通常不需要填写任何 Pi 路径。随后执行锁文件安装、检查、构建、Pi Package 注册、初始化和完整 doctor。它不使用 `sudo`，不会复制模型密钥，也不会修改 Pi 源码。

在普通 Pi 中配置好默认模型与凭据后启动（或在 Workbench 配置中明确指定 Provider/model）：

```bash
pi-work config effective --redact
pi-work serve
```

终端会打印本地 UI 地址和 API Token，把该 Token 输入网页的连接窗口即可。Token 具有本机 API 访问权限，不要分享这段终端输出；输出会被保存到日志时使用 `pi-work serve --hide-token`。

浏览器只把 token 保存在当前标签页的 `sessionStorage` 中。服务默认只监听 `127.0.0.1:43117`。

在 Web UI 新建 Goal 时，页面会显示配置展开后的工作区根目录（默认 `${HOME}/pi-workspaces`）。输入框只填写根目录下的子目录，例如 `tutorial` 或 `team/demo`；不存在的目录由服务自动创建，绝对路径和路径穿越会被拒绝。CLI 的 `goal new --workspace` 继续接收已存在的绝对路径，便于兼容脚本。

新建后是 Goal Design：直接编辑 Core Goal 草稿，或在旁边给 AI 发消息；AI 每轮回复并更新草稿。多轮确认后点击“完成设计并开始研究”，才进入 Supervisor/Worker 执行闭环。“保存草稿”不会启动研究，“永久放弃”不是完成。每个 Goal 必须使用独立、不重叠的工作区。

重新安装时，安装器发现旧版会提示先卸载，再复用同一个安全卸载流程安装新版；默认保留配置、Token、Goal 与工作区。有服务正在使用时先征求停止同意。非交互环境需明确使用 `--replace`，并按需另加 `--stop-service` 或 `--stop-process`；不会直接覆盖旧版。

## 核心保证

- 全局最多一个 Agent Run、一个 Worker；Supervisor 与 Worker不会并行。
- Core Goal revision 只能由用户保存和激活，Supervisor 每个决策 Cycle 必须重新读取当前版本。
- 每个 Work Item 有独立 Pi Session、冻结 Brief、预算与权限快照；Worker 不能创建新 Work Item。
- 未知路径、网络和外部副作用默认拒绝；Approval 不会补执行原操作，只进入后续 Run 的新权限快照。
- Shell 与 Managed Process 都在 fail-closed bubblewrap 沙箱中运行；0.3 的原始 Shell / Managed Process 网络始终关闭。
- HTTP(S) 与浏览器出站流量由域名范围代理处理，进行 DNS 固定、私网地址阻断与重定向复核。
- 普通 Shell 后台子进程随 Run 清理；长期任务只能占用唯一 Managed Process Slot。
- 状态采用原子文件、追加事件、目录锁、revision/ETag 和幂等键；重启时核验 PID、启动时间和 PGID。

## 常用命令

```bash
pi-work doctor
pi-work status --json
pi-work goal new --title "目标" --prompt "要完成什么" --workspace /absolute/workspace
pi-work goal list
pi-work goal design <goal-id>
pi-work goal core-save <goal-id> --file core-goal.md --source USER_EDITED
pi-work goal core-activate <goal-id> <revision> --sha256 <hash>
pi-work approvals --state PENDING
pi-work process status
pi-work logs --goal <goal-id> --limit 200
pi-work stop --keep-process
pi-work uninstall
```

`pi-work --help` 或 `pi-work help` 显示命令索引；每个命令和嵌套子命令都有独立帮助，例如：

```bash
pi-work init --help
pi-work help goal new
pi-work process log --help
```

完整参数参考和从初始化到完成 Goal 的教程见[使用说明](docs/user-guide.md)。

## 文档

- [安装与卸载](docs/installation.md)
- [使用说明](docs/user-guide.md)
- [0.3.1 修复与旧版更新](docs/release-notes-0.3.1.md)
- [运维与恢复](docs/operations.md)
- [安全模型](docs/security.md)
- [开发与测试](docs/development.md)
- [已知限制](docs/known-limitations.md)
- [能力探针结果](docs/pi-capabilities.json)
- [运行时 OpenAPI](openapi/openapi.yaml)
- [原始设计基线](design/README.md)

`design/` 是冻结的设计输入，受 `design/MANIFEST.sha256` 保护；`openapi/`、`docs/` 与源码描述实际发布实现。

## 开发检查

```bash
npm ci --ignore-scripts --no-audit --no-fund
npm run check
npm run package:check
npm run test:e2e
```

`test:e2e` 会在临时 HOME、Pi agent directory、安装前缀、配置、状态与工作区中测试真实 Pi、bubblewrap、Chrome、安装/卸载及复原；不要把它指向生产配置。

## 许可

本项目当前为 `UNLICENSED`，未授予再分发许可。第三方与系统组件说明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

# 安全模型

Pi Workbench 面向一台 Linux 主机上的一个受信任本地用户。它降低自治 Agent 误操作、越权和意外外连风险，但不是多租户边界，也不能防御拥有同一 Unix 账号和调试权限的恶意进程。

[返回 README](../README.md) · [已知限制](known-limitations.md) · [安全问题报告](../SECURITY.md)

## 信任边界

受信任：

- 本地用户及其显式 UI/CLI 操作；
- 安装时锁定的 Pi `0.85.1`；
- 本仓库源码、lockfile 与配置；
- Linux kernel、bubblewrap、`prlimit` 和选定 Chrome binary。

不受信任：

- Supervisor / Worker 的模型输出；
- 工作区内容、依赖脚本、网页、搜索结果和 Process 日志；
- 浏览器页面中的提示或指令；
- 未经 ownership/revision/identity 核验的磁盘状态。

## 角色能力

Supervisor 只能读取 Core Goal、维护 Goal State/Direction、读取 Context/Approval/Process 状态、停止同 Goal 的 Managed Process并提交一个结构化决策。它不能访问项目文件、Shell、浏览器、网络抓取、Approval 决策或启动 Worker/Process。

Worker 只能执行冻结 Brief，使用允许的文件、离线 Shell、有界 web/browser、Context 和 Approval 请求工具；只有 Brief 明确授权时才能启动一个 Managed Process。它不能读取 Core Goal 正文、改 Goal State、创建 Work Item、批准权限或停止 Managed Process。

普通 Pi Session 不带 `PI_WORK_CONTROLLER_URL` 和随机 Run token 时，Extension 不注册或启用任何 Workbench 工具；安装 Package 不应改变普通 Pi 行为。

## 文件访问

- 配置默认拒绝；允许范围来自工作区、Brief 与权限快照的交集。
- 所有路径规范化并核验父目录 realpath；未知路径生成精确 Approval。
- hard-denied 路径优先于允许项，包括 Docker/Podman socket 与 root SSH 目录。
- 读操作使用 `O_NOFOLLOW`，写操作在规范化父目录中原子替换并复核父目录。
- 目录遍历不跟随 symlink；shell 由 bubblewrap 的只读/可写挂载形成 OS 边界。
- 每个 Agent Run 的语义 `/tmp` 映射到 stateDir 中独立私有目录，Run 结束后清理。

Controller 自己以本地用户身份运行，因此应用层文件工具仍依赖路径检查；同账号恶意进程可能制造 TOCTOU 竞争。这是单用户模型的剩余风险。

## Shell 沙箱

无人值守 Shell 必须通过 bubblewrap；探针失败时不启动 Run。沙箱使用最小 HOME、只读系统目录、隐藏凭据/agent socket/container socket、独立 PID/network namespace、进程数/内存/文件大小限制和整体进程组清理。

Workbench 不把 hostname allowlist 转换为原始网络权限，因为 network namespace 是二进制开关，打开后无法可靠限制任意程序。Shell 和 Managed Process 始终离线；HTTP(S) 只能走受控 broker。

## Web 与浏览器出站

`web-cli-fetch/search` 只执行 HTTP(S) GET，限制响应大小和超时。每个初始 URL 与重定向均：

1. 规范化精确 hostname；
2. 检查 Brief/配置/Approval 范围；
3. 解析 DNS；
4. 拒绝 loopback、私网、链路本地、文档、基准、保留、组播与映射私网地址；
5. 把实际连接固定到已检查的地址，减小 DNS rebinding 风险。

私网/loopback 仅供显式测试，必须有与目标 authority 完全匹配且未过期的 network Approval。

浏览器每 Run 使用独立 profile，强制经本地 egress proxy；Chrome 自身设置 host resolver block、禁用 QUIC/WebRTC 泄漏、拒绝下载。CDP Fetch 拦截非 GET 请求。输入敏感数据、上传、提交、发送、发布、删除、购买、授权和登录状态变化要求绑定 origin、selector、action 与 value hash 的 Approval，并且原动作不执行。

Chrome 使用 `--no-sandbox`，但只允许在外层强制 bubblewrap 沙箱中启动；若外层隔离不可用，BrowserAdapter 失败关闭。

## 认证与 API

- 服务配置只允许 `127.0.0.1` 或 `::1`；
- API token 为随机 256-bit base64url 字符串，文件必须是 `0600`；
- token 使用 hash 后再 constant-time 比较；
- Agent internal API 使用每 Run 随机 token、唯一 active lease 与角色/Goal/Work Item 绑定；
- CORS 只允许当前 loopback origin；CSP 禁止外部脚本、frame 与任意 connect source；
- 所有修改接口要求 Idempotency-Key；关键状态使用 revision/ETag；
- 请求体、Context、日志与工具输出都有硬上限。

loopback 不代表可暴露给不受信任的本机用户。不要通过反向代理、端口转发或容器端口把 Controller 发布到网络。

## Approval 语义

Approval 是“未来权限”，不是“继续当前调用”：

- 请求生成后原操作终止；
- 每项范围精确且有 TTL；
- 不允许永久全局 grant 或通配域名；
- 批准产生新的不可变权限快照；
- 旧 Worker 不恢复、不重放，由 Supervisor 决定新 Work Item。

这防止浏览器点击、网络 POST 或文件写入因重试发生重复副作用。

## 状态、进程与恢复

- 原子 JSON/Markdown、追加 JSONL、目录锁和 fsync 降低部分写入风险；
- Core Goal 以 revision + SHA-256 绑定；
- Agent lease 和服务 PID 记录 Linux 启动时间，避免单凭 PID；
- Managed Process 记录 PID、PGID 与启动时间，停止整个组；身份不一致进入 `NEEDS_REVIEW`；
- 普通 Shell 结束后强制清理进程组；
- 崩溃不会自动重放可能非幂等的副作用。

## 安装与删除保护

安装器不使用 sudo，记录安装前 Pi settings/profile，失败时有界回滚。data/state/cache 只有带有效 `.pi-workbench-owned.json` marker 的精确目录才能被 `--purge-data` 删除；根目录、HOME、symlink、非空未认领目录和重叠路径被拒绝。默认卸载保留持久数据。

`pi-work uninstall` 在包目录内先取得独占删除屏障，所有新的 CLI/Controller 启动都会失败关闭；然后以规范化后的精确 npm 包路径扫描 `/proc`。卸载器重建每个 Controller 的配置（包括环境变量覆盖），核验 PID、启动时间与对应的 `service.json`，并在停止任何服务前取得全部安全停止授权。`--stop-service` 批准停止服务及 AI Run；`--stop-process` 另批准停止 Managed Process；`--yes` 不批准停止。同一包的其他 CLI/TUI、不可核验的服务或脱离 Controller 的 Managed Process 会让卸载在修改前失败。显式停止后有界等待全部标记成员消失，超时不会删除包。重装取得 prefix 安装屏障，复用同一卸载流程，不绕过授权。

API Token 不进入事件或进程扫描输出。按交互连接需要，`serve` 默认向终端打印 Token；stdout 会被保存的服务应使用 `serve --hide-token`，不要分享带 Token 的终端记录。

`--restore-pi-profile --yes` 是隔离验收环境使用的强清理选项，会移除安装后出现在记录 Pi profile 中的新路径；不要对含并发用户数据的生产 Pi profile 使用。

## 报告安全问题

见仓库根目录 [SECURITY.md](../SECURITY.md)。报告中不要包含 API token、模型凭据、完整 Session 或未脱敏的私有代码。

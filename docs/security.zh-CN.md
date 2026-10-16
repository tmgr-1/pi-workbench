# 安全模型

[English](security.md) | 简体中文 · [文档目录](README.zh-CN.md)

Pi Workbench 面向一台 Linux 主机上的一个受信任本地用户。它降低自治 Agent 误操作、越权和意外外连风险，但不是多租户边界，也不能防御拥有同一 Unix 账号和调试权限的恶意进程。

[返回 README](../README.zh-CN.md) · [已知限制](known-limitations.zh-CN.md) · [安全问题报告](../SECURITY.zh-CN.md)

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

完整用法与配置见 [Web 与 Git 审批策略](network-policy.zh-CN.md)。公开 GET/HEAD、搜索和不含敏感信息的只读 POST 默认允许；敏感传输、外部系统变更、内网访问和文件下载分别审批。每个初始 URL 与重定向均：

1. 规范化精确 hostname；
2. 检查配置、精确审批范围和敏感/副作用声明；
3. 解析 DNS；
4. 对 loopback、私网、链路本地、文档、基准、保留、组播与映射私网地址要求精确访问审批；禁止访问管理端口；
5. 把实际连接固定到已检查的地址，减小 DNS rebinding 风险。

经过内网再重定向到公网，仍然要求内网那一跳的审批。审批绑定 origin（含端口）与解析 IP；下载另绑定最终 URL 与保存位置。旧域名批准不授予新权限。

浏览器每 Run 使用独立 profile；CDP Fetch 将受控页面的 HTTP(S) 请求交给同一策略和 DNS 固定传输层，再回填响应。默认拒绝的 egress proxy 封锁未受控的背景/新窗口出站，Chrome 禁用 QUIC/WebRTC 泄漏和原生下载。普通搜索输入及查询提交无需单独审批；敏感输入、高风险动作和实际敏感/副作用传输分别检查。只提供受控页面功能，不支持 opaque 文件表单上传或 WebSocket。

Git 远程操作使用独立的下载/推送批准和 smart-HTTP 转发器，Git 进程仍处于断网 namespace。传输阶段不加载 workspace Git 配置和 hooks；撤销转发能力后才处理本地工作树。push 绑定提交及可达历史，审批前必须检查其中的秘密；授权下载不会授权 push 或 Shell 联网。

敏感识别依赖声明、来源路径、凭据/字段模式与配置词，并非完备 DLP。模型必须如实声明未知业务副作用；协议检查不能理解所有项目秘密和业务含义。

Chrome 使用 `--no-sandbox`，但只允许在外层强制 bubblewrap 沙箱中启动；若外层隔离不可用，BrowserAdapter 失败关闭。

## 认证与 API

- 新配置默认监听 `0.0.0.0`（全部 IPv4 接口）；`service.host`、`--host` 或 `PI_WORK_HOST` 可指定其他 IPv4/IPv6 字面地址，包括仅本机的 `127.0.0.1` / `::1`。升级保留已有的显式监听配置；
- 自动生成的文件 Token 为随机 256-bit base64url 字符串，持久保存在 `0600` 文件，不写入配置 YAML。`serve --set-token` 支持 12–4096 个 bearer-token 字符，仅在本进程内优先使用，绝不改写原文件；下次启动不指定参数便使用原文件，建议选更长的随机值；
- token 使用 hash 后再 constant-time 比较；
- Agent internal API 使用每 Run 随机 token、唯一 active lease 与角色/Goal/Work Item 绑定；
- 远程 UI 使用同源 API，不增加通配或任意跨域 CORS 授权，保留已有回环 origin 例外；CSP 禁止外部脚本、frame 与任意 connect source；
- 所有修改接口要求 Idempotency-Key；关键状态使用 revision/ETag；
- 请求体、Context、工具输出与 Managed Process 日志有硬上限；后台控制台日志读取有界，日志文件本身跨次追加，需要运维管理保留策略。

Token 拥有单用户工作台的控制权限，并不是多用户权限系统。静态 UI、health 和 OpenAPI 仍允许匿名访问；项目和控制 API 必须认证，Agent internal API 仍使用独立的每 Run Token。对外监听不放宽认证，但会扩大暴露面。HTTP 不加密 Token 和项目数据，在不可信网络中应通过 HTTPS 反向代理、VPN 或 SSH 隧道访问，并用防火墙限制来源。项目不内置 TLS 服务、登录锁定或限速器；不要忽略不可信本机用户的风险。

前后台启动默认都打印本次有效 Token，保存启动输出时应使用 `--hide-token`。后台子进程通过私有启动 IPC 把 Token 交回启动 CLI 显示，不进入后台进程的参数、环境或日志。`--set-token` 仍可能出现在 shell 历史和启动参数中，应妥善保护。临时 Token 只保存在内存；本机 CLI 通过私有 stateDir 下的同用户 Unix socket（`0600`）读取，核验 socket 类型、属主和权限，并在读取前后核验 Controller PID/启动身份。运行时 JSON 只记录 socket 路径和来源，不保存 Token。正常退出删除 socket，崩溃回收拒绝仍在使用、身份变化或非本实例持有的路径。没有通过 HTTP 读取凭据的接口，临时 Token 不同时放行不同的历史文件 Token，共用文件的其他实例也不受影响。

后台启动使用独立进程会话、脱离终端的输入输出，忽略 SIGHUP，就绪后不保留父进程 IPC；停止和卸载仍核验 PID/启动身份。它不是操作系统服务，不能绕过系统注销策略、关机、重启或资源管理。

## Approval 语义

Approval 是“未来权限”，不是“继续当前调用”：

- 请求生成后原操作终止；
- 人工决定不因时间过期，等待 TTL 固定为零；等价待审批在同一 Goal 内始终原子去重，旧配置关闭去重的开关不再生效；
- 批准分为“批准后新建的下一个 Worker 尝试一次”和“此 Goal 内持续复用精确范围”，不提供时间段授权；一次授权在尝试前持久化绑定和消费，失败、取消、并发或重启不能复用，未使用也不传给后续 Worker；
- 拒绝原因提供给两个 Agent 角色调整方案，不产生权限；新 Worker 收到待审批范围和 ID，Handoff 只能复用同一 Goal 的引用；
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

见仓库根目录 [SECURITY.md](../SECURITY.zh-CN.md)。报告中不要包含 API token、模型凭据、完整 Session 或未脱敏的私有代码。

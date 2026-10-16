# Pi Workbench 用户指南

[English](user-guide.md) | 简体中文 · [文档目录](README.zh-CN.md)

本文覆盖 Pi Workbench 的全部命令及其选项，并提供从初始化、创建 Goal、激活 Core Goal，到监督运行和安全停止的完整教程。第一次使用时，建议先阅读[完整教程](#从零完成一个-goal完整教程)，需要查询参数时再回到命令参考。

[返回 README](../README.zh-CN.md) · [安装与卸载](installation.zh-CN.md) · [运维与恢复](operations.zh-CN.md)

## 目录

- [如何使用帮助](#如何使用帮助)
- [命令总览](#命令总览)
- [完整命令参考](#完整命令参考)
- [从零完成一个 Goal：完整教程](#从零完成一个-goal完整教程)
- [运行时概念和安全边界](#运行时概念和安全边界)
- [常见问题](#常见问题)

## 如何使用帮助

帮助不读取配置、不要求已经初始化，也不要求 Controller 正在运行。以下形式等价：

```bash
pi-work init --help
pi-work help init

pi-work goal new --help
pi-work help goal new
pi-work goal help new
```

查看总入口：

```bash
pi-work --help
pi-work -h
pi-work help
```

总入口列出所有一级命令，并提示哪些命令还有子命令。遇到参数错误时，CLI 会给出对应的 `pi-work help ...` 路径，而不是只让用户猜总帮助中的简写。

### 通用参数

| 参数 | 作用 |
|---|---|
| `--config FILE` | 使用指定配置；否则依次使用 `PI_WORK_CONFIG` 和 `~/.config/pi-work/config.yaml` |
| `--json` | 在支持的命令上请求机器可读输出；部分命令本来就总是输出 JSON |
| `-h`, `--help` | 显示当前命令或子命令的帮助并退出 |
| `-V`, `--version` | 输出版本并退出 |

`--config` 可以放在命令前后：

```bash
pi-work --config /srv/pi-work/lab.yaml status
pi-work status --config /srv/pi-work/lab.yaml
```

使用多套配置时，每套配置都应有独立的 data/state/cache/token 路径和端口。`--config` 选择的是一整套运行实例，不只是一个显示选项。

### 哪些命令需要服务

以下命令直接操作本地文件，不要求 `pi-work serve` 正在运行：

- `help`、`version`；
- `init`、`config effective`、`doctor`；
- `logs`、`repair`、`open`；
- `tui`，但它要求没有活动 Agent Run；
- `uninstall`。

`status`、`goal ...`、`supervisor`、`approvals`、`approval ...` 和 `process ...` 通过本地认证 API 工作，必须先启动对应配置的 Controller。

## 命令总览

| 命令 | 主要用途 | 是否需要 Controller |
|---|---|---|
| [`pi-work init`](#pi-work-init) | 初始化目录、状态文件和 API token | 否 |
| [`pi-work serve`](#pi-work-serve) | 默认后台启动 Controller、Scheduler、API 和 UI；`-f` 切换前台 | 自身即服务 |
| [`pi-work status`](#pi-work-status) | 查看系统、Goal、Agent Run 和 Process 摘要 | 是 |
| [`pi-work doctor`](#pi-work-doctor) | 检查 Pi、沙箱、浏览器、状态和主机能力 | 否 |
| [`pi-work stop`](#pi-work-stop) | 安全停止选定 Controller | 是，或至少有有效 service 记录 |
| [`pi-work config effective`](#pi-work-config) | 查看合并、展开并验证后的配置 | 否 |
| [`pi-work goal ...`](#pi-work-goal) | 创建、查看、沟通和控制 Goal | 是 |
| [`pi-work supervisor`](#pi-work-supervisor) | 请求一次 Supervisor Review/Plan | 是 |
| [`pi-work approvals`](#pi-work-approvals-与-pi-work-approval) | 列出审批 | 是 |
| [`pi-work approval ...`](#pi-work-approvals-与-pi-work-approval) | 决定一项审批 | 是 |
| [`pi-work process ...`](#pi-work-process) | 管理唯一 Managed Process 槽 | 是 |
| [`pi-work tui`](#pi-work-tui) | 人工进入受管 Pi Session | 否，但服务必须没有活动 Run |
| [`pi-work logs`](#pi-work-logs) | 读取落盘事件，或查看、跟随控制台输出 | 否 |
| [`pi-work repair`](#pi-work-repair) | 修复 JSONL 的不完整尾记录 | 否 |
| [`pi-work open`](#pi-work-open) | 输出 UI URL，不打开浏览器 | 否 |
| [`pi-work uninstall`](#pi-work-uninstall) | 从任意目录安全卸载 | 否 |
| [`pi-work version`](#pi-work-help-与-pi-work-version) | 输出版本 | 否 |
| [`pi-work help`](#pi-work-help-与-pi-work-version) | 查看总帮助或专属帮助 | 否 |

## 完整命令参考

### `pi-work init`

```bash
pi-work init [--config FILE] [--json]
```

它会：

1. 校验并认领配置中的 data、state 和 cache 精确目录；
2. 创建 workspace root、索引、队列、Process 槽和日志目录；
3. 在 token 不存在时生成随机 token，并把权限设置为 `0600`；
4. 修复中断写入留下的 JSONL 半条尾记录。

该命令可重复执行，不会覆盖已有 token，也不会启动服务。标准安装器已经执行一次；手工恢复数据或主动删除 token 后，可再次运行。

```bash
pi-work init --config /srv/pi-work/config.yaml
pi-work init --help
```

已有非空目录如果没有有效的 Workbench ownership marker，或路径与 HOME、根目录、内部目录不安全重叠，初始化会失败关闭。

### `pi-work serve`

```bash
pi-work serve [--config FILE] [--host ADDRESS] [--set-token TOKEN] [--front|-f | --background|-b] [--hide-token]
```

默认在后台启动下列组件，`-b` / `--background` 可显式选择同一模式。需要前台运行时使用 `-f` / `--front`，不能同时指定两种模式：

- 本地认证 API 和 Web UI；
- 串行 Scheduler；
- Pi RPC、Supervisor 和 Worker 生命周期；
- Agent Run 与 Managed Process 恢复监视器。

Web UI 新建 Goal 时会从认证后的系统状态读取并显示 `paths.workspaceRoot`。路径输入框只接收该根目录下的相对子目录，例如 `tutorial` 或 `team/tutorial`；目录不存在时由 Controller 安全创建。绝对路径、`.`、`..`、连续 `/` 和反斜杠会被拒绝。CLI 的路径规则见 `goal new`，两种入口最终都受同一个 workspace root 边界约束。

后台启动命令会等待服务就绪，然后以 JSON 打印 Controller PID、监听地址、本地 URL、`logFile`、`tokenFile`、`tokenSource` 和本次有效的 `apiToken`，随后 CLI 退出。`--hide-token` 可省略回显中的 `apiToken`。Controller 使用独立会话和进程组，不读取终端输入，stdout/stderr 写入 `stateDir/logs/serve.log`，但后台进程不会把启动 Token 写进该日志；CLI 退出或终端关闭后仍继续运行，并忽略 SIGHUP。不安装 systemd 服务，不提供登录/开机自启、崩溃自动重启或重启电脑后继续运行的保证。

新配置默认监听 `0.0.0.0:43117`（全部 IPv4 接口），已有配置中明确填写的 `service.host` 不会被改写。`--host ADDRESS` 优先于环境变量 `PI_WORK_HOST` 和配置文件，覆盖本次监听地址；`127.0.0.1` 仅本机可访问，`::` 为 IPv6 通配监听。通配监听时打印的 URL 使用回环地址，供本机 CLI 与 Agent RPC 连接；其他设备应访问服务器实际 IP 或域名，不要填写 `0.0.0.0`。请限制开放端口，在不可信网络中配合 HTTPS、VPN 或 SSH 隧道；Token 不会加密 HTTP。

`--set-token TOKEN` 只覆盖本次 Controller 进程的认证，优先于 `service.tokenFile`，不会改写原文件，即使原文件已有 Token 也是如此。若两个 Token 不同，本进程只接受临时 Token，不接受原文件 Token；其他实例不受影响。进程退出（包括崩溃）后，下次不带 `--set-token` 启动便重新使用原文件。最低 **12 位**、最多 4096 个 ASCII bearer-token 字符（字母、数字、`._~+/-`，末尾可有 `=`），建议用更长的随机值。启动另一个实例前应先安全停止已有 Controller。参数可能进入 shell 历史或启动命令参数，启动默认也会回显本次 Token，不要分享这些内容；后台子进程通过私有 IPC 接收，不会把 Token 放入自己的参数、环境或日志。

临时 Token 只在内存里，不写入 `service.json` 或临时凭据文件。本机 `status`、`stop` 和卸载检查通过同用户私有 Unix socket（`stateDir/cli-token.sock`，权限 `0600`）读取本次凭据，并先核验 Controller PID/启动身份，因此不需要额外输入 Token。正常退出会删除 socket，崩溃后的下次启动会回收已确认失效的 socket；socket 文件不保存 Token 字节，也没有通过 HTTP 提供读取凭据的接口。首次启动如果还没有 Token 文件，初始化会另行生成一个独立随机文件 Token，供未来默认启动使用，不会把临时 Token 当作文件默认值。

前台运行时打印本地 URL 与 API Token，`--hide-token` 可隐藏 Token。不要分享含 Token 的终端输出。同一个 stateDir 只能有一个 Controller；另一套配置必须使用独立 stateDir 和端口。

```bash
pi-work serve
pi-work serve -b --host 0.0.0.0 --set-token 'YOUR_LONG_RANDOM_TOKEN'
pi-work logs --console --follow
pi-work stop --keep-process
pi-work serve -f --host 127.0.0.1
PI_WORK_PORT=43118 pi-work serve --config /srv/pi-work/lab.yaml
```

按 `Ctrl-C` 或发送 `SIGTERM` 会清理当前 Agent Run 并关闭 Controller，但不会暗中终止独立 Managed Process。`pi.provider/model` 为 `null` 时继承普通 Pi 的默认模型；Pi 必须已经配置可用模型与凭据。否则设计页面明确报错并提供重试，草稿和消息不会丢失。

### `pi-work status`

```bash
pi-work status [--config FILE] [--json]
```

查询运行中的服务，输出系统 revision、队列、Goal 摘要、当前 Agent Run、审批数和 Managed Process 槽。输出总是 JSON，`--json` 用于明确表达脚本用途。

```bash
pi-work status --json
```

如果服务未启动、端口不匹配或 token 不可读，命令会失败。只想知道预期 URL 时使用 `pi-work open`。

### `pi-work doctor`

```bash
pi-work doctor [--config FILE] [--quick] [--json]
```

完整检查包括：

- Node 24、npm 和锁文件；
- Pi 精确版本及 RPC/Extension 能力；
- `prlimit`、bubblewrap 能力和真实挂载隔离；
- 可选 Chrome/Chromium；
- token 权限、状态修复、单 Agent 策略、Core Goal 门禁和磁盘空间。

```bash
pi-work doctor
pi-work doctor --quick --json
```

`--quick` 跳过真实 Pi RPC、resource limit 和沙箱探针，相应项目显示 `WARN`；它适合快速诊断，不能代替发布前完整检查。`--json` 输出完整结构化报告。整体为 `FAIL` 时退出码非零。`doctor` 会先初始化并修复选定状态目录。

### `pi-work stop`

```bash
pi-work stop [--config FILE] [--keep-process|--stop-process]
```

命令从选定 stateDir 的 `service.json` 读取 PID 和进程启动时间，只向身份仍匹配的 Controller 发送信号。

没有 Managed Process 时：

```bash
pi-work stop
```

有 Managed Process 时必须明确选择一个策略：

```bash
pi-work stop --keep-process
pi-work stop --stop-process
```

- `--keep-process`：停止 Controller，保留长期任务；以后重启同一配置会核验 PID、启动时间和 PGID 后恢复监视。
- `--stop-process`：先通过 API 停止整个 Managed Process 进程组，再停止 Controller。

两个参数互斥。命令不会停止另一份配置对应的实例。

### `pi-work config`

当前子命令只有 `effective`：

```bash
pi-work config effective [--config FILE] [--redact]
```

它按以下顺序生成配置：包内默认值、用户 YAML、受支持的 `PI_WORK_*` 部署覆盖、路径展开，最后执行完整安全校验并输出 JSON。

```bash
pi-work config effective --redact
pi-work config effective --config ./lab.yaml --redact
```

`--redact` 会隐藏 API token 文件路径。命令不读取 token 内容，也不要求服务运行。

帮助入口：

```bash
pi-work config --help
pi-work config effective --help
```

### `pi-work goal`

查看 Goal 命令索引：

```bash
pi-work goal --help
pi-work goal help new
```

#### `goal new`

```bash
pi-work goal new \
  --title TEXT \
  --prompt TEXT \
  --workspace PATH \
  [--background TEXT] \
  [--priority N] \
  [--config FILE]
```

- `--title`：必需，最多 200 字符；
- `--prompt`：必需，描述初始目标或问题；
- `--workspace`：必需，必须是已存在且位于 `paths.workspaceRoot` 下的目录；
- `--background`：可选背景；
- `--priority`：0–100，默认 50。

交互终端会询问缺少的值；非交互执行必须提供 title、prompt 和 workspace。创建后 Goal 为 `DESIGNING`，只会排队 Goal Design，不会直接授权实现。

这里的 `--workspace` 是 CLI/API 兼容入口，所以使用绝对路径且不会自动创建。若希望按配置的根目录自动创建子目录，使用 Web UI 的“新建 Goal”：页面在输入框外显示完整根目录，输入框中只写相对子目录。

#### `goal list`

```bash
pi-work goal list [--state STATE] [--config FILE]
```

不带过滤时列出所有 Goal。`--state` 使用精确状态：`DESIGNING`、`ACTIVE`、`WAITING_HUMAN`、`PAUSED`、`DORMANT`、`SATISFIED`、`ABANDONED` 或 `NEEDS_REVIEW`。

```bash
pi-work goal list --state ACTIVE
```

#### `goal show`

```bash
pi-work goal show <goal-id> [--config FILE]
```

显示一个 Goal 的 lifecycle、priority、revision、活动 Core Goal revision、Direction、Work Item 和 Supervisor Session ID。

#### `goal design`

```bash
pi-work goal design <goal-id> [--config FILE]
```

显示 `draft`（当前 Markdown、revision、来源）、`cycles`（每轮 AI 回复、候选及是否更新草稿）、`messages`（反馈与处理状态）、`status`（QUEUED/RUNNING/FAILED/READY）和失败时的 `error`。这是只读命令；发送消息用 `goal message`。

#### `goal message`

```bash
pi-work goal message <goal-id> \
  --message TEXT \
  [--type GOAL_FEEDBACK|STEER_CURRENT|CONTROL] \
  [--work-item WORK_ITEM_ID] \
  [--config FILE]
```

默认类型为 `GOAL_FEEDBACK`，用于 Goal Design 或排队 Supervisor Review：

Goal Design 仍在排队、回复或停止时，命令会返回 `GOAL_DESIGN_BUSY`，不会保存这条消息或追加任务。请等待回复，或在 Web 设计区打断本轮；停止完成后再发送。

```bash
pi-work goal message <goal-id> --message "增加离线验收条件"
```

`STEER_CURRENT` 用于当前 Worker；`--work-item` 可显式指定当前 Work Item，不指定时服务尝试从 Goal 推断：

```bash
pi-work goal message <goal-id> \
  --type STEER_CURRENT \
  --work-item <work-item-id> \
  --message "不要修改生成目录之外的文件"
```

消息先持久化，再尝试实时投递。即使 steer 成功，它也保持在审计和后续 Review 上下文中。

#### `goal core-save`

```bash
pi-work goal core-save <goal-id> \
  --file FILE \
  [--source USER_CREATED|USER_EDITED|USER_ACCEPTED_SUPERVISOR_CANDIDATE] \
  [--config FILE]
```

读取 UTF-8 Markdown，创建不可变 Core Goal revision。`--source` 默认 `USER_EDITED`。返回值包含 revision 和 SHA-256。保存不会激活，也不会启动 Worker。

#### `goal core-activate`

```bash
pi-work goal core-activate <goal-id> <revision> \
  --sha256 HASH \
  [--config FILE]
```

只有 digest 与保存的 revision 完全一致才会激活。激活是用户授权边界：它创建权限快照，把 Goal 转为 `ACTIVE`，并排队首次 Plan Cycle。

```bash
pi-work goal core-activate <goal-id> 1 --sha256 <core-save返回的64位hash>
```

#### `goal pause`

```bash
pi-work goal pause <goal-id> [--reason TEXT] [--config FILE]
```

转为 `PAUSED`，并尝试终止该 Goal 的当前 Agent Run；不会隐式停止 Managed Process。

`WAITING_HUMAN` 已经是停止状态，不能再叠加暂停。Web 对这两种停止原因只显示一个“恢复任务”按钮。

#### `goal resume`

```bash
pi-work goal resume <goal-id> [--reason TEXT] [--decision continue] [--reviewed-work-item ID] [--config FILE]
```

把允许恢复的 `PAUSED` 或 `WAITING_HUMAN` Goal 转回 `ACTIVE`，保留已有 Goal State，并排队**新一轮** Plan，而不是续写被打断的模型输出。后台先检查正式 Core Goal、工作区冲突、旧 Agent Run 是否退出、相关 Managed Process 是否需要身份复核，以及中断的 Work Item 是否需要人工检查。检查失败时状态和队列不变。

如果 AI 提了问题，先在 Web 的“回答当前问题”输入框保存回答，再恢复；回答会绑定到本轮问题。若 AI 提议完成/放弃而你要继续研究，使用 `--decision continue` 明确表达决定。若当前 Work Item 中断且处于 `NEEDS_REVIEW`，先查看该 Work Item 和恢复记录，确认副作用后用 `--reviewed-work-item <当前 Work Item ID>` 表示已人工复核。正常运行的独立 Managed Process 本身不会阻止恢复。

#### `goal abort`

```bash
pi-work goal abort <goal-id> [--reason TEXT] [--config FILE]
```

立即中断当前 Agent Run，并把 Goal 转为 `NEEDS_REVIEW`。Managed Process 仍需单独决定。

#### `goal abandon`

```bash
pi-work goal abandon <goal-id> [--reason TEXT] [--config FILE]
```

把允许转换的 Goal 关闭为 `ABANDONED` 并终止当前 Agent Run。`ABANDONED` 是不可恢复的终态，不允许 reopen。

放弃本身保留文件和历史。若要永久删除，请在 Web 中打开这个已放弃目标的详情，点击 **永久删除目标及文件**；下方有完整说明。

#### `goal reopen`

```bash
pi-work goal reopen <goal-id> [--reason TEXT] [--config FILE]
```

把允许转换的 `SATISFIED`、`DORMANT` 或 `NEEDS_REVIEW` Goal 重新置为 `ACTIVE` 并排队规划。非法或重复状态转换会失败，不会静默重写状态。

所有控制命令的默认 reason 是 `CLI <action>`；建议在人工操作时提供明确原因。

### `pi-work supervisor`

```bash
pi-work supervisor <goal-id> [--message TEXT] [--config FILE]
```

向 Goal 写入一条 durable feedback 并排队 Supervisor cycle。没有 `--message` 时使用“依据最新权威状态运行 Supervisor cycle”的默认说明。

```bash
pi-work supervisor <goal-id> --message "重新评估失败的验证"
```

命令返回已接受的消息，不会阻塞等待 cycle 完成。用 `status`、`goal show` 和 `logs` 观察后续结果。

### `pi-work approvals` 与 `pi-work approval`

列出审批：

```bash
pi-work approvals [--state STATE] [--goal GOAL_ID] [--config FILE]
```

状态包括 `PENDING`、`APPROVED`、`DENIED`、`EXPIRED` 和 `CANCELLED`。

**人工审批没有等待期限**。`permissions.approvals.defaultTtlMinutes` 固定为 `0`，表示无限等待，不是立即过期。加载旧配置也会自动采用这一规则，重装时会把该配置写为零。服务启动时，仍为 `PENDING` 的旧请求会取消原截止时间；历史 `EXPIRED` 请求不会自动复活，旧的已批准授权仍保留原有边界。

Web 审批箱提供四种选择：

| 选项 | 含义 |
| --- | --- |
| **This time（仅下个 Worker 执行一次）** | 只给**批准后新建**的下一个 Worker 一次执行该动作的机会，绑定该 Work Item，不给旧 Worker，也不传给更后面的 Worker。 |
| **Always in this Goal（当前 Goal 内始终允许）** | 让此 Goal 后续 Worker 持续复用本次申请的精确资源、动作和范围，不是全局放行，也不是允许该项目做所有操作。 |
| **Reject（拒绝）** | 拒绝本次申请，不产生权限。 |
| **Reject because…（拒绝并说明原因）** | 拒绝并说明原因或替代方案；Supervisor 和后续 Worker 都会收到你的说明。 |

没有时间段授权选项。一次授权在受保护的执行尝试**之前**持久化记为已使用，避免失败、取消或崩溃后重复付款、发布等操作；再次尝试需要重新申请。被绑定的 Worker 即使没有使用，也不会把它传给后续 Worker。浏览器只检查 URL、不发请求时不消费网络授权；真正的浏览器请求不能把一次授权用于重复或后台请求。一次受控 Web/Git 操作内部的多次权限校验共用同一次执行机会。例如，Goal 内 always 的 Git push 审批仍然绑定精确 commit，新的 commit 需要新的审批。

每个新 Worker 都会收到当前 Goal 的待审批 ID、范围和原因，以及每种范围的最新决定；应在 Handoff 引用已有待审批 ID，继续其他不依赖审批的工作。后端会原子去重等价的待审批请求，允许同一 Goal 的不同 Work Item 复用，但禁止跨 Goal 引用。拒绝原因用于调整方案，不是绕过 Brief 或安全规则的授权。

历史 `EXPIRED` 审批仍默认收起，点击小三角或标题可查看；列表刷新和切换语言会保留已展开状态，整页重新加载则默认收起。旧授权过期不会补执行操作或恢复已停止的 Goal。

当前没有单条审批删除命令/API。不要手动删除审批 JSON 或索引：Handoff 和审计记录会引用审批 ID，缺失记录可能导致查询或 Handoff 提交失败。永久删除已放弃 Goal 时，其审批会与其他归属记录一起清理。

```bash
pi-work approvals --state PENDING
pi-work approvals --goal <goal-id>
```

批准一项：

```bash
pi-work approval approve <approval-id> [--once | --always] [--comment TEXT] [--config FILE]
```

拒绝一项：

```bash
pi-work approval deny <approval-id> [--because TEXT] [--comment TEXT] [--config FILE]
```

例子：

```bash
pi-work approval approve <approval-id> --once
pi-work approval approve <approval-id> --always
pi-work approval deny <approval-id>
pi-work approval deny <approval-id> --because "不要上传项目源代码，请改用公开资料"
```

不指定时默认为 `--once`，不能与 `--always` 同时使用。`--because` 必须非空，最多 2,000 字符；`--comment` 是可选审计说明，也会提供给 Agent。Approval 是未来权限：不会补执行旧调用、恢复旧 Worker 或自动恢复已停止的 Goal。每项决定都会持久化并排队 Supervisor Review，在 Goal 可运行时安排后续 Work Item。

专属帮助：

```bash
pi-work approval approve --help
pi-work approval deny --help
```

### `pi-work process`

全系统只有一个 Managed Process 槽。查看索引：

```bash
pi-work process --help
```

#### `process status`

```bash
pi-work process status [--config FILE]
```

显示槽 revision、是否占用、活动 job 摘要和身份状态。

#### `process start`

```bash
pi-work process start --file SPEC.json [--config FILE]
```

用户直接启动默认关闭。必须先在配置中明确设置：

```yaml
service:
  userProcessStartEnabled: true
```

spec 格式：

```json
{
  "goalId": "goal_REPLACE_ME",
  "argv": ["/usr/bin/node", "script.mjs"],
  "cwd": "/absolute/path/beneath/the-goal-workspace",
  "purpose": "Run a bounded verification job",
  "hardTimeoutSeconds": 3600,
  "environment": {
    "LANG": "C.UTF-8"
  }
}
```

`cwd` 必须属于指定 Goal workspace；环境变量名必须在 allowlist 中。进程在离线 bubblewrap、只读 workspace、私有 `/tmp` 和专用 artifact 目录中运行，并受硬超时和资源上限约束。

Worker 只有在 Brief 同时给出 `allowManagedProcessStart` 和冻结 constraints 时才能通过内部工具启动，和用户 CLI 开关是两条独立授权路径。

#### `process log`

```bash
pi-work process log \
  [--id PROCESS_ID] \
  [--stream stdout|stderr] \
  [--lines N] \
  [--config FILE]
```

未给 `--id` 时选择活动槽；指定 ID 可读历史任务。默认 `stdout`、200 行，行数被限制在 1–5000，并继续受 `managedProcess.maxLogReadBytes` 限制。

```bash
pi-work process log --id <process-id> --stream stderr --lines 500
```

#### `process stop`

```bash
pi-work process stop [--reason TEXT] [--config FILE]
```

先核验 PID、Linux 启动时间和 PGID，再向整个进程组发送 `SIGTERM`；超过 grace period 后仍存在才发送 `SIGKILL`。身份不匹配会进入 `NEEDS_REVIEW`，不会冒险杀死可能复用 PID 的无关进程。

```bash
pi-work process stop --reason "已经获得足够样本"
```

### `pi-work tui`

```bash
pi-work tui <goal-id|work-item-id|session-id> [--config FILE]
```

Goal ID 或 Supervisor Session ID 打开 Supervisor Session；Work Item ID 或 Worker Session ID 打开对应 Worker Session。

准入条件：

- 当前没有活动 Agent Run；
- Goal 为 `PAUSED`、`DESIGNING` 或 `WAITING_HUMAN`。

TUI 禁用 Workbench Extension、skills、prompt templates 和 context files，防止两个写者并发操作受管 Session。退出后再决定 `resume` 或其他 Goal 控制。

### `pi-work logs`

```bash
pi-work logs [--goal GOAL_ID] [--limit N] [--config FILE]
pi-work logs --console [--follow] [--limit N] [--config FILE]
```

命令先按 `init` 的规则确保状态布局存在，再直接读取落盘 JSONL 事件，不要求服务运行。无 `--goal` 时读取全局事件；指定后读取该 Goal 的审计流。默认返回最新 200 条，`--limit` 必须是正整数，输出总是 JSON。

```bash
pi-work logs --limit 50
pi-work logs --goal <goal-id> --limit 300
pi-work logs --console --limit 100
pi-work logs --console --follow
```

`--console` 读取后台保存的 stdout/stderr，输出纯文本而非 JSON 事件，不会初始化或修改状态。文件为 `stateDir/logs/serve.log`，包含历次后台运行的输出；`--limit` 此时代表行数，默认 200 行，首次历史最多读取 1 MiB。`--follow` 持续显示新增输出，支持文件截断或替换，按 Ctrl-C 只退出查看器，不停止 Controller。`--follow` 必须搭配 `--console`，`--console` 不能搭配 `--goal`。两种日志在 Controller 停止后均可读取。前台控制台输出只显示在原终端，不会写入此文件；后台日志跨次追加，没有自动轮转，请停机后管理保留策略。Managed Process 自身的 stdout/stderr 请使用 `pi-work process log`。

### `pi-work repair`

```bash
pi-work repair [--config FILE] [--json]
```

初始化选定状态布局并扫描全局、Goal、Work Item 的 JSONL，只截断中断写入造成的不完整尾记录。完整历史记录不会重写。输出列出真正发生修复的文件。

```bash
pi-work stop
pi-work repair --json
```

手工 repair 前应停止 Controller，避免正在追加的 writer 与修复并发。

### `pi-work open`

```bash
pi-work open [--config FILE]
```

如果存在 `service.json`，输出其中记录的 URL；否则输出配置的 host/port。命令不会启动图形浏览器，也不会核验记录的 PID 是否仍存活，因此不保证该 URL 当前可达。

```bash
pi-work open
```

点击 Web 页眉的圆形翻译图标，在页面自绘的菜单中选择 **简体中文** 或 **English**。切换只影响界面文字与日期格式，不翻译 Goal 内容、AI 回复、路径或诊断原文；语言偏好保存在浏览器本地，API Token 仍仅保存在当前标签页的 `sessionStorage`。未保存的 Goal Design 草稿和事件连接在切换时保留。

**已连接 / 未连接** 胶囊按钮同时就是 Token 设置入口，不再另列 Token 按钮；两种状态下点击，都可重新输入当前标签页使用的 Token。悬浮或通过键盘聚焦可查看控制服务地址、身份验证结果、最近成功连接时间及失败原因，绝不显示 Token 内容。这里更改的是浏览器使用的凭据，不会轮换服务端 Token。“已连接”代表本地 Controller API 已通过验证，不代表模型提供方已经就绪。验证失败或事件连接断开显示“未连接”，恢复已认证事件流后恢复“已连接”。

手机上品牌、主导航、连接按钮和两个图标按钮保持在同一行，窄屏缩小间距与字号，已验证中英文 320px 及以上宽度；菜单选项仍保留较大的触摸区域。紧凑的待审批数字过长时可能省略，系统页仍显示精确总数。浏览器标签页使用与页面一致的绿色 π 图标。

#### 工作台导航

页面第一行的 **目标 / 进程 / 系统** 是主分区。点击 **目标** 查看所有目标卡片：标题、状态、初始目标摘要、项目目录、生效 Core Goal 版本和待审批数。**新建 Goal** 也在这里。审批不再是顶部独立入口；顶部的全局待审批数字位于 **系统** 旁。

点击一张卡片后，顶部主导航保留，其余区域变为这个目标的独立详情。**返回所有目标**、目标名字、状态、ID 与简要版本数据集中在左侧导航上方，不再占用横跨页面的第二行；右侧直接显示所选栏目。这里的目标记录版本、生效 Core Goal 版本和状态文档版本不是软件版本。目标 ID 过长时省略显示，悬停可查看完整值，原文仍可选择复制。

左侧导航只切换右侧对应栏目：

| 栏目 | 内容与操作 |
| --- | --- |
| 01 Core Goal 与设计 | 设计草稿、AI 讨论、保存草稿与完成设计；研究开始后查看生效正文、编辑并保存新版本、查看和激活历史版本，设计对话保留为可展开的只读历史 |
| 02 审批 | 只显示此目标的待审批与授权历史，待处理申请在前；支持仅下个 Worker 一次、当前 Goal 内始终允许、拒绝、拒绝并说明原因，编号旁显示本目标待审批数 |
| 03 状态与留言 | 当前状态、停止原因、暂停/恢复等任务控制、Goal State 文档、回答当前问题或给 Agent 留言、留言记录；只有已放弃目标在这里显示永久删除按钮 |
| 04 方向修订 | 当前及历史方向、失败次数、相关规划/复核记录；点击查看原始详情 |
| 05 工作与历史 | Work Item 简报、Handoff、权限/预算详情、上下文引用及 Supervisor 规划与复核历史 |
| 06 日志 | 仅此目标最近 200 条结构化事件，点击查看原始数据；读取此目标当前或历史受管进程的 stdout/stderr 末尾输出 |

设计中的目标默认进入 **Core Goal 与设计**，其他目标默认进入 **状态与留言**。这是同一页面内的局部刷新，不额外打开一串长页面。地址栏保存目标和栏目位置，支持浏览器后退/前进，以及刷新后回到原栏目。栏目切换、语言切换和实时数据更新保留当前页内存中的未保存草稿及留言；**整页刷新或关闭页面仍会丢失未保存文字**，重要内容请先保存。

**审批** 必须进入对应目标的 **02 栏** 处理。页面按 Goal 请求并再次检查归属，不混排其他目标的申请，授权仍只限当前目标与本次精确范围；批准不会自动恢复目标。历史已过期记录默认收起，刷新或切换语言保留已展开状态。**进程** 仍按目标分组，当前受管进程显示在所属组中，不会又重复列为历史；可查看详情、读取 stdout/stderr，或安全停止当前进程组。分组标题可以直接进入该目标。

窄屏下，目标信息和可横向滚动的栏目栏会移到面板上方。左右滑动栏目栏可找到其他栏目；切换目标或栏目时会自动露出当前栏目，不会因此滚动正文。

**系统** 总览新增 **待审批** 数量，与顶部系统标签旁的数字一致，只统计仍为 PENDING 的请求。下方“待审批目标”按目标列出数量，点击直接进入该目标的 02 栏；系统页本身不提供跨目标审批按钮。旧地址 `#approvals` 会转到系统汇总。全局槽位、运行信息、最近系统事件和 OpenAPI 链接仍保留。目标里的日志使用目标专属事件流，不会混入其他目标的事件；不是 Pi 原始会话全文。

#### Goal Design 控制

在 Goal Design 讨论研究范围时，一次只能等待一轮 AI 回复：排队、回复、修改草稿或停止期间，“发送给 AI 并更新草稿”不可点击。输入框仍可编辑，实时刷新不会丢弃输入。后端同样拒绝忙碌期间追加消息，不会因此产生额外设计队列。

点击“打断 AI 思考和编辑”可取消排队中的设计轮，或中止当前设计 AI，并取消此 Goal 其他尚未执行的设计任务。停止期间不能重新发送；停止完成后会显示“本轮 AI 已打断”，可修改输入后发送，或手动点击“重试 AI 设计”。已保存草稿、对话及本页未保存编辑会保留，被打断的迟到回复不会覆盖草稿；不会自动重试、放弃 Goal 或启动研究。关闭页面仍会丢失仅保存在本页的未保存编辑。

#### 主题

页眉的圆形调色盘图标展开 **浅色 / 深色 / 跟随系统** 自绘菜单，默认跟随系统；在跟随模式下，系统外观变化会即时生效。手动选浅色或深色后，不会被系统外观覆盖。主题同时覆盖正文、编辑框、审批、日志、对话框和通知；切换主题不会重新加载目标或丢弃未保存输入。

页眉控件统一为连接指示器的胶囊形状和高度，主题、语言采用圆形图标按钮。点击或悬浮可展开页面绘制的菜单，触屏点击展开，当前选项有勾选标记。点击可固定悬浮菜单，选择、点外部或按 Esc 后关闭。键盘可用 Enter/空格或上下方向键展开，用方向键、Home/End 移动，Enter/空格确认，Esc 或 Tab 离开。悬浮不会抢走编辑框焦点；菜单跟随当前主题并保持在屏幕内，不使用系统原生选择弹窗，也不下载图片或引入图标依赖。

选择保存在当前浏览器来源的 `localStorage` 中，刷新后保留，同源的其他标签页会同步；不写入 pi-work 系统配置，也不改变其他设备的偏好。清除浏览器的站点数据也会清除这项偏好。

### `pi-work uninstall`

```bash
pi-work uninstall [options]
```

可在任意目录运行，不需要源码目录。它从当前安装包和安装收据定位 Pi executable、Pi agent profile、npm prefix、配置及状态路径。

常规卸载：

```bash
pi-work uninstall
```

默认移除 Pi Package 注册、Workbench npm 包和有效 ownership marker 下的可重建 cache，保留配置、Goal 数据、state/log 和 workspace。

选项：

| 参数 | 作用 |
|---|---|
| `--stop-service` | 明确同意安全停止占用该 npm 安装包的所有已核验服务和当前 AI Run；不含 Managed Process |
| `--stop-process` | 还明确同意停止占用该安装包的 Managed Process 及其服务 |
| `--purge-data` | 删除精确且已认领的 data/state/cache；必须同时使用 `--yes` |
| `--restore-pi-profile` | 恢复首次安装基线并清除其后新增路径（`--replace` 保留此基线）；必须使用 `--yes`，仅建议隔离测试环境 |
| `--yes` | 确认上述强清理操作 |
| `--pi FILE` | 损坏安装恢复时覆盖 Pi executable |
| `--pi-home DIR` | 损坏安装恢复时指定含 `bin/pi` 的目录或 executable |
| `--pi-agent-dir DIR` | 损坏安装恢复时覆盖 Pi profile |
| `--prefix DIR` | 损坏安装恢复时覆盖 npm prefix |
| `--config FILE` | 选择要卸载的配置/stateDir |

安全规则：

- 包内原子屏障先阻止新的 CLI/Controller 启动；
- 先核验所有使用该包的 Controller 和标记进程，再取得全部停止授权，之后才开始安全停止；
- 未给显式停止选项时，交互终端会询问，非交互环境会拒绝；`--yes` 单独使用不授权停止；
- TUI/其他 CLI、不可核验服务或孤立 Managed Process 会使卸载直接拒绝，不会被强杀；
- 进程组没有在有界等待期内完全消失时拒绝删除包。

隔离测试环境的完整清理：

```bash
pi-work uninstall \
  --stop-process \
  --purge-data \
  --restore-pi-profile \
  --yes
```

更多恢复细节见[安装与卸载](installation.zh-CN.md)。

### `pi-work help` 与 `pi-work version`

```bash
pi-work help [COMMAND [SUBCOMMAND]]
pi-work COMMAND [SUBCOMMAND] --help
pi-work version
pi-work --version
pi-work -V
```

`version` 只输出 semantic version，适合脚本和支持报告。`help` 未指定主题时显示所有一级命令；未知主题返回非零并引导回总帮助。

## 从零完成一个 Goal：完整教程

以下教程假设已经用 `./scripts/install.sh` 安装，`pi` 和 `pi-work` 都在当前 PATH 中。命令中的 `<...>` 需要替换为前一步真实输出。

### 第 1 步：先看帮助并确认初始化

```bash
pi-work --help
pi-work init --help
pi-work init
```

安装器通常已经初始化；重复运行是安全的。检查实际路径：

```bash
pi-work config effective --redact
```

确认 `paths.workspaceRoot`、Pi executable、data/state/cache 和端口符合预期。

### 第 2 步：配置模型并运行 doctor

如果普通 Pi 已配置可用的默认模型，Workbench 配置中的 `pi.provider` 和 `pi.model` 可以保留为 `null` 以继承默认值。只有需要指定不同模型时，才编辑 `~/.config/pi-work/config.yaml`，填入 Pi 已能使用的 provider/model：

```yaml
pi:
  provider: "your-provider"
  model: "your-model"
```

Workbench 不复制模型密钥；认证继续由 Pi 管理。验证：

```bash
pi-work doctor
```

必须处理所有 `FAIL`。浏览器被禁用或未安装时可以是相关 `WARN`，但无人值守执行需要 Pi RPC 和 bubblewrap 检查通过。

### 第 3 步：启动服务并登录 UI

终端 A：

```bash
pi-work serve --front
```

保持它运行。终端 B：

```bash
pi-work open
pi-work status --json
```

直接使用终端 A 启动回显中的 `API Token`。若用了 `--hide-token` 且指定了 `--set-token`，使用自己指定的值；否则从原 `service.tokenFile` 安全读取，默认位置是 `${HOME}/.config/pi-work/api-token`。

在 UI 中点击“设置 API Token”。浏览器仅把 token 放在当前标签页的 `sessionStorage`。健康检查和 OpenAPI 可匿名访问，其余公开 API 需要 bearer token。

### 第 4 步：创建 workspace 和 Goal

使用 Web UI 时，点击“新建 Goal”。页面会显示类似 `/home/alice/pi-workspaces` 的工作区根目录；“项目子目录”填写 `tutorial`。最终目录是 `/home/alice/pi-workspaces/tutorial`，不存在时会自动创建。输入 `/tmp/tutorial`、`../tutorial`、`team//tutorial` 都会被拒绝。

也可以使用 CLI。CLI 保持显式绝对路径语义，所以先创建目录：

```bash
mkdir -p "${HOME}/pi-workspaces/tutorial"

pi-work goal new \
  --title "生成并验证教程产物" \
  --prompt "在工作区生成一个确定性文本产物，并验证内容" \
  --background "全部工作离线完成，不访问外部服务" \
  --workspace "${HOME}/pi-workspaces/tutorial"
```

输出中复制 `id`，例如：

```bash
GOAL_ID=goal_0123456789ABCDEF
```

Goal 此时是 `DESIGNING`。观察设计过程：

```bash
pi-work goal show "${GOAL_ID}"
pi-work goal design "${GOAL_ID}"
pi-work logs --goal "${GOAL_ID}" --limit 100
```

### 第 5 步：给 Goal Design 反馈

推荐直接使用网页：新建 Goal 后，页面展示一个已带入初始目标的可编辑 Core Goal Markdown 草稿，以及“设计对话”。你可以直接改 Markdown 并点击“保存草稿”，也可以在“给 AI 发消息”处描述修改。发送前会保存当前编辑；AI 每轮显示回复并更新整份草稿。可连续多轮回答问题、缩小范围和补充验收条件。

AI 正在运行时可以继续留言，消息会留给下一安全轮次。失败时显示原因并保留所有内容；修好 Pi 配置/凭据后点击“重试 AI 设计”。若 AI 回复晚到而你已保存新版，旧候选会留在对话里，但不覆盖你的编辑；可复制合并，或明确点击“采用此 AI 候选”。网页刷新事件也不会自动清掉未保存的草稿或正在输入的消息。

如果候选不够明确：

```bash
pi-work goal message "${GOAL_ID}" \
  --type GOAL_FEEDBACK \
  --message "验收必须包含文件路径、精确内容和一个本地复验命令"
```

等待下一次 Goal Design cycle，然后再次运行：

```bash
pi-work goal design "${GOAL_ID}"
```

### 第 6 步：保存用户认可的 Core Goal

网页路径：检查当前草稿中的目标、范围、排除事项、产物和验收/停止条件，点击“保存草稿”。草稿是可修改的设计材料，保存并不会创建 Worker。等当前 AI 轮次完成后，点击“完成设计并开始研究”并确认；它会保存不可变的正式 Core Goal revision、激活该版本并启动首次规划。走这条路径可直接跳到第 8 步，不必复制到文件或再运行 CLI。

以下是等价的显式文件/CLI 路径，适用于喜欢在自己的编辑器里修改 Markdown 的用户：

把候选复制到 `${HOME}/pi-workspaces/tutorial/core-goal.md` 并编辑成类似：

```markdown
# Core Goal

## Outcome

在工作区创建 `result.txt`，内容精确为 `tutorial-ok` 加一个换行。

## Constraints

- 全程离线。
- 不修改 `result.txt` 和必要验证文件之外的内容。

## Acceptance

- `result.txt` 存在。
- `node -e` 或等价本地命令验证其字节内容为 `tutorial-ok\n`。
- Handoff 记录执行命令和观察结果。
```

保存 revision：

```bash
pi-work goal core-save "${GOAL_ID}" \
  --file "${HOME}/pi-workspaces/tutorial/core-goal.md" \
  --source USER_EDITED
```

从输出复制 `revision` 和 `sha256`：

```bash
CORE_REVISION=1
CORE_SHA256='REPLACE_WITH_64_CHARACTER_HASH'
```

### 第 7 步：显式激活

```bash
pi-work goal core-activate "${GOAL_ID}" "${CORE_REVISION}" \
  --sha256 "${CORE_SHA256}"
```

激活后才会进入 `ACTIVE` 并排队 Plan。Supervisor 每次 Plan/Review 都必须重新读取当前 Core Goal；如果用户激活新版，基于旧 revision 的决策会被拒绝。

### 第 8 步：观察 Plan → Worker → Handoff → Review

```bash
pi-work status --json
pi-work goal show "${GOAL_ID}"
pi-work logs --goal "${GOAL_ID}" --limit 200
```

UI 会显示 Direction、Work Item Brief、Worker Session、Handoff、Context Refs 和 Review。系统只有一个 Agent Run 槽，所以 Supervisor 与 Worker 串行执行。

如果 `goal show` 的 `activeWorkItemId` 有值，可在确有必要时 steer：

```bash
WORK_ITEM_ID=work_item_REPLACE_ME

pi-work goal message "${GOAL_ID}" \
  --type STEER_CURRENT \
  --work-item "${WORK_ITEM_ID}" \
  --message "验证时请报告实际读取到的字节数"
```

### 第 9 步：处理 Approval

查看待处理项：

```bash
pi-work approvals --state PENDING --goal "${GOAL_ID}"
```

逐项判断精确 scope。批准：

```bash
pi-work approval approve <approval-id> \
  --once --comment "只允许批准后新建的下一个 Worker 尝试一次"
```

或拒绝：

```bash
pi-work approval deny <approval-id> \
  --because "该访问不属于 Core Goal，请改用公开资料"
```

你可以等到有空时再决定。仅当同一精确范围需要在此 Goal 中持续授权时，才改用 `--always`。批准不补执行原调用；Supervisor 会收到决定和原因，据此安排未来 Work Item。暂停或等待人工的 Goal 仍须满足恢复条件后才能运行。

### 第 10 步：人工暂停和 TUI 检查（可选）

```bash
pi-work goal pause "${GOAL_ID}" --reason "人工查看 Session"
pi-work tui "${GOAL_ID}"
pi-work goal resume "${GOAL_ID}" --reason "人工检查完成"
```

如果仍有活动 Agent Run，TUI 会拒绝；等待 pause/abort 清理完成后再试。

### 第 11 步：Managed Process（可选高级步骤）

普通教程不需要长期进程。如果确实需要，并已经显式启用用户启动接口，可根据 `examples/process-spec.example.json` 创建 spec：

```bash
pi-work process start --file ./process-spec.json
pi-work process status
pi-work process log --stream stdout --lines 200
pi-work process stop --reason "教程长期任务完成"
```

第二个进程会因唯一槽已占用而被拒绝。

### 第 12 步：检查结果并安全停止

```bash
pi-work goal show "${GOAL_ID}"
pi-work logs --goal "${GOAL_ID}" --limit 300
pi-work process status
```

没有 Managed Process 时：

```bash
pi-work stop
```

如果槽仍占用，明确选择保留或停止：

```bash
pi-work stop --keep-process
# 或
pi-work stop --stop-process
```

以后继续工作时重新运行 `pi-work serve`。如果不再需要软件，使用 `pi-work uninstall`；默认保留教程 Goal 和日志。

## 运行时概念和安全边界

### Core Goal、Direction、Work Item 与 Handoff

Core Goal revision 只能由用户保存和激活。Supervisor 每次最多暂存一个 Direction、更新一次完整 Goal State，并创建一个 Work Item 或提交一个非 Work Item 决策。

Work Item Brief 是一次 Worker Run 的冻结边界，包含角色、scope、exclusions、退出条件、Context Ref、capability、预算和 Managed Process 许可。每个 Work Item 有独立 Pi Session；Worker 看不到 Core Goal 正文，也不能创建下一 Work Item。

Worker 默认预算为 30 个模型轮次、150 次工具调用、3,600 秒（60 分钟），`tokenLimit: null`。每个 Goal 每个 UTC 日最多执行 25 个自动 Supervisor Cycle，累计上限仍为 50 个。Cycle 指 Supervisor 的规划/复核轮次，不是 Worker 的模型轮次。重装会迁移已知旧默认值（15 轮、100 次调用、1,800 秒、每天 20 个 Cycle），其他自定义值保留。修改配置后须重启 Controller；已有 Goal 的后续 Work Item 使用新默认值，已完成的 Work Item 保留当时预算，Goal 已用次数不清零。Brief 可以申请更小的单次 Worker 预算，不能超过配置上限。

Supervisor 和 Worker 默认都启用 Pi 自动上下文压缩。同一个 Session 内的执行历史变长时，Pi 可将旧消息总结后继续运行；context hook 仍会在每次模型调用前注入当前任务、Goal State 和权限。新 Work Item 依旧使用新 Worker Session。Pi 的压缩阈值由其模型窗口及 Pi 设置控制，`context.reserveOutputTokens` 只用于 pi-work 自身的输入投影，不是模型最大输出参数。自动压缩会产生模型调用，摘要可能省略细节；核对证据时仍应使用原始 Session、Handoff 和 Context Ref。

Worker 结束前必须原子提交 Handoff，区分观察、推断、未验证与反证，并记录失败尝试、阻塞、Approval、Context/Artifact、外部副作用和待清理资源。

Handoff 发布成功且 Review 持久化入队，Worker 就完成了，不需要再让模型写一轮结束语。随后的 Pi 进程清理使用独立的短暂等待时间，不算新的工作轮次；交接前的真实超限和人工停止仍然有效。失败处理和升级行为见 [Worker 完成与 Review 调度](review-scheduling.zh-CN.md#worker-何时算完成)。

### Context Ref

长工具输出、日志、截图、研究材料和恢复报告会对象化为 Context Ref。常驻上下文只携带摘要、大小、哈希和引用，需要时再有界分块打开。Context 内容是证据数据，不会因为被引用就获得更高权限；外部网页始终视为不可信来源。

### Web fetch、search 与浏览器

这些是 Worker 工具，不是 `pi-work` CLI 子命令；浏览器还要求配置启用且角色允许。完整示例和审批规则见 [Web 与 Git 审批策略](network-policy.zh-CN.md)：

- `web-cli-fetch` / `web_cli_fetch`：有界 HTTP(S) 文本/JSON 读取，支持 GET/HEAD/POST 等方法；
- `web-cli-search` / `web_cli_search`：通过明确搜索 endpoint 获取结果；
- `browser_navigate`、`browser_structure`、`browser_screenshot`；
- `browser_click`、`browser_input`；
- `web_download`：审批后保存到明确的新文件路径；
- `git_clone`、`git_fetch`、`git_pull`、`git_push`：独立审批的受控 HTTP(S) Git 操作。

Git clone/fetch 支持分支及 tag，可用完整 SHA-1 `commit` 固定提交，在改动项目目录前校验。省略 `commit` 时可复用 Worker 权限快照中唯一有效的已有固定 SHA；显式 `null` 选择不固定提交的范围。升级后已有目标及固定 SHA 审批仍可使用。被旧问题停住的目标，在当前人工问题下回答复用原批准后恢复即可，无须批准旧版错误产生的更宽待审批。详见 [Git 策略及升级说明](network-policy.zh-CN.md#git-是独立策略)。

公开读取、普通搜索及不含敏感信息的只读 POST 默认放行。敏感传输、付款/发布/删除等外部更改、内网（包括中间重定向）和文件下载需要相应审批；管理端口禁止一般 Agent 工具访问。Git 下载与 push 分开审批；本地 Git 仍走离线 Shell。审批只用于未来 Run，不会自动补执行当前调用。

### API

运行时 OpenAPI：

```text
GET /api/v1/openapi.yaml
```

所有修改接口要求 `Idempotency-Key`；有并发风险的资源使用 `If-Match` revision。事件使用 SSE，并支持 `Last-Event-ID` 续接。CLI 自动处理本地 token 和修改请求的随机 idempotency key。

## 常见问题

### Help 是否要求配置文件已经存在？

Help 不会读取配置。若 `pi-work init --help` 报配置错误，说明运行的不是本版本；先执行 `pi-work --version` 并检查 PATH 中是否有旧安装。

### `INTERNAL_ERROR: Pi Workbench service is not reachable`

确认对应配置的 `pi-work serve` 正在运行，并核对：

```bash
pi-work open --config /path/to/config.yaml
pi-work config effective --config /path/to/config.yaml --redact
```

### Goal 创建后为什么没有 Worker？

新 Goal 必须先完成 Goal Design，再由用户点击“完成设计并开始研究”，或显式执行 `core-save` 和 `core-activate`。只有激活后的 revision 才授权 Plan/Worker 流程。“保存草稿”不授权执行。

### 工作区为什么不能复用？

一个工作区在 Goal 存在期间归它独占，单纯 ABANDONED/SATISFIED 不会释放。相同目录、符号链接别名及父子重叠都拒绝，防止两个 Goal 混写文件。只有通过详情中的永久删除功能清理已放弃目标，才会释放路径。已有历史中的目录冲突不会自动迁移或删除文件。

### 如何彻底删除一个项目？

1. 先对目标执行“永久放弃 Goal”。其他状态没有删除按钮，后端也会明确拒绝，提示“请先放弃该目标”。
2. 等当前 Agent 和工具请求停止，在该已放弃目标的详情中点击“永久删除目标及文件”。
3. 阅读一次确认中的完整项目路径和清理范围，再确认。此操作不可撤销，不进入回收站。

清理规则固定，不需要逐项勾选：

- 删除整个项目目录，包括原有文件、Git 历史、依赖和构建产物。目录内指向外部的符号链接只删除链接，不删除外部内容。
- 删除该目标的对话、Core Goal、规划、Handoff、审批、Pi 会话、Context 内容、日志和索引，以及可归属的请求结果缓存。
- 删除该目标的浏览器 profile、受管进程产物和临时目录、可归属的 Run 临时目录（包括新版 Git 临时文件）。
- 对仍在运行且身份可核验的该目标受管进程，先停止并确认退出再清理。其他目标的进程不停止。
- **不删除项目外的用户文件**，即使它曾获批被该目标修改；也不回滚远程 Git push 等外部操作。不删除 Pi 安装、pi-work 配置、API Token、其他目标或系统共享缓存。

成功后目标及其记录从工作台消失，工作区路径可重新使用；仅留下包含目标 ID 的最小系统删除审计和删除请求回执。多个页面会通过事件同步清除该目标。

遇到路径被替换、目录重叠、嵌套挂载、进程身份不明或其他会话仍占用目录时，拒绝继续删除，不提供强制跳过。磁盘错误可能使清理只完成一部分：界面不会报告成功，目标及清理进度仍保留；修复原因后点击同一按钮重试。重试不会删除替换到原路径上的新目录。

升级并重新启动服务后，刷新工作台页面即可使用；已有的 ABANDONED 目标不必重建，也不必修改配置。旧版 Git 异常退出可能遗留没有归属标记的共享 `/tmp/pi-work-git-*` 目录；不会凭名称猜测删除。无法归属的共享缓存元数据同样保留。

### “永久放弃”能当成完成设计吗？

不能。它是不可恢复的 ABANDONED 终态，会停止该 Goal 后续任务，但保留只读草稿、对话、历史和产物。继续共同设计目标用聊天；开始研究用“完成设计并开始研究”；研究开始后暂时离开可用“暂停”。

### `pi-work stop` 为什么要求额外选项？

因为 Managed Process 独立于 Controller。Workbench 不替用户猜测长期任务应继续还是终止；请明确使用 `--keep-process` 或 `--stop-process`。

### 卸载为什么报告另一个 pi-work 进程？

同一 npm 包仍在被其他配置使用。先根据错误中的 PID/配置线索，使用那套配置执行：

```bash
pi-work stop --config /path/to/other.yaml --stop-process
```

确认相关实例全部停止后再卸载。不要直接删除 npm 包目录。

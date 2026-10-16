# 运维与恢复

[English](operations.md) | 简体中文 · [文档目录](README.zh-CN.md)

本文说明已安装实例的日常检查、安全停止、备份和故障恢复。

[返回 README](../README.zh-CN.md) · [用户指南](user-guide.zh-CN.md) · [安装与卸载](installation.zh-CN.md)

## 日常检查

```bash
pi-work status --json
pi-work doctor
pi-work logs --limit 200
pi-work logs --console --limit 100
```

`doctor` 的 `PASS/WARN/FAIL` 检查包括 Node、npm、lockfile、Pi 精确版本、Pi RPC/Extension 能力、`prlimit`、bubblewrap、实际挂载隔离、Chrome、token 权限、状态修复、单 Agent 策略、Core Goal 门禁与磁盘空间。`--quick` 跳过真实 RPC 和沙箱探针，只适合快速诊断。

机器可读报告：

```bash
pi-work doctor --json
```

## 状态与日志位置

默认：

- 数据与实体：`~/.local/share/pi-work/`
- 服务锁、临时目录和日志：`~/.local/state/pi-work/`
- 可重建缓存：`~/.cache/pi-work/`
- Controller PID/启动身份：`~/.local/state/pi-work/service.json`
- 后台 Controller 的 stdout/stderr：`~/.local/state/pi-work/logs/serve.log`（`pi-work logs --console --follow`）
- 全局事件：`~/.local/share/pi-work/events.jsonl`

Goal、Work Item、Context 和 Process 使用独立目录；JSON 状态以临时文件、fsync 与 rename 原子替换，事件为 JSONL 追加。目录中的 `.lock` 是有 owner/heartbeat 的锁目录，不应手工删除。

## 删除已放弃目标

在 Web 详情中使用“永久删除目标及文件”，不要直接删除 workspace 或整个 data/state 目录。详见[用户指南](user-guide.zh-CN.md#如何彻底删除一个项目)。

API 为 `DELETE /api/v1/goals/{goalId}`，需要 Bearer Token、`Idempotency-Key`、当前 Goal revision 的 `If-Match`，以及 JSON `{ "confirmGoalId": "目标ID" }`。非 ABANDONED 状态一律返回 HTTP 409 / `GOAL_NOT_ABANDONED`，不会自动放弃或停止活动目标。确认只授权删除服务根据持久化归属计算的路径，不接受客户端传入删除路径。

删除先检查全部目标目录，核验并停止本目标的受管进程，再移除项目与内部数据。公共 API 请求与清理串行，尚未结束的 Agent 工具请求阻止清理；队列和全局事件使用各自的锁更新，不移除其他 Goal 的记录。旧版 Goal 无须添加标记即可按现有 ID 和记录归属清理；新的 Run 在 Goal 下记录身份。

中断清理的 `stateDir/goal-deletions/<goalId>.json` 保存目标摘要、路径的设备/inode/创建时间身份及已完成项。它独立于待删目录；即使目标记录目录已被删掉，重启后仍会显示待完成清理的目标。不要手工编辑该文件或用一个新项目替换这些目录。重新点击删除可继续；路径身份变化或已删路径重新出现时拒绝。成功后进度文件一并删除。磁盘跨目录删除不是原子事务，已移除的内容不能恢复，请事先备份。

系统共享缓存、无法证明归属的旧临时目录、用户在项目外的文件不清理；不扫描模型上下文推测外部副作用。服务保留最小 `goal.deleted` 系统审计，原目标的结构化事件和实体记录会删除。

## 安全停止

没有 Managed Process：

```bash
pi-work stop --keep-process
```

有 Managed Process 时必须明确选择：

```bash
pi-work stop --keep-process
# 或
pi-work stop --stop-process
```

`--keep-process` 会停止 Controller/Agent Run，而独立 Managed Process 继续运行。重启 Controller 后会通过 PID、Linux `/proc` 启动时间和 PGID 恢复监控。身份不一致时进入 `NEEDS_REVIEW`，不会向可能被 PID 复用的进程发送信号。

`serve` 默认在独立后台运行，启动 CLI 退出后 Controller 仍在运行。请用 `status` 和 `stop` 管理，不要操作启动 CLI 的 PID。`pi-work logs --console --follow` 查看控制台日志，Ctrl-C 只停止查看器；先停掉旧实例，再通过 `serve --front` / `-f` 启动前台实例。现有外部服务包装器必须改为 `serve --front --hide-token`，让其管理真实 Controller。本功能不安装操作系统服务或提供自动重启。

## 崩溃恢复

重新启动：

```bash
pi-work serve
```

启动时会：

1. 修复 JSONL 尾部的半条记录；
2. 只在原 PID 已失效时回收 Agent lease；
3. 核验 Managed Process 身份并恢复 heartbeat/硬超时监控；
4. 对 Worker 未发布 Handoff 的异常退出创建恢复 Context Ref，并排队 Recovery Review；
5. 不自动重放网络、Approval 或其他可能非幂等的工具操作。

可单独运行非破坏性修复：

```bash
pi-work repair --json
```

## 卡住的 Agent Run

先看状态和事件：

```bash
pi-work status --json
pi-work logs --goal <goal-id> --limit 300
```

然后使用 Goal 控制：

```bash
pi-work goal abort <goal-id> --reason "stalled run"
```

abort 通过 Pi RPC 终止 Run，并在关闭阶段清理进程组和每 Run 私有 `/tmp`。不要手工修改 `active-run.json`，否则会破坏 lease 的身份核验。

## Managed Process `NEEDS_REVIEW`

该状态表示记录的 PID、启动时间或 PGID 与系统观察不一致。为了避免杀错进程，自动停止失败关闭。

1. 查看 `pi-work process status` 和 `/proc/<pid>/stat`；
2. 查看对应 Process 目录的 `spec.json`、`state.json`、日志和产物；
3. 确认进程真实身份；
4. 保存需要的产物；
5. 若确实是遗留进程，由操作员在 Workbench 外精确处理该 PGID；
6. 不要盲目删除槽文件，先保留诊断副本。

当前没有“人工认领/强制释放”CLI；见[已知限制](known-limitations.zh-CN.md)。

## 备份

先暂停所有 Goal，确保 Agent slot 为空，并决定停止或等待 Managed Process。然后一致性备份：

- 配置文件；
- 完整 dataDir；
- 完整 stateDir；
- 安装版本与 `pi-work config effective --redact` 输出。

不要只复制正在追加的单个 JSONL 文件，也不要备份正在使用的 Browser profile。恢复到相同 Pi Workbench/Pi 精确版本和相同绝对工作区路径，再运行 `pi-work repair` 与 `pi-work doctor`。

## 磁盘与保留

Context、Session、Process 日志和浏览器截图会增长。当前实现限制单次读取、单工具输出、单进程日志与产物大小，但没有自动历史清理器。定期在 Goal 暂停且无活跃 Run 时备份和归档已完成 Goal。

## Token 轮换

需要给本次进程指定临时 Token 时，先安全停止 Controller，再启动：

```bash
pi-work stop --keep-process
pi-work serve --set-token 'YOUR_LONG_RANDOM_TOKEN'
```

这**不会轮换原文件 Token**：`--set-token` 只在 Controller 退出前优先使用，原文件完全不改，下次不传参数就回到原值。最低 12 位，建议用更长的随机值。前后台启动默认都打印本次有效 Token，可用 `--hide-token` 隐藏，不要公开回显或把真实秘密留在 shell 历史里；后台进程本身不把启动 Token 写入日志。普通本机 CLI、status、stop 和卸载检查通过私有同用户 Unix socket 获取内存中的凭据，并核验 PID/启动身份；运行时 JSON 和临时凭据文件都不存 Token。网页标签应使用本次有效 Token，其他实例不受影响。

永久轮换文件 Token 是另一项操作，不是 `--set-token`。如需为原文件生成新的随机 Token，先停服务、备份并删除精确的 Token 文件，再执行：

```bash
pi-work init
```

StateStore 会生成新的随机 token 并设置 `0600`。所有打开的 UI 标签需要重新输入 token。不要把 token 放进仓库、命令行历史或诊断附件。

## 事件与敏感信息

工具事件只记录摘要、hash 或有界元数据；认证 token 不进入事件。尽管如此，Goal prompt、Brief、Handoff 和 Context 可能包含项目敏感信息，备份与支持包应按源代码同等级保护。

## 更新

当前没有就地 `upgrade` 命令。更新前备份并检查[变更记录](../CHANGELOG.zh-CN.md)；在新版源码中执行 `./scripts/install.sh`，确认卸载旧版再安装。运行中的服务、AI Run 和 Managed Process 分别需要安全停止授权；共享卸载器核验所有使用同一 npm 包的实例，未获同意或无法核验时拒绝删除。非交互更新使用 `--replace`，按需另加 `--stop-service` 或 `--stop-process`。也可先运行 `pi-work uninstall` 保留数据，再安装新版。安全停止中断的任务可能需要复核；不要跨 schema 版本直接覆盖安装。详见[安装与卸载](installation.zh-CN.md)。

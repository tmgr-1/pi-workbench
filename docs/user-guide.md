# 使用说明

Pi Workbench 的基本循环是：用户定义并激活 Core Goal，Supervisor 规划一个 Direction 和一个 Work Item，唯一 Worker 执行并提交 Handoff，Supervisor 再 Review。系统不会并行启动多个 Agent。

## 1. 启动与登录 UI

```bash
pi-work serve
```

启动输出包含 UI 地址，默认是 `http://127.0.0.1:43117`。`pi-work open` 只打印当前地址，避免后台程序自行启动 GUI。

读取本地 token：

```bash
cat "${HOME}/.config/pi-work/api-token"
```

在 UI 中点击“设置 API Token”。健康检查和 OpenAPI 可匿名访问；其他公开 API 都需要 bearer token。

## 2. 创建 Goal

先创建位于配置 `paths.workspaceRoot` 之下的工作目录：

```bash
mkdir -p "${HOME}/pi-workspaces/demo"
pi-work goal new \
  --title "生成并验证演示产物" \
  --prompt "在工作区中生成一个确定性的产物，并给出可复验结论" \
  --workspace "${HOME}/pi-workspaces/demo"
```

Goal 初始为 `DESIGNING`。Scheduler 会运行 Goal Design Cycle，Supervisor 只能生成 Core Goal 候选，不能自行保存或激活它。

查看候选与对话：

```bash
pi-work goal design <goal-id>
pi-work goal message <goal-id> --type GOAL_FEEDBACK --message "增加离线验收条件"
```

UI 的 Goal Design 区域会显示最新候选和持久化 feedback。

## 3. 保存和激活 Core Goal

把候选编辑为明确的结果、范围、限制、验收和停止条件。可从模板开始：

```bash
cp examples/core-goal.example.md /tmp/core-goal.md
pi-work goal core-save <goal-id> --file /tmp/core-goal.md --source USER_EDITED
```

保存会创建不可变 revision，不会启动 Worker。查询返回的 SHA-256 用于激活：

```bash
pi-work goal show <goal-id>
pi-work goal core-activate <goal-id> 1 --sha256 <64位hash>
```

激活后 Goal 进入 `ACTIVE`，并排队一次 Plan Cycle。每次 Plan / Review / Recovery Review 都必须在同一 Cycle 内读取当前 Core Goal；若用户中途激活新版，旧决策会以 `CORE_GOAL_REVISION_CHANGED` 被拒绝。

UI 可查看每个 revision、基于旧版创建新 revision，再显式激活。

## 4. Direction、Work Item 与 Handoff

Supervisor 每个决策最多：

- 暂存一个 Direction；
- 更新一次完整 Goal State；
- 创建一个 Work Item，或提交一个非 Work Item 状态决定。

Work Item 的 Brief 是本次 Run 的唯一任务边界，包含角色、scope、exclusions、退出条件、Context Ref、能力、预算和 Managed Process 许可。每个 Work Item 使用独立 Session；Worker 看不到 Core Goal 正文，也不能派生任务。

Worker 正常结束前必须原子提交一个 Handoff。Handoff 区分观察、推断、未验证与反证，列出失败尝试、阻塞、Approval、Context/Artifact 引用、外部副作用和待清理资源。

UI 点击 Work Item ID 可查看完整 Brief、Handoff 和相关 Context Ref。CLI 可用 API 或事件日志检查：

```bash
pi-work logs --goal <goal-id> --limit 200
```

## 5. 给正在执行的工作追加信息

有当前 Work Item 时：

```bash
pi-work goal message <goal-id> \
  --type STEER_CURRENT \
  --work-item <work-item-id> \
  --message "不要修改生成目录之外的文件"
```

系统把消息持久化后尝试通过 Pi RPC steer 投递。投递成功的消息保持 `DELIVERED`，直到下一次 Supervisor Review 把它处理为 `PROCESSED`；因此实时 steer 不会从审计和 Review 上下文中丢失。

没有活动 Worker 时，使用 `GOAL_FEEDBACK` 会排队 Supervisor Review。

## 6. Pause、resume、abort、abandon 与 reopen

```bash
pi-work goal pause <goal-id> --reason "等待人工检查"
pi-work goal resume <goal-id>
pi-work goal abort <goal-id> --reason "立即中断当前 Agent Run"
pi-work goal abandon <goal-id> --reason "不再继续"
pi-work goal reopen <goal-id> --reason "恢复调查"
```

- `pause` / `abort` 会尝试终止该 Goal 当前 Agent Run，但不会隐式停止 Managed Process。
- `resume` 继续既有 Goal State，不清空已知事实。
- `abandon` 永久关闭 Goal；`reopen` 可从 `SATISFIED`、`DORMANT` 或 `NEEDS_REVIEW` 重新进入受控流程。
- `SATISFIED` 默认需要用户确认，Supervisor 只能提出等待人工确认。

具体可用转换由当前状态决定，非法转换返回 revision/lifecycle 冲突。

## 7. Approval

Worker 遇到未知路径、未授权域名或浏览器高风险动作时，请求精确 Approval；原调用立即以 `APPROVAL_REQUIRED` 结束，绝不等待后补，也绝不在批准后自动重放。

```bash
pi-work approvals --state PENDING
pi-work approval approve <approval-id> --comment "允许下一次 Run 读取该精确文件"
pi-work approval deny <approval-id> --comment "不需要此数据"
```

每项 Approval 单独决定，有 TTL，并只生成供后续 Run 使用的新权限快照。批准网络时必须是精确 host/URL 范围；通配域名和全局永久授权被拒绝。

## 8. Context Ref

长工具输出、日志、截图、研究材料和恢复报告会对象化为 Context Ref。模型常驻上下文只含摘要、大小、哈希和引用，需要时再分块打开。UI 的 Context Refs 表可打开最多 128 KiB 的一段内容。

Context 内容是证据数据，不是权限或系统指令。外部网页始终标记为不可信来源。

## 9. Web fetch、search 与浏览器

Worker 可在 Brief 的 `requestedCapabilities` 和冻结权限快照允许时使用：

- `web-cli-fetch` / `web_cli_fetch`：只执行有界 GET；
- `web-cli-search` / `web_cli_search`：通过明确的 HTTP(S) 搜索 endpoint 获取结果；
- `browser_navigate`、`browser_structure`、`browser_screenshot`；
- `browser_click`、`browser_input`。

每次请求都重新解析并固定 DNS，阻止 loopback、私网、链路本地、保留地址和不允许的重定向。访问私网测试服务器必须有完全匹配的显式 Approval。浏览器使用每 Run 独立 profile 和强制 loopback egress proxy。

提交表单、发送、发布、删除、购买、授权、登录状态变化、上传和敏感输入必须 Approval，且当前 Run 不执行该动作。

## 10. Managed Process

长期 fuzz、编译或采集任务只有在 Brief 明确设置 `allowManagedProcessStart` 和约束时才能由 Worker 启动。全系统只有一个槽：

```bash
pi-work process status
pi-work process log --id <process-id> --stream stdout --lines 300
pi-work process stop --reason "已获得足够样本"
```

Managed Process 独立于 Agent Run，具有硬超时、离线 bubblewrap 沙箱、只读工作区、专用可写 artifact 目录、PID/PGID/启动时间身份核验和日志上限。完成后会触发 Supervisor Review。

用户直接启动接口默认关闭。只有把 `service.userProcessStartEnabled` 显式设为 `true` 后，才能使用 `pi-work process start --file spec.json`。

## 11. 人工接管 Pi Session

先确保没有活动 Agent Run，并把 Goal 置于 `PAUSED`、`DESIGNING` 或 `WAITING_HUMAN`：

```bash
pi-work tui <goal-id|work-item-id|session-id>
```

TUI 复用选定 Session，但禁用 Workbench Extension、skills、prompt templates 和 context files，避免两个写者同时操作受管 Session。退出 TUI 后再恢复 Goal。

## 12. API

运行时契约位于 `openapi/openapi.yaml`，服务端地址为：

```text
GET /api/v1/openapi.yaml
```

所有修改接口要求 `Idempotency-Key`；具有并发风险的资源使用 `If-Match` revision。事件使用 SSE，可通过 `Last-Event-ID` 续接。

## 13. 卸载

安装后无需保留源码目录。常规卸载可在任意位置执行：

```bash
pi-work uninstall
```

它会自动定位安装时使用的 Pi、npm prefix 和 agent profile，并保留 Goal 数据。若有其他实例或 Managed Process 正在使用同一安装，命令会拒绝移除；完整选项和恢复入口见 [安装与卸载](installation.md)。

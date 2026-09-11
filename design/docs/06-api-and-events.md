# 本地 API、Agent 工具与事件协议

版本：0.3  
对象：Goal、Core Goal Revision、Supervisor Cycle、Direction、Work Item、Handoff、Approval、Context Ref、Managed Process

## 1. 边界

本地控制服务为Web UI、CLI和本地自动化提供稳定接口。API不提供任意Shell、任意Pi Prompt或绕过Scheduler直接启动Worker的端点。

默认监听`127.0.0.1`，除健康检查和OpenAPI文档外均要求bearer token。V1不提供远程账户体系。

## 2. 通用协议

### 2.1 Content Type

请求和响应使用`application/json`；Markdown正文作为字符串字段返回。事件流使用`text/event-stream`。

### 2.2 幂等

创建Goal、保存或激活Core Goal、发送消息、控制动作、审批决定和Process启动/停止要求：

```http
Idempotency-Key: <client-generated-key>
```

相同key和请求返回原结果；相同key但内容不同返回`409 IDEMPOTENCY_CONFLICT`。

### 2.3 乐观并发

Goal、Core Goal草稿、Goal State、Approval和Process Slot返回revision或ETag。更新可以使用：

```http
If-Match: "17"
```

版本不匹配返回`409 REVISION_CONFLICT`。

### 2.4 错误

```json
{
  "error": {
    "code": "CORE_GOAL_REVISION_CHANGED",
    "message": "Supervisor读取后Core Goal已更新",
    "retryable": true,
    "details": {}
  },
  "requestId": "req_01J..."
}
```

## 3. 路径总览

### 3.1 系统

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/api/v1/health` | 进程健康 |
| GET | `/api/v1/status` | Agent槽、Process槽和系统状态 |
| GET | `/api/v1/openapi.yaml` | OpenAPI |
| GET | `/api/v1/events` | 全局SSE |

### 3.2 Goal与Core Goal

| 方法 | 路径 | 作用 |
|---|---|---|
| POST | `/api/v1/goals` | 创建Goal容器 |
| GET | `/api/v1/goals` | Goal列表 |
| GET | `/api/v1/goals/{goalId}` | Goal详情 |
| POST | `/api/v1/goals/{goalId}/messages` | 发送feedback或steer |
| POST | `/api/v1/goals/{goalId}/control` | pause、resume、abort、abandon |
| GET | `/api/v1/goals/{goalId}/core-goal/revisions` | Core Goal版本列表 |
| POST | `/api/v1/goals/{goalId}/core-goal/revisions` | 用户保存候选版本 |
| GET | `/api/v1/goals/{goalId}/core-goal/revisions/{revision}` | 读取指定版本 |
| POST | `/api/v1/goals/{goalId}/core-goal/revisions/{revision}/activate` | 用户激活版本 |
| GET | `/api/v1/goals/{goalId}/goal-state` | 当前Goal State |
| GET | `/api/v1/goals/{goalId}/directions` | Direction历史 |
| GET | `/api/v1/goals/{goalId}/work-items` | Work Item历史 |
| GET | `/api/v1/goals/{goalId}/events` | Goal事件 |

Core Goal写接口属于用户控制面，不暴露为Supervisor Agent工具。

### 3.3 Work Item与上下文

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/api/v1/work-items/{workItemId}` | Brief、状态和版本 |
| GET | `/api/v1/work-items/{workItemId}/handoff` | Handoff |
| GET | `/api/v1/work-items/{workItemId}/events` | Work Item事件 |
| GET | `/api/v1/goals/{goalId}/contexts` | Context Ref目录 |
| GET | `/api/v1/contexts/{contextId}` | Context元数据 |
| GET | `/api/v1/contexts/{contextId}/content` | 分块读取内容 |

### 3.4 Approval

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/api/v1/approvals` | 跨Goal统一审批箱 |
| GET | `/api/v1/approvals/{approvalId}` | 审批详情 |
| POST | `/api/v1/approvals/{approvalId}/decision` | 用户逐项决定 |

列表默认支持`state=PENDING`。一个决定只作用于一个Approval；批量页面不产生模糊的全局授权。

### 3.5 Managed Process

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/api/v1/process` | 当前全局槽位 |
| POST | `/api/v1/process/start` | 用户可选的显式启动入口 |
| GET | `/api/v1/process/log` | 当前Process日志尾部 |
| POST | `/api/v1/process/stop` | 用户停止当前Process |
| GET | `/api/v1/process/jobs/{processId}` | 历史Process结果 |

Agent调用通过内部工具权限控制，不直接复用用户HTTP身份。

## 4. 创建Goal

```json
{
  "title": "构建个人自主AI工作系统",
  "initialPrompt": "希望AI围绕抽象目标持续研究和实现",
  "background": "系统基于Pi，只在Linux单人使用",
  "workspacePath": "/projects/pi-workbench"
}
```

响应Goal状态为`DESIGNING`，不会自动启动Worker。

## 5. Core Goal版本

用户保存候选：

```json
{
  "markdown": "# Core Goal\n...",
  "source": "USER_EDITED"
}
```

激活：

```json
{
  "expectedSha256": "..."
}
```

激活后返回revision、哈希、权限快照引用和激活时间。旧版本不可覆盖。

## 6. 用户消息

```json
{
  "type": "STEER_CURRENT",
  "content": "不要继续修改解析器，先验证输入格式",
  "targetWorkItemId": "work_01J..."
}
```

类型：

- `STEER_CURRENT`
- `GOAL_FEEDBACK`
- `CONTROL`

Core Goal改变使用版本接口，不通过普通消息直接生效。

## 7. Goal控制

```json
{
  "action": "pause",
  "reason": "用户临时检查现场"
}
```

动作：`pause`、`resume`、`abort`、`abandon`、`reopen`。停止Managed Process使用独立Process接口，不随Goal pause隐式发生。

## 8. Approval

Approval示例：

```json
{
  "id": "approval_01J...",
  "goalId": "goal_01J...",
  "workItemId": "work_01J...",
  "runId": "run_01J...",
  "type": "filesystem.read",
  "reason": "需要读取工作区外配置",
  "requestedScope": {
    "path": "/etc/example",
    "access": "read"
  },
  "status": "PENDING",
  "expiresAt": "..."
}
```

决定：

```json
{
  "decision": "approve",
  "comment": "仅允许本次后续Work Item读取该文件"
}
```

决定成功后写事件并使相关Goal可调度。系统不恢复原Worker；Supervisor在Review中创建后续Work Item。

## 9. Managed Process

### 9.1 当前槽位

`GET /api/v1/process`返回：

```json
{
  "occupied": true,
  "job": {
    "id": "process_01J...",
    "goalId": "goal_01J...",
    "createdByWorkItemId": "work_01J...",
    "purpose": "运行fuzz",
    "state": "RUNNING",
    "startedAt": "...",
    "runtimeSeconds": 7200,
    "hardTimeoutAt": "..."
  }
}
```

### 9.2 用户启动

可选HTTP入口使用与Worker工具相同的spec，但要求用户明确提供Goal与命令。槽位占用返回`409 PROCESS_SLOT_OCCUPIED`。如果产品不提供用户直接启动按钮，可以关闭此端点而不影响Agent流程。

### 9.3 日志

```http
GET /api/v1/process/log?stream=stdout&tailLines=200&maxBytes=65536
```

响应包含日志片段、是否截断和可选Context Ref，不接受任意文件路径。

### 9.4 停止

```json
{
  "reason": "运行时间已经足够"
}
```

停止整个进程组，写结果并释放槽位。

## 10. Agent内部工具

### 10.1 Supervisor

- `core_goal_read`
- `goal_state_read`
- `goal_state_update`
- `direction_record`
- `work_item_propose`
- `approval_list`
- `context_*`
- `process_status`
- `process_log`
- `process_stop`
- `goal_transition_propose`

### 10.2 Worker

- Brief授权的文件、Shell和浏览器工具；
- `context_*`；
- `approval_request`；
- Brief授权时的`process_start`；
- `process_status`和`process_log`；
- `handoff_submit`。

Worker没有`core_goal_read`、Goal管理、Work Item创建、Approval决定或`process_stop`。

## 11. Core Goal Agent工具门禁

`core_goal_read`不接受Goal ID。控制服务从当前Cycle取得Goal，并在Cycle状态中写：

```json
{
  "coreGoalReadRevision": 7,
  "coreGoalReadSha256": "..."
}
```

Supervisor调用`work_item_propose`或`goal_transition_propose`时必须携带Cycle revision；控制服务再次比较active Core Goal。旧revision决定返回冲突，不落盘。

## 12. Process Agent工具门禁

- `process_start`要求当前调用者是Worker且Brief中`allowManagedProcessStart=true`；
- `process_status`和`process_log`允许Supervisor与Worker；
- `process_stop`只允许Supervisor；用户通过HTTP控制面停止；
- 所有动作使用同一Process Slot锁和状态实现；
- 第二次启动不排队，直接返回`PROCESS_SLOT_OCCUPIED`。

## 13. SSE

```text
event: work_item.handoff_ready
id: 000000000123
data: {"goalId":"goal_...","workItemId":"work_..."}
```

客户端通过`Last-Event-ID`恢复。事件ID单调递增；断线不会导致客户端猜测当前状态，重连后仍应读取权威资源。

## 14. 事件目录

### 14.1 Goal与Core Goal

- `goal.created`
- `core_goal.revision_saved`
- `core_goal.activated`
- `core_goal.read_by_supervisor`
- `goal.state_changed`
- `goal_state.updated`
- `direction.created`
- `direction.updated`

### 14.2 Supervisor与Worker

- `supervisor.cycle_started`
- `supervisor.decision_committed`
- `supervisor.decision_rejected`
- `work_item.proposed`
- `work_item.started`
- `work_item.handoff_ready`
- `work_item.reviewed`
- `worker.recovery_required`

### 14.3 消息与Approval

- `message.accepted`
- `message.delivered`
- `approval.requested`
- `approval.decided`
- `approval.expired`
- `permission.snapshot_created`

### 14.4 Managed Process

- `process.start_requested`
- `process.started`
- `process.start_failed`
- `process.stop_requested`
- `process.finished`
- `process.timed_out`
- `process.recovery_required`

### 14.5 工具与上下文

- `tool.started`
- `tool.completed`
- `tool.denied`
- `context.object_created`
- `context.opened`
- `checkpoint.written`

## 15. 主要错误码

| 错误码 | HTTP | 含义 |
|---|---:|---|
| `AUTH_REQUIRED` | 401 | 缺少或无效token |
| `REVISION_CONFLICT` | 409 | ETag或状态revision冲突 |
| `CORE_GOAL_NOT_ACTIVE` | 409 | 没有激活版本 |
| `CORE_GOAL_NOT_READ` | 409 | Supervisor本Cycle未读取 |
| `CORE_GOAL_REVISION_CHANGED` | 409 | 读取后版本变化 |
| `AGENT_SLOT_OCCUPIED` | 409 | 已有Agent Run |
| `PROCESS_SLOT_OCCUPIED` | 409 | 已有Managed Process |
| `PROCESS_SLOT_NEEDS_REVIEW` | 409 | 原Process身份不确定 |
| `APPROVAL_REQUIRED` | 403 | 工具动作需要用户决定 |
| `PERMISSION_DENIED` | 403 | 硬规则拒绝 |
| `BUDGET_EXHAUSTED` | 429 | 达到预算 |
| `SANDBOX_UNAVAILABLE` | 503 | 无法安全运行 |
| `HANDOFF_NOT_READY` | 409 | Handoff未完成原子发布 |

## 16. UI映射

| 页面 | API |
|---|---|
| 总览 | status、goals、process、events |
| Goal Design | goal、core-goal revisions、messages |
| Goal详情 | goal-state、directions、work-items、events |
| Work Item详情 | work-item、handoff、contexts |
| 审批箱 | approvals、approval decision |
| Process卡片 | process、log、stop、history |
| 系统状态 | health、status |
| API文档 | openapi.yaml、Swagger UI |

## 17. 安全

- API仅监听回环地址；
- token文件权限为`0600`；
- 修改接口要求幂等键；
- 状态更新使用revision或ETag；
- API不暴露任意文件路径读取、任意Shell或任意Agent启动；
- Core Goal写接口只属于用户控制面；
- Agent工具使用运行时角色身份，不接受客户端伪造角色；
- Process日志和Context内容遵循脱敏与大小限制；
- 所有拒绝、审批、启动、停止和revision冲突写审计事件。

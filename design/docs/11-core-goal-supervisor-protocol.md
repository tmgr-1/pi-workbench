# Core Goal 与 Supervisor 协议

版本：0.3  
目的：定义用户、Supervisor、Scheduler和Worker之间稳定、可落盘、可审计的语义协议

## 1. 协议原则

Supervisor是Agent，输出可能不稳定；用户编辑的Markdown又不能直接承担机器状态和硬权限。因此关键对象同时具有：

- 人可读Markdown：保存语义正文；
- 机器JSON：保存ID、状态、revision、哈希和引用；
- Context Ref：指向原始证据；
- Event：记录主体、时间和状态变化。

Markdown和JSON不是两份相互竞争的真相。Markdown负责语义，JSON负责身份与状态。

## 2. Core Goal所有权

### 2.1 Goal Design

用户给出抽象目标，Supervisor通过多轮对话生成候选Core Goal文本。Supervisor可以修改自己的候选回复，但不能把内容直接保存或激活为Core Goal。

用户通过UI或CLI：

1. 编辑候选文本；
2. 保存为新revision；
3. 查看与上一revision的差异；
4. 显式激活。

### 2.2 激活后

- 已激活revision不可原地覆盖；
- 用户修改时创建新revision；
- Supervisor只能调用`core_goal_read`；
- Worker没有Core Goal工具；
- Core Goal不能通过项目工作区路径访问；
- Supervisor建议修改时只能向用户输出候选文本。

### 2.3 Core Goal模板

```markdown
# Core Goal

## 原始目标

## 背景

## 范围

## 不在范围内

## 期望产物

## 成功与停止信号

## Supervisor自由度

## Worker行为要求

## 必须询问用户的情况

## 研究、实现与验证偏好

## 资源使用倾向

## 工作区约定
```

章节可以写“当前未知”，但不能让Supervisor自行扩大权限。安全规则、单Agent槽、API鉴权、绝对预算和Process槽位不由Core Goal修改。

## 3. `core_goal_read`协议

调用：

```json
{}
```

响应：

```json
{
  "goalId": "goal_01J...",
  "revision": 7,
  "sha256": "...",
  "content": "# Core Goal\n...",
  "activatedAt": "..."
}
```

工具从当前Supervisor Cycle绑定中获得Goal ID，不接受文件路径和任意Goal参数。

每个Plan、Review和Recovery Cycle必须至少成功调用一次。Scheduler在最终决定提交时核对revision和哈希；未读取或版本变化时拒绝决定。

## 4. Goal State

`goal-state.md`由Supervisor维护，保存当前认知状态，不等同于Core Goal。

推荐结构：

```markdown
# Goal State

## 当前状态

## 已确认事实

## 仍属推测

## 已否定内容

## 当前Direction

## 已结束Direction

## 未解决问题

## 关键证据索引

## 最近决定
```

高影响事实应引用Context Ref、Artifact或Verifier Handoff。Supervisor不能把自身推测写成已验证事实，也不能在Goal State中覆盖Core Goal。

## 5. Direction协议

Direction的Markdown语义固定为：

```markdown
# Direction

## 要做什么

## 预计代码修改
```

“预计代码修改”可以写“无”。不强制写立项理由、价值分析、假设、失败收益或面向用户的汇报。

机器状态：

```json
{
  "schemaVersion": 1,
  "id": "dir_01J...",
  "goalId": "goal_01J...",
  "intent": "验证Pi context hook并实现适配",
  "expectedCodeChanges": "修改context adapter及测试",
  "status": "ACTIVE",
  "failureCount": 0,
  "baseCommit": "4d3c2b1",
  "createdByCycleId": "cycle_01J...",
  "createdAt": "...",
  "updatedAt": "..."
}
```

`failureCount`、`baseCommit`和状态由程序维护。最大失败次数来自系统配置，Supervisor输出中不存在该字段。

## 6. Work Item Brief

Brief用于向Worker交代工作，而不是向用户写项目汇报。它必须包含：

- 做什么；
- 当前已知背景；
- 本轮范围和禁止项；
- 可用工具和权限；
- 相关Context Ref；
- 本轮停止条件；
- 返回内容；
- 是否允许启动Managed Process。

机器表示：

```json
{
  "schemaVersion": 3,
  "id": "work_01J...",
  "role": "RESEARCHER",
  "purpose": "验证Pi context hook行为",
  "directionId": "dir_01J...",
  "scope": [],
  "exclusions": [],
  "localExitCriteria": [],
  "returnContract": [],
  "contextRefs": [],
  "requestedCapabilities": [],
  "allowManagedProcessStart": false,
  "budgetHint": {},
  "goalStateRevision": 23
}
```

Brief不包含Core Goal正文。Supervisor负责将当前任务需要的背景和约束写清楚。Scheduler生成最终预算与权限快照；`budgetHint`不能突破硬上限。

## 7. Handoff协议

### 7.1 Outcome

- `LOCAL_OBJECTIVE_REACHED`
- `EVIDENCE_SUFFICIENT_FOR_REVIEW`
- `APPROACH_EXHAUSTED`
- `BLOCKED_PERMISSION`
- `BLOCKED_HUMAN_INPUT`
- `MANAGED_PROCESS_STARTED`
- `BUDGET_EXHAUSTED`
- `NO_PROGRESS`
- `USER_STEERED`
- `USER_PAUSED`
- `ABORTED`
- `ERROR_RECOVERABLE`
- `ERROR_UNCERTAIN_SIDE_EFFECT`

### 7.2 内容

Handoff包含：

- outcome和结束原因；
- progressSummary；
- observed、inferred和unverified发现；
- evidenceRefs和artifactRefs；
- failedAttempts、blockers和uncertainties；
- pendingApprovalIds；
- managedProcessId；
- 工作区开始/结束版本和修改文件；
- 测试、外部副作用和需要清理的资源；
- resourceUsage。

每条finding结构：

```json
{
  "claim": "context hook行为与预期一致",
  "status": "OBSERVED",
  "confidence": "HIGH",
  "evidenceRefs": ["ctx_..."]
}
```

### 7.3 原子发布

Worker先写临时Markdown、JSON和引用，校验后原子发布，再写`work_item.handoff_ready`事件。缺少发布事件的文件不能驱动Supervisor Review。

## 8. Approval协议

工具返回`ASK`时创建Approval，当前动作不执行。Worker收到：

```json
{
  "status": "APPROVAL_REQUIRED",
  "approvalId": "approval_01J...",
  "action": "read /etc/example"
}
```

Worker必须继续Brief中所有不依赖该决定的有效工作。同一Worker可以产生多个Approval。只有剩余工作全部受阻时才提交阻塞Handoff。

用户回来时，Supervisor看到所有PENDING Approval并统一展示。用户逐项决定，决定只作用于对应Approval。Supervisor使用决定创建新的后续Work Item；旧Worker Session不恢复。

## 9. Supervisor上下文协议

每个Supervisor Cycle默认获得：

- 角色、硬规则和决策schema；
- Goal ID、Cycle ID、Cycle类型和触发原因；
- 当前Core Goal revision与哈希；
- 最新Goal State；
- 当前Direction；
- 当前或最近Work Item；
- 未处理用户消息；
- PENDING Approval摘要；
- Managed Process状态卡；
- 预算和Direction失败上限；
- 可展开Context Ref目录。

Core Goal正文只能通过本Cycle的`core_goal_read`获取。旧Session、旧Handoff全文、完整日志和代码不默认注入。

## 10. Supervisor Plan

Plan只需做出机器可执行的下一决定，不要求输出面向用户的价值论证。

创建Work Item前必须确保：

- 已读取当前Core Goal；
- Brief足以让一个Worker安全执行；
- Direction没有达到失败上限；
- 请求能力不超过硬权限；
- 不会与用户pause、abort或新revision冲突。

若不能安全生成Brief，Supervisor应询问用户、休眠或请求人工检查。

## 11. Supervisor Review

Review顺序：

1. 调用`core_goal_read`；
2. 读取本轮Brief与Handoff；
3. 检查Handoff完整性和外部副作用；
4. 必要时展开原始证据；
5. 更新Goal State；
6. 更新Direction结果；
7. 读取Approval和Managed Process变化；
8. 提交唯一决定。

`ATTEMPT_FAILED`会由Scheduler增加Direction失败计数。等待Approval、Process或用户控制不计失败。

## 12. Worker协议

Worker：

- 只执行当前Brief；
- 不读取Core Goal；
- 不修改Goal State、Direction、队列或Approval；
- 不创建下一个Work Item；
- 遇到Approval后继续不依赖它的工作；
- 只有Brief授权时可调用`process_start`；
- 可以调用`process_status`和`process_log`；
- 不能调用`process_stop`；
- 正常结束必须提交Handoff。

## 13. Managed Process协议

Worker调用`process_start`时提供命令、工作目录、用途和硬超时。控制服务校验Brief授权、全局槽位、权限快照和沙箱后，分配专属输出目录并启动独立进程组。

若槽位被占用，返回`PROCESS_SLOT_OCCUPIED`，不排队。Worker不能停止现有Process，只能在Handoff中给Supervisor建议。

Supervisor每个Cycle看到Process状态卡，可以读取日志或停止。Process结束后产生事件，Scheduler安排对应Goal的Review。

## 14. 用户修改传播

用户输入分为：

- `STEER_CURRENT`：影响当前Worker并进入下一Review；
- `GOAL_FEEDBACK`：影响Supervisor下一Cycle；
- `CORE_GOAL_CHANGE`：用户创建并激活新revision；
- `CONTROL`：pause、resume、abort、abandon；
- `APPROVAL_DECISION`：只作用于指定Approval；
- `PROCESS_CONTROL`：读取或停止Managed Process。

同一消息对当前Worker和Supervisor有独立投递确认。Core Goal变更不因普通消息自动生效。

## 15. 防止Supervisor越权

- Supervisor没有项目write/edit/bash；
- Core Goal只有`core_goal_read`，没有写工具；
- Scheduler拒绝未读取当前Core Goal的决定；
- Supervisor只能通过`work_item_propose`创建提案；
- 一个Cycle只能提交一个最终决定；
- Scheduler重新校验权限、预算和Direction失败上限；
- Supervisor不能批准Approval、启动Worker或启动Managed Process；
- 历史Direction、Handoff、Approval和证据只能追加或标记状态，不能静默删除；
- Goal State不能覆盖Core Goal。

## 16. 示例

- `examples/core-goal.example.md`
- `examples/work-item-brief.example.md`
- `examples/handoff.example.md`
- `examples/config.example.yaml`

示例用于固定契约，不要求逐字注入模型。

## 17. 协议验收

1. Supervisor不能写入或激活Core Goal。
2. Worker工具集中不存在Core Goal访问工具。
3. Supervisor未读取当前Core Goal时决策被拒绝。
4. Direction正文只要求意图和预计代码修改。
5. Supervisor不能在Direction中提高失败上限。
6. Brief缺少范围、停止条件或返回契约时不能准入。
7. 单个Approval不会立即结束Worker。
8. 多个Approval可以累计并统一展示。
9. 用户决定后创建新Work Item，不恢复旧Worker。
10. Handoff未原子发布时不能触发Review。
11. Worker不能停止Managed Process。
12. Supervisor不能启动Managed Process。
13. 同一Cycle不能产生两个Work Item。
14. 自然语言不能扩大OS权限或Process槽位。

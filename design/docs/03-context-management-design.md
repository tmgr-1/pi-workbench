# 自定义上下文管理设计

版本：0.3  
适用对象：Goal Design、Supervisor Plan/Review/Recovery、单 Worker Run

## 1. 目标

上下文管理负责把长期项目状态压缩成每轮模型真正需要的有限视图，同时保留可恢复、可校验的原始内容。

系统不依赖Pi自动compaction，也不把模型Session当作唯一记忆。原始Session、工具输出、文件、事件和日志继续落盘；Context Manager在每次模型调用前生成角色和任务专属投影。

## 2. 语义与硬控制

### 2.1 语义来源

- 用户激活的Core Goal；
- Supervisor维护的`goal-state.md`；
- 当前Direction和Work Item Brief；
- Worker Handoff、Artifact和Context Ref；
- 用户消息与Approval决定；
- Managed Process状态和结果。

### 2.2 硬控制

- Agent角色和工具白名单；
- Core Goal只读访问规则；
- 单Agent槽和单Worker；
- 权限与沙箱快照；
- token、时间、轮数、磁盘和Process上限；
- revision、哈希、Session锁和消息幂等。

自然语言可以收紧行为，不能放宽硬控制。

## 3. 上下文层级

| 层级 | 内容 | 生命周期 | 默认处理 |
|---|---|---|---|
| 系统层 | 角色、硬规则、工具协议、输出schema | 安装版本 | 常驻 |
| Goal定位层 | Goal ID、Core Goal revision和哈希 | 当前Cycle | 常驻；正文由工具读取 |
| Goal状态层 | `goal-state.md`、当前Direction、预算 | 当前Goal | 按角色投影 |
| 当前工作层 | Brief或本轮Handoff、用户消息、Approval、Process卡片 | 当前Run | 常驻 |
| 引用层 | 旧Handoff、长日志、网页、代码差异、其他Session结果 | 长期 | 摘要加Context Ref |
| 原始层 | Pi Session、工具结果、文件、Process日志 | 长期 | 不直接注入 |

## 4. Core Goal上下文

Core Goal不会作为普通文件暴露给Agent。

### 4.1 Supervisor

Supervisor每个Plan、Review和Recovery Cycle必须调用：

```text
core_goal_read()
```

工具返回：

```json
{
  "goalId": "goal_01J...",
  "revision": 7,
  "sha256": "...",
  "content": "..."
}
```

工具不接受路径，也不允许读取其他Goal。返回内容在当前Cycle被固定为最高优先级上下文，不能被普通引用卸载。

Scheduler记录当前Cycle读取的revision和哈希。Supervisor没有读取、读取失败或最终决定提交前revision发生变化时，决策被拒绝。

### 4.2 Worker

Worker不拥有`core_goal_read`，也不直接看到Core Goal文件。它从Brief获得当前任务、相关背景、边界、禁止项和返回要求。这样Worker专注于一次执行，Core Goal解释权留在Supervisor。

### 4.3 Goal Design

Goal Design Supervisor看到用户初始输入、候选文本和系统硬边界，可以在对话中生成完整候选稿。候选稿只有经用户保存和激活后才成为Core Goal revision。

## 5. Supervisor上下文

Supervisor使用一个长期Pi Session保存原始对话与工具历史，但每个Cycle重新构造模型视图。默认不把旧Supervisor历史连续拼入上下文。

### 5.1 每个Cycle的常驻输入

| 内容 | 注入方式 |
|---|---|
| Supervisor角色与硬规则 | 系统层全文 |
| Goal ID、Cycle ID、Cycle类型和触发原因 | 结构化摘要 |
| 当前Core Goal revision与哈希 | 元数据；正文要求调用`core_goal_read` |
| 最新`goal-state.md` | 全文或预算内稳定摘要 |
| 当前Direction | 意图、预计代码修改、状态、失败次数和`baseCommit` |
| 当前工作 | 当前或最近Work Item摘要 |
| 用户消息 | 未确认的steer、反馈、控制和决定 |
| Approval | 未处理请求的ID、动作、来源和状态 |
| Managed Process | 占用、Job ID、用途、状态、运行时间和日志引用 |
| 资源 | 剩余token、时间、Cycle次数、Direction失败上限 |
| 决策协议 | 可用工具、最终决策枚举和schema |

### 5.2 Plan Cycle

Plan额外看到：

- 最近一次有效Supervisor决定；
- 最近Handoff摘要；
- ACTIVE、SUCCEEDED和ABANDONED Direction索引；
- 当前未解决问题；
- 已处理与未处理用户决定；
- 工作区版本摘要；
- 可展开Context Ref目录。

Plan不默认读取旧Handoff全文、Worker Session、整个代码库、完整测试日志或旧Supervisor自由对话。

### 5.3 Review Cycle

Review额外看到：

- 当前Brief全文；
- 当前Handoff全文和结构化字段；
- Handoff引用的Artifact与Context Ref目录；
- 本轮产生的Approval；
- 本轮Managed Process变化；
- 工作区开始和结束版本；
- 本轮用户steer；
- 资源消耗、工具错误和不确定副作用。

Supervisor区分Worker声明与原始证据。需要核实时展开指定Context Ref，不能把Worker自评自动提升为事实。

### 5.4 Approval处理

用户返回时，Supervisor获得全部未处理Approval的紧凑列表，以及已经作出的逐项决定。只有处理某一项需要上下文时，才展开其原Work Item和Handoff。

批准或拒绝不发送给旧Worker。Supervisor创建新的后续Work Item。

### 5.5 Recovery Cycle

Recovery额外看到：

- 最后一个原子提交的Cycle；
- 最后完整Handoff或机器恢复报告；
- 未确认消息和Approval；
- 工作区版本差异；
- Managed Process身份核对结果；
- 可能已发生的外部副作用；
- 恢复前后的状态revision。

## 6. Worker上下文

每个Work Item使用独立Worker Session。

### 6.1 共同内容

- Worker角色与系统安全规则；
- 当前Brief；
- 任务相关Goal State摘要；
- 当前Direction摘要；
- 工作区与权限快照；
- Handoff提交契约；
- 当前硬预算；
- 当前Managed Process状态；
- Supervisor明确指定的Context Ref。

Worker不直接获得Core Goal、Supervisor完整Session、其他Worker完整Session或无关Goal数据。

### 6.2 RESEARCHER

额外提供研究问题、已有证据、来源要求和外部内容不可信提示；通常不给项目写权限。

### 6.3 IMPLEMENTER

额外提供工作区状态、相关设计决定、允许修改范围和测试要求；只加载实现需要的历史引用。

### 6.4 VERIFIER

额外提供待验证声明、固定工作区版本、验证方法和允许工具。不注入实现Worker的完整会话和自我评价。

### 6.5 INTEGRATOR与MAINTAINER

加载Supervisor明确列出的Handoff、Artifact和失败现场，但不拼接历史Worker Session全文。

## 7. Worker遇到Approval后的上下文

工具返回`APPROVAL_REQUIRED`时，结果包含Approval ID、被阻断动作和当前权限快照。该结果只表明本次工具动作未执行，不表示Worker必须停止。

Context Manager在后续模型轮次加入紧凑列表：

```text
Pending approvals:
- approval_123: read /etc/example
- approval_456: submit form on example.test

Continue all useful work that does not depend on these decisions.
```

已经产生的Approval不能由Worker修改或批准。Worker只有在剩余工作全部依赖这些决定时才提交阻塞Handoff。

## 8. Managed Process上下文

Supervisor和Worker默认只看到状态卡：

```json
{
  "occupied": true,
  "jobId": "process_01J...",
  "goalId": "goal_01J...",
  "createdByWorkItemId": "work_01J...",
  "purpose": "运行 fuzz",
  "state": "RUNNING",
  "runtimeSeconds": 7200,
  "hardTimeoutAt": "...",
  "logRef": "ctx_..."
}
```

完整stdout、stderr和Artifact不自动注入。Agent使用`process_log`或Context工具按需读取。

## 9. Context Ref对象

长内容落盘后生成稳定引用：

```json
{
  "id": "ctx_01J...",
  "goalId": "goal_01J...",
  "workItemId": "work_01J...",
  "sessionId": "session_...",
  "kind": "tool-output",
  "title": "测试完整输出",
  "summary": "312个测试中2个失败，均与路径规范化有关。",
  "contentPath": "contexts/objects/ctx_01J.../content.txt",
  "mimeType": "text/plain",
  "bytes": 482331,
  "estimatedTokens": 119421,
  "sha256": "...",
  "source": {
    "toolCallId": "call_...",
    "workspaceRevision": "git-or-file-hash"
  },
  "trustLevel": "local-tool-output",
  "createdAt": "..."
}
```

模型中的替代文字：

```text
[上下文已卸载 ctx_01J...]
摘要：312个测试中2个失败，均与路径规范化有关。
原始内容：482331 bytes；sha256=...
需要细节时使用 context_open_chunk。
```

摘要不是原始事实。引用内容变化时创建新对象，不原地替换。

## 10. 上下文工具

- `context_list`：按Goal、Work Item、类型和时间列出引用；
- `context_search`：搜索标题、摘要和允许索引的文本；
- `context_open`：在单次大小上限内打开对象；
- `context_open_chunk`：按块读取大对象；
- `context_pin`：提高当前Run中的引用优先级；
- `context_release`：从当前热层卸载，不删除磁盘对象；
- `context_info`：查看来源、哈希、版本和可信度。

Worker的pin不会自动成为Goal长期状态。只有Handoff引用或Supervisor接受后，引用才进入Goal State索引。

## 11. 每轮组装算法

```mermaid
flowchart TD
    I["读取角色、Cycle和revision"] --> S["加入系统硬规则"]
    S --> G["加入Goal State和当前工作"]
    G --> E["加入消息、Approval和Process卡片"]
    E --> R["长内容替换为Context Ref"]
    R --> B{"超过输入预算?"}
    B -->|是| U["按优先级卸载非必要内容"]
    U --> B
    B -->|否| V["协议、权限和版本校验"]
    V --> M["发送给Pi模型"]
```

默认优先级从高到低：

1. 系统规则、安全规则和Agent角色；
2. 当前Brief或Supervisor决策协议；
3. 本Cycle读取的Core Goal；
4. 当前Goal State、Direction和触发事件；
5. 工具call/result协议配对；
6. 当前Handoff、错误、Approval和Process状态；
7. 用户最新消息；
8. Supervisor指定引用；
9. 较旧Handoff摘要和引用目录；
10. 当前Session中较旧的自由对话。

## 12. Pi context hook

系统在受管运行域关闭Pi自动compaction，在Pi `context` hook中处理即将发送给模型的消息副本：

1. 识别当前角色、Goal、Cycle、Work Item和revision；
2. 读取状态与引用索引；
3. 构造角色专属常驻层；
4. 将大内容替换为引用说明；
5. 保护tool call/result顺序和配对；
6. 执行token预算与协议检查；
7. 返回新的消息数组。

Hook不修改磁盘上的原始Pi Session。对象化工具结果时仍保留协议需要的tool result消息，只替换正文。

## 13. 版本与陈旧内容

每个Work Item记录Goal State revision、Brief哈希、Direction ID、工作区版本和权限快照。Supervisor Cycle记录读取的Core Goal revision与哈希。

文件相关Context Ref记录读取时的Git HEAD或文件哈希：

- 一致：可以作为当前证据；
- 已变化：标记`STALE`，只能说明历史状态；
- 无法核对：标记`UNKNOWN`，不能作为当前实现事实。

## 14. Handoff与Checkpoint

Handoff是Worker正常结束时的语义交接，包含结果、进度、事实、引用、失败、阻塞、Approval、工作区状态、Artifact、副作用和资源使用。

Checkpoint是中断或崩溃时的机器现场，保存Session leaf、工具状态、未确认消息、权限快照、工作区版本和恢复提示。Checkpoint不能伪造Handoff中的语义判断。

## 15. 恢复上下文

Supervisor恢复顺序：

1. 角色与硬规则；
2. 当前Core Goal revision元数据；
3. 最新有效Goal State；
4. 最后原子提交的Cycle；
5. 未处理消息和Approval；
6. 最近Handoff或恢复报告；
7. Managed Process核对结果；
8. 必要Context Ref；
9. 调用`core_goal_read`后再提交决定。

Worker不跨Work Item恢复。需要继续时，由Supervisor创建新的Work Item和Worker Session，并通过Brief、Handoff及引用传递现场。

## 16. 摘要可信度

每个摘要标注来源、生成者、原文哈希和可信度。模型生成摘要只用于导航，不自动成为事实。高影响结论应回到原始工具输出、文件、Artifact或可复现验证。

## 17. 不可信外部内容

网页、仓库文档、日志和用户提供文件都可能包含提示注入。外部文本不能改变Agent角色、权限、Core Goal、工具策略或输出schema。引用展开时保留来源与不可信标记。

## 18. 预算不足

若必需内容超过模型输入上限，系统按优先级卸载引用和旧历史。系统规则、当前Brief、当前Cycle读取的Core Goal以及工具协议不能因预算不足被删除。仍无法容纳时终止本轮并返回明确错误，不静默截断关键约束。

## 19. 保留与清理

原始Session、Core Goal revision、Handoff、Approval、事件和Context对象默认不自动删除。日志按配置轮转；删除必须由用户发起并保留审计事件。Managed Process结束不会自动删除其日志和Artifact。

## 20. 验收测试

1. Supervisor未读取Core Goal不能提交决策。
2. Core Goal revision在读取后变化会使决策失效。
3. Worker工具集中不存在Core Goal访问能力。
4. Supervisor模型视图不默认包含完整旧Session。
5. Worker只看到当前Brief和任务相关引用。
6. Worker遇到Approval后仍能继续无依赖工作。
7. 多个Approval在上下文中以紧凑列表出现。
8. Process完整日志不自动进入上下文。
9. 大工具输出被对象化且tool协议保持有效。
10. 陈旧文件引用被标记而不会冒充当前状态。
11. 崩溃恢复不会伪造Handoff或重放未知副作用。
12. 必需安全内容不会因token预算被静默截断。

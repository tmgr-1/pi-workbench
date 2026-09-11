# Pi Workbench 产品系统分析说明书

版本：0.3  
目标：定义一套基于 Pi、单用户、目标驱动、单 Worker 串行执行的个人自主 AI 工作系统

## 1. 背景

开放研究、复杂工程和持续改进通常只有方向，没有完整任务列表和严格终点。用户希望说明目标和边界后，让 AI 自主选择阶段方向、执行一次工作、复盘结果并继续推进；用户只在权限、方向纠偏和最终决定处介入。

系统需要同时解决两个问题：

- 自主性：Supervisor 能根据结果不断创建新 Direction 和 Work Item；
- 可控性：目标、权限、预算、外部副作用和长期进程由可审计机制约束。

## 2. 产品定义

Pi Workbench 是运行在本机 Pi 之上的个人 AI 工作台。用户与 Supervisor 先形成 Core Goal；系统激活后，Supervisor 和 Worker 在唯一 Agent 槽中交替运行。

角色如下：

1. 用户：定义和激活 Core Goal、审批、纠偏、暂停和最终发布。
2. Supervisor Agent：读取 Core Goal、维护 Goal State、创建 Direction 和 Work Item、Review Handoff。
3. Worker Agent：执行一个 Work Item，使用受控工具并提交 Handoff。
4. Scheduler：用程序维护状态、租约、预算、消息、恢复和 Agent 启动。
5. Managed Process Manager：维护唯一长期 Process 槽位。

Supervisor 与 Worker 不同时运行；任一时刻最多一个 Worker。Managed Process 不是 Agent，可以在 Agent Run 之间继续运行。

## 3. 产品原则

### 3.1 用户管理目标

用户给出抽象 Goal，不负责维护执行任务队列。Direction 和 Work Item 由 Supervisor 在运行过程中产生。

### 3.2 先定义 Core Goal

Goal 创建后先进入设计阶段。Supervisor 与用户通过多轮对话形成候选 Core Goal；只有用户保存并激活 revision 后，自动执行才开始。

### 3.3 一次只运行一个 Agent

V1 不并行运行 Supervisor 和 Worker，也不并行运行多个 Worker。串行化降低代码冲突、上下文同步、成本和恢复复杂度。

### 3.4 每轮必须交接

Worker 达到局部目标、失败、受阻、被打断或达到预算时，通过 Handoff 交回进度、证据、未决事项和副作用。Worker 不决定整个 Goal 是否完成。

### 3.5 开放目标允许休眠

Goal 不要求刚性 `doneWhen`。Supervisor 可以在当前没有高价值方向时将 Goal 转入 `DORMANT`，保留全部状态等待新信息。

### 3.6 语义与硬控制分离

Core Goal 和 Brief 表达语义边界；权限、预算、单执行槽、Process 数量和 OS 沙箱由程序强制。自然语言不能扩大硬权限。

### 3.7 长任务必须显式托管

普通 Shell 命令属于 Worker 生命周期。需要跨 Worker 运行的任务必须进入唯一 Managed Process Slot。

## 4. 用户与部署边界

V1 只面向本机所有者。用户同时是 Goal 发起人、Core Goal 激活者、权限审批人和发布决定人。

V1 不包含登录账户体系、团队、RBAC、多人审批、远程公开服务或云控制面。本地 API 默认只监听回环地址并要求本地 bearer token。

## 5. 核心概念

| 概念 | 含义 |
|---|---|
| Goal | 用户希望长期推进的抽象目标及其运行容器 |
| Goal Design | 用户与 Supervisor 多轮形成候选 Core Goal 的阶段 |
| Core Goal | 用户激活的目标、范围、自由度、停止信号和介入规则 |
| Goal State | Supervisor 维护的当前事实、推测、方向、问题和证据索引 |
| Direction | 围绕 Goal 的一个研究或实现方向，不等于一次执行 |
| Work Item | Supervisor 为一次 Worker Session 创建的执行单 |
| Brief | Worker 本轮要做什么、边界、上下文、权限和返回要求 |
| Worker Run | Worker 对一个 Work Item 的一次连续执行 |
| Handoff | Worker 本轮结束时的语义交接 |
| Approval | 对额外权限或外部副作用的结构化请求 |
| Context Ref | 指向已落盘原始内容的稳定引用 |
| Artifact | 代码、报告、截图、测试结果等工作产物 |
| Managed Process | 跨 Worker Session 运行的唯一受控长期进程 |

## 6. 对象关系

```mermaid
flowchart TB
    G["Goal"] --> C["Core Goal revisions"]
    G --> S["Supervisor Session"]
    G --> D["Directions"]
    D --> W["Work Items"]
    W --> R["Worker Session"]
    W --> H["Handoff"]
    W --> A["Approvals / Artifacts / Context Refs"]
    G --> P["Managed Process reference"]
    H --> S
    S --> T["goal-state.md"]
```

## 7. Goal Design

### 7.1 创建

用户首先提供：

- Goal 名称；
- 抽象目标和已知背景；
- 工作目录；
- 是否允许网络和浏览器；
- 已知的硬性禁止项。

Goal 进入 `DESIGNING`，不会自动启动 Worker。

### 7.2 多轮对话

Supervisor 只追问会真实改变执行行为的缺口，例如范围、必须请示的动作、允许修改的资源、失败或停止信号及用户期望的产物。已经明确的内容不重复询问。

### 7.3 候选与激活

Supervisor 在对话中给出候选 Core Goal。用户可以修改文本并通过 UI 或 CLI 保存、激活。激活时记录 revision 和 SHA-256。Supervisor不能直接写入或激活 Core Goal。

修改 Core Goal 会创建新 revision；已激活版本不原地覆盖。扩大权限仍需独立审批或硬配置变更。

## 8. 自动工作循环

### 8.1 Supervisor Plan

Supervisor 每个 Cycle 必须通过 `core_goal_read` 读取当前激活版本，然后结合 Goal State、当前 Direction、最近 Handoff、用户消息、待审批摘要、Process 状态和剩余预算做出一个决定。

它可以：

- 创建一个 Direction 并为其创建 Work Item；
- 为当前 Direction 创建下一个 Work Item；
- 请求用户决定；
- 让 Goal 休眠；
- 提议 Goal 已满足或放弃；
- 请求人工检查不一致状态。

一个 Cycle 最多创建一个 Work Item。

### 8.2 Direction

新 Direction 的语义正文只包含：

```markdown
## 要做什么

## 预计代码修改
```

程序另外维护 ID、状态、失败次数、时间和可选 `baseCommit`。最大失败次数读取硬配置，不由 Supervisor 决定。

### 8.3 Scheduler 准入

Scheduler 校验：

- Supervisor 已读取当前 Core Goal revision；
- 决策 schema 合法且 revision 未变化；
- Goal 允许自动运行；
- 唯一 Agent 槽空闲；
- 预算足够；
- Brief 请求能力不超过当前权限；
- 用户没有更高优先级的 pause、abort 或 steer；
- Pi、Session 和沙箱健康。

Scheduler 不评价 Direction 好坏。

### 8.4 Worker 执行

Worker 只得到当前 Brief、任务相关约束、Goal State 摘要、权限快照、工作区状态和 Supervisor 指定的 Context Ref。它不直接读取 Core Goal，不获得 Supervisor 完整 Session，也不获得其他 Worker 的完整历史。

Worker 可以承担研究、实现、验证、整理或恢复工作，但不能创建下一 Work Item、修改 Goal State、激活 Core Goal、自行批准权限或启动另一个 Agent。

### 8.5 Approval 不立即结束 Worker

一个工具动作需要审批时，系统创建 Approval，只阻断该动作。Worker 跳过该分支，继续 Brief 内所有不依赖审批的内容。

Worker可以在同一Run中产生多个Approval。只有当剩余有效工作全部依赖用户决定时，才以 `BLOCKED_PERMISSION` 或 `BLOCKED_HUMAN_INPUT` 提交 Handoff 并退出。

### 8.6 Worker 结束

本轮可以因以下情况结束：

- 达到 Brief 的局部目标；
- 已有足够信息交给 Supervisor 判断；
- 当前尝试失败或没有进展；
- 所有剩余工作均受 Approval 阻塞；
- 达到 token、时间、轮数或工具调用上限；
- 用户 pause、abort 或 steer；
- 出现无法安全自动恢复的错误。

Worker结束不表示Goal完成。Handoff原子发布后释放Agent槽。

### 8.7 Supervisor Review

Supervisor重新读取Core Goal，并读取Handoff及必要证据，然后：

- 更新 `goal-state.md`；
- 更新 Direction 状态和失败次数；
- 创建下一 Work Item或新Direction；
- 汇总待审批事项；
- 读取或停止Managed Process；
- 让Goal继续、等待、休眠或提议满足。

## 9. Worker角色

| 角色 | 用途 | 默认上下文 |
|---|---|---|
| `RESEARCHER` | 查资料、分析方案、缩小不确定性 | 研究问题、已有证据、来源规则 |
| `IMPLEMENTER` | 修改代码、配置或文档 | 工作区状态、相关决定、允许修改范围 |
| `VERIFIER` | 独立验证结论或固定版本 | 待验证声明、固定版本、原始证据 |
| `INTEGRATOR` | 整理多个历史结果 | 指定 Handoff 与 Artifact |
| `MAINTAINER` | 修复、清理和恢复 | 当前失败现场、文件哈希和恢复目标 |

所有角色使用同一个串行Worker槽。Verifier不与Implementer并行。

## 10. Direction结果

Direction状态为：

- `ACTIVE`：仍在尝试；
- `SUCCEEDED`：结果被Supervisor接受；
- `ABANDONED`：达到失败上限或Supervisor根据Core Goal放弃。

失败次数由结构化Review结果累计。等待Approval、等待Managed Process、用户中断和系统恢复不计失败。

达到配置中的 `direction.maxFailures` 后，Scheduler不再接受该Direction的普通Work Item。若Direction修改了代码，Supervisor先安排恢复到`baseCommit`，然后创建新Direction。

## 11. 代码语义

代码是Direction的一部分，不是独立产品对象。

- 新代码Direction记录开始时的`baseCommit`；
- Worker负责正常编辑、测试和本地提交；
- Direction成功后的提交成为后续代码Direction的新基线；
- Direction失败后由Supervisor安排回到`baseCommit`；
- 不提供每Worker分支、Worktree池、Workspace Manager或自动合并。

## 12. 多个待审批事项

Approval是独立持久对象，可以跨Work Item累计。用户打开审批箱时看到全部未处理请求，按Approval ID逐项决定。

批准不会恢复旧Worker。Supervisor在后续Cycle读取决定，并创建新的Work Item。拒绝后，Supervisor可以选择不需要该权限的方向。只有所有有效方向都依赖用户决定时，Goal才进入`WAITING_HUMAN`。

## 13. Managed Process

长期Process用于fuzz、长测试或监控型命令。全系统只有一个槽位：

- Worker必须获得Brief授权才能启动；
- Worker和Supervisor可以读取状态和日志；
- Worker不能停止，只能在Handoff提出建议；
- Supervisor和用户可以停止；
- Process独立于Worker进程组，Worker退出后继续；
- Process结束后产生事件并让对应Goal可调度；
- 不支持队列、多个槽位、抢占或专用fuzz插件。

## 14. 用户干预

- Goal Feedback：影响Supervisor下一Cycle；
- Steer：在安全点影响当前Worker，并进入下一Review；
- Approval Decision：只作用于指定Approval；
- Pause：在安全点停止自动推进；
- Resume：由Supervisor读取最新状态后重新规划；
- Abort：强制停止当前Agent Run并进入恢复判断；
- Abandon：终止Goal但保留历史和产物。

## 15. Goal结束语义

Goal状态包括：

| 状态 | 含义 |
|---|---|
| `DESIGNING` | 正在形成或修改Core Goal |
| `ACTIVE` | 可以自动Plan、Worker和Review |
| `WAITING_HUMAN` | 没有用户决定便无法继续 |
| `PAUSED` | 用户暂停 |
| `DORMANT` | 当前没有高价值下一方向 |
| `SATISFIED` | 当前Core Goal下已有足够成果 |
| `ABANDONED` | 用户放弃 |
| `NEEDS_REVIEW` | 状态、工作区或副作用不确定 |

`SATISFIED`由Supervisor提议。是否要求用户确认由Core Goal约定；发布、生产变更和保护分支操作始终服从硬审批。

## 16. 工具

### 16.1 文件与Shell

- read、write、edit、ls、find、grep web-cli-search web-cli-fetch；
- 非提权Shell；
- 超时、取消和进程组终止；
- 长输出自动转为Context Ref；
- 工作区和`/tmp`外访问按策略审批；
- OS级Linux沙箱。

### 16.2 浏览器

- 导航、标签页、页面结构、截图；
- 点击、输入、按键、滚动和受限JavaScript；
- 独立Chrome Profile；
- 上传、提交、发送、删除、购买和认证变化需要审批。

### 16.3 上下文

- `context_list`
- `context_search`
- `context_open`
- `context_open_chunk`
- `context_pin`
- `context_release`
- `context_info`

### 16.4 管理工具

Supervisor拥有`core_goal_read`、Goal State、Direction、Work Item、Approval和Process管理工具；Worker只拥有Brief授权的执行工具以及`handoff_submit`。

## 17. 界面

Web UI至少包含：

1. 总览：当前Agent、Managed Process、活跃Goal和系统健康；
2. Goal Design：与Supervisor对话、编辑候选Core Goal、比较revision并激活；
3. Goal详情：Core Goal版本、Goal State、Direction、Work Item和事件；
4. Work Item详情：Brief、Handoff、产物和上下文引用；
5. 审批箱：统一列出所有未处理Approval并逐项决定；
6. Process卡片：状态、运行时间、日志尾部、停止入口和历史结果；
7. 系统状态：Pi、模型、沙箱、浏览器、磁盘和诊断；
8. Swagger：本地API文档。

CLI至少支持：

```text
pi-work serve
pi-work status
pi-work doctor
pi-work goal new
pi-work goal open <goal-id>
pi-work goal pause <goal-id>
pi-work goal resume <goal-id>
pi-work supervisor <goal-id>
pi-work process status
pi-work process log
pi-work process stop
pi-work tui <session-id>
pi-work stop
```

## 18. 日报

日报从事件和结构化状态生成：

- Goal状态和当前Direction；
- 当天运行的Work Item；
- 新事实、失败路线和产物；
- 全部待审批事项；
- Managed Process状态与运行时间；
- token、时间、工具和磁盘使用量；
- Supervisor已创建的下一Work Item或等待原因。

模型可以润色文字，但事实字段来自持久记录。

## 19. MVP范围

必须实现：Goal Design、Core Goal revision、`core_goal_read`、Goal State、Supervisor Plan/Review、单Worker、Brief、Handoff、Context Ref、文件/Shell/浏览器、Approval、steer/pause/abort、唯一Managed Process、崩溃恢复、本地Web/API、OpenAPI、安装和诊断。

明确推迟：多Worker、子代理、自动Git合并、多Process、远程多用户、向量数据库、通用工作流画布、Windows、macOS和生产自动发布。

## 20. MVP验收

1. 用户只给抽象Goal即可进入多轮Goal Design。
2. 未激活Core Goal时不能运行Worker。
3. 每个Supervisor Cycle必须读取当前Core Goal revision。
4. Supervisor不能修改Core Goal或直接使用项目Shell。
5. Supervisor每次最多创建一个Work Item。
6. 任一时刻只有一个Agent Run和一个Worker。
7. Worker只执行当前Brief并始终提交Handoff。
8. Worker遇到Approval后仍完成所有不受阻工作。
9. 多个Approval能够累计并统一展示。
10. 新Work Item使用独立Worker Session，不加载旧Worker完整历史。
11. 长内容被引用化且可以按块恢复。
12. 普通Shell后台进程不能逃离Worker生命周期。
13. 唯一Managed Process可跨Worker运行，第二次启动被拒绝。
14. Worker无法停止Managed Process，Supervisor或用户可以停止。
15. Direction达到失败上限后不能继续重复，并按需恢复代码基线。
16. 用户steer、pause和abort在安全点生效。
17. 控制服务重启后不盲目重放工具或自动重启Process。
18. 安装和卸载不修改用户提供的Pi核心文件。

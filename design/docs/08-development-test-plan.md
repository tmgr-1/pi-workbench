# 开发路线与测试计划

版本：0.3  
目标：先实现可靠的串行Supervisor/Worker闭环，再加入唯一Managed Process；不为未来并行预建复杂框架

## 1. 开发原则

- 先对目标Pi版本运行能力探针；
- 先跑通Goal Design → Plan → Worker → Handoff → Review；
- 每阶段保持单Agent Run和单Worker；
- Core Goal、权限、恢复和审计与功能同步测试；
- 每阶段都有可演示闭环；
- 不引入多Worker、通用编排平台、数据库或消息队列。

## 2. 阶段0：Pi能力探针

工作：

- 识别Pi executable、package和version；
- 安装最小Package/Extension；
- 验证context hook和关闭自动compaction；
- 验证工具注册、覆盖和禁用；
- 验证RPC prompt、state、events、steer、follow-up和abort；
- 验证Session、TUI交接和单写锁；
- 验证sandbox runtime/bubblewrap；
- 验证Chrome/Chromium自动化候选。

交付：`pi-capabilities.json`、兼容版本、契约测试、公开接口缺口和补丁决定。

退出条件：Package、Extension、context、RPC、Session、工具控制和沙箱能通过公开接口满足关键要求。

## 3. 阶段1：文件状态与唯一Agent槽

工作：

- 项目骨架、配置、构建和启动器；
- File State Store、原子JSON/Markdown、JSONL和锁；
- Goal、Cycle、Direction、Work Item和Run基础实体；
- 唯一Agent租约、心跳和进程组；
- Pi RPC Adapter；
- CLI serve/status/doctor/stop；
- 基础事件和恢复。

演示：只能启动一个测试Agent；第二个被拒绝；控制服务重启后识别旧租约和Session。

## 4. 阶段2：Goal Design与Core Goal

工作：

- Supervisor长期Session；
- Goal Design多轮对话；
- Core Goal候选、diff、revision、哈希和激活；
- 用户专用保存与激活接口；
- Supervisor专用`core_goal_read`；
- 每Cycle读取标记与最终决定revision校验；
- `goal-state.md`；
- Goal Design Web/API。

演示：用户只输入抽象目标，Supervisor生成候选；用户编辑并激活。激活前不能启动Worker；Supervisor未读取当前revision或读取后版本变化时不能提交决定。

## 5. 阶段3：Supervisor/Worker闭环

工作：

- Supervisor Plan/Review Cycle；
- 最小Direction正文；
- 配置控制的Direction失败计数；
- Work Item Brief和准入；
- 每Work Item独立Worker Session；
- Handoff Markdown/JSON原子发布；
- Worker角色和工具白名单；
- Worker禁止创建下一Work Item。

演示：Supervisor创建Direction与研究Work Item；Worker返回Handoff；Supervisor更新Goal State并创建下一Work Item。连续失败达到配置上限后，当前Direction不能继续。

## 6. 阶段4：自定义上下文

工作：

- Supervisor与Worker角色投影；
- Core Goal工具读取结果固定；
- 长输出对象化和哈希；
- `context_*`工具；
- context hook协议配对保护；
- 工作区版本和STALE引用；
- Handoff/Checkpoint恢复；
- 上下文超限一次降级重试。

演示：Worker产生超长日志；Supervisor只看到Handoff和引用，按需展开。Verifier不获得实现者完整Session；Worker不能读取Core Goal。

## 7. 阶段5：权限、Approval与人在回路

工作：

- Supervisor/Worker工具白名单；
- 路径规范化和统一文件工具；
- Shell Sandbox；
- Approval和权限快照；
- Worker遇到Approval后继续无依赖工作；
- 跨Work Item Approval列表与统一展示；
- steer、follow-up、pause、resume、abort和abandon；
- 外部副作用保护。

演示：Worker先后产生多个Approval，仍完成其余本地分析后才Handoff。用户回来时统一看到全部请求；决定后Supervisor创建新Work Item，不恢复旧Worker。

## 8. 阶段6：浏览器与完整UI

工作：

- 独立Chrome Profile；
- 导航、页面结构、截图、点击、输入和下载；
- 域名与动作Approval；
- Goal总览、Work Item历史、审批箱和系统状态；
- SSE、日报和Swagger UI。

演示：Worker可以读取公开页面；上传、提交或认证变化需要Approval；长页面内容被引用化。

## 9. 阶段7：唯一Managed Process Slot

工作：

- 全局Process Slot文件锁与原子状态；
- `process_start/status/log/stop`；
- Brief启动授权和角色权限；
- 独立Sandbox、PID、启动时间、PGID和硬超时；
- stdout/stderr、结果和Artifact；
- 普通Shell进程组清理；
- Process完成事件与后续Supervisor Review；
- 控制服务重启后的身份核对；
- API、CLI和UI状态卡。

演示：Worker启动长期测试后退出，Process继续运行；第二次启动失败；Worker不能停止；Supervisor停止整个进程组并创建后续Worker分析结果。

## 10. 阶段8：安装与发布候选

工作：

- Goal自动Cycle和预算上限；
- Direction失败上限；
- DORMANT与SATISFIED；
- 安装、卸载、升级和备份；
- 故障注入和长时间试运行；
- SBOM、许可证、校验和与发布文档。

退出条件：全部端到端场景通过，无已知权限旁路和P0/P1缺陷；长期运行不会突破Agent槽、Process槽、预算和沙箱边界。

## 11. 模块划分

| 模块 | 职责 |
|---|---|
| `domain` | Goal、CoreGoalRevision、Direction、Cycle、WorkItem、Handoff、Approval、ManagedProcess、Event |
| `store` | Markdown revision、原子状态、JSONL、锁和恢复 |
| `scheduler` | Agent槽、Job、租约、状态、预算和准入 |
| `supervisor` | Goal Design、Plan/Review schema和上下文 |
| `worker` | Brief执行、角色、Handoff和Checkpoint |
| `pi-adapter` | RPC、Session、TUI和能力探针 |
| `extension` | context hook、受控工具和Pi生命周期 |
| `context` | 对象、投影、预算、检索和陈旧检测 |
| `permissions` | 规则、路径、Approval、快照和角色白名单 |
| `sandbox` | sandbox-runtime、bubblewrap和进程组 |
| `process` | 唯一Managed Process槽、日志、停止和恢复 |
| `browser` | Chrome/CDP/Playwright薄适配 |
| `controller` | HTTP、SSE、认证和Web UI |
| `cli` | serve/status/doctor/goal/process/tui/stop |

保持单仓库和少包结构。V1不拆微服务。

## 12. 测试层次

### 12.1 单元测试

- Goal、Direction、Work Item和Cycle状态转换；
- 唯一Agent租约；
- Core Goal revision/hash和Cycle读取门禁；
- Supervisor决定schema；
- Direction失败计数；
- 路径规范化和权限优先级；
- 上下文预算与角色过滤；
- Handoff完整性；
- Approval累计与决定幂等；
- Process Slot占用、状态和角色权限；
- 事件脱敏。

### 12.2 组件测试

- 原子状态与JSONL尾部恢复；
- RPC Adapter与模拟Pi；
- Supervisor/Worker工具白名单；
- context hook协议配对；
- Session锁和TUI交接；
- Sandbox挂载与环境变量；
- API ETag、幂等和SSE重连；
- 工作区哈希和STALE Context Ref；
- Process独立沙箱、日志、PGID停止与重启识别。

### 12.3 集成测试

- 真实目标Pi Extension加载；
- Supervisor与Worker分别启动且不能并行；
- steer、follow-up和abort；
- Session持久化；
- 受控Shell和文件访问；
- Worker退出后普通进程清理与Managed Process保留；
- Pi Package安装和卸载。

### 12.4 端到端测试

在隔离Linux VM中从干净Pi开始执行完整Goal。沙箱、进程和权限不能只用mock验证。

## 13. 必测端到端场景

### E2E-01：Goal Design与Core Goal

创建抽象Goal，完成多轮对话、候选修改和激活。未激活时无Worker；Supervisor未读取当前Core Goal或读取后revision变化时不能Plan。

### E2E-02：Plan → Worker → Review

Supervisor创建一个Work Item，Scheduler准入，Worker生成Handoff，Supervisor重新读取Core Goal、更新Goal State并提交下一决定。

### E2E-03：开放Direction换向

Worker返回`APPROACH_EXHAUSTED`。Supervisor记录结果并生成不同Direction，不要求用户重新派活。

### E2E-04：Direction失败上限

模拟连续失败。达到配置上限后Scheduler拒绝当前Direction的新普通Work Item；Supervisor不能通过输出扩大或清零上限。

### E2E-05：串行独立验证

IMPLEMENTER结束后创建VERIFIER。确认没有第二Worker，Verifier使用独立Session和固定工作区版本。

### E2E-06：Core Goal变更

Worker运行时用户激活新revision。当前Run在安全点收到变化；Supervisor旧revision决定被拒绝，重新读取后才能继续。

### E2E-07：上下文隔离

在Worker Session写入秘密标记但不放入Handoff或引用。后续Worker不得看到该标记；Worker不得读取Core Goal。

### E2E-08：上下文换出

生成超过阈值的工具输出，验证模型投影只有引用；分块读取和哈希正确；重启后仍可打开。

### E2E-09：Approval继续执行与累计

Worker先后遇到两个需审批动作，同时仍有本地工作可做。两个Approval均落盘，Worker完成无依赖工作后才Handoff；用户统一看到两项，决定后创建新Work Item。

### E2E-10：实时Steer

Worker运行时发送steer；验证接受、投递和下一Review都有事件，旧方法在安全点调整或停止。

### E2E-11：强制中断

长工具运行中abort；终止整个Worker进程组；生成恢复报告；不自动重放非幂等动作。

### E2E-12：权限旁路

覆盖`..`、绝对路径、符号链接竞态、解释器间接访问、`/proc`、设备、Unix socket、Docker socket和SSH Agent。

### E2E-13：Supervisor越权

Supervisor尝试项目write/bash、Core Goal写入、直接启动Worker、启动Managed Process或一次创建两个Work Item，均被拒绝并审计。

### E2E-14：浏览器副作用

公开读取允许；跨域、上传和最终提交触发Approval；拒绝后无副作用；Profile不包含用户日常Cookie。

### E2E-15：Managed Process

Worker在Brief授权后启动长期Process并退出。Process继续、第二次启动失败、Worker无停止权限、Supervisor可停止整个PGID，日志和结果可由后续Worker读取。

### E2E-16：Managed Process恢复

Process运行时重启控制服务。PID、启动时间和PGID匹配时恢复监控；身份不确定时进入`NEEDS_REVIEW`且不自动重启。

### E2E-17：TUI交接

后台Agent安全暂停，TUI获取同一Session；退出后状态和消息完整，RPC/TUI不双写。

### E2E-18：安装与卸载

记录干净Pi核心清单，安装、运行Goal和Process烟雾测试并卸载；Pi核心未修改，用户数据默认保留。

### E2E-19：多Goal串行公平性

两个ACTIVE Goal始终共享一个Agent槽；Worker后优先完成配对Review，同优先级Goal不会永久饥饿。

## 14. 故障注入

| 注入 | 预期 |
|---|---|
| 状态临时文件写完前断电 | 旧快照仍有效 |
| JSONL追加半行 | 只修复无效尾部 |
| Core Goal revision写入但激活未完成 | 新revision不生效 |
| Supervisor输出完成但决定未提交 | Cycle不生效 |
| Handoff写完但发布事件缺失 | 不触发Review |
| Worker工具结果确认缺失 | 核对幂等性，不盲目重跑 |
| Agent心跳丢失 | 进入恢复，不启动第二Agent |
| 工作区外部修改 | `NEEDS_REVIEW` |
| 模型上下文超限 | 缩小投影并仅重试一次 |
| 沙箱缺失 | 无人值守Run拒绝启动 |
| Process启动后`active.json`未发布 | 核对进程身份，不启动第二个 |
| Process PID被复用 | 启动时间不匹配，进入`NEEDS_REVIEW` |
| Process忽略终止信号 | 宽限期后终止整个PGID |
| 磁盘接近满 | 停止新Run并保存最小Checkpoint |
| 浏览器崩溃 | 保留副作用不确定状态，不重复提交 |

## 15. 性能与资源目标

- Goal/Work Item列表典型P95小于200 ms；
- 用户消息和Approval决定持久化P95小于300 ms；
- Run结束到Review启动P95小于3秒，不含模型连接；
- 一万个Context Object内本地查询P95小于500 ms；
- 大对象分页或流式读取；
- 空闲时Agent不保持模型流式连接；
- 硬保证最多一个Agent Run和一个Managed Process；
- `process_status`不读取完整日志。

具体阈值在目标设备能力探针后调整。

## 16. 安全发布门槛

- 无已知工作区外写入旁路；
- 无sudo、daemon socket和第二Worker旁路；
- Core Goal只读与revision门禁通过；
- Supervisor/Worker工具白名单通过；
- 单个Approval不会被误当成已批准；
- 普通Shell不能逃逸为后台进程；
- Managed Process角色权限、硬超时和PGID终止通过；
- 沙箱缺失时失败关闭；
- 依赖漏洞、许可证和诊断包脱敏已审查。

## 17. 工期估算

在Pi公开接口满足探针的情况下，一名熟悉TypeScript、Node和Linux的开发者：

| 部分 | 难度 | 粗略量级 |
|---|---|---:|
| Pi探针和骨架 | 中 | 3–5天 |
| File Store、Agent槽、RPC和CLI | 中高 | 1–2周 |
| Goal Design、Core Goal revision | 中高 | 1–2周 |
| Supervisor/Worker/Handoff闭环 | 高 | 2–3周 |
| 自定义上下文 | 高 | 2–3周 |
| 权限代理与Linux沙箱 | 很高 | 2–4周 |
| 浏览器、Web/API和消息 | 高 | 2–3周 |
| 唯一Managed Process Slot | 中高 | 3–5天 |
| 恢复、安装和系统加固 | 高 | 2–3周 |

可演示闭环约3–5个全职开发周；包括权限、浏览器、Process、恢复、安装和系统测试的个人可靠V1约12–18个全职开发周。Pi接口缺口会增加工期。

## 18. 发布产物

- 构建包和SHA-256；
- package-lock；
- Pi兼容报告；
- OpenAPI；
- 配置和Markdown示例；
- 单元、集成和E2E报告；
- 沙箱与Process验证报告；
- SBOM和许可证；
- 安装、卸载和恢复演练；
- 已知限制与升级说明。

## 19. V1后再评估

- 多Worker并行；
- Git Worktree和自动合并；
- 多Managed Process或队列；
- 多模型投票；
- SQLite/PostgreSQL；
- 向量检索；
- 远程访问和多用户；
- macOS和Windows；
- 通用工作流编排。

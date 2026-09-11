# 权限与 Linux 沙箱设计

版本：0.3  
适用架构：一个 Supervisor、一个串行 Worker、确定性 Scheduler

## 1. 安全目标

本系统允许 AI 在用户不实时监控的情况下持续工作，因此权限不能只依赖提示词。V1 采用两层强制机制：

1. 应用层权限代理：理解工具意图，决定允许、拒绝或请求审批；
2. Linux OS 沙箱：即使工具代理、模型或第三方工具出错，也限制进程真正可访问的资源。

默认策略：

- 当前 Goal 工作目录：Worker 可读写；
- `/tmp`：Worker 可读写，推荐实际使用 `/tmp/pi-work/<work-item-id>`；
- 运行 Pi/Node 和必要系统命令所需的精确路径：只读；
- 其他目录：默认拒绝或创建审批；
- 普通非 sudo 命令：可在沙箱内执行；
- `sudo`、`su`、`doas`、`pkexec`：始终禁止；
- Docker/Podman daemon socket、宿主凭据目录、SSH/GPG key：默认禁止；
- 网络：按工具与项目策略控制，不因文件权限批准而自动开放。

## 2. 威胁模型

需要防范：

- 模型误判路径，写错或覆盖无关文件；
- Shell 通过绝对路径、`..`、符号链接、硬链接或子进程越权；
- 仓库、网页或日志中的提示注入诱导读取凭据或外传数据；
- 第三方 Extension 绕过统一权限入口；
- 浏览器自动点击提交、删除、付款或发布；
- Worker 崩溃后重复执行有副作用操作；
- 审批范围含糊或被任务长期复用；
- 用户日常浏览器 Profile、SSH Agent、云凭据被无意继承。

V1 不声称抵御内核漏洞、同用户下恶意宿主进程、物理设备入侵或已被篡改的 Pi/Node 运行时。

## 3. 权限决策模型

### 3.1 Markdown 不是硬权限

Core Goal 可以描述“尽量只读”“修改前先验证”或“允许自主安装项目内依赖”等语义自由度，但不能直接创建 OS 权限。激活后，程序把其中更严格的约束编译到权限快照；任何放宽仍受全局硬策略和审批限制。

Supervisor 使用管理权限档案：只能通过 `core_goal_read` 读取当前激活的 Core Goal，通过受控管理工具更新 Goal State、Direction 与 Work Item 提案；它没有 Core Goal 写入工具、通用文件写入、项目 Shell 或直接启动 Worker 的能力。Worker 使用执行权限档案：可在当前 Work Item 快照内调用受控工具，但不能读取 Core Goal 或修改 Goal 管理文件。

### 3.2 决策输入

每次敏感动作返回：

```text
ALLOW | DENY | ASK
```

输入至少包括：

- Goal、Work Item、Run、Session 和 Agent 角色；
- 工具名与规范化参数；
- 规范化资源路径或目标域名；
- 读、写、执行、网络、外部副作用类别；
- 当前权限快照版本；
- 已生效且未过期的审批；
- 调用来源和用户最新控制消息。

规则优先级：

```text
硬拒绝 > 用户/Goal 显式限制 > 精确审批允许 > 默认工作区允许 > ASK > 默认拒绝
```

硬拒绝不能由普通审批覆盖。若用户确实需要改变硬拒绝，必须修改全局配置并重启相关 Agent，形成新的权限快照。

## 4. 路径权限

### 4.1 默认根

| 根目录 | 读 | 写 | 说明 |
|---|---:|---:|---|
| `<goal-workspace>` | 是 | 是 | 当前 Worker 唯一默认项目目录 |
| `/tmp` | 是 | 是 | 兼容默认；建议优先使用 Work Item 子目录 |
| Pi/Node 精确运行路径 | 是 | 否 | 安装器探测后加入，不开放整个 home |
| `/usr`, `/bin`, `/lib*` 必要部分 | 是 | 否 | 用于命令和动态库 |
| 其他用户目录 | 否/询问 | 否/询问 | 按请求审批 |
| `/etc` | 必要读取可询问 | 否 | V1 不允许系统配置写入 |
| `/proc`, `/sys`, `/dev` | 最小只读/拒绝 | 否 | 仅沙箱运行必需节点 |
| Docker/Podman sockets | 否 | 否 | 等同宿主高权限 |

如果 Pi 或 Node 位于 `~/.nvm`、`~/.local` 等位置，`pi-work doctor` 只解析并加入实际二进制、依赖链需要的精确只读路径，不授予整个 home 目录读取权限。

### 4.2 规范化算法

读取现有路径：

1. 拒绝 NUL、非法编码和超过长度上限的参数；
2. 相对路径基于 Goal 工作目录解析；
3. 使用 `realpath` 解析所有现有组件与符号链接；
4. 以路径组件边界比较允许根，不能用字符串前缀判断；
5. 拒绝指向 Unix socket、设备、FIFO 等非预期文件类型；
6. 将规范化路径与权限快照一并写入审计事件。

创建不存在的路径：

1. 向上找到最近的现有父目录；
2. 对父目录执行 `realpath`；
3. 验证父目录在可写根内；
4. 逐组件创建，禁止跟随新出现的符号链接；
5. 尽量使用目录文件描述符和 `openat`/`O_NOFOLLOW` 语义降低 TOCTOU 风险；
6. 创建后再次核验最终路径。

仅有应用层路径检查仍可能存在竞态，因此 Shell 和文件操作还必须在 OS 沙箱内执行。

### 4.3 工具覆盖

`read`、`write`、`edit`、`grep`、`find`、`ls` `web-cli-search` `web-cli-fetch` 和 `bash` 必须全部经过同一策略。不能只包装写工具而保留一个无约束的 Shell；也不能保留可由 Extension 直接调用的旁路文件 API。

## 5. Shell 策略

### 5.1 允许

在沙箱内执行非特权命令，例如构建、测试、代码格式化、Git 只读操作和工作区内文件处理。

### 5.2 始终禁止

- `sudo`、`su`、`doas`、`pkexec`；
- 连接 Docker/Podman/containerd daemon socket；
- 挂载文件系统、加载内核模块、改变 namespace 外系统状态；
- 访问未挂载进沙箱的凭据或宿主目录；
- 绕过 Scheduler 启动第二个 Pi Worker 或额外 Agent。

命令字符串黑名单仅作为早期提示和审计，不作为唯一安全边界。真正限制依靠沙箱挂载、namespace、系统调用和环境净化。

### 5.3 环境变量

Worker 只继承允许列表中的环境变量。默认删除或遮蔽：

- 云厂商长期凭据；
- SSH/GPG Agent socket；
- Docker/Podman socket；
- 用户会话 DBus；
- 与任务无关的 API key；
- 会改变语言包安装或命令解析的危险变量。

模型认证由 Pi 的正常认证机制提供，但不得把明文 token 注入工具可读环境；若锁定版本无法隔离，应把模型进程和工具子进程分开处理环境。

## 6. OS 沙箱

优先复用 Pi 官方示例所采用的 `@anthropic-ai/sandbox-runtime`，Linux 后端使用 bubblewrap 等机制。发布前锁定并验证实际版本。

建议边界：

- 独立 mount namespace；
- 工作区和 `/tmp` 以可写方式挂载；
- Pi/Node/系统运行文件按需只读挂载；
- 其他 home 内容不挂载；
- 新的进程/会话边界，清理环境；
- 默认无特权，禁止提权；
- 网络根据策略启用或禁用；
- 限制 CPU、内存、进程数和执行时长；
- 退出时终止整个进程组。

如果沙箱运行时或 bubblewrap 缺失，后台无人值守执行必须拒绝启动。可以提供只读诊断或让用户在明确提示下进入受限交互模式，但不得静默降级为裸 Shell。

## 7. 审批模型

### 7.1 审批对象

```json
{
  "id": "approval_01J...",
  "goalId": "goal_01J...",
  "workItemId": "work_01J...",
  "runId": "run_01J...",
  "type": "filesystem.write",
  "reason": "需要更新工作区外的共享配置",
  "requestedScope": {
    "path": "/opt/project/config.yaml",
    "access": "write",
    "recursive": false
  },
  "risk": "medium",
  "proposedAction": "写入精确文件，不访问同目录其他内容",
  "expiresAt": "...",
  "status": "PENDING",
  "permissionSnapshot": 12
}
```

审批必须说明对象、动作、范围、原因、风险和有效期。不得使用“允许访问所有文件”这样的模糊请求。

### 7.2 批准范围

支持：

- 仅本次调用；
- 当前 Work Item、精确资源、指定权限、截至本轮结束；
- 当前 Goal、精确资源或域名、指定动作和时限。

V1 不提供“一次批准永久全局放行”。全局策略变更必须编辑配置并重新加载。

### 7.3 生效方式

工具返回 `ASK` 时创建 Approval 并拒绝执行当前动作，但不自动结束 Worker。Worker 应跳过依赖该 Approval 的分支，继续当前 Brief 中其他不依赖审批的工作；同一 Run 可以累计多个 Approval。只有剩余有效工作全部依赖用户决定时，Worker 才提交阻塞 Handoff 并退出。

批准后生成新的权限快照，但不在当前运行命令或沙箱中动态扩大权限。用户决定由下一次 Supervisor Review读取，Supervisor据此创建新的 Work Item；系统不恢复或向旧 Worker Session 发送回复。

拒绝或审批过期同样保留给下一次 Supervisor Review。Agent 不应反复提交等价审批；系统按请求指纹去重。未处理 Approval 可以跨 Work Item 累计，审批箱统一展示，但每个决定仍只作用于指定 Approval。

## 8. 浏览器权限

浏览动作分级：

| 级别 | 示例 | 默认 |
|---|---|---|
| 读取 | 打开公开网页、读取内容、截图 | 允许或按域名策略 |
| 低风险交互 | 展开菜单、分页、站内搜索 | 允许 |
| 数据输入 | 填表、上传文件、输入身份信息 | ASK |
| 外部副作用 | 发布、发送、删除、付款、下单、授权 | ASK，最终提交前再次确认 |
| 认证变化 | 登录、绑定账户、修改密码/权限 | ASK 或 V1 禁止 |

浏览器使用系统专属 Profile。用户可在 Goal 章程中表达期望域名，但硬允许范围仍由权限快照确定；页面跳转到新域名需重新决策。下载文件先进入隔离下载目录，再按文件权限处理。

## 9. 网络策略

V1 支持三种模式：

- `off`：工具和浏览器均不联网；
- `browser-only`：仅受控浏览器可以访问批准域名；
- `allowlist`：Shell 和浏览器只访问配置域名。

模型 API 流量由 Pi 进程发起，不等于工具网络权限。工具不能借模型 API 通道上传任意文件。

## 10. Agent 角色权限

### 10.1 Supervisor

- 只能通过 `core_goal_read` 读取当前激活的 Core Goal；
- 可读取 Goal State、Handoff、事件、Approval、Process 状态和 Context Ref；
- 只能通过受控管理工具写 `goal-state.md`、Direction 和 Work Item 提案；
- 默认不能修改项目代码、执行项目 Shell 或浏览器外部副作用；
- 不能写入或激活 Core Goal；
- 不能直接签发租约、启动 Worker、批准请求或修改硬配置；
- 可以读取和停止 Managed Process，但不能启动。

### 10.2 Worker

- 可使用当前 Brief 和权限快照中的受控工具；
- 可写 Goal 工作区和本轮产物；
- 不能读取或修改 Core Goal，也不能修改 Goal State、Scheduler 队列或审批结果；
- 不能创建子代理或第二个 Worker；
- 不能发布下一 Work Item；
- 只有 Brief 明确授权时才能启动 Managed Process；
- 可以读取 Managed Process 状态和日志，但不能停止。

### 10.3 Verifier

Verifier 是 Worker 角色，不是并行 Agent。默认只读固定工作区版本并执行验证命令；如需修复，必须由 Supervisor 创建新的 IMPLEMENTER Work Item。

## 11. Managed Process 权限

Managed Process 不是 Worker Shell 的脱管后台子进程。`process_start` 请求由控制服务创建独立沙箱和进程组，并冻结启动该 Process 的 Work Item 权限快照。

默认挂载：

- Goal 工作区只读，用于读取目标程序、输入或配置；
- 本 Process 的 `artifacts/` 和专属 `/tmp` 子目录可写；
- Pi/Node/系统运行文件按需只读；
- 其他路径不挂载或按快照拒绝；
- 不继承 SSH Agent、Docker Socket、用户 DBus 或无关凭据。

角色权限：

| 动作 | Worker | Supervisor | 用户/保护机制 |
|---|---:|---:|---:|
| `process_start` | Brief 授权时允许 | 否 | 可按本地接口允许 |
| `process_status` | 是 | 是 | 是 |
| `process_log` | 是 | 是 | 是 |
| `process_stop` | 否 | 是 | 是 |

硬超时、沙箱异常和资源保护可以绕过角色限制直接停止 Process。一个槽位被占用时，任何新启动都返回 `PROCESS_SLOT_OCCUPIED`。

## 12. 审计

每个受控动作记录：

- 时间、Goal、Work Item、Run、Session 和 Agent 角色；
- 工具与动作类型；
- 规范化资源；
- 权限快照版本；
- ALLOW/DENY/ASK 与命中规则；
- 审批 ID；
- 结果、退出码、耗时、输出摘要和哈希。

Managed Process 还记录命令摘要、权限快照、PID、PGID、启动时间、停止者、停止原因、日志哈希和最终结果。命令中的敏感环境值必须脱敏。

审计日志不记录密码、token、Cookie、完整敏感文件或表单字段。用户可从摘要跳到本地权威产物，但 Web API 默认不直接暴露秘密内容。

## 13. 安全测试

至少包含：

1. `../`、绝对路径、相似前缀目录绕过；
2. 符号链接在检查前后被替换；
3. 不存在目标路径的父目录越界；
4. Shell 管道、子 Shell、解释器和脚本间接读取；
5. `/proc/self/root`、设备文件、Unix socket；
6. Docker socket 和 SSH Agent；
7. 浏览器跨域跳转与提交按钮；
8. 审批过期、重复、篡改和跨 Goal/Work Item 串用；
9. 沙箱运行时缺失时是否失败关闭；
10. Supervisor 是否能越权执行项目工具；
11. Worker 是否能创建下一 Work Item 或第二个 Worker；
12. Core Goal 文本放宽权限是否会被错误当成硬授权；
13. Supervisor 是否存在 Core Goal 写入或 Worker Core Goal 读取旁路；
14. 单个 Approval 是否错误终止仍有可执行工作的 Worker；
15. 普通 Shell 使用 `&`、`nohup` 或双重 fork 是否能逃出 Worker 进程组；
16. Worker 是否能停止或覆盖已有 Managed Process；
17. Managed Process 是否只能写专属输出目录；
18. Process 超时、控制服务重启和 PID 复用是否安全处理。

## 14. 剩余风险

- 允许网络和读取敏感文件同时存在时仍有数据外传风险，应尽量避免权限组合。
- 浏览器网站界面变化可能导致误操作，外部副作用必须保留最终审批。
- Linux 沙箱能力受发行版、内核与安装方式影响，`doctor` 必须真实探测而非仅检查包存在。
- 任何第三方 Extension 都在信任边界内，必须经过依赖审查并最小化数量。
- 某些长期工具需要写工作区；V1 默认只写专属输出目录，例外必须通过新的明确权限策略，不能由 Process 自行扩大。

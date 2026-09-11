# Managed Process Slot 设计

版本：0.3  
目标：在不引入通用任务队列的前提下，支持一个可跨 Worker Session 运行的长期本地进程

## 1. 使用场景

普通Shell适合构建、测试和短命令，其生命周期不应超过当前Worker。以下任务需要更长生命周期：

- AFL等fuzz任务；
- 长时间测试或基准测试；
- 等待样本、文件或本地事件的观察进程；
- 需要数小时运行后再由其他Worker分析的命令。

Managed Process Slot只解决“一个长期进程如何安全跨Worker运行”。它不承担任务规划、Agent编排或通用作业调度。

## 2. 核心约束

- 全系统只有一个槽位；
- Managed Process不占Agent执行槽；
- Worker只能在Brief授权后启动；
- Worker和Supervisor可以读取状态和日志；
- Worker不能停止；
- Supervisor和用户可以停止；
- 硬超时和安全异常可以由控制服务强制停止；
- 槽位被占用时新的启动立即失败；
- 不排队、不抢占、不自动重启；
- 不提供AFL或其他工具专用解析逻辑。

## 3. 与普通Shell的区别

| 属性 | 普通Shell | Managed Process |
|---|---|---|
| 生命周期 | 当前Worker Run | 跨Worker Run |
| 启动者 | Worker | Brief授权的Worker |
| 进程归属 | Worker沙箱进程组 | 控制服务管理的独立沙箱和进程组 |
| Worker退出 | 整组终止 | 继续运行 |
| 并发 | 受Worker沙箱进程限制 | 全局固定一个槽位 |
| 日志 | 工具结果或Context Ref | 持久stdout/stderr |
| 停止权 | Worker可结束自己的当前命令 | Supervisor、用户或硬保护 |

`command &`、`nohup`、双重fork等方式不会变成Managed Process。Worker沙箱结束时仍清理其整个进程组。

## 4. 组件

Managed Process Manager位于本地控制服务中，包含：

- Slot Controller：判断槽位占用和原子启动；
- Process Launcher：创建独立沙箱、进程组和日志重定向；
- Monitor：检查PID、启动时间、PGID、退出码和硬超时；
- Log Reader：提供受限tail读取；
- Stop Controller：按权限停止整个进程组；
- Recovery：控制服务重启后重新识别进程；
- State Store：保存spec、state、result、日志和Artifact。

这些是同一薄模块的内部职责，不拆成独立服务。

## 5. 工具接口

只提供四个Agent工具。

### 5.1 `process_start`

仅Brief授权的Worker可调用：

```json
{
  "command": ["afl-fuzz", "-i", "corpus", "-o", "/process-output"],
  "cwd": "/workspace/project",
  "purpose": "对parser目标运行fuzz",
  "hardTimeoutSeconds": 86400
}
```

要求：

- `command`使用argv数组，不接受额外Shell拼接；
- `cwd`必须在权限快照允许范围；
- `purpose`用于Supervisor和用户识别任务；
- `hardTimeoutSeconds`不能超过系统上限；
- 写入位置由控制服务提供的Process输出目录映射；
- 环境变量只能来自允许列表。

成功响应：

```json
{
  "jobId": "process_01J...",
  "state": "RUNNING",
  "startedAt": "...",
  "hardTimeoutAt": "...",
  "outputDir": "process/jobs/process_01J.../artifacts"
}
```

槽位占用：

```json
{
  "error": "PROCESS_SLOT_OCCUPIED",
  "activeJobId": "process_01J..."
}
```

没有排队或替换参数。

### 5.2 `process_status`

Supervisor和Worker均可调用。无参数时返回当前槽位：

```json
{
  "occupied": true,
  "jobId": "process_01J...",
  "goalId": "goal_01J...",
  "createdByWorkItemId": "work_01J...",
  "purpose": "对parser目标运行fuzz",
  "state": "RUNNING",
  "startedAt": "...",
  "runtimeSeconds": 7200,
  "hardTimeoutAt": "...",
  "lastHeartbeatAt": "...",
  "logBytes": {
    "stdout": 48129,
    "stderr": 2011
  }
}
```

终态Job通过REST历史接口读取，不占槽位。

### 5.3 `process_log`

Supervisor和Worker均可读取日志尾部：

```json
{
  "stream": "stdout",
  "tailLines": 200,
  "maxBytes": 65536
}
```

响应包含实际返回范围、是否截断和Context Ref。工具不允许传任意文件路径。

### 5.4 `process_stop`

只向Supervisor和用户控制接口开放：

```json
{
  "reason": "运行时间已经足够，准备分析结果"
}
```

Worker工具清单中不存在`process_stop`。Worker只能在Handoff中写停止建议。

## 6. 启动流程

1. Worker调用`process_start`；
2. 控制服务校验Worker角色和Brief授权；
3. 获取全局Process Slot文件锁；
4. 确认`active.json`为空且无不确定旧进程；
5. 规范化命令、cwd、超时和权限快照；
6. 创建Job目录和临时spec；
7. 创建独立Linux沙箱与独立进程组；若控制服务由systemd user unit托管，则把Job放入独立的transient user scope，避免控制服务重启时被同一cgroup清理；
8. 把stdout和stderr重定向到Job日志；
9. 启动进程并记录PID、PGID和进程启动时间；
10. 原子发布`spec.json`、`state.json`和`active.json`；
11. 写`process.started`事件；
12. 向Worker返回Job ID。

进程启动失败时不占用槽位，失败原因写入该Job的`result.json`。

## 7. 为什么由控制服务启动

如果Worker直接执行：

```bash
afl-fuzz ... &
```

该进程仍属于Worker进程组，Worker退出时应被清理；若允许其逃脱，又会绕过资源、日志和停止控制。

因此`process_start`只提交启动请求。真正的进程由控制服务在独立沙箱与进程组中创建，Worker退出不会影响它。

## 8. 状态

```text
STARTING
RUNNING
STOPPING
EXITED
FAILED
STOPPED
TIMED_OUT
NEEDS_REVIEW
```

含义：

| 状态 | 是否占槽 | 说明 |
|---|---:|---|
| `STARTING` | 是 | 正在原子建立进程和状态 |
| `RUNNING` | 是 | 进程身份已确认且仍存活 |
| `STOPPING` | 是 | 正在终止进程组 |
| `NEEDS_REVIEW` | 是 | 无法确认原进程身份，保守阻塞新启动 |
| `EXITED` | 否 | 正常退出 |
| `FAILED` | 否 | 非零退出或启动失败 |
| `STOPPED` | 否 | 被Supervisor或用户停止 |
| `TIMED_OUT` | 否 | 达到硬超时被停止 |

## 9. 停止流程

1. 校验调用者是Supervisor、用户或硬保护；
2. 获取Slot锁并再次核对PID、启动时间和PGID；
3. 状态改为`STOPPING`；
4. 向整个进程组发送正常终止信号；
5. 等待`stopGraceSeconds`；
6. 仍存活则强制终止整个进程组；
7. 收集退出码、运行时长和停止原因；
8. 关闭日志句柄并写`result.json`；
9. 将`active.json`原子改为空；
10. 写`process.finished`事件。

硬超时走同一流程，终状态为`TIMED_OUT`。

## 10. 沙箱与权限

Process使用启动它的Work Item权限快照，但以更窄的默认挂载运行：

- Goal工作区只读；
- Process专属`artifacts/`可写；
- Process专属`/tmp`可写；
- 运行目标所需系统文件只读；
- 其他home目录、SSH Agent、Docker/Podman Socket、用户DBus和凭据不挂载；
- 网络继承Brief明确授权的模式；
- CPU、内存、进程数和文件大小使用Process配置上限。

V1不允许运行中的Process申请扩大权限。需要不同权限时，Supervisor停止现有Process并创建新的Worker Work Item。

## 11. 日志

每个Job保存独立`stdout.log`和`stderr.log`。

- 单文件使用`maxLogBytesPerStream`限制；
- 超出后按配置轮转，历史总量仍受Job目录上限约束；
- `process_log`只返回尾部并限制单次字节数；
- 大段日志进入Context Store后返回Context Ref；
- 日志显示前执行基础敏感值脱敏；
- 原始日志仍按本地权限保护，不通过未认证API暴露。

## 12. 存储

```text
process/
  active.json
  jobs/
    <process-id>/
      spec.json
      state.json
      stdout.log
      stderr.log
      result.json
      events.jsonl
      artifacts/
```

`spec.json`：

```json
{
  "id": "process_01J...",
  "goalId": "goal_01J...",
  "createdByWorkItemId": "work_01J...",
  "purpose": "对parser目标运行fuzz",
  "argv": ["afl-fuzz", "..."],
  "cwd": "/workspace/project",
  "permissionSnapshot": 12,
  "hardTimeoutSeconds": 86400,
  "createdAt": "..."
}
```

`state.json`保存PID、PGID、启动时间、状态和心跳；`result.json`保存退出码、结束原因、运行时长和Artifact引用；`active.json`只保存当前占槽Job ID、状态revision和锁定信息。

## 13. Agent交接

Worker启动Process后可以继续当前Brief中不依赖其最终结果的工作，然后提交Handoff：

```markdown
## Managed Process

- Job: process_01J...
- Purpose: 对parser目标运行fuzz
- State: RUNNING
- Output: process/jobs/process_01J.../artifacts
- Suggested next action: 运行2小时后检查日志和crashes目录
```

每个Supervisor Cycle自动获得Process状态卡。Supervisor可以继续安排其他Worker，也可以读取日志、停止Process或等待结果。

## 14. 完成与后续调度

Process进入终态时：

1. 写`result.json`和`process.finished`事件；
2. 释放全局槽位；
3. 将所属Goal标为可调度；
4. Scheduler在Agent槽可用时安排Supervisor Review；
5. Supervisor决定是否创建Worker分析日志和Artifact。

系统不自动让模型分析结果，也不根据日志内容自动启动Agent。

## 15. 控制服务重启

控制服务读取`active.json`并核对：

- PID是否存在；
- 进程启动时间是否匹配；
- PGID是否匹配；
- Job状态文件是否完整。

处理：

- 身份一致且存活：恢复监控；
- 身份一致但已退出：补全结果并释放槽位；
- 身份无法确认：标记`NEEDS_REVIEW`并继续占槽；
- 永不自动重启原Process。

不能只根据PID存在判断，因为PID可能被系统复用。

独立进程组只解决Shell级生命周期；若控制服务本身运行在systemd cgroup中，还必须使用独立transient user scope或等价隔离。安装验收要分别覆盖前台启动和systemd user service两种路径，不能假定父进程退出后子进程一定存活。

## 16. 配置

```yaml
managedProcess:
  enabled: true
  maxActive: 1
  defaultHardTimeoutSeconds: 21600
  maxHardTimeoutSeconds: 86400
  stopGraceSeconds: 10
  heartbeatIntervalMs: 2000
  maxLogBytesPerStream: 104857600
  maxLogReadBytes: 65536
  maxArtifactBytes: 1073741824
  limits:
    maxProcesses: 128
    maxMemoryMb: 4096
```

`maxActive`在0.3中必须为`1`；其他值配置校验失败，不作为隐藏的多槽功能。

## 17. REST与事件

REST资源：

- `GET /api/v1/process`：当前槽位；
- `POST /api/v1/process/start`：用户可选启动入口；
- `GET /api/v1/process/log`：读取日志尾部；
- `POST /api/v1/process/stop`：停止；
- `GET /api/v1/process/jobs/{processId}`：历史结果。

Agent工具使用同一控制服务内部能力，但角色权限不同。

事件：

- `process.start_requested`
- `process.started`
- `process.start_failed`
- `process.stop_requested`
- `process.finished`
- `process.timed_out`
- `process.recovery_required`

## 18. 明确不实现

- 第二个槽位；
- 等待队列；
- 优先级；
- 抢占；
- 自动资源分配；
- 基于日志模式自动唤醒；
- Process之间的依赖图；
- 自动重启；
- AFL、Jazzer或其他工具专用解析器；
- Worker停止或替换现有Process。

## 19. 验收测试

1. 未授权Worker调用`process_start`被拒绝。
2. 授权Worker启动后，Worker退出而Process继续运行。
3. 普通Shell后台进程随Worker退出被清理。
4. 槽位占用时第二次启动返回`PROCESS_SLOT_OCCUPIED`。
5. Worker无法调用`process_stop`。
6. Supervisor和用户可以停止整个进程组。
7. 子进程不会在停止后残留。
8. 硬超时产生`TIMED_OUT`并释放槽位。
9. 日志读取受行数和字节数限制。
10. Process不能写入专属输出目录之外的位置。
11. 控制服务重启能重新识别仍存活Process。
12. PID复用不会被误认为原Process。
13. 身份不确定时阻止新启动且不自动重启。
14. Process完成后对应Goal获得Supervisor Review机会。
15. Process历史和Artifact在槽位释放后仍可读取。

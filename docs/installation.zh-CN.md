# 安装与卸载

[English](installation.md) | 简体中文 · [文档目录](README.zh-CN.md)

本文说明 Pi Workbench 的受支持安装路径。首次安装命令从仓库根目录执行；安装完成后的 `pi-work` 命令可在任意目录执行。

[返回 README](../README.zh-CN.md) · [用户指南](user-guide.zh-CN.md) · [变更记录](../CHANGELOG.zh-CN.md)

## 目录

- [前置条件](#前置条件)
- [标准安装](#标准安装)
- [首次配置](#首次配置)
- [启动](#启动)
- [常规卸载](#常规卸载保留数据)
- [完全清理与精确复原](#完全清理与精确复原)
- [环境变量](#环境变量)
- [故障排查](#故障排查)

## 前置条件

必须满足：

- Linux x86_64 或 arm64；
- Node.js 24.x 与 npm；
- 可执行的 Pi Coding Agent `0.85.1`；
- `bwrap`；
- `/usr/bin/prlimit`；
- 目标工作区位于配置的 `paths.workspaceRoot` 下。

如果启用 `browser.enabled`，还需要 Google Chrome 或 Chromium。使用受控 Git 远程工具还需要 `/usr/bin/git`，其审批与支持范围见 [Web 与 Git 审批](network-policy.zh-CN.md)。模型凭据由 Pi 自己管理；安装器不会读取或复制 API key。

如果 Pi 是通过 `npm install --global @earendil-works/pi-coding-agent` 安装的，只需确认当前 shell 可以直接运行：

```bash
node --version
npm --version
command -v pi
pi --version
bwrap --version
```

Pi 必须精确输出 `0.85.1`，Node 主版本必须为 24。

## 标准安装

首次获取源码：

```bash
git clone https://github.com/tmgr-1/pi-workbench.git
cd pi-workbench
```

在仓库根目录运行：

```bash
./scripts/install.sh
```

安装器按以下顺序自动探测：

1. `--pi` / `PI_WORK_PI_EXECUTABLE` 显式覆盖；
2. 当前 `PATH` 中的 `pi`；
3. 当前 Node/npm 对应的全局 npm root 中的 `@earendil-works/pi-coding-agent`；
4. 无法唯一定位时失败并要求显式指定。

探测成功后会打印 Pi 的命令路径、符号链接最终目标、npm 包根目录、agent profile 和 Workbench 安装 prefix。默认 agent profile 是 `~/.pi/agent`；如果 Pi 使用 `PI_CODING_AGENT_DIR`，安装器会自动沿用它。生成的配置和安装收据会保存绝对 Pi 命令路径，因此以后不依赖当前工作目录。

Workbench 默认安装到探测出的 Pi npm prefix（例如 NVM 的当前 Node 版本目录），因此 `pi` 和 `pi-work` 位于同一个 `bin/`，无需另配 PATH。如果该 prefix 不可写，则安全回退到 `~/.local` 并打印提示。

使用 NVM、mise 或类似版本管理器时，应在准备长期使用的 Node 24 环境中执行安装；以后切换到另一套 Node/npm prefix 时，`pi` 和 `pi-work` 都可能暂时不在 PATH，切回原环境即可。

只有多套 Pi 并存或 PATH 指向的不是目标版本时，才需要覆盖：

```bash
./scripts/install.sh --pi /absolute/path/to/pi
./scripts/install.sh --pi-home /absolute/path/to/pi-prefix
```

默认业务数据位置与 npm 安装位置无关：

| 内容 | 路径 |
|---|---|
| CLI | `<探测出的可写 npm prefix>/bin/pi-work`；否则 `~/.local/bin/pi-work` |
| npm 包 | `<上述 prefix>/lib/node_modules/pi-workbench` |
| 配置 | `~/.config/pi-work/config.yaml` |
| 数据 | `~/.local/share/pi-work` |
| 状态/日志 | `~/.local/state/pi-work` |
| 缓存 | `~/.cache/pi-work` |
| 工作区根 | `~/pi-workspaces` |

`workspaceRoot` 会在初始化时创建。Web UI 在新建 Goal 的窗口中显示其展开后的绝对路径，用户只填写根目录下的子目录，缺失的目录会自动创建；CLI 的 `pi-work goal new --workspace` 则要求提供已存在的绝对目录。

自定义安装示例：

```bash
./scripts/install.sh \
  --pi /absolute/path/to/pi \
  --prefix /absolute/user-prefix \
  --config /absolute/config.yaml \
  --pi-agent-dir /absolute/isolated-pi-agent
```

`--pi-agent-dir` 会让 Pi Package 只安装到指定的 Pi agent profile。安装器不会直接覆盖旧版：发现旧版先提示卸载，确认后调用与 `pi-work uninstall` 相同的卸载脚本，再安装新版。默认保留已有配置、Token、Goal 数据和工作区。`--skip-checks` 只适合已经在同一提交上完成完整检查的发布流水线；它仍会构建和运行最终 doctor。

### 重新安装或更新版本

安全停止会中止当前 AI Run；被打断的工作可能进入 NEEDS_REVIEW，需复核后再继续。保留 Goal 数据并不等于盲目恢复尚未完成的外部操作。多实例卸载只清理本次选定配置的 owned data/state/cache；其他实例的数据默认保留。

交互终端再次执行 `./scripts/install.sh`，会先询问是否“卸载旧版再安装”。此确认不包含停止正在使用的服务；共享卸载器会另外征求安全停止同意，Managed Process 也需另行同意。任一确认被拒绝，旧版和服务保持原状。

非交互环境必须显式授权：

```bash
./scripts/install.sh --replace                 # 旧版没有服务占用
./scripts/install.sh --replace --stop-service  # 同意安全停止占用该安装包的服务
./scripts/install.sh --replace --stop-process  # 还同意停止 Managed Process
```

也可先在任意目录执行 `pi-work uninstall`，再回到新版源码目录执行安装器。重装会先完成新版检查和打包，然后才卸载旧版，避免新版构建失败时影响旧安装。卸载失败、尚有 TUI/不可核验进程占用或残留包目录时，安装器拒绝覆盖。旧版成功卸载后若新版安装失败，会回滚新版的注册/包，但不会自动恢复旧版；配置、Goal 与工作区仍保留，可重试安装。

安装流程会：

1. 校验精确版本与必要命令；
2. 通过 lockfile 运行 `npm ci`；
3. 运行 `npm run check` 并打包；
4. 若有旧版，确认并复用共享卸载流程；之后记录 Pi profile 和 settings 的安装前状态；
5. 在指定 prefix 中安装 npm 包；
6. 使用 Pi 官方 `pi install` 安装本地 Package；
7. 配置不存在时写入默认配置；已有配置仅迁移已知的旧默认值，保留其他设置；
8. 初始化带 ownership marker 的私有目录与 `0600` token；
9. 执行完整 `pi-work doctor`；
10. 失败时对已执行步骤做有界回滚。

本次 Web/Git 策略升级不需要手工修改配置：旧版缺少的 `network`、`web`、`git` 项会自动采用新版默认值，旧的“所有表单提交/输入都审批”行为不再生效。升级后重新启动服务，后续 Worker 即使用新工具和新策略；不是对正在运行的旧进程热更新。详情见 [Web 与 Git 审批](network-policy.zh-CN.md)。

审批策略升级也不用手工改配置：人工等待期限固定为 `0`，等价待审批固定启用去重，旧配置也会自动采用；重装时会写入这两个配置。新版服务启动时取消仍为待审批状态的旧请求期限，不自动复活历史 `EXPIRED` 请求，也不扩大旧的已批准授权。审批箱随后提供 **This time**、**Always in this Goal**、**Reject** 和 **Reject because**；命令行对应方式见[用户指南](user-guide.zh-CN.md#pi-work-approvals-与-pi-work-approval)。

只有回退到 `~/.local` 且其 `bin` 不在 `PATH` 时，安装器才会提示。此时可在 shell 配置中加入：

```bash
export PATH="${HOME}/.local/bin:${PATH}"
```

## 首次配置

编辑 `~/.config/pi-work/config.yaml`，至少核对：

```yaml
pi:
  executable: /home/alice/.nvm/versions/node/v24.19.0/bin/pi
  requiredVersion: "0.85.1"
  autoCompaction: true
  provider: null
  model: null

context:
  disablePiAutomaticCompaction: false

paths:
  workspaceRoot: ~/pi-workspaces
```

`provider` 和 `model` 可保留为 `null`，此时 Pi 使用自身已配置的默认值。若明确填写，应使用当前 Pi 安装可识别的值。

Supervisor 和 Worker 默认都开启 Pi 自动上下文压缩，现有 context hook 继续注入任务和项目状态。重装会将旧版的 `autoCompaction: false` / `disablePiAutomaticCompaction: true` 组合迁移为上述值；若旧配置只写了其中一个旧开关，也会迁移。需要主动关闭时，将 `pi.autoCompaction` 设为 `false`，并保持 `context.disablePiAutomaticCompaction: false`；这个组合在重装时会保留。修改配置后重启 Controller 生效。

若普通 Pi 也没有可用默认模型，Goal Design 会明确显示失败原因并保留草稿/反馈；配置好 Pi 模型和凭据后点击“重试 AI 设计”，不必重建 Goal。

配置是安全约束，不支持任意 YAML 功能：aliases、anchors、tags 与 merge keys 会被拒绝。有效配置可查看：

```bash
pi-work config effective --redact
pi-work doctor
```

## 启动

默认后台启动（`-b` 可以省略）：

```bash
pi-work serve
```

使用自定义配置：

```bash
PI_WORK_CONFIG=/absolute/config.yaml pi-work serve
```

启动命令等独立 Controller 就绪后退出，打印 PID、本地 URL、日志和 Token 文件位置、Token 来源与本次有效的 `apiToken`。CLI 退出或关闭终端不会停止后台进程。`pi-work serve --set-token 'YOUR_LONG_RANDOM_TOKEN'` 可指定本次进程使用的临时 Token，即使原文件已有 Token，也不会改写 `service.tokenFile`；下次不传此参数就使用原文件。最低 12 位、最多 4096 个 bearer-token 字符，建议更长的随机值。应先停止旧 Controller，再启动新进程。带 Token 的参数和回显都需要保护，可用 `--hide-token` 隐藏启动输出中的 Token，不要分享 shell 历史。后台子进程通过私有 IPC 接收，参数和环境中没有该凭据。

```bash
pi-work logs --console --limit 100
pi-work logs --console --follow   # Ctrl-C 只关闭查看器
pi-work status --json
pi-work stop --keep-process
pi-work serve --front             # -f：先停止旧实例，再前台启动
```

前后台启动默认都回显实际 Token，`--hide-token` 可隐藏；后台模式只有启动 CLI 打印，后台进程的 stdout/stderr 日志 `stateDir/logs/serve.log`（`0600`）不打印启动 Token。临时 Token 只留在内存，通过同用户私有 `0600` Unix socket 让本机 CLI 和安全卸载检查管理当前进程，不改原 Token 文件；进程退出时通道关闭，崩溃后的失效 socket 在下次启动时核验并回收。请按需在停机后清理旧控制台日志。原有 `pi-work logs` 仍读取结构化事件，不是控制台输出。不安装 systemd 服务，不提供登录/开机自启或崩溃自动重启。若自行包装为外部服务，请使用 `serve --front --hide-token` 并保留同一配置环境。

新配置默认监听 `0.0.0.0:43117`；升级不改写已有配置中显式填写的 `service.host`。`--host 0.0.0.0` 覆盖本次启动，修改 `service.host` 可持久更改；`--host 127.0.0.1` 则只允许本机访问。其他设备通过服务器 IP 或域名连接，通配监听时打印的回环 URL 留给本机 CLI 和 Agent 使用。Token 不加密 HTTP，请配置防火墙，在不可信网络中使用 HTTPS、VPN 或 SSH 隧道，详见[安全模型](security.zh-CN.md)。

## 常规卸载（保留数据）

在任意目录执行：

```bash
pi-work uninstall
```

不必回到源码目录，也不必再次填写 Pi、npm prefix 或 agent profile。命令从安装收据读取这些值；旧收据缺少字段时会重新自动探测 Pi。

卸载过程先在安装包内建立原子屏障，新启动的 `pi-work` 命令会失败关闭；随后扫描当前用户的 `/proc`，确认是否还有进程正在使用同一份 Pi Workbench npm 包：

- 发现任何 Controller 时，先核验全部 PID/启动时间、配置和运行状态，再统一请求安全停止同意；多个配置及环境变量指定的实例也会检查；
- 交互终端未给停止选项时逐项询问；非交互环境直接拒绝，需显式使用 `--stop-service`（服务/当前 AI Run）或 `--stop-process`（还包括 Managed Process）；
- `--yes` 只确认 purge/profile 恢复，不会隐含安全停止授权；
- TUI 或其他 CLI 占用、不可核验服务、没有服务管理的孤立进程，在停止任何实例和删文件前拒绝；不会强杀，须先手动退出或用原配置安全停止；
- 由本版本启动且经 `--keep-process` 留下的 Managed Process 也带有安装包和 stateDir 标记，会作为占用者被发现；
- Managed Process 必须另获同意，不能由 `--stop-service` 或 `--yes` 猜测停止；
- 只有在获得授权后，才通过与 `pi-work stop` 共享的安全停止逻辑停止全部已核验服务；PID 重用或超时会拒绝删除包。

显式停止目标 Managed Process 后，卸载器会在屏障内最多等待 5 秒，直到该进程组的 namespace/子进程记录从 `/proc` 完全消失；超时仍然拒绝删除包文件。

例如：

```bash
PI_WORK_CONFIG=/path/to/other.yaml pi-work stop --stop-process
pi-work uninstall
```

默认卸载：

- 使用 Pi 官方 remove 能力移除 Package；
- 移除用户 prefix 中的 npm 包与启动器；
- 使用 `lstat/readlink` 检查并删除仍指向本包的残留软链接（包括断链）；其他安装或普通文件占用 `bin/pi-work` 时拒绝修改；
- 删除带有效 ownership marker 的可重建缓存；
- 保留配置、Goal 数据、Session、Context、事件和状态日志；
- 仅当 Pi settings 自安装后没有并发变更时，逐字节恢复安装前 settings；否则保留用户并发变更。

卸载器发现 Managed Process 仍占槽时会拒绝继续。

## 完全清理与精确复原

测试环境或确认不再需要任何 Workbench 数据时：

```bash
pi-work uninstall \
  --stop-process \
  --purge-data \
  --restore-pi-profile \
  --yes
```

这是破坏性模式：它只删除配置解析得到且带正确 `.pi-workbench-owned.json` marker 的 data/state/cache 三个精确目录，并清除安装后在目标 Pi profile 中新增的路径，再恢复记录的 settings。通过 `--replace` 连续重装时，此显式清理模式保留首次安装的 profile/settings 基线；普通卸载仍保留用户在使用期间新增的 Pi 文件和并发 settings 变更。不要在已有个人数据的 profile 上用该模式“清理缓存”：它也会删除首次安装之后由你新增的路径。目标是根目录、HOME、符号链接、未标记目录或重叠路径时会失败关闭。

`--purge-data` 不删除位于 data/state/cache 之外的用户配置文件和工作区。测试时应把 HOME、配置、prefix、Pi agent directory 和 workspace 都放进一个专用临时根目录。

成功后 `pi-work` 命令本身会随 npm 包一起消失。如果安装已损坏、CLI 无法启动，才从源码目录使用恢复入口：

```bash
./scripts/uninstall.sh --config /absolute/config.yaml
```

## 环境变量

受支持的部署覆盖项：

- `PI_WORK_CONFIG`
- `PI_WORK_DATA_DIR`
- `PI_WORK_STATE_DIR`
- `PI_WORK_CACHE_DIR`
- `PI_WORK_WORKSPACE_ROOT`
- `PI_WORK_TOKEN_FILE`
- `PI_WORK_HOST`
- `PI_WORK_PORT`
- `PI_WORK_PI_EXECUTABLE`
- `PI_WORK_PREFIX`（安装/卸载脚本）
- `PI_CODING_AGENT_DIR`（Pi profile）

环境变量优先于配置中的对应部署值。设置 `PI_WORK_DATA_DIR` 时，隔离浏览器的 `profileRoot` 会自动随之迁移到该目录下的 `browser-profiles/`。不要通过环境变量传入大段权限策略或模型凭据。

## 故障排查

安装失败时先保留完整终端输出，然后运行：

```bash
PI_WORK_CONFIG=/absolute/config.yaml ./scripts/doctor.sh --json
```

常见原因是版本不精确、`bwrap` 被内核策略禁用、Chrome 不存在、token 权限不是 `0600`、自定义目录已含未知文件或工作区不在 `workspaceRoot` 下。更多恢复方法见 [operations.md](operations.zh-CN.md)。

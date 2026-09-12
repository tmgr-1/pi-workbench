# 安装与卸载

本文说明 Pi Workbench 0.3 的受支持安装路径。命令从仓库根目录执行。

## 1. 前置条件

必须满足：

- Linux；
- Node.js 24.x 与 npm；
- 可执行的 Pi Coding Agent `0.85.1`；
- `bwrap`；
- `/usr/bin/prlimit`；
- 目标工作区位于配置的 `paths.workspaceRoot` 下。

如果启用 `browser.enabled`，还需要 Google Chrome 或 Chromium。模型凭据由 Pi 自己管理；安装器不会读取或复制 API key。

安装前先确认：

```bash
node --version
npm --version
/absolute/path/to/pi --version
bwrap --version
```

Pi 必须精确输出 `0.85.1`，Node 主版本必须为 24。

## 2. 标准安装

```bash
./scripts/install.sh --pi /absolute/path/to/pi
```

也可把可执行文件或包含 `bin/pi` 的目录传给 `--pi-home`：

```bash
./scripts/install.sh --pi-home /absolute/path/to/pi-prefix
```

默认位置：

| 内容 | 路径 |
|---|---|
| CLI | `~/.local/bin/pi-work` |
| npm 包 | `~/.local/lib/node_modules/pi-workbench` |
| 配置 | `~/.config/pi-work/config.yaml` |
| 数据 | `~/.local/share/pi-work` |
| 状态/日志 | `~/.local/state/pi-work` |
| 缓存 | `~/.cache/pi-work` |
| 工作区根 | `~/pi-workspaces` |

自定义安装示例：

```bash
./scripts/install.sh \
  --pi /absolute/path/to/pi \
  --prefix /absolute/user-prefix \
  --config /absolute/config.yaml \
  --pi-agent-dir /absolute/isolated-pi-agent
```

`--pi-agent-dir` 会让 Pi Package 只安装到指定的 Pi agent profile。安装器拒绝覆盖已经存在的 Pi Workbench npm 安装。`--skip-checks` 只适合已经在同一提交上完成完整检查的发布流水线；它仍会构建和运行最终 doctor。

安装流程会：

1. 校验精确版本与必要命令；
2. 记录 Pi profile 和 settings 的安装前状态；
3. 通过 lockfile 运行 `npm ci`；
4. 运行 `npm run check` 并打包；
5. 在指定 prefix 中安装 npm 包；
6. 使用 Pi 官方 `pi install` 安装本地 Package；
7. 只在配置不存在时写入默认配置；
8. 初始化带 ownership marker 的私有目录与 `0600` token；
9. 执行完整 `pi-work doctor`；
10. 失败时对已执行步骤做有界回滚。

如果 `~/.local/bin` 不在 `PATH`，安装器会明确提示。可使用绝对 CLI 路径，或在 shell 配置中加入：

```bash
export PATH="${HOME}/.local/bin:${PATH}"
```

## 3. 首次配置

编辑 `~/.config/pi-work/config.yaml`，至少核对：

```yaml
pi:
  executable: /absolute/path/to/pi
  requiredVersion: "0.85.1"
  provider: null
  model: null

paths:
  workspaceRoot: ~/pi-workspaces
```

`provider` 和 `model` 可保留为 `null`，此时 Pi 使用自身已配置的默认值。若明确填写，应使用当前 Pi 安装可识别的值。

配置是安全约束，不支持任意 YAML 功能：aliases、anchors、tags 与 merge keys 会被拒绝。有效配置可查看：

```bash
pi-work config effective --redact
pi-work doctor
```

## 4. 启动

前台启动：

```bash
pi-work serve
```

使用自定义配置：

```bash
PI_WORK_CONFIG=/absolute/config.yaml pi-work serve
```

当前版本故意不自动安装 systemd 服务或启用开机启动。若自行包装为服务，应保留同一个配置环境，并确保一次只启动一个 Controller。

## 5. 常规卸载（保留数据）

先停止服务；如果 Managed Process 正在运行，应先显式停止它：

```bash
pi-work process stop --reason "uninstall"
pi-work stop --keep-process
./scripts/uninstall.sh --pi /absolute/path/to/pi
```

默认卸载：

- 使用 Pi 官方 remove 能力移除 Package；
- 移除用户 prefix 中的 npm 包与启动器；
- 删除带有效 ownership marker 的可重建缓存；
- 保留配置、Goal 数据、Session、Context、事件和状态日志；
- 仅当 Pi settings 自安装后没有并发变更时，逐字节恢复安装前 settings；否则保留用户并发变更。

卸载器发现 Managed Process 仍占槽时会拒绝继续。

## 6. 完全清理与精确复原

测试环境或确认不再需要任何 Workbench 数据时：

```bash
./scripts/uninstall.sh \
  --pi /absolute/path/to/pi \
  --purge-data \
  --restore-pi-profile \
  --yes
```

这是破坏性模式：它只删除配置解析得到且带正确 `.pi-workbench-owned.json` marker 的 data/state/cache 三个精确目录，并清除安装后在目标 Pi profile 中新增的路径，再恢复记录的 settings。目标是根目录、HOME、符号链接、未标记目录或重叠路径时会失败关闭。

`--purge-data` 不删除位于 data/state/cache 之外的用户配置文件和工作区。测试时应把 HOME、配置、prefix、Pi agent directory 和 workspace 都放进一个专用临时根目录。

## 7. 环境变量

受支持的部署覆盖项：

- `PI_WORK_CONFIG`
- `PI_WORK_DATA_DIR`
- `PI_WORK_STATE_DIR`
- `PI_WORK_CACHE_DIR`
- `PI_WORK_WORKSPACE_ROOT`
- `PI_WORK_TOKEN_FILE`
- `PI_WORK_PORT`
- `PI_WORK_PI_EXECUTABLE`
- `PI_WORK_PREFIX`（安装/卸载脚本）
- `PI_CODING_AGENT_DIR`（Pi profile）

环境变量优先于配置中的对应部署值。设置 `PI_WORK_DATA_DIR` 时，隔离浏览器的 `profileRoot` 会自动随之迁移到该目录下的 `browser-profiles/`。不要通过环境变量传入大段权限策略或模型凭据。

## 8. 故障排查

安装失败时先保留完整终端输出，然后运行：

```bash
PI_WORK_CONFIG=/absolute/config.yaml ./scripts/doctor.sh --json
```

常见原因是版本不精确、`bwrap` 被内核策略禁用、Chrome 不存在、token 权限不是 `0600`、自定义目录已含未知文件或工作区不在 `workspaceRoot` 下。更多恢复方法见 [operations.md](operations.md)。

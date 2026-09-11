# 安装、启动与运维设计

版本：0.3

## 1. 交付目标

用户提供一个可正常运行的干净 Pi 安装目录。本项目在独立开发目录完成构建和测试，然后以类似 `make install` 的体验安装为 Pi Package，并生成统一入口 `pi-work`。

安装不得：

- 修改 Pi 核心源码；
- 在 Pi 仓库中 `git pull` 第三方代码后直接改；
- 覆盖用户已有 Session、配置或认证；
- 向系统目录写入文件，除非用户显式选择系统级安装；
- 自动执行 sudo。

## 2. 支持基线

V1：

- Linux x86_64/arm64，以 Ubuntu LTS 为首个验收环境；
- Node 与 npm 版本由最终 `package.json` 的 `engines` 锁定；
- 一个经测试的 Pi 精确版本；
- bubblewrap 和兼容的 sandbox runtime；
- Chrome/Chromium 仅在启用浏览器工具时要求。

Mac 和 Windows 不属于 V1。代码中可以保留平台抽象接口，但不为未支持平台引入实现和依赖。

## 3. 源码包结构建议

```text
pi-work-manager/
  package.json
  package-lock.json
  pi-package.json
  src/
    extension/
    controller/
    scheduler/
    supervisor/
    worker/
    store/
    context/
    permissions/
    process/
    browser/
    cli/
    web/
  scripts/
    install.sh
    uninstall.sh
    doctor.sh
  patches/
  docs/
  openapi/
  examples/
  test/
  LICENSES/
```

实际 Pi Package 清单字段以锁定 Pi 版本的官方 package 规范为准。

## 4. 构建流程

推荐开发者命令：

```bash
npm ci
npm run lint
npm run typecheck
npm test
npm run build
npm run package
```

`npm ci` 保证严格按 lockfile 安装。构建产物进入 `dist/`，发布包不携带测试缓存、浏览器 Profile、Session、凭据或开发机绝对路径。

## 5. 安装接口

提供两种等价方式：

### 5.1 统一安装脚本

```bash
./scripts/install.sh --pi-home /absolute/path/to/clean-pi
```

脚本执行：

1. 验证目标路径是可运行 Pi 环境；
2. 读取 Pi 版本并匹配兼容矩阵；
3. 检查 Node、npm、bubblewrap 与可选浏览器；
4. 在项目侧完成 `npm ci`、测试和构建，或验证预构建包签名；
5. 调用 Pi 的官方本地包安装命令，例如 `pi install /absolute/path/to/package`；
6. 创建用户级 `pi-work` 启动入口；
7. 写默认配置但不覆盖已有配置；
8. 运行 `pi-work doctor`；
9. 输出安装清单和卸载命令。

### 5.2 直接 Pi 安装

熟悉 Pi 的用户可在构建后使用：

```bash
pi install /absolute/path/to/pi-work-manager
```

随后运行项目提供的初始化命令创建数据目录与启动器。确切命令在编码阶段根据目标 Pi 版本验证。

## 6. 安装位置

建议用户级目录：

```text
~/.local/bin/pi-work                 启动入口
~/.config/pi-work/config.yaml        配置
~/.local/share/pi-work/              Goal、Session 与状态数据
~/.local/state/pi-work/              日志和运行状态
~/.cache/pi-work/                    可重建缓存
```

如果用户指定自定义目录，所有位置都由一个根配置派生。安装器不能假定 `~/.local/bin` 已在 PATH，应检测并给出一次性提示。

注意：这些是控制服务自身路径。Supervisor/Worker 默认不能用普通文件工具读取全部内部数据，只能通过受控接口访问当前 Goal 数据。

## 7. 启动入口

```bash
pi-work serve
pi-work status
pi-work doctor
pi-work goal new
pi-work goal open <goal-id>
pi-work supervisor <goal-id>
pi-work process status
pi-work process log
pi-work process stop
pi-work tui <session-id>
pi-work stop
```

可选便捷命令：

```bash
pi-work open
pi-work logs --goal <goal-id>
pi-work export <goal-id> --output <path>
```

- `serve`：以前台模式启动控制服务，适合首次调试；
- `status`：读取服务、Goal、当前 Agent Run 和 Managed Process 简报；
- `doctor`：非破坏性环境检测；
- `tui`：安全交接后进入指定 Pi Session；
- `stop`：协作式停止服务和当前 Agent Run；若 Managed Process 仍在运行，必须明确提示用户先停止或选择保留服务；
- `open`：打开本地 Web UI。

V1 可附带 systemd user service 模板，但默认不静默启用开机自启。启用该模式时，Managed Process 必须运行在独立 transient user scope 中，不能与控制服务共享一个会在重启时整体清理的 cgroup。

## 8. 首次初始化

首次运行：

1. 创建配置与数据目录，权限为仅当前用户；
2. 生成本地 API token，文件权限 `0600`；
3. 选择默认工作区根；
4. 探测 Pi 可执行文件、版本和认证状态；
5. 探测沙箱和浏览器；
6. 创建默认安全策略和 Markdown 模板；
7. 启动控制服务；
8. 浏览器打开本地 Goal 总览页。

安装器不索取或复制模型 API key。用户应使用 Pi 已支持的认证流程。

## 9. `doctor` 检查项

结果分 `PASS`、`WARN`、`FAIL`：

| 检查 | 失败影响 |
|---|---|
| Pi 可执行文件与精确版本 | Agent Run 不启动 |
| Extension API/context hook | Agent Run 不启动 |
| RPC 与消息能力 | 后台模式不启动 |
| Session 读写与单写锁 | 对应 Goal 不启动 |
| Node/npm 与 lockfile | 安装或运行失败 |
| sandbox runtime/bubblewrap | 无人值守执行不启动 |
| 路径挂载实测 | 相关权限策略失败关闭 |
| Chrome/Chromium | 仅浏览器工具禁用 |
| 本地端口与 token 权限 | Web/API 不启动 |
| 单执行槽/第二 Worker 防护 | 失败时无人值守模式不启动 |
| Core Goal 只读工具与 revision 门禁 | Supervisor 自动决策不启动 |
| 普通 Shell 进程组清理 | Worker 无人值守执行不启动 |
| Managed Process 独立沙箱、单槽和恢复 | 长期 Process 功能禁用 |
| 数据目录空间 | 阈值不足时停止新 Run |

`doctor --json` 输出机器可读报告，便于支持和测试。报告须脱敏。

## 10. 配置加载

优先级从低到高：

1. 包内硬安全默认值；
2. 全局 `config.yaml`；
3. 当前权限审批生成的硬快照；
4. 已激活 Core Goal 中更严格的语义约束；
5. 当前 Work Item Brief 的更窄范围。

环境变量只用于路径和端口等少量部署项，不承载大段策略。所有最终配置都可用 `pi-work config effective --redact` 查看。

示例见 `examples/config.example.yaml`。

## 11. 升级

升级是显式操作：

```bash
pi-work upgrade --package /absolute/path/to/new-package
```

流程：

1. 停止创建新 Agent Run；
2. 活动 Supervisor 或 Worker 在安全点保存检查点；
3. 若 Managed Process 仍在运行，要求用户停止并确认结果已落盘；升级期间不自动迁移活进程；
4. 备份配置、状态 schema 版本和已安装包清单；
5. 验证新包、依赖锁和 Pi 兼容性；
6. 先运行只读迁移预检；
7. 安装并执行可回滚的数据迁移；
8. 运行 doctor 和冒烟测试；
9. 成功后恢复调度。

不要自动升级 Pi 或本项目。Pi 版本升级必须先通过兼容性测试。

## 12. 卸载

```bash
./scripts/uninstall.sh --pi-home /absolute/path/to/pi
```

默认行为：

- 停止本项目服务；
- 若 Managed Process 仍在运行则拒绝继续，直到用户明确停止；
- 使用 Pi 官方卸载能力移除 Package/Extension；
- 删除 `pi-work` 启动入口和可重建缓存；
- 保留用户 Goal、Markdown、Session、Context Ref、配置、日志和产物；
- 输出仍保留的数据目录。

只有用户显式传入数据清理选项，并再次确认精确路径，才处理持久数据。不得递归删除不确定路径。卸载后对 Pi 核心文件哈希/清单做核验，确认没有被本项目修改。

## 13. 备份与恢复

备份最小集合：

- 配置（不含可重新生成 token 时可省略 token）；
- goals 下的 Core Goal revision、状态、Supervisor/Worker Session、Handoff、上下文对象、审批、事件与产物；
- process 下的当前槽位、历史 spec、状态、日志、结果与产物；
- 版本清单和 schema 版本。

备份前暂停调度或使用应用提供的一致性快照命令。直接复制正在追加的 JSONL 可能得到不一致尾部。

恢复到另一台 Linux 机器时先安装兼容 Pi 和本项目版本，再导入数据并运行 `doctor` 与 `repair --check-only`。

## 14. 日志与问题诊断

```bash
pi-work status
pi-work doctor --json
pi-work logs --since 2h
pi-work logs --goal goal_...
pi-work export-diagnostics --output diagnostics.tar.gz
```

诊断包默认包含版本、脱敏配置、状态摘要、错误日志和依赖清单，不含模型凭据、Cookie、文件正文、完整对话或浏览器 Profile。加入额外内容前显示清单并征得用户确认。

## 15. 运行维护

- 定期查看磁盘阈值和过期审批；
- 定期检查 Managed Process 硬超时、日志体积和历史产物保留；
- 保持 Pi、本项目与 npm lockfile 的测试组合不变，直到计划升级；
- 浏览器 Profile 单独备份或舍弃，不与日常 Profile 混用；
- 审查新增 Extension，默认不安装非必要包；
- 对长期 Goal 定期生成里程碑 Handoff 和状态快照；
- 保留最近一次可用安装包和数据 schema 迁移工具。

## 16. 安装验收

1. 在干净 Pi 目标上一次命令安装成功。
2. Pi 原生命令在安装前后都可运行。
3. `pi-work doctor` 的必需项全部 PASS。
4. 创建测试 Goal，完成 Core Goal 激活并启动受沙箱保护的串行闭环。
5. `/tmp` 和工作区可写，其他目录被阻断。
6. `pi-work tui` 可进入 Supervisor 或 Worker Session 并安全返回 Scheduler。
7. 尝试启动第二个 Agent Run 时被拒绝。
8. 普通 Shell 后台进程随 Worker 退出，Managed Process 则在独立槽中继续。
9. 尝试启动第二个 Managed Process 时被拒绝。
10. 卸载后 Pi 核心未变化，用户数据默认仍在。

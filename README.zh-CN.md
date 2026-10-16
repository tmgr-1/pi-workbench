# Pi Workbench

[English](README.md) | 简体中文 · [文档目录](docs/README.zh-CN.md)

[English documentation](docs/README.md) · [中文文档](docs/README.zh-CN.md)

基于 [Pi Coding Agent](https://github.com/badlogic/pi-mono) 的本地 AI 工作台，主要面向**无人值守的长程任务与开放式研究**。

你先与 AI 明确目标，再让工作台持续进行规划、执行、复核，并决定下一步，不必全程盯着每一轮模型调用。研究路径可以随着新证据不断调整，无需事先写好所有步骤。你可以稍后回来查看结果、修订方向，或处理需要你决定的事项。

Pi Workbench 不替代普通 `pi`：原有的 Pi 使用方式保持不变。它额外提供项目调度、持久化状态和受控执行环境，面向 Linux 上的单个本地用户。

## 主要特点

- **以目标驱动研究**：与 AI 共同确定 Core Goal、研究范围、交付物和验收条件，只有你确认并激活后才开始执行。
- **持续规划与复核**：Supervisor 负责规划任务、检查 Worker 的发现，再据此调整下一步。两者串行运行，形成反复推进的研究循环，而不是只执行一份固定脚本。
- **独立任务上下文与结构化交接**：每个 Work Item 使用新的 Worker Session，并注入当前任务所需的上下文。Worker 通过 Handoff 交回结果；后续任务接收整理后的相关信息，而不是继承上一轮的完整对话。
- **进度持久化、结果可追溯**：保留目标版本、计划、执行记录、证据引用、审批和日志，方便检查结论依据、暂停与恢复任务、排查失败原因。
- **围绕目标组织的 Web UI 与 CLI**：各目标使用独立工作区；目标详情按设计、审批、状态、方向、工作历史和日志分区，方便随时查看进展和补充反馈。
- **受控执行与目标内授权**：文件、Shell、Web、Git 和浏览器操作遵循权限策略。可为下一个 Worker 单次授权，或在当前目标内持续授权同一操作范围，并可配置运行预算和停止条件。
- **项目清理**：可永久删除已放弃目标及其项目文件、记录和临时数据。
- **安全安装与卸载**：自动探测已有 Pi，卸载前检查其他实例，默认保留配置、任务数据和工作区。

无人值守运行仍受配置的预算和权限约束；需要人工处理才能继续时，工作台会停止自动推进，等待你处理。

Shell 与长期进程通过 bubblewrap 隔离且不直接联网，网页访问由受控工具处理。使用前请阅读[安全模型](docs/security.zh-CN.md)与[已知限制](docs/known-limitations.zh-CN.md)。

## 安装

先按[安装文档](docs/installation.zh-CN.md#前置条件)准备 Linux、Node.js、npm、Pi、bubblewrap 和 `prlimit`。浏览器工具还需要 Chrome 或 Chromium。具体兼容版本以安装文档为准。

```bash
git clone https://github.com/tmgr-1/pi-workbench.git
cd pi-workbench
./scripts/install.sh
```

安装器会自动探测 npm 安装的 Pi 及其 profile，完成检查、构建、注册和初始化。通常不需要填写 Pi 路径，也不需要额外执行 `pi-work init`；不会修改 Pi 源码或复制模型密钥。

已有安装时，安装器先询问是否卸载旧版；如有实例正在使用，还会另行征求安全停止同意。自定义路径、非交互安装和更新步骤见[安装与卸载](docs/installation.zh-CN.md)。

## 快速开始

先确保普通 `pi` 已配置可用的默认模型与凭据，然后启动工作台：

```bash
pi-work serve
```

1. 命令默认在后台启动，就绪后返回。打开打印的本地 Web 地址，使用回显的 `apiToken` 连接。`--set-token 'YOUR_LONG_RANDOM_TOKEN'` 可指定本次进程使用的临时 Token（至少 12 位）；不指定时使用原 Token 文件。页眉可切换中文或 English。
2. 点击“新建 Goal”，填写目标与项目子目录，例如 `demo`。页面会显示工作区根目录，缺失的子目录会自动创建。
3. 在设计页面与 AI 讨论，或直接编辑 Core Goal 草稿。“保存草稿”只保存内容，不会启动任务。
4. 确认目标、范围和验收条件后，点击“完成设计并开始研究”，进入规划、执行、交接和复核流程。
5. 在页面查看进展、处理审批，或暂停任务。每个 Goal 应使用独立、不重叠的工作区。

新配置默认监听 `0.0.0.0:43117`，其他设备用服务器 IP 或域名访问。已有配置的显式监听地址保留；`--host 0.0.0.0` 可覆盖本次启动，`--host 127.0.0.1` 则仅允许本机访问。Token 具有工作台控制权限，不要公开；HTTP 不加密，在不可信网络中请使用 HTTPS、VPN 或 SSH 隧道。

通过 `pi-work logs --console --follow` 查看后台控制台输出，使用 `pi-work stop --keep-process` 安全停止。`pi-work serve --front` / `-f` 切换前台。两种模式默认打印本次实际使用的 Token，可用 `--hide-token` 隐藏启动回显；临时 Token 不覆盖原文件、不进入后台日志，下次不带 `--set-token` 时恢复使用原文件。后台模式在 CLI 退出或终端关闭后仍运行，不安装自启服务，也不提供崩溃自动重启。

更完整的操作示例见[从零完成一个 Goal](docs/user-guide.zh-CN.md#从零完成一个-goal完整教程)。

## 命令行

工作台的管理命令以 `pi-work` 开头；普通 Pi 仍使用 `pi`。日常操作可以在网页完成，不必为每一步输入命令。

```bash
pi-work --help                 # 查看所有命令
pi-work init --help            # 查看某个命令的用途和参数
pi-work help goal new          # 查看嵌套子命令帮助
pi-work doctor                # 检查运行环境
pi-work status --json          # 查看运行中的服务状态
pi-work goal list              # 查看 Goal
pi-work uninstall             # 在任意目录卸载，默认保留数据
```

所有命令、参数及是否需要服务的说明见[用户指南](docs/user-guide.zh-CN.md)。

## 文档

| 文档 | 内容 |
| --- | --- |
| [安装与卸载](docs/installation.zh-CN.md) | 环境要求、自动探测、配置、更新与清理 |
| [用户指南](docs/user-guide.zh-CN.md) | 完整命令参考、教程、运行概念和常见问题 |
| [运维与恢复](docs/operations.zh-CN.md) | 日志、备份、进程管理与故障恢复 |
| [安全模型](docs/security.zh-CN.md) | 角色、权限、沙箱、网络和审批边界 |
| [Web 与 Git 审批](docs/network-policy.zh-CN.md) | 自动放行、下载/推送审批、工具示例与配置 |
| [已知限制](docs/known-limitations.zh-CN.md) | 当前不支持的能力与剩余风险 |
| [API 参考](openapi/openapi.yaml) | 本地控制 API 的 OpenAPI 定义 |
| [开发与测试](docs/development.zh-CN.md) | 架构、检查命令与隔离测试 |
| [变更记录](CHANGELOG.zh-CN.md) | 版本变更与升级说明 |

[原始设计](design/README.md)是受校验清单保护的历史输入；当前行为以源码、用户文档和运行时 API 为准。

## 贡献

欢迎提交问题报告和 Pull Request。开始前请阅读[贡献指南](CONTRIBUTING.zh-CN.md)。安全漏洞请按[安全政策](SECURITY.zh-CN.md)私下报告，不要在公开 Issue 中附上凭据或私有数据。

## 许可证

本项目采用 [MIT License](LICENSE)。外部组件保留各自的许可证，详见[第三方说明](THIRD_PARTY_NOTICES.zh-CN.md)。

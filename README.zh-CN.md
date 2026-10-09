# Pi Workbench

[English](README.md) | 简体中文 · [文档目录](docs/README.zh-CN.md)

[English documentation](docs/README.md) · [中文文档](docs/README.zh-CN.md)

基于 [Pi Coding Agent](https://github.com/badlogic/pi-mono) 的本地 AI 工作台，用于持续推进需要多轮规划、执行和检查的项目。

你先与 AI 共同确定目标，再由 Supervisor 规划任务、Worker 执行任务，最后交回结果供 Supervisor 检查。通过 Web UI 查看进度、调整目标和处理审批，也可以使用 `pi-work` 命令行管理。

Pi Workbench 不替代普通 `pi`：原有的 Pi 使用方式保持不变。它额外提供项目调度、持久化状态和受控执行环境，面向 Linux 上的单个本地用户。

## 功能

- **共同设计目标**：与 AI 讨论并编辑 Core Goal，只有你确认并激活后才开始执行。
- **持续执行与复核**：Supervisor 与 Worker 串行运行，每个 Work Item 使用独立的 Worker Session，通过 Handoff 交接结果。
- **可查看的项目记录**：保留目标版本、计划、执行记录、上下文引用和审批，支持暂停、恢复与故障检查。
- **受控的工具访问**：文件、Shell、网络和浏览器操作受权限约束；未知或高风险操作需要审批。
- **项目清理**：可永久删除已放弃目标及其项目文件、记录和临时数据。
- **安全安装与卸载**：自动探测已有 Pi，卸载前检查其他实例，默认保留配置、任务数据和工作区。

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

1. 打开终端打印的本地 Web 地址，用打印的 API Token 连接。页眉可切换中文或 English。
2. 点击“新建 Goal”，填写目标与项目子目录，例如 `demo`。页面会显示工作区根目录，缺失的子目录会自动创建。
3. 在设计页面与 AI 讨论，或直接编辑 Core Goal 草稿。“保存草稿”只保存内容，不会启动任务。
4. 确认目标、范围和验收条件后，点击“完成设计并开始研究”，进入规划、执行、交接和复核流程。
5. 在页面查看进展、处理审批，或暂停任务。每个 Goal 应使用独立、不重叠的工作区。

服务默认只监听本机地址。API Token 具有本地 API 访问权限，不要公开；如需将启动输出写入日志，请使用 `pi-work serve --hide-token`。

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

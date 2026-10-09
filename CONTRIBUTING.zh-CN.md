# 贡献指南

[English](CONTRIBUTING.md) | 简体中文 · [文档目录](docs/README.zh-CN.md)

欢迎通过 Issue 和 Pull Request 改进 Pi Workbench。提交前请先阅读[用户指南](docs/user-guide.zh-CN.md)和[已知限制](docs/known-limitations.zh-CN.md)，确认预期行为。

## 报告问题

请提供：

- 问题描述、期望结果与实际结果；
- 最小复现步骤，尽量使用不含私有内容的示例；
- `pi-work --version`、系统与相关组件版本；
- 脱敏后的错误和日志；配置可用 `pi-work config effective --redact` 导出，再人工检查。

不要上传 API Token、模型凭据、完整 Session、个人 Pi profile 或私有工作区。安全漏洞请遵循 [SECURITY.md](SECURITY.zh-CN.md)，不要公开提交利用细节。

## 开发环境

支持的工具链见[安装要求](docs/installation.zh-CN.md#前置条件)。在仓库根目录执行：

```bash
npm ci --ignore-scripts --no-audit --no-fund
npm run check
npm run package:check
```

架构、测试类型和 E2E 的隔离要求见[开发与测试](docs/development.zh-CN.md)。不要把测试指向真实 Pi profile、生产配置或正在使用的工作区。

## 提交 Pull Request

1. 保持改动聚焦，说明解决的问题、行为变化和验证结果。
2. 修改行为时补充相应测试，并同步用户文档、配置示例或 API 定义。
3. 权限、安装、卸载、PID、路径和网络相关改动需要负向测试及隔离 E2E 验证。
4. 提交前运行 `npm run check`、`npm run package:check` 和 `git diff --check`。
5. 不要提交生成的 `dist/`、测试临时目录、日志、凭据或个人数据。

`design/` 是冻结的原始设计输入，受 `design/MANIFEST.sha256` 保护。一般实现变更应更新当前文档，不应改写历史设计来描述新行为。

## 文档约定

- 默认 `.md` 文档使用英文，中文放在对应的 `.zh-CN.md` 中，每篇提供语言切换；行为变化时同步更新两种语言。
- 命令、配置键、状态码和 API 字段在两种语言中保持一致，调整标题时同步维护本地链接与锚点。
- README 说明项目用途、安装与基本使用，提供详细文档入口，不维护发布版本号。
- 兼容版本与环境要求放在安装文档；版本变化与升级说明放在 [CHANGELOG.md](CHANGELOG.zh-CN.md)。
- 用户指南保留每个命令的用法和完整教程，使用可复制的示例及 GitHub 支持的 Markdown 链接。
- 新增或分发第三方材料时，保留其许可和归属声明，更新 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.zh-CN.md)。

项目代码和文档使用 [MIT License](LICENSE)。

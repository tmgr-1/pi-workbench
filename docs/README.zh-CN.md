# 文档目录

[English](README.md) | 简体中文 · [项目主页](../README.zh-CN.md)

## 从这里开始

1. 按[安装与卸载](installation.zh-CN.md)准备 Pi、安装工作台并启动服务。
2. 完成[从零教程](user-guide.zh-CN.md#从零完成一个-goal完整教程)，查询参数时再阅读命令参考。
3. 阅读[Web 与 Git 审批](network-policy.zh-CN.md)，了解自动放行范围和未来权限的生效方式。

## 指南

| 文档 | 内容 |
| --- | --- |
| [安装与卸载](installation.zh-CN.md) | 环境要求、Pi 自动探测、配置、更新与卸载 |
| [用户指南](user-guide.zh-CN.md) | 全部 CLI 命令、完整教程、运行概念和常见问题 |
| [运维与恢复](operations.zh-CN.md) | 日志、安全停止、备份、删除与故障恢复 |
| [Review 调度](review-scheduling.zh-CN.md) | 通知合并、复核期间的新信息及升级兼容 |
| [安全模型](security.zh-CN.md) | 角色、权限、沙箱、网络与审批边界 |
| [Web 与 Git 审批](network-policy.zh-CN.md) | 自动请求、敏感传输、下载与 Git 操作 |
| [已知限制](known-limitations.zh-CN.md) | 未支持能力与剩余风险 |
| [开发与测试](development.zh-CN.md) | 架构、检查命令与隔离 E2E |
| [变更记录](../CHANGELOG.zh-CN.md) | 行为变化与升级说明 |
| [发布说明](release-notes-0.3.1.zh-CN.md) | 对应版本的历史用法与验证记录 |
| [贡献指南](../CONTRIBUTING.zh-CN.md) | 问题报告、Pull Request 与双语文档约定 |
| [安全报告政策](../SECURITY.zh-CN.md) | 私下报告安全漏洞 |
| [第三方说明](../THIRD_PARTY_NOTICES.zh-CN.md) | 许可与依赖清单 |
| [OpenAPI 参考](../openapi/openapi.yaml) | 两种语言共用的本地控制 API 定义 |

## 示例

- [Core Goal](../examples/core-goal.example.zh-CN.md)
- [Work Item Brief](../examples/work-item-brief.example.zh-CN.md)
- [Worker Handoff](../examples/handoff.example.zh-CN.md)
- [配置](../examples/config.example.yaml)（共用配置值，中英文注释）
- [Managed Process spec](../examples/process-spec.example.json)

示例中的预算和项目要求用于展示写法；实际运行以配置和每个 Work Item 冻结的 Brief 为准。

[原始设计归档](../design/README.md)保留为受校验清单保护的中文历史输入。当前行为以这些指南、源码及运行时 API 为准。

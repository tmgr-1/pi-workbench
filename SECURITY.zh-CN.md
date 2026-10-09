# 安全报告政策

[English](SECURITY.md) | 简体中文 · [文档目录](docs/README.zh-CN.md)

## 受支持版本

目前仅支持 Pi Workbench `0.3.x`。请使用[安装文档](docs/installation.zh-CN.md#前置条件)中规定的精确运行环境。

## 报告安全漏洞

请通过私有渠道联系仓库维护者。不要在公开 Issue 中附上利用代码、API Token、模型凭据、私有 Session 或工作区内容。报告应包含：

- 受影响的 Pi Workbench 提交或版本；
- Linux、Node、Pi、bubblewrap 和浏览器版本；
- 被破坏的安全不变量；
- 使用模拟数据的最小复现步骤；
- 是否涉及文件系统、网络、浏览器、Approval、Agent 槽、Process 槽、安装或卸载；
- 脱敏后的事件和错误输出。

报告前先撤销已经泄露的 Token 或模型凭据。本地 API Token 可通过停止服务、安全替换配置中的 Token 文件为新的随机值并设置 `0600` 权限，然后重启来轮换。

## 报告范围

以下问题优先处理：

- 越过 Work Item 文件权限或 bubblewrap 边界；
- 原始 Shell 或 Managed Process 获得网络访问；
- 绕过精确域名或私网地址检查；
- 在未来权限快照生效前执行受 Approval 限制的操作；
- Worker 访问 Core Goal 或 Supervisor 专属操作；
- 同时出现两个 Agent Run 或 Managed Process；
- PID 重用处理不安全；
- 卸载或 purge 删除未认领目录或超出预期范围的目录；
- Token 或凭据通过 API、事件日志或模型上下文泄露。

产品面向单用户且只监听 loopback。已经能够以同一 Unix 用户任意执行代码的攻击，可能超出其隔离能力声明；仍欢迎报告这种能力如何引发意外的 Workbench 安全失效。

完整信任边界与威胁模型见[安全模型](docs/security.zh-CN.md)。

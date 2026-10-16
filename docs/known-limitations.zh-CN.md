# 已知限制

[English](known-limitations.md) | 简体中文 · [文档目录](README.zh-CN.md)

本文记录当前实现的能力边界。未提供的能力不能通过配置推断为已支持。

[返回 README](../README.zh-CN.md) · [安装与卸载](installation.zh-CN.md) · [安全模型](security.zh-CN.md)

## 运行环境与部署

- 面向 Linux 单用户使用，每个实例只能有一个 Controller；同一用户可通过配置的监听地址和 Token 远程访问 UI，但不是多租户或团队控制面。HTTP 未加密，应保护网络访问。
- 只验证[安装文档](installation.zh-CN.md#前置条件)列出的工具链；不自动升级 Pi，也没有就地 `pi-work upgrade`。
- 默认没有 systemd user unit、开机自启、托盘程序或自动打开浏览器；`pi-work open` 只打印 URL。
- `serve` 默认脱离终端运行，CLI 退出或终端关闭后仍继续执行；`--front` / `-f` 切换前台。不提供崩溃自动重启、开机自启，也不能绕过操作系统的用户会话清理策略。后台控制台日志可用 `logs --console [--follow]` 查看，但不自动轮转。
- Web UI 提供运行时 OpenAPI 下载，不内嵌第三方 Swagger UI bundle，以保持离线且无前端供应链依赖。
- 没有日报、诊断包导出、Goal 导出/导入或自动一致性备份命令。
- 文件存储设计用于单机；不支持 NFS/分布式锁、数据库复制或并发多进程写者。

## 工具与进程

- 原始 Shell 与 Managed Process 始终无网络；网络访问使用受控 Web/浏览器和独立 Git 工具。批准不会开放 Shell 网络，详见 [网络策略](network-policy.zh-CN.md)。
- `web-cli-search` 默认调用 DuckDuckGo HTML 搜索，也支持显式 HTTP(S) endpoint；不是带 API 凭据的供应商 SDK，结果按不可信网页处理。
- 浏览器支持受控页面的导航、结构、截图、CSS selector 点击和输入；文件下载须用 `web_download`。不支持 opaque 文件表单上传、WebSocket、后台 Worker/新窗口联网、任意 JavaScript、键盘宏或复用用户登录 profile。
- Git 远程工具目前只支持不需认证的 HTTP(S) smart-HTTP 与 SHA-1 普通工作仓库；不支持 SSH、URL 凭据、linked worktree、bare 工作目录、LFS、递归 submodule、force push 或删除远程分支。pull 只允许干净工作树 fast-forward，fetch 只更新 FETCH_HEAD。
- 敏感数据/业务副作用识别不是完备 DLP，依赖 Worker 声明、来源路径、模式和配置词；未知业务语义与编码秘密无法保证全部识别。
- 高风险浏览器动作的 Approval 只授权未来的新 Run；UI 不提供“现在继续刚才点击”。
- Managed Process 只有一个、只读工作区、一个 artifact 目录；没有队列、抢占、cgroup 总量核算或 `NEEDS_REVIEW` 强制释放命令。

## 状态与工作区

- 已放弃目标可以通过详情页永久清理。清理不是跨目录原子事务，失败保留进度供重试；不追踪或删除项目外用户文件，也不猜测无归属标记的旧共享临时目录。仅删除 workspace 目录仍不会自动停止任务或清除工作台内部数据。

- Direction 达到失败上限后只允许 MAINTAINER 恢复 Work Item（若可恢复）；不会自动执行 Git rollback，也不替用户删除未提交改动。
- 状态 schema 没有通用迁移框架。跨版本恢复前必须按发布说明备份并迁移。
- 可从旧版已保存 Core Goal/候选惰性初始化设计草稿，不会自动迁移已有冲突工作区。发现旧 Goal 共用或重叠目录时，界面提示并阻止启动研究；请在独立目录创建新 Goal，复制已确认的草稿。
- 工作区所有权检查针对同一 dataDir 中的所有 Goal。不同配置实例必须使用独立、不重叠的 workspaceRoot，不能用不同 dataDir 绕过检查后共同写入一个项目目录。
- Context 搜索是本地有界文本匹配，不是向量数据库；二进制 Context 只显示元数据。

## 隔离与剩余风险

- Controller 的文件工具有 canonicalization、`O_NOFOLLOW` 和原子父目录复核，但同 Unix 用户下的恶意并发进程仍可能制造残余 TOCTOU；受控 Shell 的真实 OS 边界来自 bubblewrap。
- 资源限制使用 `prlimit` 和 namespace，不等同于完整 cgroup 隔离；内核 OOM 与主机磁盘耗尽仍需运维监控。
- Doctor 的 Core Goal gate 检查包含源码契约检查；它不是形式化验证。

这些限制中的增强项不应通过放宽 fail-closed 策略实现。尤其不能为了 raw network、浏览器便利或恢复便利跳过 Approval、DNS/地址检查、PID 身份核验或 ownership marker。

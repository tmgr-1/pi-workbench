# Web 与 Git 审批策略

[English](network-policy.md) | 简体中文 · [文档目录](README.zh-CN.md)

[用户指南](user-guide.zh-CN.md) · [安全模型](security.zh-CN.md) · [已知限制](known-limitations.zh-CN.md)

这些规则由 **pi-work** 实现，不是 Pi 的内置审批。下面的工具是 Worker 工具，不是 `pi-work` 命令行子命令；日常使用时告诉任务你需要什么，由 Worker 调用。审批仍在 Web 的 Approval 页面或 `pi-work approval` 中处理。

## 哪些操作需要批准

| 操作 | 默认处理 |
| --- | --- |
| 公开网站的普通 GET、HEAD、搜索、跨域阅读 | 自动允许，无须域名白名单 |
| 不含敏感信息、不改变外部系统的 POST 查询 | 自动允许 |
| URL、查询、请求头或正文包含敏感信息 | 请求精确的传输审批 |
| 付款、发送、发布、授权、删除远程数据等外部更改 | 请求审批，不取决于 HTTP 方法 |
| IP 或域名解析结果含内网、本机、链路本地或非公网地址 | 请求该 origin 和解析地址的访问审批 |
| 将远程文件保存到指定路径 | 请求下载审批 |
| 远程 Git clone、fetch、pull | 请求单独的 Git 下载审批 |
| Git push | 请求单独的 Git 推送审批，绑定提交及目标分支 |
| 一般 Agent 网络工具访问本机 pi-work 管理端口 | 直接拒绝，不能通过审批放行 |

浏览器显示页面所需的图片等资源、读取文本/JSON 后生成 Context Ref，不算文件下载。显式保存网页、文本、压缩包、可执行文件等都使用下载工具；下载批准不包含运行文件的权限。浏览器原生下载仍关闭。

## Web 工具怎么用

Worker 调用示例（不是终端命令）：

```json
{"tool":"web-cli-fetch","input":{"url":"https://example.org/docs"}}
{"tool":"web-cli-fetch","input":{"url":"https://example.org/query","method":"POST","body":{"q":"public documentation"},"effect":"read"}}
{"tool":"web_download","input":{"url":"https://example.org/releases/tool.zip","path":"downloads/tool.zip"}}
```

- `web-cli-search`：`query` 必填；`endpoint` 可选，默认 DuckDuckGo HTML 搜索。不要把项目秘密放进搜索词。
- `web-cli-fetch`：`url` 必填；`method` 默认 GET，也支持 HEAD、OPTIONS、POST、PUT、PATCH、DELETE；可给 `headers`、字符串/对象 `body`，或用 `bodyPath` 读取文本请求体（与 `body` 二选一）。结果是有界文本/JSON及 Context Ref。附件或二进制响应改用 `web_download`。
- `sensitive: true`：声明请求含敏感信息。`sourcePaths` 说明数据来自哪些文件；`bodyPath` 自动加入来源检查。`effect: "external-change"` 声明会改变外部系统；声明为 `read` 不能覆盖已检测出的敏感信息或高风险动作。
- `web_download`：`url`、`path` 必填，支持请求头与敏感声明。路径相对当前 workspace，或使用工具的私有 `/tmp`。自动建父目录，但绝不覆盖已存在文件，也不会执行下载结果。
- 浏览器的普通搜索输入/查询提交不再一律审批。密码、敏感输入、高风险按钮和实际传输仍检查；输入授权和传输授权是不同范围，因此必要时会出现两项审批。

请求体、完整 URL 和敏感值不直接写入这些工具的审计摘要或新网络审批范围；审批用 origin、请求哈希和风险原因标识。批准绑定方法、完整 URL、请求头、正文及效果；换正文、目标或已失效的批准都要重新审批。

### 重定向、DNS 和管理端口

每跳都先重新解析 DNS、检查地址，并把实际连接固定在通过检查的 IP 上。经过内网再跳回公网，也必须先批准内网那一跳。跨 origin 重定向不会沿用 Authorization、Cookie 等凭据头。

文件下载审批绑定**最终 URL + 保存位置**，不是初始短链接或整个域名。为了知道最终地址和响应类型，会先发出 GET 并检查响应头；未经下载批准不消费文件正文，也不落盘。GET 自身可能改变外部系统时，仍须先声明外部更改。

本机 `43117`、当前实例管理端口，以及从同一安装包的运行实例中核验到的管理端口均禁止通过一般网络工具访问；支持配置额外受保护端口。检查涵盖本机网卡地址、loopback、域名别名和 IPv4-mapped IPv6。其他安装副本或代理转发到管理服务的端口须显式加入配置。正常内部工具 RPC、CLI 和用户 Web UI 不受此禁令影响。

## Git 是独立策略

```json
{"tool":"git_clone","input":{"repository":"https://example.org/team/project.git","directory":"vendor/project","branch":"main"}}
{"tool":"git_clone","input":{"repository":"https://example.org/team/project.git","directory":"vendor/release","branch":"v1.2.3","commit":"0123456789abcdef0123456789abcdef01234567"}}
{"tool":"git_fetch","input":{"repository":"https://example.org/team/project.git","directory":"vendor/project","branch":"main"}}
{"tool":"git_pull","input":{"repository":"https://example.org/team/project.git","directory":"vendor/project","branch":"main"}}
{"tool":"git_push","input":{"repository":"https://example.org/team/project.git","directory":"vendor/project","branch":"main"}}
```

四个工具都要求明确的 `repository`、workspace 内的 `directory` 和 `branch`。clone/fetch 的 `branch` 可以选择分支或 tag；同名时用 `refs/heads/<name>` 或 `refs/tags/<name>` 明确指定，普通名称有歧义时拒绝执行，不自行猜测。pull 只支持分支；push 仍使用普通本地分支名。

- `git_clone`：目标目录必须不存在，只下载选择的分支/tag 及其历史；不递归下载子模块。tag 支持 lightweight 和 annotated 两种；克隆 tag 后处于 detached HEAD（不附着在分支上）。
- `git_fetch`：只更新本地 `FETCH_HEAD`，不改工作树，也不顺带更新其他远程跟踪分支。
- `git_pull`：要求正在所选分支上、工作树干净，只允许 fast-forward；不自动解决冲突、覆盖改动或产生合并提交。
- `git_push`：将所选本地分支的具体 commit 推送到同名远程分支；不允许 force、删除、mirror、任意 refspec 或推送其他标签。审批涵盖该提交可达的历史，不只是当前文件差异；推送前必须检查历史是否含秘密。

Git 下载批准覆盖**仓库 URL + 操作 + 目录 + 分支/tag 选择器 + commit 固定值**。下载工具支持可选 `commit`：完整小写 40 位 SHA-1，或表示不固定提交的 `null`。固定值必须等于所选分支/tag 最终指向的 commit，而非 annotated tag 对象自身的 SHA。先在临时仓库中校验，再创建目标目录或更改项目内的 `FETCH_HEAD`/工作树；远程引用变化导致不匹配时直接失败，不删除固定值，也不转而申请更宽授权。clone 的批准不能拿去 fetch、换仓库、换选择器或 push。push 始终绑定 **commit**，等待期间分支新增提交需要新审批。Git 重定向换仓库也需要对应仓库批准；经过私网还需要网络访问批准。

省略 `commit` 时，控制器只从当前 Worker 的冻结权限快照中，复用其他范围完全相同且当前有效的唯一已批准固定 SHA；没有则选择 `null`，有多个候选则要求明确指定。显式 `null` 不能使用固定 SHA 的批准。选择候选不会消费一次授权，真正开始受保护尝试时才消费。旧的固定 SHA 审批保持原范围，升级后可直接使用，无须重新审批；旧 Worker 不会追溯获得新权限。

执行使用干净的临时 Git 仓库和仅允许 smart-HTTP 协议端点的转发器。Git 进程仍在断网沙箱内；传输结束后撤销转发能力，再操作本地工作树。不会开放原始 Shell 网络，不继承用户 credential helper、SSH agent、全局 Git 配置或 hooks。

当前只支持不需认证的 HTTP(S) smart-HTTP、SHA-1 普通工作仓库；需要凭据的远程仓库、SSH、`git://`、linked worktree、bare 工作目录、Git LFS、递归 submodule 不在本次实现范围。授权不会使这些尚未支持的能力变得可用。

本地 `git status/diff/add/commit`、本地路径 clone 等仍通过离线 `bash` 使用；不因 Git 网络策略额外审批，但仍受原有文件权限限制。直接在 `bash` 中运行远程 `git clone` 不会自动转成审批工具，仍然无法联网。

## 配置与兼容

```yaml
network:
  mode: public                # public（默认）/ allowlist / off
  allowedDomains: []          # allowlist 模式的精确域名，不自动覆盖子域
  protectedLocalPorts: [43117]
  sensitivePaths: [".env", ".env.*", "**/.env", "**/.env.*", "**/*.key", "**/*.pem", "**/secrets/**"]
  sensitiveTerms: []          # 项目特定敏感标识，不要在共享配置中保存真实密码
web:
  maxResponseBytes: 2097152    # 普通读取 2 MiB
  maxDownloadBytes: 104857600  # 单个文件 100 MiB
  maxRequestBytes: 2097152
  timeoutMs: 30000
git:
  maxTransferBytes: 268435456  # 单次累计传输/本地 push 对象快照上限
  timeoutMs: 300000
```

`mode: off` 关闭受控网络工具；`allowlist` 对名单外公网域名请求精确访问审批。白名单不能越过私网、敏感数据、外部变更、下载或管理端口规则。大小和超时是工具资源保护，不是 token 限制。

旧配置缺少这些字段时自动合并新默认值，无须重装。旧 `browser.allowedDomains`、`browser.allowPublicReadNavigation`、`sandbox.network.mode`、Brief 的 `network:域名` 和旧 `network` 域名审批不再授予受控 Web/Git 访问能力；它们不能扩大新策略。旧字段暂保留以读取旧配置，控制受控网络请改用 `network`。Shell 和 Managed Process 始终断网。

审批仍只进入**未来 Run 的权限快照**，不会自动重放原工具调用。批准后由 Supervisor 安排后续工作，Worker 用新快照重试。当前 Worker 应继续独立工作，并在 Handoff 中记录待批准操作。

被旧版 Git commit/tag 不一致问题停住的目标：按正常安装流程升级并重启，在当前人工问题下回答“复用已有批准的固定 commit”，然后恢复任务。无须重建目标，也不应为绕过旧限制批准更宽范围。旧版错误产生的 `commit:null` 待审批保留原记录，不会自动变成批准，也不阻挡已有授权的固定 commit 操作；可以拒绝它并说明已复用原批准。两个 Agent 的当前提示词会明确纠正历史摘要中“Git 工具不接受 commit”的过时结论。

人工决定无限等待（`defaultTtlMinutes: 0`）。**This time** 只给批准后新建的下一个 Worker 一次受保护的执行机会，在尝试前持久化消费；失败或重启不能复用。**Always in this Goal** 只持续授权当前 Goal 的精确申请范围，不是放行该域名所有操作或以后所有 push。**Reject because** 会把拒绝原因提供给两个 Agent 角色调整方案，不授予权限。待审批范围和 ID 会注入新 Worker 上下文，并在同一 Goal 的不同 Work Item 间原子去重。完整用法见[审批操作及例子](user-guide.zh-CN.md#pi-work-approvals-与-pi-work-approval)。

## 识别能力的边界

敏感检查组合了模型声明、来源文件规则、凭据模式、敏感字段及配置词；外部变更组合了动作声明、HTTP 方法、路径/操作词和 GraphQL mutation 检查。它不是能理解所有内容的防泄漏系统，不能保证识别任意编码秘密、业务语义或伪装成只读的接口。提示词要求不要上传项目敏感信息、不要规避检查，未知业务动作仍须 Worker 如实声明。

浏览器只转发受控页面的 HTTP(S) 请求。未受控的新窗口、后台 Worker、WebSocket 流量失败关闭；依赖这些功能的站点可能无法完整工作。文件表单的 opaque 上传未实现，可使用显式文本 `bodyPath`，不能通过浏览器隐式上传文件。

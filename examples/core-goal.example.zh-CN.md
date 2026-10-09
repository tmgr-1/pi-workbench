# Core Goal

[English](core-goal.example.md) | 简体中文 · [文档目录](../docs/README.zh-CN.md)

> Candidate revision: 3<br>
> Only the user can save and activate this document.<br>
> Natural language cannot loosen hard permissions.

## 原始目标

在不修改Pi核心的前提下，构建一个供单人长期使用的自主AI工作系统。它应能围绕抽象目标持续研究、实现和验证，并在人不在线时安全推进。

## 背景

用户不能实时监控Agent，希望晚间集中查看进展、Approval和反馈。系统必须保留原始证据与可恢复上下文，避免只依赖模型记忆。

## 范围

- Linux首发；
- 通过Pi Package、Extension、RPC和Session集成；
- 一个Supervisor和一个串行Worker；
- 自定义上下文、权限门禁、Approval、浏览器和本地UI；
- 一个跨Worker运行的Managed Process槽位；
- 文档、OpenAPI、安装与测试。

## 不在范围内

- 多用户与云控制面；
- 多Worker并行；
- 多Managed Process或Process队列；
- 自动Git合并；
- macOS与Windows；
- 生产环境自动发布。

## 期望产物

- 可安装的Pi Package；
- `pi-work`启动入口；
- 本地Web UI与OpenAPI；
- 可重放的Goal、Direction、Work Item、Handoff、Approval和事件；
- 人可读使用、运维和开发文档。

## 成功与停止信号

- 可以从抽象目标完成Goal Design、Plan、Worker、Handoff和Review闭环；
- 任一时刻最多一个Agent Run和一个Managed Process；
- Worker无法越过工作区、`/tmp`和批准路径；
- 服务重启后能从磁盘恢复，不盲目重放外部副作用；
- Context Ref可以按需卸载和展开，原始Session不丢失；
- 若锁定Pi版本缺少必要公开接口、沙箱不能失败关闭或硬预算耗尽，则停止自动推进并请求用户决定。

## Supervisor自由度

Supervisor可以自主创建和切换研究、实现、验证或恢复Direction。一次只能创建一个Work Item；不得修改项目代码、Core Goal、硬配置或Approval决定。

## Worker行为要求

Worker只执行当前Brief，不自行创建后续任务。遇到Approval时跳过受阻动作并继续不依赖审批的工作；只有剩余工作全部受阻时才提交Handoff。长期任务必须使用Managed Process工具。

## 必须询问用户的情况

- 扩大工作区外的读写权限；
- 登录、上传、发送、发布、删除、购买或授予访问；
- 修改总体目标、范围或硬预算；
- 合并保护分支或执行生产变更；
- 存在不可逆或无法确认的副作用。

## 研究、实现与验证偏好

优先查阅Pi官方文档和锁定版本源码；先完成最小垂直闭环；高影响结论通过独立Verifier Work Item验证。

## 资源使用倾向

此示例项目自行选择每个 Worker 不超过 30 分钟、15 轮或 50k token；每日自动循环不超过 20 次。长期 Process 硬超时不超过 24 小时。这些是示例项目的要求，不是 Workbench 的默认配置；当前 Worker 默认 `tokenLimit` 为 `null`。

## 工作区约定

工作区为用户选择的单一目录。代码Direction创建时记录`baseCommit`；成功后提交，失败达到上限后由Supervisor安排恢复到基线。不得自动合并到保护分支。

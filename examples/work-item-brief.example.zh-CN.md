# Work Item Brief

[English](work-item-brief.example.md) | 简体中文 · [文档目录](../docs/README.zh-CN.md)

> Work Item: `work_01JEXAMPLE`<br>
> Direction: `dir_01JEXAMPLE`<br>
> Role: `VERIFIER`<br>
> Goal State Revision: `23`

## Purpose

验证Pi自动compaction与context hook同时启用时，压缩后的模型视图仍包含当前任务和项目状态，同时保留原始Session。

## Known context

- `ctx_pi_context_api_extract`
- `ctx_previous_handoff_claims`
- 固定工作区版本：`git:4d3c2b1`

## In scope

- 阅读锁定Pi版本的官方源码与类型定义；
- 编写最小探针；
- 记录模型收到的视图和Session落盘内容；
- 给出VERIFIED、REFUTED或INCONCLUSIVE。

## Exclusions

- 不修改业务实现；
- 不读取其他Worker的完整Session；
- 不安装无关依赖；
- 不访问工作区外路径；
- 不启动Managed Process。

## Available tools and permissions

- 工作区只读；
- `/tmp/pi-work/work_01JEXAMPLE`可写；
- 允许执行本地探针和测试；
- 允许按引用读取指定上下文；
- `allowManagedProcessStart=false`。

## Local exit criteria

- 有可重放探针与输出；或
- 已证明当前权限或接口不足以验证；或
- 达到本轮预算；或
- 剩余工作全部依赖用户Approval。

## Return contract

- 一份原子发布的Handoff；
- finding的事实等级与证据引用；
- 探针路径、命令、退出码和绑定版本；
- Pending Approval ID；
- 未解决的不确定性和外部副作用。

## Effective budget

以下是本示例 Work Item 自行选择的限制，不是 Workbench 的默认配置。

- 30 minutes
- 30k tokens
- 10 turns
- 50 tool calls

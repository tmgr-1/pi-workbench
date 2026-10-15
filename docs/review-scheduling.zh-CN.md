# Review 调度

[English](review-scheduling.md) | 简体中文 · [文档目录](README.zh-CN.md)

## Review 是什么？

Review 是 Supervisor 检查一个 Work Item 的执行结果及目标当前信息，再提交下一步决定的一轮工作，不是再运行一次 Worker。

例如，Worker 执行期间两次审批先后完成，随后 Worker 提交 Handoff。系统收到了三条通知，但不一定需要做三次独立复核。调度器会将同一 Goal、同一 Work Item 尚在等待的普通 Review 合并为一批，保留全部通知、最早等待时间和最高优先级。不同 Goal、不同 Work Item 和恢复复核（Recovery Review）保持独立。

只要已有 Handoff，合并后的 Review 就会收到完整 Brief 和 Handoff，即使这一批最早是由审批通知触发。Cycle 会记录本批排队原因，以及准备输入时已取得的审批决定、用户消息和 Handoff，作为后续判断是否处理过的凭据。

## Review 进行中又有新信息怎么办？

正在运行的 Review 保持原有批次不变。新通知进入下一批等待处理，不会被悄悄塞入本轮输入，也不会在本轮结束时被一并删掉。

只有正式决策提交成功，输入凭据才证明哪些不可变通知已被处理。旧审批、Handoff 或消息的重复通知可以直接跳过，不再调用模型，也不占新的 Cycle 名额。未包含在本轮输入中的新审批决定仍保留。失败或未完成的 Cycle 不会把通知算作已处理。

未知原因和人工主动要求的复核仍会执行。同一个 Process ID 可能报告多次状态变化，不能仅凭进程 ID 相同就认定后来的通知过期；但等待中的进程通知仍可合并进一个 Review 批次。

## 一个完整例子

1. Review 开始前，审批 A、审批 B 和 Handoff A 均已到达。
2. 只执行一次 Review，一并查看三项信息并创建 Worker B。
3. 随后可以执行 Worker B，不会先跑两次多余的旧 Review。
4. 如果准备本轮输入后又出现真正的新审批，下一次 Review 仍会保留。

只有实际提交决策的 Supervisor Cycle 才消耗目标的对应次数。合并取消的队列条目保留为历史，不额外计数。

## Worker 何时算完成？

有效的 `handoff_submit` 是 Worker 的最后一个动作。只有后端校验并保存 Handoff、将 Work Item 标为 `HANDOFF_READY`、把 Review 持久化入队后，才会发出 `work_item.handoff_committed` 完成信号；信号必须匹配当前 Goal、Work Item 和 Run。模型说“完成了”、出现某个工具名，或磁盘上有一个 Handoff 文件，都不能单独证明本次交接成功。

越过这条边界后，Pi 扩展会结束工具批次，不再要求模型写一轮结束语。Controller 仅给进程清理留下短暂等待时间（`pi.stopGraceMs`），清理事件不再消耗工作预算。若 Pi 未及时退出，Controller 会停止本次 Run 的进程，并记录 `worker.cleanup_warning`；已接受的 Handoff 和 Review 都会保留。独立获得授权的 Managed Process 不会因此被停止。

交接成功前已经发生的轮次、token 或时间超限仍然算失败，迟到的 Handoff 不能抹掉它们。人工暂停、中止或放弃仍然有效，不会自动恢复目标。如果发布过程中已保存 Handoff，却未能把 Review 入队，Run 仍记录为失败；恢复逻辑会把已保存的报告交给 Review，不重新执行 Worker 工具或外部副作用。

## 升级兼容

按[正常更新流程](installation.zh-CN.md#重新安装或更新版本)升级并重启服务。已有目标及通知原记录保留；旧版只保存单个 `reason` 的待执行任务会在调度时合并，已提交历史 Cycle 明确处理过的通知会被跳过。旧记录缺少完整输入凭据时，只相信其明确记录的触发项；不能确认的通知保守地留给一次 Review，不根据时间戳或模型摘要猜测已处理。不必手改队列或重建目标，也不会自动恢复已停止的目标。

这项收尾修复不需要迁移数据或手改预算。已有报告和失败 Run 历史保留，后续 Worker 使用新的完成边界；升级不会把历史失败改写成成功。

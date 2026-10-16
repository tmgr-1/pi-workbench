# Chrome MCP 前端实测

[English](README.md) | 简体中文

[工作台导航](../../docs/user-guide.zh-CN.md#工作台导航) · [开发与测试](../../docs/development.zh-CN.md)

使用隔离夹具实测，不要操作生产目标：

```bash
node test/manual/web-fixture.mjs
```

夹具从 [browser-qa.config.json](../browser-qa.config.json) 读取固定的 `127.0.0.1:43118`。它输出临时 API Token，在 `/tmp/pi-workbench-test-*` 下创建自己的数据与工作区。使用真实 HTTP Controller、状态存储和进程管理器，但不启动 Scheduler 或 Pi，不调用模型。两个小型本地 Node 进程提供历史记录与 stdout/stderr，其中一个保留运行，用于验证停止按钮。

1. 用 Chrome MCP 的独立浏览器上下文打开输出的地址，输入临时 Token。不要操作真实工作台标签页。
2. 实际点击目标卡片、五个目标栏目、返回和顶部主导航，确认只挂载一个详情栏目；验证浏览器后退/前进及刷新保留栏目位置。
3. 通过 Chrome MCP `evaluate_script` 运行 [web-regression.js](web-regression.js) 中的表达式。脚本只接受测试端口，并在写入前核验夹具身份。26 项断言覆盖栏目隔离、实时刷新保留编辑/焦点、键盘导航、标题翻译、迟到响应、模拟栏目读取失败、目标日志归属与连接取消、分组和系统入口；只添加测试反馈及页内未保存草稿。模拟的 404 是预期情况。
4. 在界面验证新建目标、编辑并保存 Core Goal 新版本且不自动激活、设计发送禁用与打断、四种审批及拒绝原因、读取 stdout/stderr。此夹具中的排队设计不会调用真实模型。
5. 只删除夹具中已放弃的目标，确认另一目标的受管进程仍在运行；再停止这个进程，确认它转入同一目标下的历史。
6. 使用 Chrome MCP 设备模拟 `390x844x1,mobile,touch`，不要只调整窗口尺寸（部分主机窗口最小宽度为 500px）。检查中英文导航、页面不横向溢出、栏目可滚动、对话框和 Token 按钮可用；结束后重置模拟。
7. 检查控制台及网络错误。重新加载可清除模拟失败的诊断记录。截图检查实际布局，不能只看 DOM 断言。
8. 在夹具终端按 Ctrl+C。夹具会停止自己已核验的受管进程、关闭 Controller，并删除临时根目录；核验目录已不存在、43118 已释放。不要停止用户的 43117 服务。

同时执行 `npm run check`、`npm run test:e2e` 和 `npm run package:check`。E2E 安装/替换测试核验升级后可以加载新导航模块且保留已有 Goal，随后卸载隔离安装包并恢复 Pi profile 初始状态。

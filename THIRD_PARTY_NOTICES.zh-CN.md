# 第三方说明

[English](THIRD_PARTY_NOTICES.md) | 简体中文 · [文档目录](docs/README.zh-CN.md)

## 项目许可

Pi Workbench 自有代码和文档采用 [MIT License](LICENSE)。这不会改变配合使用的第三方软件的许可证。

## 外部组件

Pi Workbench 不捆绑任何运行时 npm 依赖。

安装后会集成或调用：

- 可选 peer dependency：`@earendil-works/pi-coding-agent`；
- Pi Extension API 环境提供的可选 peer dependency：`typebox`；
- Node.js；
- npm；
- bubblewrap（`bwrap`）；
- Linux `prlimit` 和 `/proc` 接口；
- 启用浏览器工具时使用的 Google Chrome 或 Chromium；
- 用于记录 Direction 基线提交及受控远程操作的 Git。

这些组件不由 Pi Workbench 安装包重新分发，仍适用各自的许可证和安装条款。支持版本见[安装文档](docs/installation.zh-CN.md)和[包元数据](package.json)。

## 依赖清单

生成安装包依赖清单：

```bash
npm run sbom
```

新增或重新分发第三方材料时，保留其适用的版权声明、许可证与归属要求，并更新本文。

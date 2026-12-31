<div align="center">
  <img src="./apps/extension/public/icon/128.png" width="84" height="84" alt="Limid 图标" />
  <h1>Limid</h1>
  <p><strong>接入你自己的 AI 提供方，在正在阅读的网页上直接翻译、查词和改写。</strong></p>
  <p>
    <a href="https://github.com/limkim0530/limid/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/limkim0530/limid/ci.yml?style=flat-square&amp;label=CI" alt="CI" /></a>
    <a href="https://chromewebstore.google.com/detail/cfjamomfbjcjaajibieibjllpaifkmoj"><img src="https://img.shields.io/chrome-web-store/v/cfjamomfbjcjaajibieibjllpaifkmoj?style=flat-square&amp;label=Chrome%20Web%20Store&amp;color=2563eb" alt="Chrome 应用商店" /></a>
    <a href="https://microsoftedge.microsoft.com/addons/detail/gejdpbcaekeoenmbepfclfbcaojelijo"><img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fmicrosoftedge.microsoft.com%2Faddons%2Fgetproductdetailsbycrxid%2Fgejdpbcaekeoenmbepfclfbcaojelijo&amp;query=%24.version&amp;prefix=v&amp;style=flat-square&amp;label=Edge%20Add-ons&amp;color=2563eb" alt="Microsoft Edge 加载项" /></a>
    <img src="https://img.shields.io/badge/BYOK-本地优先-0ea5e9?style=flat-square" alt="BYOK · 本地优先" />
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-10b981?style=flat-square" alt="License: MIT" /></a>
  </p>
  <p>
    <a href="./README.md">English</a> · <strong>简体中文</strong>
  </p>
  <p>
    <a href="#功能">功能</a> ·
    <a href="#截图">截图</a> ·
    <a href="#提供方">提供方</a> ·
    <a href="#安装">安装</a> ·
    <a href="#快捷键">快捷键</a> ·
    <a href="#隐私与安全">隐私与安全</a> ·
    <a href="#开发与构建">开发与构建</a>
  </p>
  <br />
  <img src="./assets/screenshots/zh-CN/01-selection-translation.png" width="880" alt="Limid 网页划词翻译卡片截图" />
</div>

<br />

Limid 是一款开源浏览器扩展，用你自己的 AI 提供方在当前网页直接完成翻译、查词和改写。名字取自 *limpid* 和 *lucid*。

- **自带 API 密钥（BYOK）。** 不用注册账号，没有订阅抽成，也没有开发者中转服务器。请求从浏览器直接发给你配置的 AI 服务商或本机模型。
- **本地优先，去向透明。** 设置、历史和生词都存在浏览器里；导出备份和 WebDAV 同步时，API 密钥始终用你自己设的口令加密。
- **轻量加载。** 注入网页的脚本控制在 `25 KiB` gzip 以内；Markdown、数学公式、代码高亮和本地 OCR 都按需加载。
- **好融入日常阅读。** 支持中英文界面、浅色和深色模式、强调色与背景辅色双色自定义，以及按网站单独设置。

## 截图

<table>
  <tr>
    <td align="center" width="50%">
      <img src="./assets/screenshots/zh-CN/02-dictionary-and-context.png" alt="单词词典查词与句中语境查词对比截图" /><br />
      <strong>单词查词典，句中看语境</strong><br />
      单个词自动给音标、释义和例句；句子里的多义词结合原文查。
    </td>
    <td align="center" width="50%">
      <img src="./assets/screenshots/zh-CN/03-image-and-area-ocr.png" alt="框选海报文字并识别翻译截图" /><br />
      <strong>图片里的字，框选就能译</strong><br />
      海报、幻灯片或 PDF 里选不中的字，拉个框就能识别并翻译，支持离线或视觉模型。
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="./assets/screenshots/zh-CN/04-vocabulary-highlights.png" alt="文章生词自动高亮与侧边栏生词本截图" /><br />
      <strong>收藏生词，看网页自动高亮</strong><br />
      读文章时自动标出收藏过的词，随时在侧边栏复习，也能导出为 CSV 或 Anki。
    </td>
    <td align="center" width="50%">
      <img src="./assets/screenshots/zh-CN/05-custom-themes-and-workspace.png" alt="设置页自定义双色主题取色器与暗色侧边栏工作台截图" /><br />
      <strong>自定义双色主题与侧边栏</strong><br />
      强调色和背景辅色分开调，设置页和侧边栏浅色深色同步生效。
    </td>
  </tr>
</table>

## 功能

### 划词翻译与侧边栏
- 在任意网页选中文字，旁边直接弹出翻译卡片，支持固定、调整大小和记住上次位置。
- 遇到长文本可以转到侧边栏工作台，对照原文编辑、翻译和比较。
- 在 `<input>` 和 `<textarea>` 输入框里选中文字后，可以直接用结果替换原文。
- 流式输出支持按需加载 Markdown、代码高亮和 KaTeX 数学公式渲染。

### 内置与自定义动作
- 内置 **翻译**、**润色**、**总结**、**分析**、**拆解句子（Big Bang）** 和 **生成例句**。
- 可以用自定义提示词添加自己的动作，也能给不同网站单独指定默认动作和模型。

### 词典与语境查词
- 单个单词自动按词典格式显示音标、释义、例句和词源。
- 句子里的单词可以结合上下文查询；从网页抓来的上下文会先给你预览确认再发送，也支持可选的悬停查词和自动查词。
- 原文、结果和例句都支持朗读，优先用本机语音；没有合适的本机语音时才会走在线语音服务。

### 图片与区域文字识别（OCR）
- 右键图片或按 `Alt+Shift+O` 框选海报、幻灯片、图表或截图上的文字。
- 支持**本机离线识别**（基于 Tesseract LSTM，支持英文和简体中文，不联网发送任何内容），也可以交给已配置的视觉模型识别。

### 生词本、复习与历史
- 查词后可收藏进生词本，支持在侧边栏复习、在网页上自动高亮已收藏单词，还能挑几个生词生成练习短文。
- 支持导出为 **CSV** 或 **Anki**。
- 历史记录保存在本地，可搜索（默认保留 `1,000` 条，最多可调至 `5,000` 条，也可以直接关掉）。

### 备份、同步与站点规则
- 支持导出/导入备份文件，或通过你自己的 **WebDAV** 服务器手动/定时同步。
- 支持网站黑名单/白名单，并可按网站单独覆盖语言、主题、默认动作和模型。

### 外观与无障碍
- 支持**跟随系统**、**浅色**和**深色**主题，以及双色主题选择器（强调色与背景辅色独立调节）。
- 提供标准/紧凑密度、默认/大号字号、完整键盘操作，以及系统高对比度模式（`forced-colors`）适配。

## 提供方

使用前需要一个提供方的 API 密钥，或者在自己电脑上运行本地模型。

| 接口协议 | 兼容服务 |
| --- | --- |
| **OpenAI Chat Completions** | OpenAI、Azure OpenAI、DeepSeek、Grok、OpenRouter、阿里云百炼、GLM、Kimi、MiniMax，以及 Ollama、LM Studio、vLLM 等本地服务和兼容接口 |
| **OpenAI Responses** | OpenAI Responses 接口模型（请求时附带 `store: false`） |
| **Anthropic Messages** | Anthropic Claude 及兼容接口（含 Bearer 鉴权方式） |
| **Google Gemini** | Google Gemini GenerateContent 接口 |

内置来自 [models.dev](https://models.dev) 的模型能力目录（可在设置里手动更新），支持按模型设置推理与生成偏好。

## 安装

支持 **Chrome 116+** 以及 **Microsoft Edge** 等基于 Chromium 的浏览器。

### 从商店安装

- **Chrome** 和其他基于 Chromium 的浏览器：[Chrome 应用商店](https://chromewebstore.google.com/detail/cfjamomfbjcjaajibieibjllpaifkmoj)
- **Microsoft Edge**：[Microsoft Edge 加载项](https://microsoftedge.microsoft.com/addons/detail/gejdpbcaekeoenmbepfclfbcaojelijo)

### 从 Releases 下载

1. 从 [Releases](https://github.com/limkim0530/limid/releases) 下载最新的 `limid-<版本号>-chrome.zip`，解压到一个不会删除的文件夹。
2. 打开 `chrome://extensions`（或 `edge://extensions`），开启**开发者模式**。
3. 点击**加载已解压的扩展程序**，选择解压后的文件夹。

如果想自己从源码构建，请看[开发与构建](#开发与构建)。

## 快速开始

1. 安装后会打开首次使用说明页，列出哪些内容会发给谁。点击**同意并开始使用**之前不会发送任何数据。
2. 打开**设置 → 提供方**，添加服务商，填写 API 密钥并选择模型。
3. 刷新正在浏览的网页，选中一段文字，点击旁边出现的按钮即可。

## 快捷键

| 默认快捷键 | 作用 |
| --- | --- |
| `Alt+Shift+T` | 翻译选中的文字 |
| `Alt+Shift+S` | 打开或关闭侧边栏 |
| `Alt+Shift+O` | 框选网页区域并识别翻译文字 |
| `Ctrl+Enter` / `Cmd+Enter` | 在侧边栏工作台中直接运行当前任务 |

浏览器全局快捷键可以在 `chrome://extensions/shortcuts` 修改。

## 隐私与安全

Limid 没有自己的服务器，不需要注册，也没有统计或跟踪。发出的请求不会附上网页网址和标题。

| 数据 | 去向 |
| --- | --- |
| 选中的文字、查词上下文或视觉识图截图 | 仅在你触发动作时（或开启自动/悬停查词后），直接发给你配置的 AI 服务商 |
| 本机离线 OCR | 仅在本机处理，不会发出任何数据 |
| 朗读文字 | 优先使用本机语音；没有合适的本机语音时发给在线语音服务 |
| 备份与 WebDAV 同步 | 保存在本地文件或你自己的 WebDAV 服务器；API 密钥始终用你的口令加密 |
| 更新模型目录 | 向 `models.dev` 发起不含你任何数据的下载请求 |

API 密钥和 WebDAV 密码保存在浏览器的扩展存储里（本地未加密，网页读不到）。完整数据去向见 [PRIVACY.zh-CN.md](./PRIVACY.zh-CN.md)，安全漏洞请按 [SECURITY.md](./SECURITY.md) 私下报告。

## 开发与构建

需要 **Node.js** `22.22.2+`、`24.15+` 或 `26+`，以及 **pnpm** `12+`。

```sh
pnpm install      # 安装依赖
pnpm dev          # 启动带热重载的浏览器
pnpm build        # 构建产物输出到 apps/extension/.output/chrome-mv3
pnpm verify       # 运行类型、ESLint、脚本测试、时序检查、单测、边界、构建与体积门禁
pnpm test:e2e     # 构建测试包并运行 Playwright E2E（首次需先运行 pnpm exec playwright install chromium）
```

<details>
  <summary>项目结构与包体积上限</summary>

  <br />

  | 目录 | 说明 |
  | --- | --- |
  | `packages/contracts` | 共享消息、存储格式校验（`zod/mini`）与叶子类型 |
  | `packages/core` | 纯业务规则与提示词（不依赖浏览器或 React） |
  | `packages/model-capabilities` | 模型能力与内置模型目录 |
  | `packages/provider-clients` | 四种 API 协议的流式客户端 |
  | `apps/extension` | WXT 扩展：Service Worker、轻量内容脚本、按需加载卡片 UI、侧边栏、设置页与 OCR 浮层 |

  `pnpm check:bundle` 在每次构建后检查以下体积上限：

  | 入口 | 上限 |
  | --- | --- |
  | Service Worker | `56 KiB` gzip |
  | 网页内容脚本 | `25 KiB` gzip |
  | 划词卡片（首次加载） | `125 KiB` gzip |
  | 侧边栏（首次加载） | `200 KiB` gzip |
  | 框选识图浮层 | `90 KiB` gzip |
  | 全部 JS 总量（未压缩） | `2.2 MiB` raw |
</details>

## 参与贡献

问题和建议欢迎提到 [Issues](https://github.com/limkim0530/limid/issues)。提 Pull Request 前请先看 [CONTRIBUTING.md](./CONTRIBUTING.md)（英文），版本变更见 [CHANGELOG.md](./CHANGELOG.md)，安全问题请[私下报告](./SECURITY.md)。

## 许可证

[MIT](./LICENSE)。扩展包内第三方库与数据的许可清单见发布包里的 `THIRD-PARTY-NOTICES.txt`。

## 社区支持

欢迎在 [LINUX DO](https://linux.do) 反馈问题和提出建议。

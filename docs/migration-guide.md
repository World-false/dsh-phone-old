# DSH 插件迁移到小手机指南（可直接交给 AI 执行）

这份文档写给两类人：想把已有 DSH 插件改成 `.dshapp` 手机应用的开发者，以及**直接把这份文档喂给自己 AI 助手的用户**。

配合 **[docs/app-contract.md](app-contract.md)** 和体检脚本 `node dev/verify-package.mjs`，AI 可以按步骤把一个独立 DSH 插件改造成能在 `dsh-phone` 里拖入即用的 `.dshapp`。

---

## 一、先判断能不能改（30 秒过一遍）

先把原 DSH 插件分成两半看：**界面半**（画在浏览器里的）和**宿主半**（跑在 Node 里的）。

| 原插件类型 | 能不能转成 `.dshapp` | 怎么转 |
|---|---|---|
| 纯前端小工具（记事、计时、计算、模板、小游戏） | **完全可以** | 直接转成纯前端 `.dshapp`，只需 `permissions: ["storage"]` 或 `[]`，不再需要装原 DSH 插件 |
| 前后端分离工具（如音乐、追剧、查接口、读本地数据） | **完全可以（单包内置后端）** | 把原插件的 Node 宿主逻辑直接搬进同一个 `.dshapp` 里的 `server.js`，清单写 `"server": "server.js"` 和 `"permissions": ["host", "storage"]`，**不用再另装任何 DSH 后端插件** |
| 需要改写 DSH 主界面布局、拦截对话流、注册 Agent 工具或改 DSH 内核配置的插件 | **不适合** | 留在 DSH 插件体系里，不要硬塞进 264×340 的小手机 |

---

## 二、两种标准迁移模式

### 模式 1：纯前端应用（无需后端插件）
- `manifest.json`：`permissions` 填 `["storage"]`（不需要存数据就填 `[]`），**不写 `backend`**。
- 原来用 `localStorage` 或文件存的简单配置，改成 `ctx.storage.get()` / `ctx.storage.set(value)`（整包 JSON，上限 1MB）。

### 模式 2：自带后端的单包应用（推荐，彻底脱离外部插件）
- 在 `.dshapp` 包里新增 `server.js`，导出 `module.exports = function createServer(ctx) { return { async handle(method, params) {}, async http(req, res, subpath) {}, dispose() {} }; }`。
- `manifest.json`：`permissions` 包含 `"host"`（要存前端设置就再加 `"storage"`），写 `"server": "server.js"`（不要写 `backend`）。
- 前端代码里照常调 `await ctx.api.call(method, params)`，流媒体或图片代理走 `/dsh-phone/app/<应用id>/<子路径>`。
- 装包即用、覆盖热重载、卸载自动清理 `ctx.dataDir`，用户只需拖一个 `.dshapp` 文件。

---

## 三、原 DSH 插件到 `dsh-phone` 的逐项改写对照表

把原插件的网页代码搬进 `main.js` 时，按这张表一一替换：

| 原 DSH 插件写法 | 改写后的 `.dshapp` 写法 | 说明 |
|---|---|---|
| `window.__ModuleLoader__.load({ id, factory })` | `module.exports = function mount(ctx) { ... return unmount; }` | 改成 CommonJS 导出挂载函数，**必须返回卸载函数** |
| `ctx.slots.register('shell.overlay', ...)` | 直接渲染到 `ctx.root` | 手机已经提供 264×340 的 `ctx.root`，不要再自己做浮层定位和开关按钮 |
| `import React from 'react'` 或自己打包 React | `const React = ctx.react;` 或 `require('react')` | **严禁自带 React 副本**，页面里两份 React 会直接崩溃 |
| `createRoot(el)` | 先判 `if (!ctx.reactDOM)`，再用 `ctx.reactDOM.createRoot(ctx.root)` | 卸载时必须调 `root.unmount()`；纯 DOM 写法可不依赖 `reactDOM` |
| `fetch('/my-plugin/api', { method: 'POST', ... })` | `await ctx.api.call(method, params)` | 由手机宿主半代发，返回原样 JSON，需 `try/catch` |
| `localStorage` / 后端存简单界面设置 | `await ctx.storage.get()` / `await ctx.storage.set(obj)` | 整包覆盖、上限 1MB、每次是一次网络往返，输入时要做防抖（如 500ms） |
| 订阅 DSH 主题 / 语言服务 | 读 `ctx.theme` / `ctx.locale`，用 `ctx.onChange(({ locale, theme }) => ...)` | 卸载时记得调用 `onChange` 返回的退订函数 |
| 后台放歌怕切走中断 | 播时调 `ctx.setPlaying(true)`，停时调 `ctx.setPlaying(false)` | 收起手机时不卸载应用，圆按钮会亮小圆点 |
| 自己算窗口尺寸、响应式大布局 | 按固定内屏 **264 × 340** 排版，超出竖向滚动 | 顶栏 30px 由手机画，应用不要再画重复的关闭/返回顶栏 |

---

## 四、硬性红线（漏一条就会装不上或出 Bug）

1. **目录与文件**：根目录必须有 `manifest.json`、入口 JS（默认 `main.js`）、图标（`svg/png/jpg/webp`，≤ 512KB）。不要把多余的 `node_modules` 或 `.git` 打进包里。
2. **清单字段**：`api` 固定为 `1`；`id` 只能小写英文/数字/连字符且不能以连字符开头；`permissions` 只认 `"storage"` 和 `"host"`；配了 `backend` 就必须同时申 `"host"`，且 `backend` 不能是 `"dsh-phone"`。
3. **样式隔离**：
   - 所有自定义 CSS 类名必须带自己应用的唯一前缀（如 `.myapp-xxx`），**禁止写全局标签选择器**（如 `body {}`、`button {}`），防止污染 DSH 主页面。
   - 颜色使用 DSH 主题变量（`var(--dsw-alias-bg-layer-1)`、`var(--dsw-alias-bg-layer-2)`、`var(--dsw-alias-label-primary)`、`var(--dsw-alias-label-secondary)`、`var(--dsw-alias-border-l1)`、`var(--dsw-alias-brand-primary)`），自动适配深浅主题。
   - 注入到页面的 `<style>` 标签放在 `ctx.root` 里面（或卸载时明确移除），卸载后不留残留样式。
4. **干净卸载**：`unmount()` 必须停掉所有 `setInterval` / `setTimeout`、取消 `onChange` 订阅、停掉音频并调用 `ctx.setPlaying(false)`、卸载 React 根并清空 `ctx.root`。
5. **路径安全**：压缩包内严禁出现 `../`、绝对路径、盘符、重复条目或加密条目。

---

## 五、打包与一键体检

把应用源码目录（含 `manifest.json`、`main.js`、`icon.svg`）打成普通 zip 并改后缀为 `.dshapp`（在 `dsh-phone` 仓库内也可用 `node dev/pack-app.mjs <目录名>`）。

打包后，**务必跑一遍体检脚本**：

```sh
node dev/verify-package.mjs <你的应用.dshapp>
```

体检脚本会自动完成三关检查：
1. 宿主同款拆包与清单校验（压缩格式、路径穿越、字段合法性、权限配对、图标体积）；
2. 源码静态检查（是否误打包 React、是否引用禁用模块、主题颜色提醒）；
3. 最小挂载/卸载冒烟（确认导出了挂载函数、返回了卸载函数、卸载不报错且清空容器）。

体检全部通过后，把 `.dshapp` 拖进 DSH 右下角小手机，在浅色和深色主题下各点一遍即可验收。

---

## 六、直接复制给你的 AI 的改造提示词

把下面这段话复制给你的 AI（同时把**原 DSH 插件目录**、本仓库的 `docs/app-contract.md` 和这份 `docs/migration-guide.md` 一起提供给它）：

```text
请帮我把现有的 DSH 插件（路径：<填原插件路径>）改造成可以在 dsh-phone 小手机里直接导入运行的 .dshapp 应用包。

请严格遵守 dsh-phone 仓库里的两份规范文档：
1. docs/app-contract.md（应用接口契约）
2. docs/migration-guide.md（插件迁移指南）

具体要求：
- 做成完全独立的单包 .dshapp，不要要求用户再额外安装任何 DSH 后端插件：如果原插件有 Node 联网/解析/存储逻辑，直接把后端代码写进同一个包里的 server.js，并在 manifest.json 里写 "server": "server.js" 和 "permissions": ["host", "storage"]。
- 界面按 264×340 固定内屏重新排版，所有 CSS 类名加独立前缀，颜色全部使用 DSH 主题变量（var(--dsw-alias-*)）以兼容深浅色主题，不写死背景色和文字色。
- 不自带 React，统一使用 ctx.react / ctx.reactDOM（使用 reactDOM 前先判空）；存储改用 ctx.storage（带防抖）；后端请求改用 ctx.api.call；如果有音频播放，联动 ctx.setPlaying。
- main.js 必须通过 module.exports 导出 mount(ctx)，并返回能彻底清理 DOM、定时器、事件监听和订阅的 unmount() 函数。
- 输出完整的源码目录（manifest.json、main.js、icon.svg）并打包成 .dshapp 文件。
- 打包完成后，必须运行 `node dev/verify-package.mjs <生成的.dshapp>`，直到 0 失败再交付给我。
```

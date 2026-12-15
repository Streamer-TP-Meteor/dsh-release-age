# 安全说明

## 支持范围

当前维护 **0.2.x**。各版本 DSH 的兼容性见 README 的「兼容性」一节。

## 报告问题

- 安全漏洞：请用本仓库 GitHub 的 **Security → Report a vulnerability** 私密报告，不要在公开 issue 里放利用细节、token 或本机路径。
- 一般缺陷 / 兼容性问题：直接提 issue，附上 DSH 版本、操作系统与复现步骤即可（请先把日志里的个人信息删掉）。

## 它做什么、不做什么

这个插件是 **DeepSeek Harness（DSH）的一个 bundle**，装在你的 profile 里，跟 DSH 同进程运行：

- **Host 半（`src/index.js`）** 读取 `<DSH_HOME>/profiles/<profile>/pnpm-workspace.yaml` 中的 `minimumReleaseAge` 与 `minimumReleaseAgeExclude`；通过 DSH 的 `pluginManager.listVersions()` 读取注册表版本信息；在你点「更新到此版本」或列表上的更新流程调用它时，用 `pluginManager.updateBundle()` 执行更新。它自己不运行 pnpm / shell、不下载文件、不改 profile 文件（安装更新由 DSH 的 pluginManager 完成）。
- **浏览器半（`lib/client.js`）** 只发同源请求到 `/api/dsh-release-age/policy`、`/state?name=…`，以及（用户点更新时）`POST /update`；另外用 `MutationObserver` 给官方卡片加标签。它不读 cookie、localStorage 或 DSH 的会话内容。

## 网络

- 插件本体**不向任何外部主机发请求**，没有遥测、统计、账号或 API Key，没有第三方 npm 依赖。
- 版本信息来自 DSH 自带的 `pluginManager`（它会访问 npm 注册表）；更新下载也由 DSH 完成。这是 DSH 原本就有的行为，本插件只是复用它。
- 浏览器端请求全部是同源相对路径 `/api/dsh-release-age/*`。

## 写入与更新保护

- `POST /api/dsh-release-age/update` 的要求：
  1. 请求 socket 的远端地址必须是回环地址（`127.0.0.1`、`::1` 或 `::ffff:127.0.0.1`）；
  2. 必须带自定义请求头 `x-dsh-release-age: 1`，且 `content-type` 必须包含 `application/json`；
  3. 请求体最大 64 KiB；`name` 与 `version` 必须是字符串；
  4. 更新前会用未缓存的即时状态重新核对：该版本必须在注册表里、声明了 bundle、与当前 DSH 兼容，并且已过观察期（或被排除项覆盖）。否则返回 409 并说明原因；
  5. 真正执行只调用 `pluginManager.updateBundle(name, version)`。
- 插件不返回 CORS 响应头；跨站页面既读不到 `/policy`、`/state` 的响应，也无法在不触发预检的情况下发出带自定义头和 JSON 的 POST。
- `/policy` 与 `/state` 是只读 GET，不要求自定义头；它们会暴露 profile 名称、观察期配置与注册表公开的版本信息，但不包含密钥、token 或文件内容。同机进程可以用 curl 之类的工具读取。

## 读写了哪些数据

- **读取**：profile 的 `pnpm-workspace.yaml`（仅 `minimumReleaseAge` 与 `minimumReleaseAgeExclude` 两项）、注册表公开的版本元数据、当前已安装版本（由 `pluginManager` 返回）。
- **写入**：`<DSH_HOME>/logs/dsh-release-age.log`（启动挂载、路由失败等诊断行；仅本机）。更新包由 DSH 的 pluginManager 写入 profile。
- **不保存**：账号、令牌、AI Key、私钥、浏览器 cookie、会话内容。

## 已知边界

- 列表标签是对官方插件页 DOM 的增强，不是官方 API。如果 DSH 改版，标签可能不显示；这不会影响 DSH 或其他插件。
- `GET /policy`、`GET /state` 可供同机进程读取（见上）；请不要把本机日志或 DSH 数据目录当作机密存储。
- 观察期判断按 pnpm 的 `minimumReleaseAge` 语义实现了一个轻量兼容子集；不认识的 `minimumReleaseAgeExclude` 写法会保守地视为「未覆盖」（仍要求等满观察期）。
- 本插件不会替 DSH 完成「检查更新」；它只在 DSH 已经给出「可更新」的版本上补充显示观察期信息。

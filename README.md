# dsh-release-age

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的小插件：在官方「插件」页直接显示 pnpm 的发布观察期（`minimumReleaseAge`）——哪个更新现在真能装，哪个还要再等多久。

> 它不会跳过或缩短观察期，只是把「还要等多久」提前放到了界面上。

## 它解决什么问题

DSH 插件页决定「更新到哪一版」时，只看这个版本是否声明了 bundle、是否与当前 DSH 兼容，**不看发布观察期**。而实际安装由 pnpm 执行，服从 `minimumReleaseAge`（供应链观察期，常见配置是 1440 分钟，也就是 24 小时）。于是刚发布的新版本在页面上看起来可装，点「更新」走到最后一步被 pnpm 拒绝，再回滚到旧版。

这个插件读取你本机 profile 里的同一份 `pnpm-workspace.yaml`，把同样的判断放到界面上：

- **DSH 0.4 左侧「我的」导航**：当官方给某个插件显示了更新圆点时，圆点后追加一个极简观察期胶囊：
  - 绿色 `可装`：这个更新已经过了 pnpm 观察期，现在就能更新；
  - 琥珀色 `3.9 小时` / `45 分钟`：有更新，但还没满观察期；倒计时每 15 秒自己往下走，到点自动变成 `可装`；
  - 灰色 `读取失败`：读取失败，稍后自动重试。

  标签只加在有官方更新圆点的行上；没有更新的插件不显示。link / git 安装的插件不走注册表观察期，也不会显示。鼠标停在标签上能看到目标版本、发布时间和观察期。
- **DSH 0.4 插件详情页**：
  - 标题旁的一句话徽章：`0.4.1 还需等 19.4 小时`（若另有可装的较旧版本再补 `可装 0.4.0`），或绿色的 `已过观察期`；
  - 「版本信息」面板（窄屏为页签）展开官方版本列表后，每个可安装的新版本行附加 `已过观察期` 或 `还需 X 小时` 标签。更新直接点官方「更新」，本插件不再重复提供更新入口，也不在页面底部重复列一份版本。
- **旧版 DSH（0.4 之前）**：保留原来的已安装列表标题行胶囊与详情页「可安装的版本」区。

## 观察期从哪里来

读取 `~/.dsh/profiles/<profile>/pnpm-workspace.yaml` 里的：

- `minimumReleaseAge`：单位分钟，例如 `1440` 表示 24 小时；
- `minimumReleaseAgeExclude`：白名单，支持裸包名、`name@版本`、版本范围和 `*` 通配。

profile 取自环境变量 `DSH_PROFILE` / `DSH_PROFILE_NAME`，默认 `desktop`；数据目录可用 `DSH_HOME` / `DSH_DATA_DIR` 改写。配置改动后，最迟一分钟内会反映到界面上（策略缓存 10 秒，列表状态缓存 60 秒）。白名单里的包直接视为已过观察期，与 pnpm 行为一致。

在 host 进程里，插件通过 DSH 自带的 `pluginManager` 服务读取注册表版本信息，并用它的 `updateBundle()` 执行更新——和官方插件页用的是同一套安装能力；插件自己不运行 pnpm，也不保存任何凭据。

## 安装 / 卸载

需要 DeepSeek Harness **0.2.2-rc.1 或更新版本**。

1. 下载本仓库：`git clone https://github.com/Streamer-TP-Meteor/dsh-release-age.git`，或在 GitHub 的 **Releases** 页下载 zip 并解压；
2. 打开 DSH → **插件** → **添加插件** → 选择解压后的 `dsh-release-age` 目录；
3. 按提示重启 DSH 即可。

不需要 `npm install`：没有第三方依赖，客户端脚本是手写的，无需构建。

卸载：在 **插件** 页找到 `dsh-release-age` → 移除，重启 DSH。

## 兼容性

- **真机验证**：DSH 0.3.0-rc.2（0.2.0 版本，旧列表页）；DSH 0.4.0-rc.1（0.3.0 版本，Windows 桌面版，Node 24）：左侧「我的」导航 8 个有更新圆点的行分别显示绿色 `可装`（4 个）或琥珀色倒计时（4 个，如 `23 小时`、`24 小时`、`7.1 小时`）；详情页标题徽章在 `dsh-context` 显示 `0.101.0 还需等 23 小时` + `可装 0.100.1`，在 `dsh-mo-image` 显示 `已过观察期`；宽窗口右栏与窄窗口「版本信息」页签展开后，逐版本标签与状态一致；`dsh-release-age` 自身详情页底部不再重复列版本；官方升级按钮仍打开原有确认弹窗（已取消，未执行安装）。
- **向下兼容的做法**：`engines.dsh` 声明 `>=0.2.2-rc.1`，只设下限，不封锁更新的 DSH。为了确认老版本可用，对照了官方插件管理器的源码：
  - 抽查了 6 个代表版本：**0.2.2-rc.1、0.2.2-rc.5、0.2.3-alpha.2、0.2.3-alpha.4、0.3.0-alpha.1、0.3.0-rc.1**。它们的 `dsh-client-ui-plugin-manager` 列表卡片都带 `data-plugin-package`，结构都是 `li > div.cardHead > div.cardMain > div.titleRow > button + 官方标签`；详情页都有 `plugins.detail.badge` 与 `plugins.detail.section` 两个槽位；
  - **0.4.0-rc.1** 改为左侧「我的」导航（`div[data-plugin-package] > button`，更新时行尾有 `role="img"` 蓝点）与详情页右侧「版本信息」（`[data-plugin-versions]` 里的 `li[data-plugin-version]`），本插件的列表行与版本行增强即按这两个结构适配（源码核对，见上方真机验证说明）；
  - **0.2.2-rc.1 起** `pluginManager` 就有 `listVersions(name, options)`、`updateBundle(name, version)`，版本条目带 `publishedAt`、`bundle`、`incompatible`、`prerelease`、`deprecated` 字段；`listVersions` 只返回比已装版本新的版本，且按新到旧排序（没有 `recommended` 等新字段，本插件按可选处理）。

  这些老版本只做了**源码级核对**，没有逐个真机运行；在 Windows 桌面版是实机验证。其他平台（Linux / macOS 的桌面或 Web 版）只用了跨平台的 Node 与浏览器 API，但没有实机跑过，遇到问题欢迎提 issue。
- **降级**：插件不阻塞 DSH 启动。拿不到 `pluginManager` / `webServer` 时，界面会隐藏或显示读取失败；如果未来官方列表的 DOM 结构变了，列表标签只是不出现，不影响其它插件；所有新字段都按可选处理。

## 安全与隐私

- 插件本体**不向任何外部服务器发请求**，没有遥测、统计、账号或 API Key，没有第三方 npm 依赖。
- 浏览器端只请求同源的 `/api/dsh-release-age/*`。查询注册表版本信息、执行更新都是由 DSH 自带的 `pluginManager` 完成的（点「刷新」时它会访问 npm 注册表，这是 DSH 本来的行为）。
- 路由只接受本机回环地址（127.0.0.1 / ::1 / ::ffff:127.0.0.1）；`POST /update` 还要求带 `x-dsh-release-age: 1` 请求头和 JSON 请求体（跨站表单无法直接触发），并且只会更新「注册表里存在、与当前 DSH 兼容、已过观察期」的版本。
- 读取的唯一配置文件是 profile 的 `pnpm-workspace.yaml`；启动诊断日志写到 `<DSH_HOME>/logs/dsh-release-age.log`（仅本机，不包含密钥）。
- 仓库源码与文档不包含作者的本机路径、邮箱、token 或任何密钥。详见 [SECURITY.md](SECURITY.md)。

### 路由

| 路由 | 说明 |
| --- | --- |
| `GET /api/dsh-release-age/policy` | 当前生效的观察期与白名单 |
| `GET /api/dsh-release-age/state?name=<包名>` | 该包每个版本的成熟状态、`newest`、`newestMature`；主机内存缓存 1 分钟，同一包的并发请求会合并 |
| `POST /api/dsh-release-age/update` | `{name, version}`：只在过了观察期且兼容时才调用 `pluginManager.updateBundle`，否则 409 并说明还要等多久；此处不走缓存 |

## 已知限制

- 导航行胶囊与版本行标签只在官方显示了更新标记后才出现；也就是要先点右上角「刷新」或详情页「重新检查」拿到版本列表（与官方路径一致，本插件不替代官方更新检查）。
- 导航行与版本行标签是对官方 DOM 的轻量增强（官方没有提供行级/版本级槽位）：DSH 0.4 认「我的」行内的更新圆点和「版本信息」里的版本行，旧版认卡片标题行的「可更新」标签。如果 DSH 改了结构，这些标签会不显示；详情页的标题徽章走 `plugins.detail.badge` 槽位，不受影响（若槽位改名则也不显示）。
- 官方更新提示的文案按 8 种语言的官方译文匹配（中、英、日、西、法、德、俄、葡）。其他语言下导航行标签不会出现，标题徽章与版本行仍可用。
- 标题徽章只做提示，不拦截官方更新按钮：未满观察期的版本仍可能出现在官方「升级到 …」入口里，点了会进入官方弹窗；是否安装由 DSH/pnpm 的实际流程决定。
- 版本范围和排除项用的是插件内置的轻量 semver 判断（精确版本、`x`/`*`、比较符、`^`、`~`、`-` 范围、`||`）；遇到不认识的写法会保守地当作「未覆盖」。

## 开发与测试

```bash
node --check src/index.js
node --check lib/client.js
node --test
```

测试使用 Node 内置的 `node:test`，不需要安装依赖；覆盖观察期解析、版本范围与白名单判断、成熟度计算、缓存与并发合并、路由的只读 / 写保护。CI 会在 Node 22 与 24 上运行同样的检查。

项目结构：

- `src/index.js`：Host 半 —— 读 profile 配置、调用 `pluginManager`、挂 `/api/dsh-release-age/*` 路由；
- `lib/client.js`：浏览器半 —— 详情页标题徽章槽位 + 官方页面导航行/版本行的 DOM 增强（旧布局保留旧卡片与底部区域兜底；无构建步骤）；
- `cordis.patch.yml`：bundle 行声明（`id: release-age`, `name: dsh-release-age`）。

## 许可证

[MIT](LICENSE) © 2026 Streamer-TP-Meteor

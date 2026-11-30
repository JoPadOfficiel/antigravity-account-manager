# Antigravity Account Manager

<p align="left">
  <a href="https://github.com/feiyuggg/antigravity-account-manager/releases/latest">
    <img src="https://img.shields.io/badge/release-v1.1.0-blue" alt="Latest Release v1.1.0" />
  </a>
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-0f172a" alt="macOS | Linux | Windows" />
  <img src="https://img.shields.io/badge/auth-official%20agy%20acp-10b981" alt="Official agy acp" />
  <a href="./LICENSE">
    <img src="https://img.shields.io/badge/license-MIT-8b5cf6" alt="MIT License" />
  </a>
</p>

专为 Google Antigravity 打造的**跨平台多账号免重登切换工具**（支持 **macOS Apple Silicon**、**Windows x64**、**Linux x64 / arm64**）。通过隔离每个账号的运行环境目录（macOS 含 `HOME` / `CFFIXED_USER_HOME` 与独立 Keychain，Windows 含独立 `USERPROFILE` / `APPDATA` / `LOCALAPPDATA`，Linux 含独立 `HOME` / `XDG_*`），配合官方 `agy acp` 认证流程，让你随时一键切换账号并重启 Antigravity，**无需反复登录**，同时无缝保留历史对话、项目与扩展插件。

> **直接下载最新版本**：前往 [GitHub Releases 最新版本页面 (v1.1.0)](https://github.com/feiyuggg/antigravity-account-manager/releases/latest) 或查看下方 [全平台下载链接](#1-下载安装macos--windows--linux)。

---

## 界面预览

| 账号总览与环境变量隔离 | 一键浏览器 ACP 认证与自动识别邮箱 |
| :---: | :---: |
| ![账号总览与环境变量隔离](./docs/screenshots/dashboard.png) | ![一键浏览器 ACP 认证](./docs/screenshots/quick-add-auth.png) |

| 启动参数、多插件联动与数据共享设置 | 透明可核查的 ACP 审计日志 |
| :---: | :---: |
| ![隔离与设置](./docs/screenshots/settings.png) | ![ACP 审计日志](./docs/screenshots/audit-log.png) |

---

## 核心特性

- **一账号一隔离环境（切换免重登）**：
  为每个隔离槽位分配独立的 `HOME`、`CFFIXED_USER_HOME`、`XDG_*` 目录以及独立的 `login.keychain-db`。登录凭证相互隔离互不覆盖，切号时只需优雅退出 Antigravity 并以目标环境重启，立即免重登进入对应账号。
- **纯正 `agy acp` 认证 & 邮箱自动识别**：
  点击「一键添加账号（浏览器认证）」直接通过官方 `agy acp` 拉起 OAuth 流程（同时支持 `agy acp --login` 终端授权码与企业 Cloud OAuth），认证完成后自动探测账号邮箱并生成不重名的友好槽位名。
- **跨账号保留完整历史会话、项目、插件配置与遥测缓存**：
  自动将主目录的对话数据（`conversations`、`brain`、`annotations`、`scratch`、`chapter_titles`）、历史会话索引库（`conversation_summaries.db`、`agyhub_summaries_proto.pb`）、项目列表（`projects`）、`mcp_config.json`、全局 `skills` / `plugins` / `rules`，以及插件统计缓存（`sidecar_data/obsidian-prism/telemetry`、`account_ledgers`、`pricing_ledger_v1.json` 等）安全汇总并共享至每个隔离槽位；对要求防符号链接的 `obsidian-prism-*.json` 配置自动采用 `0600` 常规文件同步并保留插件/Sidecar 启用状态（认证凭据绝不共享），切号或新增账号后历史会话、中文界面与用量统计无缝延续。
- **手动重开防切回 & 真实运行环境检测**：
  实时检测运行中 Antigravity 的 `--user-data-dir`，并在开启「保持已选账号」时，自动拦截并恢复从程序坞 / Spotlight 手动重开导致的默认账号回退；若环境不一致也会在面板直接提醒并提供一键恢复/同步。
- **GitHub 一键检查更新 & 自动覆盖升级**：
  内置 GitHub Releases 检查与自动更新器（顶部栏、设置页、状态栏菜单均可触发），自动校验 `SHA-256` 与代码签名并完成应用替换重启。
- **CDP 启动参数透传 & 第三方插件自动重挂载**：
  完整支持 `--remote-debugging-port=58321` 等自定义启动参数，支持为 `antigravity-context-viewer` 或 [`obsidian-prism`](https://github.com/abhiman1206/obsidian-prism) 等基于 CDP 的插件配置多条「重启后自动执行命令」：切号重启时自动同步 `DevToolsActivePort`、等待工作台 CDP 页面就绪、前置现代 Node 22+ 路径并按顺序挂载扩展，支持在设置页一键「立即执行命令」。
- **极简 macOS 状态栏托盘**：
  默认采用**纯图标显示**以彻底避免刘海屏菜单栏遮挡；也可随时切换开启固定宽度槽位编号（`#1` / `#2` 等宽显示），悬停显示完整信息，菜单内一键切号或新增账号。
- **全程审计可追溯**：
  内置「ACP 与环境隔离审计日志」，清晰展示每一次 `agy acp` RPC 调用、隔离目录准备、应用启停与插件 Hook 的耗时和输出结果。

---

## 工作原理架构

```mermaid
flowchart LR
  UI["Antigravity Account Manager<br/>Electron + React UI"] -->|"1. agy acp (OAuth / 状态校验)"| ACP["官方 agy CLI<br/>仅调用 ACP 协议"]
  UI -->|"2. 构建隔离环境"| ISO["~/.antigravity-accounts/profiles/<slot-id>/"]
  ISO -->|"独立认证存储"| KC["独立 HOME / CFFIXED_USER_HOME<br/>+ 独立 login.keychain-db"]
  ISO -->|"按需软链接共享（非凭据）"| SHARED["主目录 ~/.gemini/<br/>conversations / brain / projects / skills / plugins"]
  UI -->|"3. open -n -a Antigravity.app --env ... --args ..."| APP["Google Antigravity.app"]
  APP -->|"4. 同步 DevToolsActivePort & 等待工作台页面"| HOOKS["重启后 Hook 列表<br/>(Context Viewer / Obsidian Prism 等)"]
```

---

## 合规与安全声明

本工具在设计上严格遵守合规边界：

1. **只走官方 `agy acp` 协议**：所有登录、登出与会话状态检测均通过启动官方 `agy acp` 子进程完成。
2. **绝不读取或解析凭证**：不读取系统或隔离 Keychain 中的密钥内容，不解析 OAuth Token / Refresh Token / Cookie。
3. **绝不调用非授权接口**：不包含、不请求任何额度（quota）、用量（usage）、余额或账单查询 API；内置源码级隐私与合规审计。

---

## 安装与快速上手

### 1. 下载安装（macOS / Windows / Linux）

前往 [GitHub Releases 最新版本 (v1.1.0)](https://github.com/feiyuggg/antigravity-account-manager/releases/latest)（或查看 [v1.1.0 发布页](https://github.com/feiyuggg/antigravity-account-manager/releases/tag/v1.1.0) / [全部历史版本](https://github.com/feiyuggg/antigravity-account-manager/releases)），也可以直接点击下方对应平台安装包链接下载：

| 平台与架构 | 下载链接 | 说明 |
| :--- | :--- | :--- |
| **macOS** (`arm64` Apple Silicon) | [Antigravity-Account-Manager-1.1.0-macOS-arm64.dmg](https://github.com/feiyuggg/antigravity-account-manager/releases/download/v1.1.0/Antigravity-Account-Manager-1.1.0-macOS-arm64.dmg) | 推荐，打开后拖入 `Applications` |
| **macOS** (`arm64` Apple Silicon) | [Antigravity-Account-Manager-1.1.0-macOS-arm64.zip](https://github.com/feiyuggg/antigravity-account-manager/releases/download/v1.1.0/Antigravity-Account-Manager-1.1.0-macOS-arm64.zip) | 免挂载解压即用 |
| **Windows** (`x64` 绿色便携包) | [Antigravity-Account-Manager-1.1.0-Windows-x64.zip](https://github.com/feiyuggg/antigravity-account-manager/releases/download/v1.1.0/Antigravity-Account-Manager-1.1.0-Windows-x64.zip) | 解压后双击 `Antigravity Account Manager.exe` 运行 |
| **Linux** (`x64` / x86_64) | [Antigravity-Account-Manager-1.1.0-Linux-x64.tar.gz](https://github.com/feiyuggg/antigravity-account-manager/releases/download/v1.1.0/Antigravity-Account-Manager-1.1.0-Linux-x64.tar.gz) | 解压后运行 `./antigravity-account-manager`，可选 `./install-desktop.sh` 注册桌面菜单图标 |
| **Linux** (`arm64`) | [Antigravity-Account-Manager-1.1.0-Linux-arm64.tar.gz](https://github.com/feiyuggg/antigravity-account-manager/releases/download/v1.1.0/Antigravity-Account-Manager-1.1.0-Linux-arm64.tar.gz) | 解压后运行 `./antigravity-account-manager`，可选 `./install-desktop.sh` 注册桌面菜单图标 |
| **完整性校验** | [SHA256SUMS.txt](https://github.com/feiyuggg/antigravity-account-manager/releases/download/v1.1.0/SHA256SUMS.txt) | SHA-256 校验文件 |

> **首次打开提示处理**：
> - **macOS**：当前 Release 使用本地 ad-hoc 签名（未经 Apple 公证）。若拖入 `/Applications` 后首次打开提示「无法验证开发者」或「已损坏」，请在终端执行一次：
> ```bash
> xattr -cr "/Applications/Antigravity Account Manager.app"
> ```
> - **Windows**：若 SmartScreen 提示未知发布者，点击「更多信息」->「仍要运行」。
> - **Linux**：若系统限制非特权 User Namespaces 导致沙盒报错，可执行 `sudo chown root:root chrome-sandbox && sudo chmod 4755 chrome-sandbox` 或附加 `--no-sandbox` 启动。

### 2. 日常使用

1. **前置条件**：确保本机已安装 Google Antigravity 及官方 `agy` CLI（通常位于 `~/.local/bin/agy` 或通过 `brew` / 安装器配置，可在「隔离与设置」中查看或指定路径）。
2. **纳管已有主号（可选）**：若当前系统已登录一个 Antigravity 账号，点击「纳管当前系统登录为第 1 个槽位」即可保留现有默认环境为槽位 `#1`。
3. **添加新账号**：点击右上角 **「一键添加账号（浏览器认证）」**，工具会自动新建隔离槽位、初始化独立 Keychain，并调用 `agy acp` 拉起浏览器授权；登录完成后自动识别并回填邮箱。
4. **随时一键切换**：点击任意卡片的 **「切换并重启 Antigravity」**（或从顶部状态栏图标菜单选择槽位），工具会自动退出当前 Antigravity，并注入该账号的隔离环境变量重新启动，直接免重登可用。

### 3. 联动第三方 CDP 插件示例

在 **「隔离与设置」** 中：

- **Antigravity 附加启动参数** 填入：`--remote-debugging-port=58321`
- **重启后自动执行命令列表** 可添加多个需要联动热挂载的命令，例如：
  - **Obsidian Prism**：`cd /path/to/obsidian-prism && npm run inject`
  - **Context Viewer**：`node /path/to/antigravity-context-viewer/cli.js live --no-launch`

> **注意**：重启后自动执行命令中**切勿附加 `--relaunch`**，否则插件自身会再次以系统默认 `HOME` 重开 Antigravity，导致账号被切回默认号。

---

## 本地开发与构建

```bash
# 1. 安装依赖
npm install

# 2. 类型检查与单元测试
npm run typecheck
npm test

# 3. 启动本地开发模式
npm run dev

# 4. 生成文档截图（无头 Electron 渲染）
npm run build && env -u ELECTRON_RUN_AS_NODE ./node_modules/.bin/electron scripts/capture-screenshots.mjs

# 5. 打包 macOS Apple Silicon Release (.app / .dmg / .zip / SHA256SUMS.txt)
npm run release:macos

# 6. 交叉打包 Windows x64 与 Linux x64 / arm64 Release（或全平台一键打包）
npm run release:cross
npm run release:all
```

生成产物位于 `release/` 目录：
- `Antigravity Account Manager.app`
- `Antigravity-Account-Manager-<version>-macOS-arm64.dmg`
- `Antigravity-Account-Manager-<version>-macOS-arm64.zip`
- `Antigravity-Account-Manager-<version>-Windows-x64.zip`
- `Antigravity-Account-Manager-<version>-Linux-x64.tar.gz`
- `Antigravity-Account-Manager-<version>-Linux-arm64.tar.gz`
- `SHA256SUMS.txt`

---

## License

基于 [MIT License](./LICENSE) 开源。

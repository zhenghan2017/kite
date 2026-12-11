# Kite

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

**Kite** 是一个运行在你本机 Mac 上的**自托管移动端 AI Agent 控制台与终端 PWA**（灵感来自 Moshi），专为 **Antigravity (`agy`)** 与 `tmux` 打造，同时也兼容 Claude Code、Codex 及普通 Shell 会话。

让你在离开电脑时，直接用 iPhone 完成对话阅读、思维链查看、危险操作锁屏审批、多模态产物预览与终端接管——**无需云服务器、无需公网端口暴露、无需苹果开发者年费**。

---

## 项目背景

在使用终端形态的 AI Coding Agent（如 `agy`、Claude Code、Codex）时，开发工作流往往会变成“发起一个复杂任务 → Agent 持续思考与执行数分钟 → 中途需要人类审批或补充指示”。但当你暂时离开电脑（开会、通勤、在客厅休息）时，传统方案存在几个明显痛点：

1. **体验割裂**：用普通 SSH 客户端在手机上看 TUI，小屏排版错乱、长文和代码难以阅读、滚动容易丢历史，而且没有任务完成提醒。
2. **部署成本高**：自建 Web 远程服务通常需要购买云服务器、域名、维护反向代理与 HTTPS 证书，并且存在公网暴露面风险。
3. **iOS 原生推送门槛高**：要实现真正的 iPhone 锁屏通知，传统原生 App 需要 $99/年的 Apple Developer 账号以及独立推送后端。

**Kite 的核心思路**是把“本地算力 + 私网加密隧道 + 标准 Web 技术”组合到极致：

- **零云服务器**：服务端直接跑在 Mac 本机 `127.0.0.1`，所有代码、对话日志与密钥只留在你自己的设备上。
- **零苹果开发者年费**：利用 iOS 16.4+ 原生支持的 **PWA + Web Push（APNs / VAPID）**，添加到主屏幕即可获得系统级锁屏通知。
- **零公网暴露**：借助 **Tailscale Serve** 的 WireGuard 私有网络与自动 Let's Encrypt HTTPS 证书，既满足 iOS Web Push 的强制 HTTPS 要求，又不向公网开放任何端口。
- **移动端原生阅读体验**：优先通过 **ACP（Agent Client Protocol）** 直连 `agy` 标准流，实时渲染 Markdown 回答、工具执行状态与**默认收起可展开的思维链**；需要交互式终端时，一键切回 `tmux` 无损接管。

---

## 核心特性

- **原生流式对话（ACP）与思维链分离**：
  - 直连 `agy acp --stdio`，通过 WebSocket 零轮询逐 token 推送回答、工具调用进度与模型思考过程。
  - **思维链（Thinking）与最终结果分离展示**：思维链默认收起保持界面清爽，点击即可随时展开/收起；刷新或重连后自动从本地 transcript 恢复历史思维链与回答。
- **双模式架构 & 一键终端接管**：
  - 默认提供流畅的移动端阅读器视图（Reader Mode），支持 Markdown、代码复制、右侧快速跳转导轨。
  - 支持随时一键将 ACP 对话无损移交至 `tmux` 终端（`agy --resume`），或直接操作任意 `tmux` 会话；采用独立的 grouped viewer session 挂载 PTY，**不会抢占或挤压 Mac 本机终端窗口尺寸**。
  - 类 Mosh 的秒开恢复体验：锁屏、切后台或 Wi-Fi ↔ 5G 切换后自动重连并恢复带色彩的终端快照。
- **iOS 锁屏通知与远程审批**：
  - 支持三种审批策略：`smart`（默认，仅拦截高危命令与沙箱绕过）、`always`（每次写入/执行均审批）、`off`（关闭）。
  - 手机端可一键选择「允许一次 / 本对话始终允许该规则 / 本对话全部允许 / 拒绝」。
  - 任务完成、执行出错或 Agent 发起 `ask_question` 询问时自动发送 iOS 锁屏推送。
- **Tailscale 身份免密认证**：
  - 自动校验本机 Tailscale Serve 注入的 `Tailscale-User-Login` 身份头，同一 Tailscale 账号下的手机可直接免 Token 访问；同时保留随机高强度 Access Token 与扫码登录作为后备。
- **完整移动端工作台能力**：
  - 在线切换模型与执行模式（`default` / `accept-edits` / `auto` / `plan`）、查看模型额度。
  - 自动发现并预览对话产物（图片、Markdown、源码、PDF、音视频），支持手机端上传文件/图片给 Agent。
  - 内置工作区 Git Diff 查看、追问消息队列（当前轮结束后自动派发下一条）、历史对话 `/resume` 检索。

---

## 技术方案与系统架构

```mermaid
flowchart LR
  subgraph Phone["iPhone / Mobile Client"]
    PWA["React 19 PWA\nReader + xterm.js + SW"]
    APNs["iOS Web Push\nLock-Screen Alerts"]
  end

  subgraph Net["Tailscale Private Tailnet (WireGuard)"]
    Serve["Tailscale Serve\nAuto HTTPS + Identity Header"]
  end

  subgraph Mac["Local Mac (127.0.0.1:5656)"]
    Server["Kite Server\nNode.js + Express + ws"]
    ACP["ACP Engine\nagy acp --stdio (JSON-RPC)"]
    TMUX["tmux + node-pty\nGrouped Viewer Sessions"]
    Hooks["agy Lifecycle Hooks\nPreToolUse / Stop / ..."]
    LocalData["Local Storage\n~/.kite/ & agy transcripts"]
  end

  PWA <-->|"HTTPS + WSS"| Serve
  Serve <-->|"Loopback Proxy"| Server
  Server -->|"VAPID Web Push"| APNs
  APNs -.->|"Tap Notification"| PWA
  Server <-->|"stdin/stdout JSON-RPC"| ACP
  Server <-->|"PTY & capture-pane"| TMUX
  Hooks -->|"localhost HTTP Long-Poll"| Server
  Server <--> LocalData
```

### 分层技术栈

| 层级 | 技术选型 | 说明 |
| --- | --- | --- |
| **前端 PWA** (`web/`) | React 19、TypeScript、Vite 6、Tailwind CSS v4、`lucide-react` | iOS 风格移动端界面、手势防误触锁定、多主题与字号适配 |
| **阅读与终端渲染** | `react-markdown`、`remark-gfm`、`@xterm/xterm` (`FitAddon` / `WebLinksAddon`) | Markdown/代码渲染、默认折叠思维链、60fps 触控惯性滚动终端 |
| **推送与离线外壳** | Service Worker (`web/public/sw.js`)、Web Push API (`web-push` VAPID) | 兼容 iOS 16.4+ 桌面 PWA 推送、点击通知直达对应会话并自动清理通知中心角标 |
| **后端服务** (`server/`) | Node.js (ESM)、Express 4、`ws`、`node-pty`、`multer` | 提供 REST API 与三类 WebSocket：`/ws/events`（全局状态）、`/ws/reader/:id`（流式阅读）、`/ws/terminal/:id`（实时 PTY） |
| **ACP 原生引擎** (`server/acp.mjs`) | JSON-RPC 2.0 over stdio (`agy acp --stdio`) | 实时处理 `agent_thought_chunk`、`agent_message_chunk`、`tool_call`、`usage_update`、`session/request_permission` |
| **终端持久化** (`server/tmux.mjs`) | `tmux` + `node-pty` | 自动纳管本机 tmux 窗口、首帧下发带 ANSI 色彩的 scrollback 快照、定期清理孤儿 viewer session |
| **生命周期钩子** (`hooks/`) | Antigravity `~/.gemini/config/hooks.json` | 桥接 `PreToolUse`、`PreInvocation`、`PostToolUse`、`Stop`、`SessionStart`；服务端离线时自动 fail-open，不影响本机 CLI 使用 |
| **安全与网络** | Tailscale Serve + WireGuard + 本地 `~/.kite/config.json` (`0600`) | 默认仅绑定 `127.0.0.1`；密钥、Token、推送订阅均只存于用户主目录，绝不写入项目仓库 |

---

## Tailscale 安装与配置指南

> **为什么需要 Tailscale？**
> iOS 系统强制要求 PWA 必须运行在**受信任的 HTTPS 域名**下才能启用 Service Worker 与 Web Push 锁屏通知。Tailscale 不仅提供设备间的 WireGuard 端到端加密内网穿透，其内置的 **Tailscale Serve** 还能自动为你的 Mac 申请受信任的 Let's Encrypt HTTPS 证书，全程零公网端口暴露。

### 第 1 步：在 Mac 上安装并登录 Tailscale

任选以下一种方式安装：

- **方式 A（推荐，官方独立版 / Homebrew）**：
  ```bash
  brew install --cask tailscale
  ```
  或前往 [tailscale.com/download/mac](https://tailscale.com/download/mac) 下载安装。
- **方式 B（Mac App Store）**：
  在 Mac App Store 搜索并安装 **Tailscale**。

安装完成后打开 Tailscale，登录你的账号（支持 Google / GitHub / Apple / Microsoft 等账号）并确保菜单栏状态为 **Connected**。

验证命令行是否可用：

```bash
tailscale status
```

> **提示**：如果你安装的是 App Store 版且终端提示 `command not found: tailscale`，可以在 `~/.zshrc` 中添加别名或软链：
> ```bash
> sudo ln -sf /Applications/Tailscale.app/Contents/MacOS/Tailscale /usr/local/bin/tailscale
> ```

### 第 2 步：在 iPhone 上安装并登录 Tailscale

1. 在 iPhone App Store 搜索并安装 **Tailscale**。
2. 使用与 Mac **完全相同的账号**登录同一个 Tailnet。
3. 打开 Tailscale App 顶部的连接开关，按提示允许添加 VPN 配置。

### 第 3 步：在 Tailscale 控制台开启 MagicDNS 与 HTTPS（仅需一次）

这是让 `tailscale serve` 自动签发受信任 HTTPS 证书的必要步骤：

1. 在浏览器打开 Tailscale 管理后台：[https://login.tailscale.com/admin/dns](https://login.tailscale.com/admin/dns)
2. 开启 **MagicDNS**。
3. 向下滚动到 **HTTPS Certificates**，点击 **Enable HTTPS**。

### 第 4 步：通过 Tailscale Serve 暴露本地 Kite 端口

在 Mac 终端执行（只需配置一次，重启后会自动持久化）：

```bash
tailscale serve --bg 5656
```

查看当前暴露状态与专属 HTTPS 地址：

```bash
tailscale serve status
```

正常输出会显示类似下面的私网 HTTPS 地址（仅你的 Tailnet 内设备可访问）：

```text
https://<your-mac>.<your-tailnet>.ts.net (tailnet only)
|-- / proxy http://127.0.0.1:5656
```

> 如需关闭或重置暴露配置，随时可运行：`tailscale serve reset`。

---

## 快速开始

### 环境要求

- **macOS**（已安装 Node.js >= 20）
- **`tmux`**：`brew install tmux`
- **Antigravity CLI (`agy`)**：已登录并可在终端正常执行 `agy`
- **Tailscale**：按上方指南完成 Mac 与 iPhone 连接并启用 HTTPS

### 安装与启动

```bash
# 1. 克隆仓库并进入目录
git clone https://github.com/zhenghan2017/kite.git
cd kite

# 2. 安装前后端依赖并构建 PWA 前端
npm install
npm --prefix web install
npm run build

# 3. 安装 Antigravity (agy) 生命周期 Hooks（用于 tmux 会话远程审批与通知，可选但推荐）
npm run install-hooks

# 4. 通过 Tailscale Serve 暴露本地 5656 端口（首次执行一次即可）
tailscale serve --bg 5656

# 5. 启动 Kite 服务（终端会打印二维码与 Tailscale HTTPS 访问地址）
npm start
```

### 配置开机自启与后台常驻（macOS LaunchAgent）

如果你希望 Kite 像系统服务一样在后台常驻运行（自动拉起、崩溃自愈）：

```bash
npm run install-service
```

查看运行日志与环境体检：

```bash
# 一键诊断二进制依赖、Hooks、LaunchAgent、本地健康与 Tailscale HTTPS
npm run doctor

# 查看后台服务日志
tail -f ~/.kite/kite.log
```

如需卸载后台服务或 Hooks：

```bash
npm run uninstall-service
npm run uninstall-hooks
```

---

## iPhone 端配置（添加到主屏幕 & 开启锁屏推送）

1. 确认 Mac 和 iPhone 的 **Tailscale** 均处于已连接状态。
2. 在 iPhone 上扫描 `npm start` 打印的二维码，或在 **Safari** 中直接打开你的 `https://<your-mac>.<your-tailnet>.ts.net` 地址。
   - 同一 Tailscale 账号下会自动完成身份认证；若首次需要凭证，扫码链接已自动携带登录 Token。
3. 点击 Safari 底部 **分享** 按钮 → 选择 **添加到主屏幕（Add to Home Screen）**。
4. **从手机主屏幕的 Kite 图标打开**（iOS 要求必须在主屏幕独立 PWA 模式下才能注册 Web Push）。
5. 点击右上角 **设置** → 点击 **开启 / 刷新推送**，允许系统通知权限，收到测试横幅即配置完成。

---

## 项目结构

```text
kite/
├── server/
│   ├── index.mjs        # Express API、WebSocket 网关与事件路由
│   ├── acp.mjs          # Antigravity ACP 原生 JSON-RPC 流式引擎
│   ├── tmux.mjs         # tmux 会话管理、PTY 挂载、Tailscale/Git/模型查询
│   ├── store.mjs        # 会话状态持久化、审批队列、Transcript 思维链与产物解析
│   ├── push.mjs         # VAPID Web Push 推送封装
│   └── config.mjs       # ~/.kite/config.json 自动初始化与配置管理
├── hooks/
│   ├── kite-hook.mjs    # agy 生命周期 Hook 桥接脚本
│   └── install-hooks.mjs# 自动写入/卸载 ~/.gemini/config/hooks.json
├── scripts/
│   ├── service.mjs      # macOS LaunchAgent 后台常驻服务安装/卸载
│   └── doctor.mjs       # 一键环境与连通性自检脚本
├── web/                 # React 19 + Vite + Tailwind v4 PWA 前端
│   ├── public/          # Service Worker (sw.js)、PWA Manifest 与图标
│   └── src/             # 页面、流式阅读器、思维链折叠组件、xterm 终端、审批抽屉等
├── LICENSE              # MIT License
└── package.json
```

---

## 隐私与安全说明

- **零仓库凭据**：所有访问 Token、VAPID 公私钥对、推送订阅信息、会话状态与上传临时文件均保存在用户本机 `~/.kite/`（目录权限 `0700`，配置文件权限 `0600`），不会写入代码仓库。
- **仅监听本地回环**：服务端默认监听 `127.0.0.1:5656`，不直接暴露在局域网或公网，所有远程流量必须经由 Tailscale WireGuard 加密隧道转发。
- **权限最小化**：支持通过环境变量 `KITE_PORT`、`KITE_HOST`、`KITE_TMUX_SESSION` 自定义端口与默认 tmux 会话名。

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。

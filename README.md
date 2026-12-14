# Gonux

**简体中文** · [English](README.en.md)

**Gonux = GenOffice OneDrive for Linux** — 给 [GenOffice](https://github.com/genspark-ai/genoffice) 加一个类似 WPS 的 OneDrive 手动同步按钮：实时显示当前文档是否已同步，点击后**先保存、再立即同步**。

<p align="center">
  <img src="docs/synced-en.png" alt="右上角的「已同步」按钮" width="900">
</p>

> 非官方扩展。不修改 GenOffice 的 `app.asar`，只在其模块 preload 末尾追加代码；GenOffice 升级覆盖 `resources/modules` 后，安装的 systemd path/timer 单元会自动重打补丁，无需手动处理。与 Genspark、Microsoft 均无关联。

## 功能

- 文档 / 表格 / 幻灯片 / PDF / Markdown / HTML 窗口右上角显示状态按钮；
- 编辑文档后立即变成「未同步」（读取应用自己的脏状态，不轮询文档内容）；
- 点击按钮：先保存当前文档，再停止 `onedrive --monitor`、执行一次 `onedrive --sync`，最后恢复监控；
- 可选 **`--upload-only` 快速模式**：只把本地改动上传到 OneDrive，跳过云端差异检查；默认仍是完整同步；
- 状态含义：
  - **已同步**：磁盘文件与 OneDrive 数据库一致；
  - **未同步**（橙色）：文档里有未保存的修改，点击会先保存,再同步到onedrive；
  - **待同步**：已保存到磁盘，但还没上传；
  - **未同步**（灰色）：文件不在 `~/OneDrive` 或不在 `sync_list` 范围内；点击会展开内联面板，可直接把文件移入 OneDrive；
  - **未保存**：当前窗口还没有保存过的文件；
  - **无网络**：设备无法连接网络时显示（灰色）；点击会先把未保存修改保存到本地；
  - **OneDrive 离线**：网络已连接但访问不到 OneDrive API 时显示（橙色），包括公共 Wi-Fi 登录页、代理拦截、DNS 劫持、TLS 中间人以及微软服务故障；
  - **空间已满**（红色）：OneDrive 配额已用尽，或剩余空间不足以容纳当前文件；此时同步会失败，需要清理文件或扩容；
- 窗口宽度小于 500px 时自动切换为纯图标模式，只显示图标，悬停时显示完整状态；
- 界面文案跟随 GenOffice 的语言设置，支持其全部 23 种 UI 语言，切换语言后立即生效（中文除外的语言由人工智能翻译自中文）；
- 同步期间显示「保存中… / 同步中…」，完成后提示结果并自动刷新。

## 系统要求

> **安装器会先强制确保 [GenOffice](https://github.com/genspark-ai/genoffice) 已安装。**
> 默认检查 `/opt/GenOffice`：已安装则继续；未安装则自动识别发行版并安装官方包（Debian / Ubuntu 用 apt 安装 `.deb`，Fedora / RHEL / openSUSE 用 dnf / zypper 安装 `.rpm`，Arch 用 AUR 的 `genoffice-bin`，其他发行版把官方 AppImage 解包到 `/opt/GenOffice`）。
> **如果既没有 GenOffice、也没有网络，安装器会在修改系统前中止。**

> **随后会强制确保 [abraunegg/onedrive](https://github.com/abraunegg/onedrive)（Linux 上的 OneDrive 命令行客户端）已安装。**
> 安装时先检测 `onedrive` 命令：已安装则直接继续；未安装则自动识别发行版，并通过系统主包管理器安装（Arch 系为 pacman/AUR 助手，Debian / Ubuntu 为 apt，Fedora / RHEL 为 dnf，openSUSE 为 zypper 等）。
> **如果既没有 OneDrive、也没有网络，安装器会中止，不会修改系统。**
> 本项目不直接连接微软服务器，也不会上传/下载文件；状态检查和同步都使用此客户端。

- Linux + systemd（助手是用户服务；升级自动重打使用系统级 path/timer 单元）；
- **GenOffice**：安装器会自动装到 `/opt/GenOffice`；若使用 AppImage 或非标准路径，可用 `GENOFFICE_ROOT` 指定已有目录；
- **abraunegg/onedrive**：提供 `/usr/bin/onedrive`、`~/.config/onedrive/` 和 `onedrive.service`（安装器会自动安装；不同发行版包名不同：Arch 系 AUR 为 `onedrive-abraunegg`，其余多为 `onedrive`）；
- 已完成 OneDrive 登录，并配置好 `~/.config/onedrive/config`、`sync_list`；
- `onedrive.service` 用户服务已启用（`systemctl --user enable --now onedrive.service`）；
- Node.js **22.5+**（用到内置 `node:sqlite`）；如果没有，安装器会自动改用 GenOffice 自带的 Electron/Node 运行时，无需单独安装；
- `bash`。

### 安装 GenOffice

通常不需要手动执行本节：`install.sh` / `gonux install` 会检测 `/opt/GenOffice/genoffice`，缺失时按发行版自动安装官方包；没有网络时会在修改任何文件之前中止。下面的命令用于自动安装失败时手动补装，或想提前自行安装。

```bash
# Debian / Ubuntu
sudo apt install ./genoffice_<版本>_amd64.deb

# Fedora / RHEL / openSUSE
sudo dnf install ./genoffice-<版本>.x86_64.rpm
sudo zypper install ./genoffice-<版本>.x86_64.rpm

# Arch 系
paru -S genoffice-bin   # 或 yay -S genoffice-bin
```

其他发行版可从 [GenOffice Releases](https://github.com/genspark-ai/genoffice/releases/latest) 下载 AppImage。安装器会自动解包到 `/opt/GenOffice`；如果自行解包，请把 `GENOFFICE_ROOT` 指向解包后的应用目录。

### 安装 abraunegg/onedrive

通常不需要手动执行本节：`install.sh` / `gonux install` 会检测 `onedrive`，缺失时按发行版自动调用主包管理器安装；没有网络时会在修改任何文件之前中止。下面的命令用于自动安装失败时手动补装，或想提前自行安装。

#### Arch 系（Arch / Manjaro / EndeavourOS 等）

```bash
paru -S onedrive-abraunegg
# 或
yay -S onedrive-abraunegg
```

#### Debian 系（Debian / Ubuntu，使用 abraunegg 官方 OBS 仓库）

> Debian 11/12/13 分别把 `Debian_12` 换成 `Debian_11` / `Debian_12` / `Debian_13`；
> Ubuntu 22.04 / 24.04 / 25.10 / 26.04 分别用 `xUbuntu_22.04` / `xUbuntu_24.04` / `xUbuntu_25.10` / `xUbuntu_26.04`。
> 下面以 Debian 12 为例。

```bash
OBS_DISTRO="Debian_12"

sudo apt update
sudo apt install -y wget gpg
wget -qO - "https://download.opensuse.org/repositories/home:/npreining:/debian-ubuntu-onedrive/${OBS_DISTRO}/Release.key" \
  | gpg --dearmor | sudo tee /usr/share/keyrings/obs-onedrive.gpg >/dev/null
echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/obs-onedrive.gpg] https://download.opensuse.org/repositories/home:/npreining:/debian-ubuntu-onedrive/${OBS_DISTRO}/ ./" \
  | sudo tee /etc/apt/sources.list.d/onedrive.list
sudo apt update
sudo apt install --no-install-recommends --no-install-suggests onedrive
```

#### 红帽系（Fedora / RHEL / CentOS Stream / Rocky / AlmaLinux）

Fedora：

```bash
sudo dnf install onedrive
```

RHEL / CentOS Stream / Rocky / AlmaLinux：

```bash
# 先启用 EPEL（RHEL 8 / 9 / 10）
sudo dnf install "https://dl.fedoraproject.org/pub/epel/epel-release-latest-$(rpm -E %rhel).noarch.rpm"
sudo dnf install onedrive
```

#### 首次登录与常驻监控

```bash
onedrive --version          # 应显示 v2.5.x 或更新的 abraunegg 版本
onedrive                    # 首次运行，按提示完成微软账号授权
systemctl --user enable --now onedrive.service
```

装好后确认：

```bash
command -v onedrive
systemctl --user status onedrive.service
```

测试环境：GenOffice 0.14.625，abraunegg/onedrive 2.5.12。

## 安装

### 下载压缩包（推荐）

1. 打开 [Releases](https://github.com/rongrong-drm/Gonux/releases)，下载最新的 `gonux-*.tar.gz`；
2. 解压并运行安装脚本：

```bash
tar -xzf gonux-*.tar.gz
cd gonux-*
bash ./install.sh
```

压缩包已内置 `ws` 依赖，**不需要 `git clone`，也不需要 `npm install`**。GenOffice 与 abraunegg/onedrive 都由安装器自动检测并安装（缺失时需要联网），Node.js 22.5+ 是可选依赖，缺少时安装器会自动使用 GenOffice 自带的运行时。

下载页同时提供 `.sha256` 校验文件，可选校验：

```bash
sha256sum -c gonux-*.tar.gz.sha256
```

### 从 Snap Store 安装

```bash
sudo snap install gonux --classic
gonux install
```

snap 包里只有命令行、安装器和后台助手；GenOffice 与 abraunegg/onedrive 均由 `gonux install` 自动检测并安装。`gonux install` 会要求 sudo，因为它既要安装系统包，也要往 `/opt/GenOffice/resources/modules/*/preload/index.js` 追加按钮代码；也正因如此这个 snap 使用 classic 隔离，首次上架需要商店人工审核。

后台助手本身装在 snap 之外（`~/.local/share/genoffice-onedrive/`），所以刷新 snap 不会影响它；卸载前先执行 `gonux uninstall`，再 `snap remove gonux`。

### 通过 GitHub Packages 安装

包发布在 GitHub Packages：`@rongrong-drm/gonux`。先配置一次 registry（公开包同样需要 token，这是 GitHub Packages 的限制）：

```bash
# ~/.npmrc
@rongrong-drm:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=你的_GitHub_Token
```

Token 在 [GitHub → Settings → Developer settings → Personal access tokens](https://github.com/settings/tokens) 生成，勾选 `read:packages` 即可。然后安装：

```bash
npm install -g @rongrong-drm/gonux
gonux install
```

不想配置 token 的话，直接用下面的压缩包或源码安装方式即可。

`gonux` 提供的命令：

| 命令 | 作用 |
| --- | --- |
| `gonux install` | 安装 GenOffice / OneDrive（如缺失）、后台助手并打补丁（默认命令） |
| `gonux uninstall` | 停止服务、删除助手数据、还原 preload 补丁 |
| `gonux patch` | 手动重新打补丁（通常不需要，升级后会自动重打；需要 sudo） |
| `gonux autopatch` | 安装或移除升级自动重打服务（`install` / `remove`） |
| `gonux package` | 生成自包含的发布压缩包 |

通用选项：`--upload-only`（只上传本地改动）、`--port <端口>`（默认 47823）、`--genoffice-root <路径>`。包已声明 `ws` 依赖，安装助手时直接复用，不需要联网下载。

### 从源码安装

```bash
git clone https://github.com/rongrong-drm/Gonux.git
cd Gonux
bash ./install.sh   # 如果脚本有可执行位，也可以 ./install.sh
```

想一步安装成快速模式（仅上传），加环境变量即可，它会写进 systemd 单元：

```bash
GENOFFICE_ONEDRIVE_UPLOAD_ONLY=1 bash ./install.sh
```

`install.sh` 会：

1. 检测 GenOffice；未安装时按发行版自动安装官方 deb / rpm / AUR 包或 AppImage，若此时没有网络则直接中止；
2. 检测 `onedrive`；未安装时按发行版自动使用主包管理器安装，若此时没有网络则直接中止；
3. 把助手安装到 `~/.local/share/genoffice-onedrive/`；压缩包会直接复制内置的 `ws`，源码安装缺少依赖时才调用 npm；
4. 生成随机 token（`~/.local/share/genoffice-onedrive/token`）；
5. 安装并启动 `~/.config/systemd/user/genoffice-onedrive-sync.service`（并写入检测到的 `ONEDRIVE_BIN`）；
6. 通过 sudo 给 `/opt/GenOffice/resources/modules/*/preload/index.js` 追加按钮代码；
7. 安装系统级 `gonux-repatch.path` + `gonux-repatch.timer`，GenOffice 升级覆盖 preload 后自动重打（跨发行版、不依赖包管理器；设 `GENOFFICE_ONEDRIVE_AUTOPATCH=0` 可跳过并移除已有单元）。

装完后**完全退出 GenOffice（所有窗口）再重新打开**。

升级后补丁会自动恢复，无需手动操作；只有在禁用自动重打或 systemd 未运行时才需要手动执行：

```bash
sudo bash ./patch-genoffice.sh
```

自动重打单元的状态与日志：

```bash
systemctl status gonux-repatch.path gonux-repatch.timer
journalctl -u gonux-repatch.service -n 50
```

AppImage 或非标准安装路径：

```bash
GENOFFICE_ROOT=/path/to/squashfs-root bash ./install.sh
```

## 使用

打开 `~/OneDrive/GenOffice` 里的文件，标题栏右侧会出现同步按钮。

1. 编辑文档 → 按钮立即变成「未同步」；
2. 点击按钮 → 自动保存 → 「同步中…」；
3. 完成后 → 「已同步」。

同步会暂停 OneDrive 监控约 12–18 秒（停止 3 秒 + `onedrive --sync` 约 11 秒 + 恢复监控）。期间的新改动会在监控恢复后的下一轮补上。

### 把文件移入 OneDrive

文件保存在 OneDrive 外时，按钮显示灰色「未同步」。点击它会在按钮下方展开一个内联面板（不是弹窗），并跟随 GenOffice 的浅色 / 深色主题：

- 面板说明文件为什么不在同步范围，并显示目标目录；
- 点「移动并同步」后，先保存未保存的修改，再通过 GenOffice 自己的文件移动接口移入默认保存目录，随后立即同步；
- 目标目录已有同名文件时保留两份，不会覆盖；
- 移动会同时更新 GenOffice 的标签页、最近文件和保存权限；
- 离线时先移动，网络恢复后再同步；
- 如果文件已经在目标目录但仍被 `sync_list` 排除，会提示无法自动移动，需要调整 `sync_list`。

面板背景、文字和按钮都使用 GenOffice 的 CSS 变量，因此浅色和深色模式会自动适配；不透明背景也避免模糊滤镜带来的持续 GPU 开销。

### 快速模式（仅上传）

完整同步会先检查云端差异，文档多时较慢。如果只是想把当前编辑尽快传上去，可以启用快速模式：

```bash
systemctl --user edit genoffice-onedrive-sync.service
```

```ini
[Service]
Environment=GENOFFICE_ONEDRIVE_UPLOAD_ONLY=1
```

```bash
systemctl --user restart genoffice-onedrive-sync.service
```

之后按钮执行的是：

```bash
onedrive --sync --upload-only --no-remote-delete --verbose
```

- 只上传新增/修改的本地文件，不下载云端改动，因此明显更快；
- 显式带上 `--no-remote-delete`，不会因为本地缺少某些文件而删除云端副本；
- 按钮提示里会标明「快速模式：仅上传本地改动」，完成提示为「同步完成（快速模式，仅上传）」；
- 想恢复完整同步，把该值改回 `0`（或不设置）并重启服务即可。

## 语言

按钮、状态、详情和提示全部本地化，支持 GenOffice 的全部 23 种界面语言：

> English、简体中文、日本語、한국어、Français、Deutsch、Español、ไทย、Bahasa Indonesia、Русский、العربية、Português、Italiano、Polski、Čeština、Nederlands、Bahasa Melayu、עברית、हिन्दी、繁體中文、Tiếng Việt、Türkçe、Magyar

- 启动时通过 `app:get-language` 读取 GenOffice 当前语言；
- 监听 `app:language-changed`，在设置里切换语言后所有已打开的文档窗口会立即更新，无需重启 GenOffice；
- 阿拉伯语、希伯来语会自动使用从右到左（RTL）布局；
- 无法读取语言设置时回退到系统语言；系统语言不在支持列表时回退到 English；
- 翻译文案位于 `inject/i18n.js`，打补丁时会内联进 preload。

## 工作原理

```
GenOffice renderer
  └─ 注入的按钮（preload 隔离环境）
        │  WebSocket ws://localhost:47823（GenOffice CSP 已允许）
        ▼
  ~/.local/share/genoffice-onedrive/server.js
        ├─ 读 ~/.config/onedrive/items.sqlite3 判断同步状态
        ├─ 读 monitor-status.json / sync_list
        └─ 点击时：systemctl --user stop onedrive
                   onedrive --sync --verbose
                   （快速模式：再加 --upload-only --no-remote-delete）
                   systemctl --user start --no-block onedrive
```

- **脏状态检测**：各模块 Ribbon 里的快速保存按钮（`.qa-btn`）在没有未保存修改时是 `disabled`，一编辑就启用。按钮监听它的 `disabled` 变化，因此不需要读取文档内容，也没有额外轮询开销。
- **保存**：点击同步时如果处于脏状态，会点击应用自己的保存按钮，并等待 `docs:save` / `workbook:save` / `slides:save` / `pdf:save` / `markdown:save` / `html:save` 返回，确认落盘后再开始同步。
- **路径识别**：从打开/保存/重命名 IPC 中捕获当前文件路径；路径会做 `realpath`，因此 `~/GenOffice -> ~/OneDrive/GenOffice` 这样的软链接也能正确判断。
- **可点击**：按钮位于标题栏拖动区，显式设置了 `-webkit-app-region: no-drag`，否则点击会被当成拖动窗口。
- **网络状态**：助手不只是测试 `graph.microsoft.com:443` 能否建立 TCP 连接，而是带证书校验发起一次真实的 HTTPS 请求（`GET /v1.0/me/drive/root`，4 秒超时），并核对响应确实来自 Microsoft Graph（`request-id` 响应头或 Graph 的 JSON 错误结构）。公共 Wi-Fi 登录页、透明代理、DNS 劫持或 TLS 中间人只能让 TCP 连通，却过不了这一步：完全连不上时显示「无网络」，连上了但响应不是微软 Graph 时显示「OneDrive 离线」。渲染进程同时监听 `navigator.onLine` 的 `online` / `offline` 事件。
- **空间检查**：助手定期执行 `onedrive --display-quota`（默认缓存 10 分钟，每次同步后刷新），解析 `Remaining` 字节数和 `State`；配额 `exceeded`、剩余为 0，或剩余小于当前文件时显示「空间已满」。同步输出里出现配额错误也会触发刷新。
- **窄窗口**：窗口宽度小于 500px 时自动切换为纯图标模式，文字隐藏，`title` 提示中仍包含状态、路径和详情。

## 配置

| 环境变量 | 默认值 | 作用 |
| --- | --- | --- |
| `GENOFFICE_ROOT` | `/opt/GenOffice` | GenOffice 安装目录；缺失时安装器会自动安装，自定义路径会改用 AppImage 安装 |
| `GENOFFICE_VERSION` | 最新版 | 自动安装 GenOffice 时固定版本（如 `0.14.835`） |
| `GENOFFICE_DOWNLOAD_BASE` | GitHub Releases | 自动安装 GenOffice 的下载基地址，可换成镜像 |
| `GENOFFICE_ONEDRIVE_PORT` | `47823` | 本地 WebSocket 端口 |
| `GENOFFICE_ONEDRIVE_SYNC_TIMEOUT` | `180000` | 单次同步超时（毫秒） |
| `GENOFFICE_ONEDRIVE_UPLOAD_ONLY` | `0` | 设为 `1`/`true`/`yes`/`on` 时改用 `--upload-only` 快速模式（仅上传）；默认完整同步 |
| `GENOFFICE_ONEDRIVE_AUTOPATCH` | `1` | 安装时是否启用升级自动重打；设为 `0` 跳过并移除已有单元 |
| `GENOFFICE_ONEDRIVE_PROBE_URL` | `https://graph.microsoft.com/v1.0/me/drive/root?$select=id` | 网络探测请求的地址；一般无需修改，排查代理或私有终结点时可用 |
| `ONEDRIVE_CONFIG_DIR` | `~/.config/onedrive` | 助手读取配置/数据库的位置 |
| `ONEDRIVE_BIN` | 自动检测 | onedrive 可执行文件；安装时写入服务单元 |

给服务加环境变量：

```bash
systemctl --user edit genoffice-onedrive-sync.service
```

```ini
[Service]
Environment=GENOFFICE_ONEDRIVE_SYNC_TIMEOUT=300000
```

然后 `systemctl --user restart genoffice-onedrive-sync.service`。

## 已知限制与安全说明

- 只支持 Linux + systemd；macOS / Windows 未适配。
- 通过修改 `/opt/GenOffice/resources/modules/**/preload/index.js` 实现。GenOffice 升级会覆盖这些文件；安装的 `gonux-repatch.path`/`gonux-repatch.timer` 会在替换后自动重打，不依赖 pacman/apt/dnf 钩子，AppImage 或手动解压更新同样适用。已打开的窗口仍需重启 GenOffice 才会加载新 preload。
- 助手只监听 `127.0.0.1` / `::1`，并用随机 token 校验；但 token 会写进 root 可读的 preload 文件，因此信任模型是「单用户桌面」，不适合多用户共用机器。
- 同步过程是「停止监控 → 单次同步 → 恢复监控」；如果同步超时，应用不会被阻塞，监控仍会恢复。
- 不保证与未来 GenOffice 版本的 UI 结构兼容；升级后若按钮不出现或状态不更新，请提 issue 并附版本号。

## 卸载

```bash
bash ./uninstall.sh
# 通过 npm 安装的用户：
gonux uninstall
```

会停止并删除用户服务与系统级 `gonux-repatch.path`/`gonux-repatch.timer` 自动重打单元、还原 6 个模块的 preload、删除 `~/.local/share/genoffice-onedrive/`。之后完全退出并重开 GenOffice。

## 目录结构

```
Gonux/
├── package.json               # 包定义（name: @rongrong-drm/gonux, bin: gonux）
├── bin/
│   └── gonux.js               # CLI 入口，把命令转发给下面的脚本
├── install.sh                 # 一键安装（服务 + 补丁）
├── uninstall.sh               # 卸载
├── patch-genoffice.sh         # 仅打/还原 preload 补丁
├── inject/
│   ├── inject.js              # 注入到 preload 的按钮代码（含 __PORT__/__TOKEN__/__I18N_OBJECT__ 占位符）
│   └── i18n.js                # 23 种 GenOffice UI 语言的文案
├── server/
│   ├── server.js              # 本地 WebSocket 助手
│   ├── package.json
│   └── package-lock.json
├── scripts/
│   ├── autopatch.sh           # 安装/移除升级自动重打单元
│   ├── ensure-genoffice.sh    # 缺失时按发行版自动安装 GenOffice
│   ├── ensure-onedrive.sh     # 缺失时按发行版自动安装 OneDrive
│   └── package.sh             # 生成发布压缩包（内置 ws 依赖）
├── snap/
│   ├── snapcraft.yaml         # Snap Store 清单（classic，base: bare）
│   └── local/gonux            # snap 启动器，负责找到可用的 Node.js
├── .github/workflows/release.yml  # 推送 v* 标签时自动构建 Release
├── .github/workflows/snap.yml     # 构建 snap，推送 v* 标签时发到 edge
├── LICENSE
├── README.md
└── README.en.md
```

## 发布

维护者本地打开发布包：

```bash
bash scripts/package.sh
```

会在 `dist/` 生成 `gonux-<version>.tar.gz` 和对应的 `.sha256`。压缩包包含运行所需文件以及 `server/node_modules/ws`，使用者无需 npm。

推送 `v*` 标签后，GitHub Actions 会自动构建并附加到 Release：

```bash
git tag v0.1.0
git push origin v0.1.0
```

发布到 GitHub Packages：

```bash
npm version patch        # 或 minor / major，会更新版本号并提交、打标签
git push --follow-tags   # 推送标签后 Actions 自动发布
```

包会出现在 <https://github.com/rongrong-drm/Gonux/pkgs/npm/gonux>，安装方式见上文「通过 GitHub Packages 安装」。发布用的是 Actions 自带的 `GITHUB_TOKEN`，不需要额外配置 secret。

如果以后有了 npm 账号，把 Automation token 存成仓库的 `NPM_TOKEN` secret，同一次标签发布也会同时发到 npmjs。

### 发布 snap 包

`.github/workflows/snap.yml` 会在每次推送到 `main` 时构建 `gonux_<version>_amd64.snap` 并作为 `gonux-snap` artifact 上传；只有打 `v*` 标签（或手动运行并勾选 `publish`）、且仓库里配好了商店凭证时才会真正上传到 Snap Store。Ubuntu 上可以用 `sudo snap install snapcraft --classic && snapcraft export-login …` 生成凭证；没有 snapd 的机器（Arch、Fedora 等）用仓库里的脚本，走的是同一套商店 API：

```bash
uv run --with 'craft-store>=3.5' python scripts/snap-login.py gonux
gh secret set SNAPCRAFT_STORE_CREDENTIALS < login.txt
rm login.txt
```

需要账号本身有密码（只通过 Google 登录的账号无法导出凭证），脚本会在终端里问邮箱、密码和二次验证码，除导出的 macaroon 外不落盘。第一次上传会把 `gonux` 这个名字注册到该账号，所以凭证必须来自应该拥有这个名字的账号。`snap/snapcraft.yaml` 里的 `version:` 要和 `package.json` 保持一致。也可以手动上传已经构建好的包：

```bash
SNAPCRAFT_STORE_CREDENTIALS="$(cat login.txt)" \
  snapcraft upload gonux_<version>_amd64.snap --release=edge
```

classic 隔离需要商店人工审核：新上传的 revision 会以 *pending review* 状态停在 `edge`，要等 Snap 团队批准——申请提交在 <https://forum.snapcraft.io/> 的 "classic-confinement" 分类，本项目申请文案见 [`docs/snap-classic-request.md`](docs/snap-classic-request.md)。

## License

Apache-2.0。GenOffice 本身也是 Apache-2.0；本项目是独立的外部补丁，不包含 GenOffice 源码。

## 命名说明

项目名称为 **Gonux**。但内部的 systemd 单元、数据目录和环境变量使用如下名称：

- `genoffice-onedrive-sync.service`
- `~/.local/share/genoffice-onedrive/`
- `GENOFFICE_ONEDRIVE_*`

不影响使用。

# Gonux

**Gonux = GenOffice OneDrive for Linux** — 给 [GenOffice](https://github.com/genspark-ai/genoffice) 加一个类似 WPS 的 OneDrive 手动同步按钮：实时显示当前文档是否已同步，点击后**先保存、再立即同步**。

> 非官方扩展。不修改 GenOffice 的 `app.asar`，只在其模块 preload 末尾追加一段代码；GenOffice 升级覆盖 `resources/modules` 后需要重新执行补丁。与 Genspark、Microsoft 均无关联。

## 功能

- 文档 / 表格 / 幻灯片 / PDF / Markdown / HTML 窗口右上角显示状态按钮；
- 编辑文档后立即变成「未同步」（读取应用自己的脏状态，不轮询文档内容）；
- 点击按钮：先保存当前文档，再停止 `onedrive --monitor`、执行一次 `onedrive --sync`，最后恢复监控；
- 状态含义：
  - **已同步**：磁盘文件与 OneDrive 数据库一致；
  - **未同步**（橙色）：文档里有未保存的修改，点击会先保存；
  - **待同步**：已保存到磁盘，但还没上传；
  - **未同步**（灰色）：文件不在 `~/OneDrive` 或不在 `sync_list` 范围内；
  - **未保存**：当前窗口还没有保存过的文件；
- 同步期间显示「保存中… / 同步中…」，完成后提示结果并自动刷新。

## 系统要求

> **必须安装 [abraunegg/onedrive](https://github.com/abraunegg/onedrive)（Linux 上的 OneDrive 命令行客户端，Arch/CachyOS 包名 `onedrive-abraunegg`）。**
> 本项目不直接连接微软服务器，也不会自己上传/下载文件；状态检查和同步都复用这个客户端。
> 没有它，按钮会显示「无法读取同步数据库」或同步失败。

- Linux + systemd 用户服务；
- **`onedrive-abraunegg`**：提供 `/usr/bin/onedrive`、`~/.config/onedrive/` 和 `onedrive.service`；
- 已完成 OneDrive 登录，并配置好 `~/.config/onedrive/config`、`sync_list`；
- `onedrive.service` 用户服务已启用（`systemctl --user enable --now onedrive.service`）；
- GenOffice 安装在 `/opt/GenOffice`（deb/rpm 包；AppImage 需先解包并用 `GENOFFICE_ROOT` 指定路径）；
- Node.js **22.5+**（用到内置 `node:sqlite`）；
- `python3`、`bash`。

### 安装 abraunegg/onedrive

Arch / CachyOS（AUR）：

```bash
paru -S onedrive-abraunegg
onedrive --version          # 应显示 v2.5.x
onedrive                    # 首次运行，按提示完成微软账号授权
systemctl --user enable --now onedrive.service
```

Debian / Ubuntu / Fedora 等发行版请按
[abraunegg/onedrive 安装说明](https://github.com/abraunegg/onedrive/blob/master/docs/INSTALL.md)
安装。装好后确认：

```bash
command -v onedrive
systemctl --user status onedrive.service
```

测试环境：GenOffice 0.14.625，onedrive-abraunegg 2.5.12。

## 安装

```bash
git clone https://github.com/rongrong-drm/Gonux.git
cd Gonux
bash ./install.sh   # 如果脚本有可执行位，也可以 ./install.sh
```

`install.sh` 会：

1. 把助手安装到 `~/.local/share/genoffice-onedrive/`，并安装 `ws` 依赖；
2. 生成随机 token（`~/.local/share/genoffice-onedrive/token`）；
3. 安装并启动 `~/.config/systemd/user/genoffice-onedrive-sync.service`；
4. 通过 sudo 给 `/opt/GenOffice/resources/modules/*/preload/index.js` 追加按钮代码。

装完后**完全退出 GenOffice（所有窗口）再重新打开**。

如果只是 GenOffice 升级后按钮消失，重新打补丁即可：

```bash
sudo bash ./patch-genoffice.sh
```

AppImage 或非标准安装路径：

```bash
GENOFFICE_ROOT=/path/to/squashfs-root/usr/lib/GenOffice bash ./install.sh
```

## 使用

打开 `~/OneDrive/GenOffice` 里的文件，标题栏右侧会出现同步按钮。

1. 编辑文档 → 按钮立即变成「未同步」；
2. 点击按钮 → 自动保存 → 「同步中…」；
3. 完成后 → 「已同步」。

同步会暂停 OneDrive 监控约 12–18 秒（停止 3 秒 + `onedrive --sync` 约 11 秒 + 恢复监控）。期间的新改动会在监控恢复后的下一轮补上。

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
                   systemctl --user start --no-block onedrive
```

- **脏状态检测**：各模块 Ribbon 里的快速保存按钮（`.qa-btn`）在没有未保存修改时是 `disabled`，一编辑就启用。按钮监听它的 `disabled` 变化，因此不需要读取文档内容，也没有额外轮询开销。
- **保存**：点击同步时如果处于脏状态，会点击应用自己的保存按钮，并等待 `docs:save` / `workbook:save` / `slides:save` / `pdf:save` / `markdown:save` / `html:save` 返回，确认落盘后再开始同步。
- **路径识别**：从打开/保存/重命名 IPC 中捕获当前文件路径；路径会做 `realpath`，因此 `~/GenOffice -> ~/OneDrive/GenOffice` 这样的软链接也能正确判断。
- **可点击**：按钮位于标题栏拖动区，显式设置了 `-webkit-app-region: no-drag`，否则点击会被当成拖动窗口。

## 配置

| 环境变量 | 默认值 | 作用 |
| --- | --- | --- |
| `GENOFFICE_ROOT` | `/opt/GenOffice` | GenOffice 安装目录（仅安装/补丁时用） |
| `GENOFFICE_ONEDRIVE_PORT` | `47823` | 本地 WebSocket 端口 |
| `GENOFFICE_ONEDRIVE_SYNC_TIMEOUT` | `180000` | 单次同步超时（毫秒） |
| `ONEDRIVE_CONFIG_DIR` | `~/.config/onedrive` | 助手读取配置/数据库的位置 |
| `ONEDRIVE_BIN` | `/usr/bin/onedrive` | onedrive 可执行文件 |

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
- 通过修改 `/opt/GenOffice/resources/modules/**/preload/index.js` 实现，**GenOffice 升级会覆盖**，需重新运行 `sudo bash ./patch-genoffice.sh`。
- 助手只监听 `127.0.0.1` / `::1`，并用随机 token 校验；但 token 会写进 root 可读的 preload 文件，因此信任模型是「单用户桌面」，不适合多用户共用机器。
- 同步过程是「停止监控 → 单次同步 → 恢复监控」；如果同步超时，应用不会被阻塞，监控仍会恢复。
- 不保证与未来 GenOffice 版本的 UI 结构兼容；升级后若按钮不出现或状态不更新，请提 issue 并附版本号。

## 卸载

```bash
bash ./uninstall.sh
```

会停止并删除用户服务、还原 6 个模块的 preload、删除 `~/.local/share/genoffice-onedrive/`。之后完全退出并重开 GenOffice。

## 目录结构

```
Gonux/
├── install.sh                 # 一键安装（服务 + 补丁）
├── uninstall.sh               # 卸载
├── patch-genoffice.sh         # 仅打/还原 preload 补丁
├── inject/inject.js           # 注入到 preload 的按钮代码（含 __PORT__/__TOKEN__ 占位符）
├── server/
│   ├── server.js              # 本地 WebSocket 助手
│   ├── package.json
│   └── package-lock.json
├── LICENSE
└── README.md
```

## License

Apache-2.0。GenOffice 本身也是 Apache-2.0；本项目是独立的外部补丁，不包含 GenOffice 源码。

## 命名说明

项目对外名称是 **Gonux**。为了不打断已经安装好的服务，内部的 systemd 单元、数据目录和环境变量暂时沿用旧名：

- `genoffice-onedrive-sync.service`
- `~/.local/share/genoffice-onedrive/`
- `GENOFFICE_ONEDRIVE_*`

它们只是实现细节，不影响使用；后续版本可以再做一次无痛迁移。

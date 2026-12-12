#!/usr/bin/env bash
# Install the GenOffice ⇄ OneDrive manual-sync button (user part) and patch
# GenOffice's module preloads (root part, via sudo).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DATA_DIR="${GENOFFICE_ONEDRIVE_DATA:-$HOME/.local/share/genoffice-onedrive}"
UNIT_DIR="$HOME/.config/systemd/user"
UNIT_NAME="genoffice-onedrive-sync.service"
PORT="${GENOFFICE_ONEDRIVE_PORT:-47823}"
UPLOAD_ONLY="${GENOFFICE_ONEDRIVE_UPLOAD_ONLY:-0}"

say() { printf '\033[1;36m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!!\033[0m %s\n' "$*" >&2; }

if ! command -v node >/dev/null 2>&1; then
  warn "找不到 node。请先安装 Node.js 22.5+（需要内置 node:sqlite）。"
  exit 1
fi
NODE_BIN="$(command -v node)"
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 22 ]; then
  warn "Node.js 版本太旧（$NODE_MAJOR），需要 22.5+（node:sqlite）。"
  exit 1
fi
if ! node -e 'require("node:sqlite")' >/dev/null 2>&1; then
  warn "当前 Node 不支持 node:sqlite，请升级到 22.5+。"
  exit 1
fi
if ! command -v python3 >/dev/null 2>&1; then
  warn "找不到 python3，打补丁脚本需要它。"
  exit 1
fi
if [ ! -d "${GENOFFICE_ROOT:-/opt/GenOffice}" ]; then
  warn "找不到 GenOffice 安装目录：${GENOFFICE_ROOT:-/opt/GenOffice}"
  warn "可用 GENOFFICE_ROOT=/path/to/GenOffice 指定。"
  exit 1
fi

ONEDRIVE_BIN="${ONEDRIVE_BIN:-/usr/bin/onedrive}"
if [ ! -x "$ONEDRIVE_BIN" ]; then
  warn "找不到 OneDrive 客户端：$ONEDRIVE_BIN"
  warn "本项目依赖 abraunegg/onedrive（Arch/CachyOS 包名 onedrive-abraunegg）。"
  warn "安装：paru -S onedrive-abraunegg，然后 onedrive --version 确认。"
  exit 1
fi
if ! systemctl --user list-unit-files onedrive.service >/dev/null 2>&1; then
  warn "没有找到 onedrive.service 用户单元；按钮仍可查看状态，但同步后不会自动恢复监控。"
fi

say "安装后台助手到 $DATA_DIR"
mkdir -p "$DATA_DIR"
chmod 700 "$DATA_DIR"
install -m 644 "$ROOT/server/server.js" "$DATA_DIR/server.js"
install -m 644 "$ROOT/server/package.json" "$DATA_DIR/package.json"
if [ -f "$ROOT/server/package-lock.json" ]; then
  install -m 644 "$ROOT/server/package-lock.json" "$DATA_DIR/package-lock.json"
fi

if [ ! -d "$DATA_DIR/node_modules/ws" ]; then
  say "安装依赖 ws"
  if [ -f "$DATA_DIR/package-lock.json" ]; then
    (cd "$DATA_DIR" && npm ci --omit=dev --no-audit --no-fund)
  else
    (cd "$DATA_DIR" && npm install --omit=dev --no-audit --no-fund)
  fi
else
  say "依赖 ws 已存在"
fi

if [ ! -s "$DATA_DIR/token" ]; then
  umask 077
  node -e 'process.stdout.write(require("node:crypto").randomBytes(24).toString("hex")+"\n")' \
    >"$DATA_DIR/token"
fi
chmod 600 "$DATA_DIR/token"
TOKEN="$(tr -d '\r\n' <"$DATA_DIR/token")"

say "写入 systemd 用户服务 $UNIT_NAME"
mkdir -p "$UNIT_DIR"
cat >"$UNIT_DIR/$UNIT_NAME" <<EOF
[Unit]
Description=Gonux - GenOffice OneDrive sync helper (local WebSocket)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=$DATA_DIR
ExecStart=$NODE_BIN $DATA_DIR/server.js
Environment=GENOFFICE_ONEDRIVE_PORT=$PORT
Environment=GENOFFICE_ONEDRIVE_UPLOAD_ONLY=$UPLOAD_ONLY
Restart=on-failure
RestartSec=3
NoNewPrivileges=yes
PrivateTmp=yes

[Install]
WantedBy=default.target
EOF

systemctl --user daemon-reload
systemctl --user enable --now "$UNIT_NAME"

say "等待助手监听 127.0.0.1:$PORT"
ok=0
for _ in $(seq 1 40); do
  if (exec 3<>"/dev/tcp/127.0.0.1/$PORT") 2>/dev/null; then
    ok=1
    exec 3<&- 3>&-
    break
  fi
  sleep 0.25
done
if [ "$ok" = 1 ]; then
  say "助手已运行"
else
  warn "助手端口没有响应，请查看：journalctl --user -u $UNIT_NAME -n 50"
fi

say "现在给 GenOffice 打补丁（需要 sudo 密码）"
if ! sudo -v; then
  warn "sudo 授权失败，未修改 GenOffice。稍后可运行：sudo bash ./patch-genoffice.sh"
  exit 1
fi
sudo env \
  GENOFFICE_ONEDRIVE_TOKEN="$TOKEN" \
  GENOFFICE_ONEDRIVE_PORT="$PORT" \
  GENOFFICE_ONEDRIVE_HOME="$HOME" \
  GENOFFICE_ROOT="${GENOFFICE_ROOT:-/opt/GenOffice}" \
  bash "$ROOT/patch-genoffice.sh"

cat <<EOF

安装完成。

下一步：
  1. 完全退出 GenOffice（包括所有文档窗口），再重新打开；
  2. 打开 ~/OneDrive/GenOffice 里的任意文件，右上角（Ribbon 右侧）会出现
     「已同步 / 待同步」胶囊按钮，点一下就立即同步。

注意：
  - GenOffice 升级会覆盖 resources/modules 下的 preload，升级后重新运行
    bash ./install.sh 即可恢复按钮；
  - 卸载：bash ./uninstall.sh（会同时移除后台服务与按钮补丁）。
EOF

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
AUTOPATCH="${GENOFFICE_ONEDRIVE_AUTOPATCH:-1}"

say() { printf '\033[1;36m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!!\033[0m %s\n' "$*" >&2; }

say "检查 GenOffice"
GENOFFICE_ROOT="${GENOFFICE_ROOT:-}"
if ! GENOFFICE_ROOT="$(GENOFFICE_ROOT="$GENOFFICE_ROOT" bash "$ROOT/scripts/ensure-genoffice.sh")"; then
  warn "安装程序已中止：GenOffice 不可用。"
  exit 1
fi
export GENOFFICE_ROOT

NODE_BIN="$(command -v node 2>/dev/null || true)"
NODE_OK=0
if [ -n "$NODE_BIN" ] && \
  "$NODE_BIN" -e 'const v=process.versions.node.split(".").map(Number);process.exit(v[0]>22||(v[0]===22&&v[1]>=5)?0:1)' >/dev/null 2>&1 && \
  "$NODE_BIN" -e 'require("node:sqlite")' >/dev/null 2>&1; then
  NODE_OK=1
fi
GENOFFICE_BIN="$GENOFFICE_ROOT/genoffice"
if [ "$NODE_OK" = 0 ] && [ -x "$GENOFFICE_BIN" ] && \
  ELECTRON_RUN_AS_NODE=1 "$GENOFFICE_BIN" -e 'require("node:sqlite")' >/dev/null 2>&1; then
  NODE_OK=2
fi
if [ "$NODE_OK" = 0 ]; then
  warn "找不到可用的 Node.js 22.5+（需要 node:sqlite），也无法使用 GenOffice 自带的运行时。"
  warn "请安装 Node.js 22.5+，或确认 $GENOFFICE_BIN 存在。"
  exit 1
fi

say "检查 OneDrive 客户端"
if ! ONEDRIVE_BIN="$(bash "$ROOT/scripts/ensure-onedrive.sh")"; then
  warn "安装程序已中止：OneDrive 客户端不可用。"
  exit 1
fi
if ! systemctl --user list-unit-files onedrive.service >/dev/null 2>&1; then
  warn "没有找到 onedrive.service 用户单元；按钮仍可查看状态，但同步后不会自动恢复监控。"
  warn "如尚未登录 OneDrive，请先运行 onedrive 完成授权，再执行：systemctl --user enable --now onedrive.service"
fi

say "安装后台助手到 $DATA_DIR"
mkdir -p "$DATA_DIR"
chmod 700 "$DATA_DIR"

if [ "$NODE_OK" = 2 ]; then
  say "使用 GenOffice 自带的 Node 运行时"
  cat >"$DATA_DIR/node" <<EOF
#!/bin/sh
ELECTRON_RUN_AS_NODE=1 exec "$GENOFFICE_BIN" "\$@"
EOF
  chmod 755 "$DATA_DIR/node"
  NODE_BIN="$DATA_DIR/node"
fi

install -m 644 "$ROOT/server/server.js" "$DATA_DIR/server.js"
install -m 644 "$ROOT/server/package.json" "$DATA_DIR/package.json"
if [ -f "$ROOT/server/package-lock.json" ]; then
  install -m 644 "$ROOT/server/package-lock.json" "$DATA_DIR/package-lock.json"
fi

WS_SRC=""
if [ -d "$ROOT/server/node_modules/ws" ]; then
  WS_SRC="$ROOT/server/node_modules/ws"
else
  # npm 安装时依赖可能被提升到上层 node_modules，交给 Node 自己解析
  WS_PKG="$("$NODE_BIN" -e 'try{process.stdout.write(require.resolve("ws/package.json",{paths:[process.argv[1]]}))}catch(_){}' "$ROOT" 2>/dev/null || true)"
  if [ -n "$WS_PKG" ]; then
    WS_SRC="$(dirname "$WS_PKG")"
  fi
fi

if [ -n "$WS_SRC" ]; then
  say "复制内置依赖 ws"
  rm -rf "$DATA_DIR/node_modules"
  mkdir -p "$DATA_DIR/node_modules"
  cp -a "$WS_SRC" "$DATA_DIR/node_modules/ws"
elif [ ! -d "$DATA_DIR/node_modules/ws" ]; then
  if ! command -v npm >/dev/null 2>&1; then
    warn "找不到 npm。请改用发布压缩包（已内置依赖），或先安装 npm。"
    exit 1
  fi
  say "安装依赖 ws（需要联网）"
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
  "$NODE_BIN" -e 'process.stdout.write(require("node:crypto").randomBytes(24).toString("hex")+"\n")' \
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
Environment="ONEDRIVE_BIN=$ONEDRIVE_BIN"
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
  GENOFFICE_ROOT="$GENOFFICE_ROOT" \
  GENOFFICE_ONEDRIVE_NODE="$NODE_BIN" \
  bash "$ROOT/patch-genoffice.sh"

if [ "$AUTOPATCH" = "0" ]; then
  warn "已按 GENOFFICE_ONEDRIVE_AUTOPATCH=0 跳过升级自动重打服务"
  if [ -f /etc/systemd/system/gonux-repatch.path ]; then
    say "移除已有的升级自动重打服务"
    sudo env GENOFFICE_ROOT="$GENOFFICE_ROOT" bash "$ROOT/scripts/autopatch.sh" remove
  fi
elif ! command -v systemctl >/dev/null 2>&1 || [ ! -d /run/systemd/system ]; then
  warn "当前环境没有运行中的 systemd，跳过升级自动重打服务；升级后请手动运行 sudo bash ./patch-genoffice.sh"
else
  say "安装升级自动重打服务（systemd path + timer，跨发行版）"
  sudo env \
    GENOFFICE_ONEDRIVE_TOKEN="$TOKEN" \
    GENOFFICE_ONEDRIVE_PORT="$PORT" \
    GENOFFICE_ONEDRIVE_HOME="$HOME" \
    GENOFFICE_ONEDRIVE_DATA="$DATA_DIR" \
    GENOFFICE_ROOT="$GENOFFICE_ROOT" \
    GENOFFICE_ONEDRIVE_NODE="$NODE_BIN" \
    bash "$ROOT/scripts/autopatch.sh" install
fi

cat <<EOF

安装完成。

下一步：
  1. 完全退出 GenOffice（包括所有文档窗口），再重新打开；
  2. 打开 ~/OneDrive/GenOffice 里的任意文件，右上角（Ribbon 右侧）会出现
     「已同步 / 待同步」胶囊按钮，点一下就立即同步。

注意：
  - 如果 OneDrive 尚未登录，请先运行 onedrive 完成微软账号授权，再执行
    systemctl --user enable --now onedrive.service；
  - GenOffice 升级会覆盖 resources/modules 下的 preload，安装的
    gonux-repatch.path/timer 会自动重打补丁，无需手动处理；已打开的窗口
    仍需重启 GenOffice 才会加载新 preload；
  - 不想自动重打时，可用 GENOFFICE_ONEDRIVE_AUTOPATCH=0 重新安装，或
    sudo systemctl disable --now gonux-repatch.path gonux-repatch.timer；
  - 卸载：bash ./uninstall.sh（会同时移除后台服务、自动重打单元与按钮补丁）。
EOF

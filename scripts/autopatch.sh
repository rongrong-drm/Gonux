#!/usr/bin/env bash
# Install or remove the system-level systemd units that re-apply the GenOffice
# preload patch after GenOffice is upgraded. This is distribution agnostic: it
# does not depend on pacman/apt/dnf hooks and also covers AppImage or manually
# extracted installs.
#
#   sudo bash scripts/autopatch.sh install
#   sudo bash scripts/autopatch.sh remove
#
# install reads these environment variables when set:
#   GENOFFICE_ROOT            GenOffice directory (default /opt/GenOffice)
#   GENOFFICE_ONEDRIVE_HOME   desktop user's home (default: SUDO_USER's home)
#   GENOFFICE_ONEDRIVE_DATA   helper data dir (default: ~/.local/share/genoffice-onedrive)
#   GENOFFICE_ONEDRIVE_TOKEN  helper token (default: read from DATA_DIR/token)
#   GENOFFICE_ONEDRIVE_PORT   helper port (default 47823)
#   GENOFFICE_ONEDRIVE_NODE   Node.js binary (default: discover with `command -v node`)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GENOFFICE_ROOT="${GENOFFICE_ROOT:-/opt/GenOffice}"
LIB_DIR="${GONUX_LIB_DIR:-/usr/local/lib/gonux}"
UNIT_DIR="${GONUX_UNIT_DIR:-/etc/systemd/system}"
PATH_UNIT="gonux-repatch.path"
SERVICE_UNIT="gonux-repatch.service"
TIMER_UNIT="gonux-repatch.timer"
MODULES=(docs sheets slides pdf markdown html)
ACTION="${1:-install}"

say() { printf '\033[1;36m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!!\033[0m %s\n' "$*" >&2; }

need_root() {
  if [ "$(id -u)" -ne 0 ]; then
    echo "请用 sudo 运行：sudo bash $0 $ACTION" >&2
    exit 1
  fi
}

have_systemd() {
  command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]
}

remove_units() {
  if have_systemd; then
    systemctl disable --now "$PATH_UNIT" "$TIMER_UNIT" 2>/dev/null || true
    systemctl stop "$SERVICE_UNIT" 2>/dev/null || true
  fi
  rm -f "$UNIT_DIR/$PATH_UNIT" "$UNIT_DIR/$SERVICE_UNIT" "$UNIT_DIR/$TIMER_UNIT"
  if have_systemd; then
    systemctl daemon-reload 2>/dev/null || true
  fi
  rm -rf "$LIB_DIR"
  say "已移除升级自动重打服务。"
}

install_units() {
  if ! have_systemd; then
    echo "当前环境没有运行中的 systemd，无法安装自动重打单元。" >&2
    exit 1
  fi
  if [ ! -d "$GENOFFICE_ROOT" ]; then
    echo "找不到 GenOffice 目录：$GENOFFICE_ROOT" >&2
    exit 1
  fi

  local home="${GENOFFICE_ONEDRIVE_HOME:-}"
  if [ -z "$home" ]; then
    local target_user="${SUDO_USER:-$(id -un)}"
    home="$(getent passwd "$target_user" | cut -d: -f6)"
  fi
  if [ -z "$home" ] || [ ! -d "$home" ]; then
    echo "找不到用户主目录；请设置 GENOFFICE_ONEDRIVE_HOME。" >&2
    exit 1
  fi

  local data="${GENOFFICE_ONEDRIVE_DATA:-$home/.local/share/genoffice-onedrive}"
  local token="${GENOFFICE_ONEDRIVE_TOKEN:-}"
  if [ -z "$token" ] && [ -s "$data/token" ]; then
    token="$(tr -d '\r\n' <"$data/token")"
  fi
  if [ -z "$token" ]; then
    echo "找不到同步助手的 token（$data/token）。请先运行 ./install.sh。" >&2
    exit 1
  fi
  local port="${GENOFFICE_ONEDRIVE_PORT:-47823}"
  local node="${GENOFFICE_ONEDRIVE_NODE:-}"
  if [ -z "$node" ]; then
    node="$(command -v node 2>/dev/null || true)"
  fi

  say "安装自动重打脚本到 $LIB_DIR"
  install -d -m 755 "$LIB_DIR" "$LIB_DIR/inject"
  install -m 755 "$ROOT/patch-genoffice.sh" "$LIB_DIR/patch-genoffice.sh"
  install -m 644 "$ROOT/inject/inject.js" "$LIB_DIR/inject/inject.js"
  install -m 644 "$ROOT/inject/i18n.js" "$LIB_DIR/inject/i18n.js"

  # The wrapper is root-only because it embeds the helper token.
  {
    echo '#!/usr/bin/env bash'
    echo 'set -euo pipefail'
    echo 'PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'
    echo 'export PATH'
    printf 'export GENOFFICE_ROOT=%q\n' "$GENOFFICE_ROOT"
    printf 'export GENOFFICE_ONEDRIVE_HOME=%q\n' "$home"
    printf 'export GENOFFICE_ONEDRIVE_PORT=%q\n' "$port"
    printf 'export GENOFFICE_ONEDRIVE_TOKEN=%q\n' "$token"
    if [ -n "$node" ]; then
      printf 'export GENOFFICE_ONEDRIVE_NODE=%q\n' "$node"
    fi
    echo 'export GENOFFICE_ONEDRIVE_QUIET=1'
    printf 'exec bash %q\n' "$LIB_DIR/patch-genoffice.sh"
  } >"$LIB_DIR/repatch"
  chmod 700 "$LIB_DIR/repatch"

  local path_lines=""
  local watched=0
  local module dir
  for module in "${MODULES[@]}"; do
    dir="$GENOFFICE_ROOT/resources/modules/$module/preload"
    if [ -d "$dir" ]; then
      path_lines+="PathModified=$dir"$'\n'
      watched=$((watched + 1))
    fi
  done
  if [ "$watched" -eq 0 ]; then
    echo "没有找到任何 preload 目录：$GENOFFICE_ROOT/resources/modules" >&2
    exit 1
  fi

  say "写入系统级单元 $PATH_UNIT / $SERVICE_UNIT / $TIMER_UNIT"
  install -d -m 755 "$UNIT_DIR"
  cat >"$UNIT_DIR/$PATH_UNIT" <<EOF
[Unit]
Description=Re-apply the Gonux OneDrive sync button after GenOffice updates

[Path]
${path_lines}Unit=$SERVICE_UNIT

[Install]
WantedBy=multi-user.target
EOF

  cat >"$UNIT_DIR/$SERVICE_UNIT" <<EOF
[Unit]
Description=Re-apply the Gonux OneDrive sync button

[Service]
Type=oneshot
ExecStart=$LIB_DIR/repatch
Nice=10
EOF

  cat >"$UNIT_DIR/$TIMER_UNIT" <<EOF
[Unit]
Description=Periodically re-apply the Gonux OneDrive sync button

[Timer]
OnBootSec=2min
OnUnitActiveSec=5min
Unit=$SERVICE_UNIT

[Install]
WantedBy=timers.target
EOF

  systemctl daemon-reload
  # Bring the current files up to date before the watcher starts, so its first
  # run does not have to react to our own write.
  systemctl start "$SERVICE_UNIT"
  systemctl enable --now "$PATH_UNIT" "$TIMER_UNIT"
  say "完成：GenOffice 升级覆盖 preload 后会自动重打补丁。"
}

case "$ACTION" in
  install) need_root; install_units ;;
  remove) need_root; remove_units ;;
  *)
    echo "用法：sudo bash $0 install|remove" >&2
    exit 1
    ;;
esac

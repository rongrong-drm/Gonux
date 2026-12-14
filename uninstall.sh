#!/usr/bin/env bash
# Remove the GenOffice OneDrive sync button and its helper service.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DATA_DIR="${GENOFFICE_ONEDRIVE_DATA:-$HOME/.local/share/genoffice-onedrive}"
UNIT_DIR="$HOME/.config/systemd/user"
UNIT_NAME="genoffice-onedrive-sync.service"

GENOFFICE_ROOT="${GENOFFICE_ROOT:-/opt/GenOffice}"
say() { printf '\033[1;36m==>\033[0m %s\n' "$*"; }

if systemctl --user list-unit-files "$UNIT_NAME" >/dev/null 2>&1; then
  say "停止并禁用助手服务"
  systemctl --user disable --now "$UNIT_NAME" 2>/dev/null || true
fi
rm -f "$UNIT_DIR/$UNIT_NAME"
systemctl --user daemon-reload 2>/dev/null || true

say "移除升级自动重打服务（需要 sudo）"
sudo env GENOFFICE_ROOT="$GENOFFICE_ROOT" bash "$ROOT/scripts/autopatch.sh" remove

say "还原 GenOffice preload（需要 sudo）"
sudo env GENOFFICE_ROOT="$GENOFFICE_ROOT" GENOFFICE_ONEDRIVE_HOME="$HOME" \
  bash "$ROOT/patch-genoffice.sh" --remove

say "删除助手数据目录 $DATA_DIR"
rm -rf "$DATA_DIR"

cat <<EOF

已卸载。请完全退出并重新打开 GenOffice。
EOF

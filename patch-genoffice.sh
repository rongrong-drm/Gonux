#!/usr/bin/env bash
# Patch (or --remove) the GenOffice module preloads so every editor window gets
# a OneDrive sync pill. Must run as root (install.sh calls it through sudo).
#
#   sudo ./patch-genoffice.sh
#   sudo ./patch-genoffice.sh --remove
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
GENOFFICE_ROOT="${GENOFFICE_ROOT:-/opt/GenOffice}"
MODULES=(docs sheets slides pdf markdown html)
MODE="add"
if [ "${1:-}" = "--remove" ]; then MODE="remove"; fi

if [ "$(id -u)" -ne 0 ]; then
  echo "请用 sudo 运行：sudo $0 ${1:-}" >&2
  exit 1
fi

if ! command -v python3 >/dev/null 2>&1; then
  echo "需要 python3。" >&2
  exit 1
fi
if ! command -v node >/dev/null 2>&1; then
  echo "需要 node（用于语法检查）。" >&2
  exit 1
fi
if [ ! -d "$GENOFFICE_ROOT" ]; then
  echo "找不到 GenOffice 目录：$GENOFFICE_ROOT" >&2
  exit 1
fi

TARGET_HOME="${GENOFFICE_ONEDRIVE_HOME:-}"
if [ -z "$TARGET_HOME" ]; then
  TARGET_USER="${SUDO_USER:-$(id -un)}"
  TARGET_HOME="$(getent passwd "$TARGET_USER" | cut -d: -f6)"
fi
TOKEN="${GENOFFICE_ONEDRIVE_TOKEN:-}"
if [ -z "$TOKEN" ] && [ -s "$TARGET_HOME/.local/share/genoffice-onedrive/token" ]; then
  TOKEN="$(tr -d '\r\n' <"$TARGET_HOME/.local/share/genoffice-onedrive/token")"
fi
PORT="${GENOFFICE_ONEDRIVE_PORT:-47823}"

if [ "$MODE" = "add" ] && [ -z "$TOKEN" ]; then
  echo "找不到同步助手的 token。请先运行 ./install.sh（或提供 GENOFFICE_ONEDRIVE_TOKEN）。" >&2
  exit 1
fi

BLOCK_FILE="$(mktemp /tmp/genoffice-onedrive-block.XXXXXX)"
trap 'rm -f "$BLOCK_FILE"' EXIT
if [ "$MODE" = "add" ]; then
  python3 - "$ROOT/inject/inject.js" "$BLOCK_FILE" "$PORT" "$TOKEN" <<'PY'
import os
import sys
src, dst, port, token = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
text = open(src, encoding='utf-8').read()
i18n_path = os.path.join(os.path.dirname(src), 'i18n.js')
i18n = open(i18n_path, encoding='utf-8').read().strip()
text = text.replace('__I18N_OBJECT__', i18n)
text = text.replace('__PORT__', str(int(port))).replace('__TOKEN__', token)
open(dst, 'w', encoding='utf-8').write(text)
PY
fi

patched=0
missing=0
for module in "${MODULES[@]}"; do
  file="$GENOFFICE_ROOT/resources/modules/$module/preload/index.js"
  if [ ! -f "$file" ]; then
    echo "跳过不存在的模块：$module"
    missing=$((missing + 1))
    continue
  fi

  if [ ! -f "$file.genoffice-onedrive-sync.orig" ]; then
    cp -a "$file" "$file.genoffice-onedrive-sync.orig"
  fi

  tmp="$(mktemp --suffix=.cjs "${file}.tmp.XXXXXX")"
  python3 - "$file" "$tmp" "$BLOCK_FILE" "$MODE" <<'PY'
import re
import sys
path, out_path, block_path, mode = sys.argv[1:5]
with open(path, encoding='utf-8') as fh:
    text = fh.read()
pattern = re.compile(
    r'\n?/\* ==== genoffice-onedrive-sync BEGIN[\s\S]*?/\* ==== genoffice-onedrive-sync END ==== \*/\n?'
)
text = pattern.sub('\n', text)
if mode == 'add':
    block = open(block_path, encoding='utf-8').read().rstrip('\n')
    text = text.rstrip('\n') + '\n\n' + block + '\n'
else:
    text = text.rstrip('\n') + '\n'
with open(out_path, 'w', encoding='utf-8') as fh:
    fh.write(text)
PY

  if ! node --check "$tmp" >/dev/null 2>&1; then
    echo "语法检查失败，跳过：$file" >&2
    node --check "$tmp" >&2 || true
    rm -f "$tmp"
    continue
  fi

  chmod --reference="$file" "$tmp" 2>/dev/null || chmod 644 "$tmp"
  chown --reference="$file" "$tmp" 2>/dev/null || true
  mv -f "$tmp" "$file"
  patched=$((patched + 1))
  if [ "$MODE" = "add" ]; then
    echo "已注入：$module"
  else
    echo "已移除：$module"
  fi
done

if [ "$MODE" = "add" ]; then
  echo
  echo "完成：$patched 个模块已注入，$missing 个模块跳过。"
  echo "请完全退出并重新打开 GenOffice，使新的 preload 生效。"
else
  echo
  echo "完成：$patched 个模块已还原。"
fi

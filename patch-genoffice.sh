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

if [ ! -d "$GENOFFICE_ROOT" ]; then
  echo "找不到 GenOffice 目录：$GENOFFICE_ROOT" >&2
  exit 1
fi

NODE_BIN="${GENOFFICE_ONEDRIVE_NODE:-}"
if [ -z "$NODE_BIN" ] || [ ! -x "$NODE_BIN" ]; then
  NODE_BIN="$(command -v node 2>/dev/null || true)"
fi
if [ -z "$NODE_BIN" ] && [ -x "$GENOFFICE_ROOT/genoffice" ] && \
  ELECTRON_RUN_AS_NODE=1 "$GENOFFICE_ROOT/genoffice" -e '0' >/dev/null 2>&1; then
  NODE_BIN="$GENOFFICE_ROOT/genoffice"
  export ELECTRON_RUN_AS_NODE=1
fi
if [ -z "$NODE_BIN" ]; then
  echo "需要 node（用于生成和语法检查补丁），或可用的 GenOffice 自带运行时。" >&2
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
  "$NODE_BIN" - "$ROOT/inject/inject.js" "$ROOT/inject/i18n.js" "$BLOCK_FILE" "$PORT" "$TOKEN" <<'NODE'
const fs = require('fs');
const [src, i18nPath, out, port, token] = process.argv.slice(2);
let text = fs.readFileSync(src, 'utf8');
const i18n = fs.readFileSync(i18nPath, 'utf8').trim();
text = text
  .replace('__I18N_OBJECT__', i18n)
  .replace('__PORT__', String(Number(port)))
  .replace('__TOKEN__', token);
fs.writeFileSync(out, text);
NODE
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
  "$NODE_BIN" - "$file" "$tmp" "$BLOCK_FILE" "$MODE" <<'NODE'
const fs = require('fs');
const [file, out, blockPath, mode] = process.argv.slice(2);
let text = fs.readFileSync(file, 'utf8');
text = text.replace(
  /\n?\/\* ==== genoffice-onedrive-sync BEGIN[\s\S]*?\/\* ==== genoffice-onedrive-sync END ==== \*\/\n?/,
  '\n'
);
text = text.replace(/\s+$/, '') + '\n';
if (mode === 'add') {
  const block = fs.readFileSync(blockPath, 'utf8').replace(/\s+$/, '');
  text = text.replace(/\s+$/, '') + '\n\n' + block + '\n';
}
fs.writeFileSync(out, text);
NODE

  if ! "$NODE_BIN" --check "$tmp" >/dev/null 2>&1; then
    echo "语法检查失败，跳过：$file" >&2
    "$NODE_BIN" --check "$tmp" >&2 || true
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

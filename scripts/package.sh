#!/usr/bin/env bash
# Build a self-contained release archive: dist/gonux-<version>.tar.gz
# The archive bundles server/node_modules/ws so install.sh never needs npm.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

VERSION="${VERSION:-$(git describe --tags --always --dirty 2>/dev/null || date +%Y%m%d)}"
VERSION="${VERSION//\//-}"
NAME="gonux-${VERSION}"
DIST="$ROOT/dist"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

say() { printf '\033[1;36m==>\033[0m %s\n' "$*"; }

for file in install.sh uninstall.sh patch-genoffice.sh README.md README.en.md LICENSE \
  scripts/autopatch.sh scripts/ensure-onedrive.sh scripts/ensure-genoffice.sh \
  inject/inject.js inject/i18n.js server/server.js server/package.json server/package-lock.json; do
  if [ ! -f "$file" ]; then
    echo "缺少文件：$file" >&2
    exit 1
  fi
done

if [ ! -d "$ROOT/server/node_modules/ws" ]; then
  if ! command -v npm >/dev/null 2>&1; then
    echo "需要 npm 来生成内置依赖；请先安装 npm，或手动放入 server/node_modules/ws。" >&2
    exit 1
  fi
  say "准备内置依赖 ws"
  (cd "$ROOT/server" && npm ci --omit=dev --no-audit --no-fund)
fi

say "校验生成后的注入代码"
node - "$ROOT/inject/inject.js" "$ROOT/inject/i18n.js" "$STAGE/inject-check.cjs" <<'NODE'
const fs = require('fs');
const [src, i18nPath, out] = process.argv.slice(2);
let text = fs.readFileSync(src, 'utf8');
const i18n = fs.readFileSync(i18nPath, 'utf8').trim();
text = text
  .replace('__I18N_OBJECT__', i18n)
  .replace('__PORT__', '47823')
  .replace('__TOKEN__', 'packaging-check');
fs.writeFileSync(out, text);
NODE
node --check "$STAGE/inject-check.cjs"
node --check "$ROOT/server/server.js"

PKG="$STAGE/$NAME"
mkdir -p "$PKG/inject" "$PKG/scripts" "$PKG/server/node_modules"
cp -p install.sh uninstall.sh patch-genoffice.sh README.md README.en.md LICENSE "$PKG/"
cp -p scripts/autopatch.sh scripts/ensure-onedrive.sh scripts/ensure-genoffice.sh "$PKG/scripts/"
cp -p inject/inject.js inject/i18n.js "$PKG/inject/"
cp -p server/server.js server/package.json server/package-lock.json "$PKG/server/"
cp -a server/node_modules/ws "$PKG/server/node_modules/ws"
chmod 755 "$PKG/install.sh" "$PKG/uninstall.sh" "$PKG/patch-genoffice.sh" \
  "$PKG/scripts/autopatch.sh" "$PKG/scripts/ensure-onedrive.sh" \
  "$PKG/scripts/ensure-genoffice.sh"

say "生成 $DIST/$NAME.tar.gz"
mkdir -p "$DIST"
rm -f "$DIST/$NAME.tar.gz" "$DIST/$NAME.tar.gz.sha256"
tar -C "$STAGE" --owner=0 --group=0 --numeric-owner -czf "$DIST/$NAME.tar.gz" "$NAME"
(cd "$DIST" && sha256sum "$NAME.tar.gz" > "$NAME.tar.gz.sha256")

say "完成"
ls -lh "$DIST/$NAME.tar.gz" "$DIST/$NAME.tar.gz.sha256"
echo
echo "安装方式："
echo "  tar -xzf $NAME.tar.gz"
echo "  cd $NAME"
echo "  bash ./install.sh"

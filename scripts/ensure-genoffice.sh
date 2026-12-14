#!/usr/bin/env bash
# Make sure GenOffice is installed before Gonux is installed.
#
#   bash scripts/ensure-genoffice.sh
#
# Prints the resolved GenOffice directory on stdout and all progress messages
# on stderr, so callers can do:
#
#   GENOFFICE_ROOT="$(bash scripts/ensure-genoffice.sh)"
#
# When GenOffice is missing, the distribution is detected from /etc/os-release:
#   - Debian/Ubuntu: install the official .deb with apt
#   - Fedora/RHEL/openSUSE: install the official .rpm with dnf/zypper
#   - Arch: install genoffice-bin from the AUR with paru/yay
#   - other distributions: extract the official AppImage into /opt/GenOffice
# If GenOffice is missing and there is no network, the script exits non-zero so
# the installer stops before changing anything.
#
# Environment:
#   GENOFFICE_ROOT          Expected/desired install directory
#                           (default /opt/GenOffice; a custom path forces the
#                           AppImage method)
#   GENOFFICE_VERSION       Pin a release version (default: latest)
#   GENOFFICE_DOWNLOAD_BASE Override the release download base URL
set -euo pipefail

DEFAULT_ROOT="/opt/GenOffice"
ROOT_WAS_SET=0
if [ -n "${GENOFFICE_ROOT:-}" ]; then
  ROOT_WAS_SET=1
fi
GENOFFICE_ROOT="${GENOFFICE_ROOT:-$DEFAULT_ROOT}"
DOWNLOAD_BASE="${GENOFFICE_DOWNLOAD_BASE:-https://github.com/genspark-ai/genoffice/releases/download}"
PREFIX="${GONUX_PREFIX:-/usr/local}"
API_URL="https://api.github.com/repos/genspark-ai/genoffice/releases/latest"
LATEST_URL="https://github.com/genspark-ai/genoffice/releases/latest"
WORKDIR="$(mktemp -d "${TMPDIR:-/tmp}/gonux-genoffice.XXXXXX")"
trap 'rm -rf "$WORKDIR"' EXIT

say() { printf '\033[1;36m==>\033[0m %s\n' "$*" >&2; }
warn() { printf '\033[1;33m!!\033[0m %s\n' "$*" >&2; }
die() {
  warn "$*"
  exit 1
}

find_genoffice() {
  if [ -x "$GENOFFICE_ROOT/genoffice" ]; then
    printf '%s\n' "$GENOFFICE_ROOT"
    return 0
  fi
  return 1
}

run_root() {
  if [ "$(id -u)" -eq 0 ]; then
    "$@"
  else
    sudo "$@"
  fi
}

prepare_root() {
  if [ "$(id -u)" -eq 0 ]; then
    return 0
  fi
  command -v sudo >/dev/null 2>&1 ||
    die "自动安装 GenOffice 需要管理员权限，但找不到 sudo。请安装 sudo，或用 root 运行安装程序。"
  say "自动安装 GenOffice 需要管理员权限，可能会要求输入 sudo 密码"
  sudo -v || die "sudo 授权失败，无法自动安装 GenOffice。"
}

has_network() {
  local target host port url

  for target in 1.1.1.1:443 8.8.8.8:53 9.9.9.9:53; do
    host="${target%:*}"
    port="${target#*:}"
    if (exec 3<>"/dev/tcp/$host/$port") 2>/dev/null; then
      exec 3<&- 3>&-
      return 0
    fi
  done

  for url in https://download.opensuse.org/ https://github.com/; do
    if command -v curl >/dev/null 2>&1 &&
      curl -fsS --max-time 8 -o /dev/null "$url" >/dev/null 2>&1; then
      return 0
    fi
    if command -v wget >/dev/null 2>&1 &&
      wget -q --spider --timeout=8 "$url" >/dev/null 2>&1; then
      return 0
    fi
  done

  return 1
}

fetch_url() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --max-time 20 "$1"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO- --timeout=20 "$1"
  else
    return 1
  fi
}

download() {
  local url="$1" dest="$2"
  say "下载 $(basename "$dest")"
  if command -v curl >/dev/null 2>&1; then
    curl -fL --retry 3 --connect-timeout 15 --progress-bar -o "$dest" "$url"
  elif command -v wget >/dev/null 2>&1; then
    wget -O "$dest" --tries=3 --timeout=15 "$url"
  else
    return 1
  fi
  [ -s "$dest" ]
}

OS_ID=""
OS_LIKE=""
OS_NAME=""
VERSION_ID=""
VERSION_CODENAME=""
if [ -r /etc/os-release ]; then
  # shellcheck disable=SC1091
  . /etc/os-release
  OS_ID="${ID:-}"
  OS_LIKE="${ID_LIKE:-}"
  OS_NAME="${PRETTY_NAME:-${NAME:-$OS_ID}}"
  VERSION_ID="${VERSION_ID:-}"
  VERSION_CODENAME="${VERSION_CODENAME:-}"
fi

detect_family() {
  case " ${OS_ID} ${OS_LIKE} " in
  *" arch "* | *" archlinux "* | *" manjaro "* | *" endeavouros "* | *" cachyos "*)
    echo arch
    return 0
    ;;
  *" debian "* | *" ubuntu "* | *" linuxmint "* | *" pop "* | *" raspbian "* | *" kali "*)
    echo debian
    return 0
    ;;
  *" fedora "* | *" rhel "* | *" centos "* | *" rocky "* | *" almalinux "* | *" nobara "*)
    echo fedora
    return 0
    ;;
  *" opensuse "* | *" suse "* | *" sles "* | *" tumbleweed "* | *" leap "*)
    echo suse
    return 0
    ;;
  *" alpine "*)
    echo alpine
    return 0
    ;;
  *" gentoo "* | *" funtoo "*)
    echo gentoo
    return 0
    ;;
  *" void "*)
    echo void
    return 0
    ;;
  *" solus "*)
    echo solus
    return 0
    ;;
  *" nixos "*)
    echo nixos
    return 0
    ;;
  esac

  if command -v pacman >/dev/null 2>&1; then
    echo arch
  elif command -v apt-get >/dev/null 2>&1; then
    echo debian
  elif command -v dnf >/dev/null 2>&1; then
    echo fedora
  elif command -v zypper >/dev/null 2>&1; then
    echo suse
  elif command -v apk >/dev/null 2>&1; then
    echo alpine
  elif command -v emerge >/dev/null 2>&1; then
    echo gentoo
  elif command -v xbps-install >/dev/null 2>&1; then
    echo void
  elif command -v eopkg >/dev/null 2>&1; then
    echo solus
  else
    return 1
  fi
}

ensure_downloader() {
  command -v curl >/dev/null 2>&1 && return 0
  command -v wget >/dev/null 2>&1 && return 0

  local family
  family="$(detect_family || true)"
  say "未找到 curl/wget，尝试用包管理器安装 curl"
  prepare_root
  case "$family" in
  debian)
    run_root apt-get update || warn "apt-get update 未完全成功"
    run_root env DEBIAN_FRONTEND=noninteractive apt-get install -y curl
    ;;
  fedora) run_root dnf install -y curl ;;
  suse) run_root zypper --non-interactive install curl ;;
  arch) run_root pacman -S --needed --noconfirm curl ;;
  alpine) run_root apk add --no-cache curl ;;
  gentoo) run_root emerge --ask=n --quiet net-misc/curl ;;
  void) run_root xbps-install -Sy curl ;;
  solus) run_root eopkg install -y curl ;;
  *) return 1 ;;
  esac
}

release_version() {
  if [ -n "${GENOFFICE_VERSION:-}" ]; then
    printf '%s\n' "${GENOFFICE_VERSION#v}"
    return 0
  fi

  local json="" tag="" final=""
  if json="$(fetch_url "$API_URL" 2>/dev/null)" && [ -n "$json" ]; then
    tag="$(printf '%s\n' "$json" |
      sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' |
      head -n1)"
  fi
  if [ -z "$tag" ] && command -v curl >/dev/null 2>&1; then
    final="$(curl -fsSIL --max-time 20 -o /dev/null -w '%{url_effective}' \
      "$LATEST_URL" 2>/dev/null || true)"
    tag="${final##*/}"
  fi
  [ -n "$tag" ] || return 1
  printf '%s\n' "${tag#v}"
}

resolve_version() {
  local version
  version="$(release_version)" ||
    die "无法确定 GenOffice 最新版本。请检查网络，或设置 GENOFFICE_VERSION 后重试。"
  case "$version" in
  "" | *[!0-9.]*)
    die "无法解析 GenOffice 版本：$version"
    ;;
  esac
  printf '%s\n' "$version"
}

release_url() {
  local version="$1" kind="$2"
  case "$kind" in
  deb) printf '%s/v%s/genoffice_%s_amd64.deb\n' "$DOWNLOAD_BASE" "$version" "$version" ;;
  rpm) printf '%s/v%s/genoffice-%s.x86_64.rpm\n' "$DOWNLOAD_BASE" "$version" "$version" ;;
  appimage) printf '%s/v%s/GenOffice-%s.AppImage\n' "$DOWNLOAD_BASE" "$version" "$version" ;;
  *) return 1 ;;
  esac
}

install_deb() {
  local version url deb="$WORKDIR/genoffice.deb"
  version="$(resolve_version)"
  url="$(release_url "$version" deb)"
  ensure_downloader || die "找不到 curl/wget，无法下载 GenOffice。"
  prepare_root
  download "$url" "$deb" || return 1
  say "使用 apt 安装 GenOffice"
  run_root apt-get update || warn "apt-get update 未完全成功，继续安装"
  run_root env DEBIAN_FRONTEND=noninteractive apt-get install -y "$deb"
}

install_rpm() {
  local version url rpm="$WORKDIR/genoffice.rpm"
  version="$(resolve_version)"
  url="$(release_url "$version" rpm)"
  ensure_downloader || die "找不到 curl/wget，无法下载 GenOffice。"
  prepare_root
  download "$url" "$rpm" || return 1

  if command -v dnf >/dev/null 2>&1; then
    say "使用 dnf 安装 GenOffice"
    run_root dnf install -y "$rpm"
  elif command -v zypper >/dev/null 2>&1; then
    say "使用 zypper 安装 GenOffice"
    run_root zypper --non-interactive install "$rpm"
  else
    die "找不到 dnf 或 zypper，无法安装 rpm。"
  fi
}

install_arch() {
  local helper
  if [ "$(id -u)" -eq 0 ]; then
    warn "AUR 助手不能以 root 运行，改用 AppImage 安装"
    install_appimage
    return
  fi

  for helper in paru yay; do
    if command -v "$helper" >/dev/null 2>&1; then
      say "使用 $helper 从 AUR 安装 genoffice-bin"
      if "$helper" -S --needed --noconfirm genoffice-bin; then
        return 0
      fi
      warn "$helper 安装 genoffice-bin 失败"
    fi
  done

  warn "没有可用的 AUR 助手，改用 AppImage 安装"
  install_appimage
}

install_appimage() {
  local version url appimage="$WORKDIR/GenOffice.AppImage"
  local unpack="$WORKDIR/appimage"
  version="$(resolve_version)"
  url="$(release_url "$version" appimage)"

  case "$GENOFFICE_ROOT" in
  /*) ;;
  *) die "GENOFFICE_ROOT 必须是绝对路径：$GENOFFICE_ROOT" ;;
  esac
  case "$GENOFFICE_ROOT" in
  "" | "/" | "/usr" | "/usr/local" | "/opt" | "/home" | "$HOME")
    die "GENOFFICE_ROOT 不安全：$GENOFFICE_ROOT"
    ;;
  esac
  if [ -d "$GENOFFICE_ROOT" ] && [ -n "$(ls -A "$GENOFFICE_ROOT" 2>/dev/null)" ] &&
    [ ! -f "$GENOFFICE_ROOT/genoffice.desktop" ] &&
    [ ! -d "$GENOFFICE_ROOT/resources/modules" ]; then
    die "目标目录非空且不像 GenOffice，拒绝覆盖：$GENOFFICE_ROOT"
  fi

  ensure_downloader || die "找不到 curl/wget，无法下载 GenOffice。"
  prepare_root
  download "$url" "$appimage" || return 1
  chmod 755 "$appimage"
  mkdir -p "$unpack"
  say "解开 AppImage"
  if ! (cd "$unpack" && "$appimage" --appimage-extract >/dev/null); then
    die "AppImage 解包失败。"
  fi
  [ -x "$unpack/squashfs-root/genoffice" ] ||
    die "AppImage 中没有找到 genoffice 可执行文件。"

  say "安装 GenOffice 到 $GENOFFICE_ROOT"
  run_root rm -rf "$GENOFFICE_ROOT"
  run_root mkdir -p "$GENOFFICE_ROOT"
  run_root cp -a "$unpack/squashfs-root/." "$GENOFFICE_ROOT/"
  run_root chown -R root:root "$GENOFFICE_ROOT"
  if [ -f "$GENOFFICE_ROOT/chrome-sandbox" ]; then
    run_root chmod 4755 "$GENOFFICE_ROOT/chrome-sandbox"
  fi

  say "创建 genoffice 命令和桌面入口"
  run_root mkdir -p "$PREFIX/bin" "$PREFIX/share/applications"
  run_root ln -sfn "$GENOFFICE_ROOT/AppRun" "$PREFIX/bin/genoffice"
  if [ -f "$GENOFFICE_ROOT/genoffice.desktop" ]; then
    sed -e "s|^Exec=.*|Exec=$PREFIX/bin/genoffice %U|" \
      -e "s|^Icon=.*|Icon=$GENOFFICE_ROOT/genoffice.png|" \
      "$GENOFFICE_ROOT/genoffice.desktop" |
      run_root tee "$PREFIX/share/applications/genoffice.desktop" >/dev/null
  else
    cat <<EOF | run_root tee "$PREFIX/share/applications/genoffice.desktop" >/dev/null
[Desktop Entry]
Name=GenOffice
Comment=GenOffice office suite
Exec=$PREFIX/bin/genoffice %U
Terminal=false
Type=Application
Icon=$GENOFFICE_ROOT/genoffice.png
Categories=Office;
StartupWMClass=genoffice
EOF
  fi
  if command -v update-desktop-database >/dev/null 2>&1; then
    run_root update-desktop-database "$PREFIX/share/applications" >/dev/null 2>&1 || true
  fi
}

install_genoffice() {
  local family
  if ! family="$(detect_family)"; then
    die "无法识别发行版或主包管理器。请手动安装 GenOffice 后重新运行安装程序。"
  fi

  say "检测到发行版：${OS_NAME:-未知}（包管理器族：$family）"

  case "$(uname -m)" in
  x86_64 | amd64) ;;
  *)
    die "GenOffice 目前只提供 Linux x86_64 安装包（当前架构：$(uname -m)）。"
    ;;
  esac

  # A custom GENOFFICE_ROOT cannot be honoured by the distro packages, which
  # always install to /opt/GenOffice. Use the portable AppImage there instead.
  if [ "$ROOT_WAS_SET" = 1 ] && [ "$GENOFFICE_ROOT" != "$DEFAULT_ROOT" ]; then
    say "GENOFFICE_ROOT 指向自定义目录，使用 AppImage 安装"
    install_appimage
    return
  fi

  prepare_root
  case "$family" in
  debian) install_deb || die "apt 安装 GenOffice 失败。请检查上面的错误信息后重试。" ;;
  fedora | suse) install_rpm || die "rpm 安装 GenOffice 失败。请检查上面的错误信息后重试。" ;;
  arch) install_arch ;;
  *)
    say "当前发行版没有官方安装包，使用 AppImage 安装"
    install_appimage
    ;;
  esac
}

if resolved="$(find_genoffice)"; then
  say "已安装 GenOffice：$resolved"
  printf '%s\n' "$resolved"
  exit 0
fi

warn "未检测到 GenOffice：$GENOFFICE_ROOT"

if ! has_network; then
  warn "当前没有可用网络，无法自动安装 GenOffice。"
  die "安装程序已中止。请连接网络后重新运行，或先手动安装 GenOffice。"
fi

install_genoffice

hash -r 2>/dev/null || true
if resolved="$(find_genoffice)"; then
  say "GenOffice 安装完成：$resolved"
  printf '%s\n' "$resolved"
  exit 0
fi

die "自动安装结束，但仍找不到 GenOffice（$GENOFFICE_ROOT/genoffice）。请手动确认安装后重新运行安装程序。"

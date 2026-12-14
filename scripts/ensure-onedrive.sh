#!/usr/bin/env bash
# Make sure abraunegg/onedrive is installed before Gonux is installed.
#
#   bash scripts/ensure-onedrive.sh
#
# Prints the resolved onedrive executable path on stdout and all progress
# messages on stderr, so callers can do:
#
#   ONEDRIVE_BIN="$(bash scripts/ensure-onedrive.sh)"
#
# When the client is missing, the distribution is detected from
# /etc/os-release and the primary package manager installs `onedrive`
# automatically (pacman/AUR, apt, dnf, zypper, apk, ...). If the client is
# missing and there is no network, the script exits non-zero so the installer
# can stop before changing anything.
#
# Environment:
#   ONEDRIVE_BIN   Preferred executable path; otherwise discovered in PATH,
#                  /usr/bin, /usr/local/bin and ~/.local/bin.
set -euo pipefail

say() { printf '\033[1;36m==>\033[0m %s\n' "$*" >&2; }
warn() { printf '\033[1;33m!!\033[0m %s\n' "$*" >&2; }
die() {
  warn "$*"
  exit 1
}

find_onedrive() {
  local candidate=""

  if [ -n "${ONEDRIVE_BIN:-}" ] && [ -x "$ONEDRIVE_BIN" ]; then
    printf '%s\n' "$ONEDRIVE_BIN"
    return 0
  fi
  if candidate="$(command -v onedrive 2>/dev/null)" && [ -x "$candidate" ]; then
    printf '%s\n' "$candidate"
    return 0
  fi
  for candidate in /usr/bin/onedrive /usr/local/bin/onedrive \
    "$HOME/.local/bin/onedrive"; do
    if [ -x "$candidate" ]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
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
    die "自动安装 OneDrive 需要管理员权限，但找不到 sudo。请安装 sudo，或用 root 运行安装程序。"
  say "自动安装 OneDrive 需要管理员权限，可能会要求输入 sudo 密码"
  sudo -v || die "sudo 授权失败，无法自动安装 OneDrive。"
}

# TCP probes do not need curl/wget or DNS; curl/wget additionally cover
# networks where only HTTP(S) proxies are allowed.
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
    curl -fsSL "$1"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO- "$1"
  else
    return 1
  fi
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

  # os-release was missing or unrecognised: use the primary package manager.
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

install_arch() {
  say "使用 pacman 安装 onedrive"
  if run_root pacman -S --needed --noconfirm onedrive; then
    return 0
  fi

  # Arch has no onedrive package in the official repositories; the maintained
  # abraunegg client lives in the AUR.
  local helper
  for helper in paru yay; do
    if command -v "$helper" >/dev/null 2>&1; then
      [ "$(id -u)" -eq 0 ] &&
        die "AUR 助手不能以 root 运行；请用普通用户重新运行安装程序。"
      say "官方仓库没有 onedrive，改用 $helper 安装 onedrive-abraunegg"
      "$helper" -S --needed --noconfirm onedrive-abraunegg && return 0
    fi
  done

  warn "Arch 官方仓库没有 onedrive；请先安装 paru 或 yay，再重新运行安装程序。"
  return 1
}

install_debian() {
  say "使用 apt 安装 onedrive"
  if ! run_root apt-get update; then
    warn "apt-get update 未完全成功，继续尝试安装"
  fi
  if run_root env DEBIAN_FRONTEND=noninteractive \
    apt-get install -y --no-install-recommends onedrive; then
    return 0
  fi

  # Older Debian/Ubuntu releases do not ship abraunegg/onedrive in their main
  # archive; add the project's OBS repository and retry with apt.
  local obs=""
  case "$OS_ID" in
  ubuntu)
    [ -n "$VERSION_ID" ] && obs="xUbuntu_${VERSION_ID}"
    ;;
  debian)
    case "$VERSION_CODENAME" in
    bullseye) obs="Debian_11" ;;
    bookworm) obs="Debian_12" ;;
    trixie) obs="Debian_13" ;;
    forky) obs="Debian_14" ;;
    esac
    if [ -z "$obs" ] && [ -n "$VERSION_ID" ]; then
      obs="Debian_${VERSION_ID%%.*}"
    fi
    ;;
  esac
  [ -n "$obs" ] || return 1

  say "发行版仓库中没有可用的 onedrive，添加 abraunegg OBS 仓库（$obs）"
  run_root env DEBIAN_FRONTEND=noninteractive \
    apt-get install -y --no-install-recommends ca-certificates gnupg || return 1
  local keyring=/usr/share/keyrings/obs-onedrive.gpg
  local base="https://download.opensuse.org/repositories/home:/npreining:/debian-ubuntu-onedrive"
  fetch_url "$base/$obs/Release.key" |
    gpg --dearmor | run_root tee "$keyring" >/dev/null || return 1
  printf 'deb [arch=%s signed-by=%s] %s/%s/ ./\n' \
    "$(dpkg --print-architecture)" "$keyring" "$base" "$obs" |
    run_root tee /etc/apt/sources.list.d/onedrive.list >/dev/null || return 1
  run_root apt-get update || return 1
  run_root env DEBIAN_FRONTEND=noninteractive \
    apt-get install -y --no-install-recommends onedrive
}

install_fedora() {
  say "使用 dnf 安装 onedrive"
  if run_root dnf install -y onedrive; then
    return 0
  fi

  case " ${OS_ID} ${OS_LIKE} " in
  *" rhel "* | *" centos "* | *" rocky "* | *" almalinux "*)
    say "在 EPEL 中查找 onedrive"
    if run_root dnf install -y epel-release &&
      run_root dnf install -y onedrive; then
      return 0
    fi
    local rel
    rel="$(rpm -E %rhel 2>/dev/null || true)"
    if [ -n "$rel" ] && [ "$rel" != "%rhel" ] &&
      run_root dnf install -y \
        "https://dl.fedoraproject.org/pub/epel/epel-release-latest-${rel}.noarch.rpm" &&
      run_root dnf install -y onedrive; then
      return 0
    fi
    ;;
  esac
  return 1
}

install_suse() {
  say "使用 zypper 安装 onedrive"
  if run_root zypper --non-interactive install onedrive; then
    return 0
  fi
  run_root zypper --non-interactive refresh || return 1
  run_root zypper --non-interactive install onedrive
}

install_alpine() {
  say "使用 apk 安装 onedrive"
  run_root apk add --no-cache onedrive
}

install_gentoo() {
  say "使用 emerge 安装 net-misc/onedrive"
  run_root emerge --ask=n --quiet net-misc/onedrive
}

install_void() {
  say "使用 xbps-install 安装 onedrive"
  run_root xbps-install -Sy onedrive
}

install_solus() {
  say "使用 eopkg 安装 onedrive"
  run_root eopkg install -y onedrive
}

install_nixos() {
  die "NixOS 需要声明式安装：把 pkgs.onedrive 加入 configuration.nix 的 environment.systemPackages，然后 nixos-rebuild switch，再重新运行安装程序。"
}

install_onedrive() {
  local family installer
  if ! family="$(detect_family)"; then
    die "无法识别发行版或主包管理器。请手动安装 abraunegg/onedrive 后重新运行安装程序。"
  fi

  say "检测到发行版：${OS_NAME:-未知}（包管理器族：$family）"
  prepare_root

  case "$family" in
  arch) installer=install_arch ;;
  debian) installer=install_debian ;;
  fedora) installer=install_fedora ;;
  suse) installer=install_suse ;;
  alpine) installer=install_alpine ;;
  gentoo) installer=install_gentoo ;;
  void) installer=install_void ;;
  solus) installer=install_solus ;;
  nixos) installer=install_nixos ;;
  *) die "不支持的发行版：${OS_NAME:-未知}" ;;
  esac

  if ! "$installer"; then
    die "自动安装 OneDrive 失败。请检查上面的错误信息，手动安装 abraunegg/onedrive 后重新运行安装程序。"
  fi
}

if resolved="$(find_onedrive)"; then
  say "已安装 OneDrive：$resolved"
  printf '%s\n' "$resolved"
  exit 0
fi

warn "未检测到 abraunegg/onedrive（onedrive 命令）"

if ! has_network; then
  warn "当前没有可用网络，无法自动安装 OneDrive。"
  die "安装程序已中止。请连接网络后重新运行，或先手动安装 abraunegg/onedrive。"
fi

install_onedrive

# Package managers update PATH only for new shells, so refresh the lookup.
hash -r 2>/dev/null || true
if resolved="$(find_onedrive)"; then
  say "OneDrive 安装完成：$resolved"
  printf '%s\n' "$resolved"
  exit 0
fi

die "自动安装结束，但仍找不到 onedrive 可执行文件。请手动确认安装后重新运行安装程序。"

# Gonux

**English** · [简体中文](README.md)

**Gonux = GenOffice OneDrive for Linux** — adds a WPS-style manual OneDrive sync button to [GenOffice](https://github.com/genspark-ai/genoffice): it shows in real time whether the current document is in sync, and clicking it **saves first, then syncs immediately**.

<p align="center">
  <img src="docs/synced-en.png" alt="The Synced button in the top-right corner" width="900">
</p>

> Unofficial extension. It does not modify GenOffice's `app.asar`; it only appends a small block to the module preload scripts. GenOffice upgrades overwrite `resources/modules`, and the installed systemd path/timer units re-apply the patch automatically. Not affiliated with Genspark or Microsoft.

## Features

- Adds a status button to the top-right corner of Docs, Sheets, Slides, PDF, Markdown and HTML windows.
- The button switches to **Not synced** immediately when you edit a document (it reads the app's own dirty state; it does not poll document content).
- Clicking the button: saves the current document, stops `onedrive --monitor`, runs a single `onedrive --sync`, then restores the monitor service.
- Optional **`--upload-only` fast mode**: uploads local changes only and skips the remote-diff check; full sync remains the default.
- Status meanings:
  - **Synced**: the file on disk matches the OneDrive database.
  - **Not synced** (orange): the document has unsaved changes; clicking saves the document first, then syncs it to OneDrive.
  - **Pending**: saved to disk but not uploaded yet.
  - **Not synced** (gray): the file is outside `~/OneDrive` or outside `sync_list`; clicking opens an inline panel that can move it into OneDrive.
  - **Unsaved**: the window has no saved file yet.
  - **No network**: shown when the device has no network connection (gray); clicking saves unsaved changes locally first.
  - **OneDrive offline**: shown when the network is up but the OneDrive API is unreachable (orange). This covers public Wi-Fi sign-in pages, proxy interception, DNS hijacking, TLS man-in-the-middle and Microsoft service outages.
  - **Storage full** (red): the OneDrive quota is exhausted, or there is not enough space for the current file; syncing will fail until files are removed or the quota is increased.
- Below a 500 px window width it collapses to an icon-only button; hovering still shows the full status.
- UI text follows GenOffice's language setting, covering all 23 UI languages GenOffice supports and updating immediately when the language changes (every language except Chinese is translated from Chinese by AI).
- While working it shows **Saving… / Syncing…**, then a result toast and a refreshed status.

## Requirements

> **The installer first enforces [GenOffice](https://github.com/genspark-ai/genoffice).**
> It checks `/opt/GenOffice` by default: if present, installation continues; if missing, it detects the distribution and installs the official package (apt with the `.deb` on Debian/Ubuntu, dnf/zypper with the `.rpm` on Fedora/RHEL/openSUSE, `genoffice-bin` from the AUR on Arch, and the official AppImage extracted into `/opt/GenOffice` on other distributions).
> **If GenOffice is missing and there is no network, the installer stops before changing anything.**

> **It then enforces [abraunegg/onedrive](https://github.com/abraunegg/onedrive) (the OneDrive command-line client for Linux).**
> It first looks for the `onedrive` command: if present, installation continues; if missing, it detects the distribution and installs the client through the primary package manager (pacman/AUR helper on Arch, apt on Debian/Ubuntu, dnf on Fedora/RHEL, zypper on openSUSE, and so on).
> **If OneDrive is missing and there is no network, the installer stops before changing anything.**
> Gonux does not talk to Microsoft servers directly and does not implement its own upload/download. Status checks and syncing are delegated to this client.

- Linux with systemd (the helper is a user service; automatic re-patching uses system-level path/timer units).
- **GenOffice**: installed automatically at `/opt/GenOffice`; for an AppImage or non-standard layout, point `GENOFFICE_ROOT` at the existing directory.
- **abraunegg/onedrive**: provides `/usr/bin/onedrive`, `~/.config/onedrive/` and `onedrive.service` (installed automatically; the package name differs by distribution: `onedrive-abraunegg` from the AUR on Arch, `onedrive` almost everywhere else).
- OneDrive login completed, with `~/.config/onedrive/config` and `sync_list` configured.
- `onedrive.service` user unit enabled (`systemctl --user enable --now onedrive.service`).
- Node.js **22.5+** (uses the built-in `node:sqlite`); if absent, the installer falls back to GenOffice's bundled Electron/Node runtime, so no separate Node install is required.
- `bash`.

### Installing GenOffice

You normally do not need to run anything in this section: `install.sh` / `gonux install` checks `/opt/GenOffice/genoffice` and, when it is missing, installs the official package automatically; without a network connection it stops before modifying anything. The commands below are for manual recovery if automatic installation fails, or if you prefer to install the app yourself first.

```bash
# Debian / Ubuntu
sudo apt install ./genoffice_<version>_amd64.deb

# Fedora / RHEL / openSUSE
sudo dnf install ./genoffice-<version>.x86_64.rpm
sudo zypper install ./genoffice-<version>.x86_64.rpm

# Arch family
paru -S genoffice-bin   # or yay -S genoffice-bin
```

On other distributions, download the AppImage from [GenOffice Releases](https://github.com/genspark-ai/genoffice/releases/latest). The installer extracts it into `/opt/GenOffice`; if you extract it yourself, point `GENOFFICE_ROOT` at the extracted application directory.

### Installing abraunegg/onedrive

You normally do not need to run anything in this section: `install.sh` / `gonux install` looks for `onedrive` and, when it is missing, calls the distribution's primary package manager automatically; without a network connection it stops before modifying anything. The commands below are for manual recovery if automatic installation fails, or if you prefer to install the client yourself first.

#### Arch family (Arch / Manjaro / EndeavourOS, etc.)

```bash
paru -S onedrive-abraunegg
# or
yay -S onedrive-abraunegg
```

#### Debian family (Debian / Ubuntu, using the official abraunegg OBS repository)

> Debian 11/12/13: change `Debian_12` to `Debian_11` / `Debian_12` / `Debian_13`.
> Ubuntu 22.04 / 24.04 / 25.10 / 26.04: use `xUbuntu_22.04` / `xUbuntu_24.04` / `xUbuntu_25.10` / `xUbuntu_26.04`.
> The example below uses Debian 12.

```bash
OBS_DISTRO="Debian_12"

sudo apt update
sudo apt install -y wget gpg
wget -qO - "https://download.opensuse.org/repositories/home:/npreining:/debian-ubuntu-onedrive/${OBS_DISTRO}/Release.key" \
  | gpg --dearmor | sudo tee /usr/share/keyrings/obs-onedrive.gpg >/dev/null
echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/obs-onedrive.gpg] https://download.opensuse.org/repositories/home:/npreining:/debian-ubuntu-onedrive/${OBS_DISTRO}/ ./" \
  | sudo tee /etc/apt/sources.list.d/onedrive.list
sudo apt update
sudo apt install --no-install-recommends --no-install-suggests onedrive
```

#### Red Hat family (Fedora / RHEL / CentOS Stream / Rocky / AlmaLinux)

Fedora:

```bash
sudo dnf install onedrive
```

RHEL / CentOS Stream / Rocky / AlmaLinux:

```bash
# Enable EPEL first (RHEL 8 / 9 / 10)
sudo dnf install "https://dl.fedoraproject.org/pub/epel/epel-release-latest-$(rpm -E %rhel).noarch.rpm"
sudo dnf install onedrive
```

#### First login and background monitoring

```bash
onedrive --version          # should report v2.5.x or newer from abraunegg
onedrive                    # first run, follow the prompt to authorize your Microsoft account
systemctl --user enable --now onedrive.service
```

Verify the installation:

```bash
command -v onedrive
systemctl --user status onedrive.service
```

Tested with GenOffice 0.14.625 and abraunegg/onedrive 2.5.12.

## Install

### Download the archive (recommended)

1. Open [Releases](https://github.com/rongrong-drm/Gonux/releases) and download the latest `gonux-*.tar.gz`.
2. Extract it and run the installer:

```bash
tar -xzf gonux-*.tar.gz
cd gonux-*
bash ./install.sh
```

The archive bundles the `ws` dependency, so **no `git clone` and no `npm install` are needed**. Both GenOffice and abraunegg/onedrive are detected and installed automatically by the installer (missing components need a network connection). Node.js 22.5+ is optional because the installer can fall back to GenOffice's bundled runtime.

An optional `.sha256` file is published next to the archive:

```bash
sha256sum -c gonux-*.tar.gz.sha256
```

### Install from the Snap Store

```bash
sudo snap install gonux --classic
gonux install
```

The snap ships the CLI, the installer and the helper only; GenOffice and abraunegg/onedrive are both detected and installed by `gonux install`. `gonux install` asks for sudo because it installs the system packages and appends the button to `/opt/GenOffice/resources/modules/*/preload/index.js`; that is also why the snap uses classic confinement, which the store reviews by hand before the first release goes stable.

The helper itself is installed outside the snap, in `~/.local/share/genoffice-onedrive/`, so it keeps working when the snap is refreshed. Run `gonux uninstall` before `snap remove gonux` to remove it.

### Install from GitHub Packages

The package lives at `@rongrong-drm/gonux` on GitHub Packages. Configure the registry once (public packages still require a token, which is a GitHub Packages limitation):

```bash
# ~/.npmrc
@rongrong-drm:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=YOUR_GITHUB_TOKEN
```

Create the token under [GitHub → Settings → Developer settings → Personal access tokens](https://github.com/settings/tokens) with the `read:packages` scope. Then install:

```bash
npm install -g @rongrong-drm/gonux
gonux install
```

If you would rather not deal with a token, use the archive or source install instead.

Commands provided by `gonux`:

| Command | What it does |
| --- | --- |
| `gonux install` | Install GenOffice/OneDrive if missing, install the helper and patch GenOffice (default) |
| `gonux uninstall` | Stop the service, delete the helper, restore the preload patches |
| `gonux patch` | Re-apply the patch manually (normally unnecessary; upgrades are handled automatically; uses sudo) |
| `gonux autopatch` | Install or remove the automatic re-patch service (`install` / `remove`) |
| `gonux package` | Build the self-contained release archive |

Shared options: `--upload-only`, `--port <port>` (default 47823) and `--genoffice-root <path>`. The package declares `ws` as a dependency, so the installer reuses it and never needs to download anything.

### Install from source

```bash
git clone https://github.com/rongrong-drm/Gonux.git
cd Gonux
bash ./install.sh   # if the executable bit is set, ./install.sh also works
```

To install with fast mode (upload only) enabled, set the variable; it is written into the systemd unit:

```bash
GENOFFICE_ONEDRIVE_UPLOAD_ONLY=1 bash ./install.sh
```

`install.sh` will:

1. Detect GenOffice; if it is missing, install the official deb/rpm/AUR package or AppImage for the distribution, and abort before touching the system when there is no network.
2. Detect `onedrive`; if it is missing, install it with the distribution's primary package manager, and abort before touching the system when there is no network.
3. Install the helper into `~/.local/share/genoffice-onedrive/`; the archive copies the bundled `ws`, while a source install only runs npm when the dependency is missing.
4. Generate a random token at `~/.local/share/genoffice-onedrive/token`.
5. Install and start `~/.config/systemd/user/genoffice-onedrive-sync.service` (recording the detected `ONEDRIVE_BIN`).
6. Use sudo to append the button code to `/opt/GenOffice/resources/modules/*/preload/index.js`.
7. Install system-level `gonux-repatch.path` + `gonux-repatch.timer` units so GenOffice upgrades re-apply the patch automatically (distribution agnostic, no package-manager hooks; set `GENOFFICE_ONEDRIVE_AUTOPATCH=0` to skip and remove existing units).

After installation, **fully quit GenOffice (all windows) and reopen it**.

The patch is restored automatically after an upgrade, so no manual step is needed. Only run this if automatic re-patching is disabled or systemd is not running:

```bash
sudo bash ./patch-genoffice.sh
```

Automatic re-patch unit status and logs:

```bash
systemctl status gonux-repatch.path gonux-repatch.timer
journalctl -u gonux-repatch.service -n 50
```

For AppImage or a non-standard install path:

```bash
GENOFFICE_ROOT=/path/to/squashfs-root bash ./install.sh
```

## Usage

Open a file under `~/OneDrive/GenOffice`; the sync button appears in the title bar.

1. Edit the document → the button immediately changes to **Not synced**.
2. Click it → the document is saved → **Syncing…**.
3. When finished → **Synced**.

Syncing pauses the OneDrive monitor for about 12–18 seconds (3 seconds to stop + about 11 seconds for `onedrive --sync` + restoring the monitor). Changes made during that window are picked up by the monitor after it restarts.

### Moving a file into OneDrive

When a file is saved outside OneDrive the button shows gray **Not synced**. Clicking it opens an inline panel attached below the button (not a modal), following GenOffice's light/dark theme:

- The panel explains why the file is out of scope and shows the target folder.
- **Move and sync** first saves unsaved changes, then moves the file through GenOffice's own file-move IPC into the default save folder, and syncs immediately.
- If the target folder already contains the same name, both files are kept; nothing is overwritten.
- The move updates GenOffice's tabs, recent files and write permissions at the same time.
- While offline the file is moved first and synced when the network returns.
- If the file is already in the target folder but still excluded by `sync_list`, the panel reports that it cannot move automatically; update `sync_list` instead.

The panel uses GenOffice's CSS variables, so it adapts to light and dark mode automatically; its solid background avoids a permanent blur-filter GPU cost.

### Fast mode (upload only)

A full sync checks for remote changes first, which can be slow with many files. If you just want the current edits pushed immediately, enable fast mode:

```bash
systemctl --user edit genoffice-onedrive-sync.service
```

```ini
[Service]
Environment=GENOFFICE_ONEDRIVE_UPLOAD_ONLY=1
```

```bash
systemctl --user restart genoffice-onedrive-sync.service
```

The button then runs:

```bash
onedrive --sync --upload-only --no-remote-delete --verbose
```

- Only new/modified local files are uploaded; remote changes are not downloaded, so it is noticeably faster.
- `--no-remote-delete` is passed explicitly so a quick upload never deletes cloud copies just because they are missing locally.
- The button tooltip gains a fast-mode note, and the completion toast says the sync was upload-only.
- To go back to full sync, set the value back to `0` (or unset it) and restart the service.

## Languages

The button, statuses, details and toasts are fully localized for all 23 GenOffice UI languages:

> English, 简体中文, 日本語, 한국어, Français, Deutsch, Español, ไทย, Bahasa Indonesia, Русский, العربية, Português, Italiano, Polski, Čeština, Nederlands, Bahasa Melayu, עברית, हिन्दी, 繁體中文, Tiếng Việt, Türkçe, Magyar

- The current language is read through `app:get-language` at startup.
- Gonux listens for `app:language-changed`; switching the language in GenOffice updates every open document window immediately, with no restart.
- Arabic and Hebrew automatically use a right-to-left (RTL) layout.
- If the language setting cannot be read, Gonux falls back to the system language, then to English.
- The translations live in `inject/i18n.js` and are inlined into the preload when the patch is applied.

## How it works

```
GenOffice renderer
  └─ injected button (preload isolated world)
        │  WebSocket ws://localhost:47823 (already allowed by GenOffice CSP)
        ▼
  ~/.local/share/genoffice-onedrive/server.js
        ├─ reads ~/.config/onedrive/items.sqlite3 to determine sync status
        ├─ reads monitor-status.json / sync_list
        └─ on click: systemctl --user stop onedrive
                     onedrive --sync --verbose
                     (fast mode: plus --upload-only --no-remote-delete)
                     systemctl --user start --no-block onedrive
```

- **Dirty-state detection**: each module's quick-access Save button (`.qa-btn`) is `disabled` when there are no unsaved changes and enabled as soon as you edit. The button watches its `disabled` state, so it never reads document contents and adds no polling overhead.
- **Saving**: if the document is dirty when you click, Gonux clicks the app's own Save button and waits for `docs:save` / `workbook:save` / `slides:save` / `pdf:save` / `markdown:save` / `html:save` to return before starting the sync.
- **Path detection**: the current path is captured from open/save/rename IPC calls. Paths are passed through `realpath`, so symlinks such as `~/GenOffice -> ~/OneDrive/GenOffice` are handled correctly.
- **Clickability**: the button sits over the title-bar drag region, so it explicitly sets `-webkit-app-region: no-drag`; otherwise clicks would drag the window instead.
- **Network state**: the helper does not stop at a TCP connection to `graph.microsoft.com:443`; it makes a real HTTPS request (`GET /v1.0/me/drive/root`, 4 s timeout) with certificate validation and checks that the response really came from Microsoft Graph (the `request-id` header or Graph's JSON error shape). Public Wi-Fi sign-in pages, transparent proxies, DNS hijacking and TLS interception can complete the TCP handshake but fail this check: when nothing connects the button shows **No network**, and when something answers but it is not Microsoft Graph the button shows **OneDrive offline**. The renderer also listens to `navigator.onLine` `online` / `offline` events.
- **Quota check**: the helper runs `onedrive --display-quota` periodically (cached for 10 minutes by default, refreshed after every sync) and parses `Remaining` bytes and `State`; it shows **Storage full** when the quota is `exceeded`, remaining is 0, or the remaining space is smaller than the current file. Quota errors in sync output also trigger a refresh.
- **Narrow windows**: below 500 px the button switches to icon-only mode; the `title` tooltip still contains the status, path and details.

## Configuration

| Environment variable | Default | Purpose |
| --- | --- | --- |
| `GENOFFICE_ROOT` | `/opt/GenOffice` | GenOffice install directory; the installer installs it when missing, and a custom path switches to the AppImage method |
| `GENOFFICE_VERSION` | Latest | Pin the GenOffice version installed automatically (for example `0.14.835`) |
| `GENOFFICE_DOWNLOAD_BASE` | GitHub Releases | Base URL for GenOffice downloads during automatic installation; can point at a mirror |
| `GENOFFICE_ONEDRIVE_PORT` | `47823` | Local WebSocket port |
| `GENOFFICE_ONEDRIVE_SYNC_TIMEOUT` | `180000` | Single-sync timeout (milliseconds) |
| `GENOFFICE_ONEDRIVE_UPLOAD_ONLY` | `0` | Set to `1`/`true`/`yes`/`on` to use `--upload-only` fast mode (upload only); default is full sync |
| `GENOFFICE_ONEDRIVE_AUTOPATCH` | `1` | Enable the automatic re-patch service during install; set to `0` to skip and remove existing units |
| `GENOFFICE_ONEDRIVE_PROBE_URL` | `https://graph.microsoft.com/v1.0/me/drive/root?$select=id` | URL used for the network probe; normally no change is needed, but it can help when diagnosing proxies or private endpoints |
| `ONEDRIVE_CONFIG_DIR` | `~/.config/onedrive` | Where the helper reads config/database |
| `ONEDRIVE_BIN` | Auto-detected | Path to the onedrive executable; recorded in the service unit during installation |

To add environment variables to the service:

```bash
systemctl --user edit genoffice-onedrive-sync.service
```

```ini
[Service]
Environment=GENOFFICE_ONEDRIVE_SYNC_TIMEOUT=300000
```

Then `systemctl --user restart genoffice-onedrive-sync.service`.

## Limitations and security

- Linux + systemd only; macOS and Windows are not supported.
- Implemented by modifying `/opt/GenOffice/resources/modules/**/preload/index.js`. GenOffice upgrades overwrite these files; the installed `gonux-repatch.path`/`gonux-repatch.timer` units re-apply the patch automatically. This does not rely on pacman/apt/dnf hooks, so AppImage and manually extracted updates are covered too. Already-open windows still need a GenOffice restart before the new preload is loaded.
- The helper listens only on `127.0.0.1` / `::1` and validates a random token. The token is embedded in root-readable preload files, so the trust model is a single-user desktop; it is not intended for shared multi-user machines.
- Syncing means "stop monitor → one-shot sync → restore monitor". If the sync times out, the app is not blocked and the monitor is still restored.
- UI compatibility with future GenOffice versions is not guaranteed. If the button disappears or stops updating after an upgrade, open an issue with your GenOffice version.

## Uninstall

```bash
bash ./uninstall.sh
# installed with npm:
gonux uninstall
```

This stops and removes the user service plus the system-level `gonux-repatch.path`/`gonux-repatch.timer` units, restores the six module preload files, and deletes `~/.local/share/genoffice-onedrive/`. Then fully quit and reopen GenOffice.

## Project layout

```
Gonux/
├── package.json               # package manifest (name: @rongrong-drm/gonux, bin: gonux)
├── bin/
│   └── gonux.js               # CLI entry that forwards commands to the scripts below
├── install.sh                 # one-shot installer (service + patch)
├── uninstall.sh               # uninstaller
├── patch-genoffice.sh         # apply/remove the preload patch only
├── inject/
│   ├── inject.js              # button code injected into preloads (with __PORT__/__TOKEN__/__I18N_OBJECT__ placeholders)
│   └── i18n.js                # strings for the 23 GenOffice UI languages
├── server/
│   ├── server.js              # local WebSocket helper
│   ├── package.json
│   └── package-lock.json
├── scripts/
│   ├── autopatch.sh           # install/remove the automatic re-patch units
│   ├── ensure-genoffice.sh    # install GenOffice for the distribution when missing
│   ├── ensure-onedrive.sh     # install OneDrive for the distribution when missing
│   └── package.sh             # build the release archive with ws bundled
├── snap/
│   ├── snapcraft.yaml         # Snap Store manifest (classic, base: bare)
│   └── local/gonux            # snap launcher that picks a Node.js runtime
├── .github/workflows/release.yml  # build a Release when a v* tag is pushed
├── .github/workflows/snap.yml     # build the snap; publish to edge on v* tags
├── LICENSE
├── README.md
└── README.en.md
```

## Releasing

Build an archive locally:

```bash
bash scripts/package.sh
```

This writes `dist/gonux-<version>.tar.gz` plus its `.sha256`. The archive contains everything needed at runtime, including `server/node_modules/ws`, so users do not need npm.

Pushing a `v*` tag makes GitHub Actions build and attach the archive to a Release:

```bash
git tag v0.1.0
git push origin v0.1.0
```

Publish to GitHub Packages:

```bash
npm version patch        # or minor / major: bumps the version, commits and tags
git push --follow-tags   # pushing the tag makes Actions publish
```

The package shows up at <https://github.com/rongrong-drm/Gonux/pkgs/npm/gonux>; see "Install from GitHub Packages" above. Publishing uses the Actions `GITHUB_TOKEN`, so no extra secret is needed.

If you get an npm account later, store an Automation token as the `NPM_TOKEN` secret and the same tag push will also publish to npmjs.

### Publishing the snap

`.github/workflows/snap.yml` builds `gonux_<version>_amd64.snap` on every push to `main` and uploads it as the `gonux-snap` artifact. Publishing runs only for `v*` tags (or a manual run with `publish` checked), and only after store credentials exist. On Ubuntu, `sudo snap install snapcraft --classic && snapcraft export-login …` produces them; on a machine without snapd (Arch, Fedora, …) use the bundled helper, which talks to the same store API:

```bash
uv run --with 'craft-store>=3.5' python scripts/snap-login.py gonux
gh secret set SNAPCRAFT_STORE_CREDENTIALS < login.txt
rm login.txt
```

It needs a Snap Store account with a password (an account that only signs in through Google cannot export credentials) and asks for the password plus a two-factor code at the terminal; nothing is stored except the resulting macaroons. The first upload registers the name `gonux` to that account, so the credentials have to come from the account that should own the name. Keep `version:` in `snap/snapcraft.yaml` in sync with `package.json`. To upload a build by hand instead:

```bash
SNAPCRAFT_STORE_CREDENTIALS="$(cat login.txt)" \
  snapcraft upload gonux_<version>_amd64.snap --release=edge
```

Classic confinement is reviewed by hand, so a freshly uploaded revision stays in `edge` as *pending review* until the store team approves the request filed in the "classic-confinement" category of <https://forum.snapcraft.io/>; the text of this project's request is kept in [`docs/snap-classic-request.md`](docs/snap-classic-request.md).

## License

Apache-2.0. GenOffice itself is also Apache-2.0; this project is an independent external patch and does not contain GenOffice source code.

## Naming note

The project is called **Gonux**, but its internal systemd unit, data directory and environment variables use these names:

- `genoffice-onedrive-sync.service`
- `~/.local/share/genoffice-onedrive/`
- `GENOFFICE_ONEDRIVE_*`

This does not affect usage.

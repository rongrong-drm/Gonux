# Classic confinement request (Snap Store forum)

Post this as a new topic in the **classic-confinement** category:
<https://forum.snapcraft.io/c/store-requests/classic-confinement/26>

---

**Title:** Classic confinement for `gonux` (GenOffice OneDrive sync button)

**Snap name:** `gonux`
**Publisher:** rongrong-drm (snap id `Yz1MiNNGEUXLlClqQisRrFvXNQeG1OMb`)
**Source:** https://github.com/rongrong-drm/Gonux (Apache-2.0)
**Upstream it integrates with:** https://github.com/genspark-ai/genoffice, https://github.com/abraunegg/onedrive

## What the snap is

`gonux` is not a standalone application. It is an installer plus a small
localhost helper for GenOffice, an Electron office suite distributed as deb/rpm
and installed to `/opt/GenOffice`. It adds a WPS-style manual "sync now" button
to the editor windows and drives the user's existing `onedrive` client.

The snap contains: the CLI (`gonux install|patch|uninstall`), the code that is
appended to GenOffice's module preload files, and a WebSocket helper that listens
on `127.0.0.1:47823` with a random per-install token.

## Why classic confinement is required

1. **It must write into a root-owned directory that is not ours and whose path
   is not stable.** The button is appended to
   `/opt/GenOffice/resources/modules/<hash>/preload/index.js`, where `<hash>`
   changes with every GenOffice release, and the patch has to be re-applied
   after each package upgrade. `system-files` would need a fixed path, and
   writing to files installed by the system package manager is outside what any
   interface grants.

2. **It manages a systemd *user* service.** The helper must run as the logged-in
   desktop user (it reads that user's `~/.config/onedrive`, `~/OneDrive` and
   talks to their `onedrive.service`). Snap daemons run as root and there is no
   per-user daemon support, so the helper is installed as
   `~/.config/systemd/user/genoffice-onedrive-sync.service` and controlled with
   `systemctl --user`, which a strictly confined snap cannot do.

3. **It shells out to the host's `onedrive` binary.** The OneDrive client
   (abraunegg/onedrive, packaged per distribution) is not in any base snap, and
   the helper must stop the user's `onedrive --monitor` service, run a single
   `onedrive --sync`, then restart it. A confined snap cannot start or signal
   host services.

4. The GenOffice application itself is not shipped in the snap: it is installed
   by the distribution package manager, so shipping a patched copy is not an
   option either.

## Scope of what it touches

- Reads and writes `/opt/GenOffice/resources/modules/*/preload/index.js`
  (append or remove one block; `.orig` backup kept next to the file).
- Installs `~/.local/share/genoffice-onedrive/` (helper, token, `ws` module) and
  `~/.config/systemd/user/genoffice-onedrive-sync.service`.
- Reads `~/.config/onedrive/`, `~/.local/share/onedrive/` and `~/OneDrive/`.
- Listens only on `127.0.0.1:47823`; no external network server, no telemetry.

`gonux uninstall` removes the service, the helper directory and the injected
block. Nothing is installed until the user runs `gonux install`, which asks for
sudo to patch GenOffice.

## History

The project is already distributed as a release archive and an npm package;
the snap is a convenience wrapper around the same installer so that Arch and
Fedora users get versioned upgrades of the CLI and the injected code.

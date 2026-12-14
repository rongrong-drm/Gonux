#!/usr/bin/env python3
"""Log in to the Snap Store and write an exported login file.

This stands in for `snapcraft login` + `snapcraft export-login` on machines
where snapcraft cannot be installed (for example Arch-based systems without
snapd). It uses the same craft-store client and endpoints as snapcraft, so the
file it writes is exactly what `snapcraft login --with` and the
SNAPCRAFT_STORE_CREDENTIALS secret expect.

Usage:
    uv run --with 'craft-store>=3.5' scripts/snap-login.py gonux

The password is read with getpass: it is never echoed, never stored and never
sent anywhere except to login.ubuntu.com. Only the resulting macaroons are
written, to ./login.txt with mode 0600.
"""

from __future__ import annotations

import getpass
import os
import platform
import sys
from pathlib import Path

import craft_store
from craft_store import endpoints
from craft_store.errors import StoreServerError

STORE_URL = "https://dashboard.snapcraft.io"
STORE_UPLOAD_URL = "https://storage.snapcraftcontent.com"
LOGIN_URL = os.getenv("UBUNTU_ONE_SSO_URL", "https://login.ubuntu.com")
TTL_SECONDS = 365 * 24 * 3600

# Snapcraft's default ACLs, trimmed to what pushing a snap needs.
PERMISSIONS = [
    "package_access",
    "package_push",
    "package_register",
    "package_update",
    "package_release",
]


def build_client() -> craft_store.UbuntuOneStoreClient:
    return craft_store.UbuntuOneStoreClient(
        base_url=STORE_URL,
        storage_base_url=STORE_UPLOAD_URL,
        auth_url=LOGIN_URL,
        application_name="snapcraft",
        user_agent="snapcraft/8.0 (gonux)",
        endpoints=endpoints.U1_SNAP_STORE,
        ephemeral=True,
    )


def main() -> None:
    snap_name = sys.argv[1] if len(sys.argv) > 1 else "gonux"
    channel = os.getenv("SNAP_LOGIN_CHANNEL", "edge")
    out_path = Path(os.getenv("SNAP_LOGIN_OUT", "login.txt"))

    email = os.getenv("SNAP_LOGIN_EMAIL") or input("Ubuntu One email: ").strip()
    password = os.getenv("SNAP_LOGIN_PASSWORD") or getpass.getpass(
        "Ubuntu One password (not echoed): "
    )
    otp = os.getenv("SNAP_LOGIN_OTP") or None

    client = build_client()
    ask = dict(
        ttl=TTL_SECONDS,
        permissions=PERMISSIONS,
        channels=[channel],
        packages=[endpoints.Package(package_name=snap_name, package_type="snap")],
        description=f"snapcraft@{platform.node() or 'UNKNOWN'}",
        email=email,
        password=password,
        otp=otp,
    )

    def attempt() -> str:
        try:
            return client.login(**ask)
        except StoreServerError as exc:
            if "twofactor-required" not in exc.error_list:
                raise
            ask["otp"] = input("Second-factor auth: ").strip()
            return client.login(**ask)

    try:
        try:
            credentials = attempt()
        except StoreServerError as exc:
            # The name cannot be restricted to before it is registered, so the
            # first login for a brand-new snap has to be unrestricted.
            if "resource-not-found" not in exc.error_list:
                raise
            print(f"snap-login: '{snap_name}' is not registered yet, logging in unrestricted")
            ask["packages"] = []
            credentials = attempt()
    except StoreServerError as exc:
        sys.exit(f"snap-login: login failed: {exc}")

    out_path.write_text(credentials + "\n")
    out_path.chmod(0o600)
    print(f"Wrote {out_path}")
    print("Next: gh secret set SNAPCRAFT_STORE_CREDENTIALS < login.txt")


if __name__ == "__main__":
    main()

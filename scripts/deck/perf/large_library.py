#!/usr/bin/env python3
"""Seed, measure and restore a large non-Steam library on a SteamOS VM (issue #129).

  DECKY_DECK_HOST=steamdeck-vm large_library.py seed [--games 2600]
  DECKY_DECK_HOST=steamdeck-vm large_library.py measure [--runs 3] [--max-freeze-ms 1500]
  DECKY_DECK_HOST=steamdeck-vm large_library.py restore

seed and restore need Steam stopped; measure needs it running and opens its own tunnel.
seed clones the saved metadata records already on the VM. It changes only
shortcuts.vdf and the plugin settings folder, and keeps a backup for restore.
The host has no default, and every command refuses a machine that is not virtual.
"""

from __future__ import annotations

import argparse
import contextlib
import json
import os
import socket
import struct
import subprocess
import sys
import tarfile
import time
from pathlib import Path

BACKUP = ".cache/decky-metadata-large-library.tar"
SETTINGS = "homebrew/settings/Decky-Metadata"
FIRST_APPID = 0x90000000
MAX_TEMPLATE_BYTES = 20_000


def _text(key: str, value: str) -> bytes:
    return b"\x01" + key.encode() + b"\0" + value.encode() + b"\0"


def _number(key: str, value: int) -> bytes:
    return b"\x02" + key.encode() + b"\0" + struct.pack("<I", value)


def fixture_appid(index: int) -> int:
    return FIRST_APPID + index * 7919


def add_shortcuts(raw: bytes, games: int) -> bytes:
    """Append fixture shortcuts to a binary shortcuts.vdf, keeping the original entries."""
    if not raw.startswith(b"\0shortcuts\0") or not raw.endswith(b"\x08\x08"):
        raise ValueError("unexpected shortcuts.vdf layout")
    parts = [raw[:-2]]
    for index in range(games):
        parts += [
            b"\0" + str(100_000 + index).encode() + b"\0",
            _number("appid", fixture_appid(index)),
            _text("AppName", f"Fixture Game {index:04d}"),
            _text("Exe", '"/usr/bin/true"'),
            _text("StartDir", "/usr/bin/"),
            _text("icon", ""),
            _text("ShortcutPath", ""),
            _text("LaunchOptions", f"fixture-{index}"),
            _number("IsHidden", 0),
            _number("AllowDesktopConfig", 1),
            _number("AllowOverlay", 1),
            _number("OpenVR", 0),
            _number("LastPlayTime", 0),
            b"\0tags\0\x08\x08",
        ]
    return b"".join(parts) + b"\x08\x08"


def fixture_records(templates: list[dict], games: int) -> dict[int, dict]:
    if not templates:
        raise ValueError("save metadata for at least one game on the VM first")
    records = {}
    for index in range(games):
        record = {**templates[index % len(templates)], "title": f"Fixture Game {index:04d}"}
        if record.get("steam_appid"):
            record["steam_appid"] = 1_000_000 + index * 10
        records[fixture_appid(index)] = record
    return records


def summarize(gaps: list[list[int]]) -> dict[str, int]:
    durations = [duration for _start, duration in gaps]
    return {"freezes": len(durations), "total_ms": sum(durations), "longest_ms": max(durations, default=0)}


# --- Runs on the VM, piped through ssh ---


def _remote_home() -> tuple[Path, Path]:
    if subprocess.run(["systemd-detect-virt", "--quiet"], check=False).returncode:
        raise SystemExit("large_library: refusing: this host is not a virtual machine")
    if not subprocess.run(["pgrep", "-x", "steam"], stdout=subprocess.DEVNULL, check=False).returncode:
        raise SystemExit("large_library: stop Steam first (steamos-ui down)")
    home = Path.home()
    shortcuts = list(home.glob(".local/share/Steam/userdata/*/config/shortcuts.vdf"))
    if len(shortcuts) != 1:
        raise SystemExit(f"large_library: expected one shortcuts.vdf, found {len(shortcuts)}")
    return home, shortcuts[0]


def _loader(action: str) -> None:
    subprocess.run(["systemctl", "--user", action, "plugin_loader.service"], check=True)


def remote_seed(games: int) -> None:
    home, shortcuts = _remote_home()
    backup = home / BACKUP
    if backup.exists():
        raise SystemExit("large_library: already seeded; run restore first")
    records_dir = home / SETTINGS / "metadata"
    templates = [
        json.loads(path.read_text(encoding="utf-8"))
        for path in sorted(records_dir.glob("*.json"))
        if path.stat().st_size < MAX_TEMPLATE_BYTES
    ]
    records = fixture_records(templates, games)
    seeded = add_shortcuts(shortcuts.read_bytes(), games)
    _loader("stop")
    try:
        backup.parent.mkdir(exist_ok=True)
        partial = backup.with_suffix(".partial")
        with tarfile.open(partial, "w") as archive:
            archive.add(home / SETTINGS, SETTINGS)
            archive.add(shortcuts, str(shortcuts.relative_to(home)))
        partial.chmod(0o600)
        partial.rename(backup)
        for appid, record in records.items():
            (records_dir / f"{appid}.json").write_text(json.dumps(record), encoding="utf-8")
        shortcuts.write_bytes(seeded)
    finally:
        _loader("start")
    print(f"seeded {games} games from {len(templates)} saved records")


def remote_restore() -> None:
    import shutil

    home, shortcuts = _remote_home()
    backup = home / BACKUP
    if not backup.exists():
        raise SystemExit("large_library: no backup to restore")
    _loader("stop")
    try:
        with tarfile.open(backup) as archive:
            original = archive.extractfile(str(shortcuts.relative_to(home)))
            if original is None:
                raise SystemExit("large_library: backup has no shortcuts.vdf")
            expected = original.read()
            shutil.rmtree(home / SETTINGS)
            archive.extractall(home)
        if shortcuts.read_bytes() != expected:
            raise SystemExit("large_library: shortcuts.vdf does not match the backup; backup kept")
    finally:
        _loader("start")
    backup.unlink()
    print("restored")


# --- Runs on the development machine ---

HEARTBEAT = """(() => {
  const gaps = (window.__largeLibraryGaps = []);
  let last = performance.now();
  setInterval(() => {
    const now = performance.now();
    if (now - last > 50) gaps.push([Math.round(last), Math.round(now - last)]);
    last = now;
  }, 10);
})()"""
STATE = """({
  games: appStore.allApps.filter((app) => app.app_type === 1073741824).length,
  plugin: DeckyPluginLoader.plugins.find((plugin) => plugin.name === "Decky Metadata")?.version ?? null,
})"""


@contextlib.contextmanager
def debugger_on(host: str):
    """CDP client on a private tunnel, so a tunnel to another device is never reused."""
    if subprocess.run(["ssh", host, "systemd-detect-virt", "--quiet"], check=False).returncode:
        raise SystemExit(f"large_library: refusing: {host} is unreachable or not a virtual machine")
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    import cdp

    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    cdp.HOST, cdp.PORT = "127.0.0.1", port
    tunnel = subprocess.Popen(
        ["ssh", "-N", "-o", "ExitOnForwardFailure=yes", "-L", f"127.0.0.1:{port}:localhost:8080", host]
    )
    try:
        for _attempt in range(30):
            if tunnel.poll() is not None:
                raise SystemExit("large_library: the tunnel closed")
            try:
                cdp.http_json("/json/version")
                break
            except OSError:
                time.sleep(1)
        else:
            raise SystemExit("large_library: the Steam debugger does not answer; is Steam running?")
        yield cdp
    finally:
        tunnel.terminate()
        tunnel.wait()


def measure(cdp, runs: int, window: float, limit: int) -> int:
    target = "SharedJSContext"

    def evaluate(expression: str):
        return cdp.evaluate(target, expression, timeout=120).get("value")

    def step(expression: str, seconds: float) -> dict[str, int]:
        evaluate(f"window.__largeLibraryGaps.length = 0; {expression}; 1")
        time.sleep(seconds)
        return summarize(evaluate("window.__largeLibraryGaps"))

    worst = 0
    # The first run only warms Steam's caches after the library changed.
    for run in range(runs + 1):
        page = cdp.target_socket(target)
        page.settimeout(120)
        cdp.rpc(page, 1, "Page.enable")
        cdp.rpc(page, 2, "Page.addScriptToEvaluateOnNewDocument", {"source": HEARTBEAT})
        cdp.rpc(page, 3, "Page.reload", {"ignoreCache": True})
        time.sleep(window)
        page.close()
        result = {"startup": summarize(evaluate("window.__largeLibraryGaps")), **evaluate(STATE)}
        result["qam"] = step("DFL.Navigation.OpenQuickAccessMenu()", 5)
        evaluate("DFL.Navigation.CloseSideMenus(); 1")
        if result["plugin"]:
            result["settings"] = step("DFL.Navigation.Navigate('/decky-metadata-settings')", 8)
            evaluate("DFL.Navigation.NavigateBack(); 1")
        if run == 0:
            continue
        print(json.dumps(result), flush=True)
        worst = max(worst, *(result[key]["longest_ms"] for key in ("startup", "qam", "settings") if key in result))
    print(f"longest freeze {worst} ms, limit {limit} ms")
    return int(worst > limit)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("seed", "_seed"):
        commands.add_parser(name).add_argument("--games", type=int, default=2600)
    commands.add_parser("restore")
    commands.add_parser("_restore")
    measuring = commands.add_parser("measure")
    measuring.add_argument("--runs", type=int, default=3)
    measuring.add_argument("--window", type=float, default=40, help="seconds to watch after a UI reload")
    measuring.add_argument("--max-freeze-ms", type=int, default=1500)
    args = parser.parse_args(argv)
    if args.command == "_seed":
        remote_seed(args.games)
        return 0
    if args.command == "_restore":
        remote_restore()
        return 0
    host = os.environ.get("DECKY_DECK_HOST")
    if not host:
        parser.error("set DECKY_DECK_HOST to the SteamOS VM; there is no default")
    if args.command == "measure":
        try:
            with debugger_on(host) as cdp:
                return measure(cdp, args.runs, args.window, args.max_freeze_ms)
        except TimeoutError:
            # Steam's Quick Access Menu can loop forever even without this plugin.
            print("large_library: the Steam UI stopped responding; restart it and repeat", file=sys.stderr)
            return 2
    remote = ["python3", "-", f"_{args.command}"]
    if args.command == "seed":
        if not 1 <= args.games <= 20_000:
            parser.error("--games must be between 1 and 20000")
        remote += ["--games", str(args.games)]
    with open(__file__, "rb") as source:
        return subprocess.run(["ssh", host, *remote], stdin=source, check=False).returncode


if __name__ == "__main__":
    raise SystemExit(main())

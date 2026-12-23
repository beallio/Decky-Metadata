import subprocess

import pytest

from scripts.deck.perf import large_library

EMPTY = b"\0shortcuts\0\x08\x08"


def test_seeding_keeps_original_shortcuts_and_adds_unique_games():
    original = EMPTY[:-2] + b"\x000\0\x02appid\0\x01\0\0\0\x01AppName\0Mine\0\x08" + b"\x08\x08"
    seeded = large_library.add_shortcuts(original, 3)
    assert seeded.startswith(original[:-2]) and seeded.endswith(b"\x08\x08")
    assert seeded.count(b"\x01AppName\0Fixture Game ") == 3
    appids = {large_library.fixture_appid(index) for index in range(20_000)}
    assert len(appids) == 20_000
    assert min(appids) >= 0x80000000 and max(appids) <= 0xFFFFFFFF


def test_seeding_rejects_an_unknown_file():
    with pytest.raises(ValueError):
        large_library.add_shortcuts(b"text vdf", 1)


def test_records_match_the_shortcuts_and_keep_unmatched_games_unmatched():
    records = large_library.fixture_records([{"title": "A", "steam_appid": 5}, {"title": "B"}], 4)
    assert list(records) == [large_library.fixture_appid(index) for index in range(4)]
    assert len({record["steam_appid"] for record in records.values() if "steam_appid" in record}) == 2
    assert "steam_appid" not in records[large_library.fixture_appid(1)]


def test_host_must_be_named_and_physical_devices_are_refused(monkeypatch):
    monkeypatch.delenv("DECKY_DECK_HOST", raising=False)
    monkeypatch.setattr(subprocess, "run", lambda *_args, **_kwargs: pytest.fail("must not connect"))
    with pytest.raises(SystemExit):
        large_library.main(["seed"])

    # systemd-detect-virt exits non-zero on real hardware.
    calls = []
    monkeypatch.setattr(
        subprocess, "run", lambda args, **_kwargs: calls.append(args) or subprocess.CompletedProcess(args, 1)
    )
    for command in (lambda: large_library.remote_seed(1), large_library.remote_restore):
        with pytest.raises(SystemExit, match="not a virtual machine"):
            command()
    assert calls == [["systemd-detect-virt", "--quiet"]] * 2


def test_measure_refuses_a_physical_device_before_opening_a_tunnel(monkeypatch):
    monkeypatch.setenv("DECKY_DECK_HOST", "steamdeck")
    monkeypatch.setattr(subprocess, "run", lambda args, **_kwargs: subprocess.CompletedProcess(args, 1))
    monkeypatch.setattr(subprocess, "Popen", lambda *_args, **_kwargs: pytest.fail("must not open a tunnel"))
    with pytest.raises(SystemExit, match="not a virtual machine"):
        large_library.main(["measure"])

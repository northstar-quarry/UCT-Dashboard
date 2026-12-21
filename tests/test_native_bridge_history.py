"""The website must keep working with the PREVIOUS iOS shell, not just the current one (iOS app lane E).

Members do not all update the app at once: after a new binary ships, the old one keeps loading this
website for weeks. So every bridge version the shell ever shipped is frozen here, one file per version,
under tests/fixtures/native_bridge_history/<platform>/v<N>.json (a copy of the shell's contract fixture
at the time it shipped), and this file holds the website to all of them:

  * the current fixture (tests/fixtures/<platform>_bridge.json, the shell's contract) never goes BACK
    in bridgeVersion, and is itself frozen in the history before it ships (same version, same content);
  * every capability an old shell offers still has a row in docs/native_capabilities.json with a web
    fallback, so the site never calls something an installed app lacks without a fallback;
  * only app/src/lib/nativeBridge.js touches `window.uctNative`; everything else asks by capability,
    so an older shell missing a capability degrades in ONE place.

Add v<N+1>.json when the shell's bridgeVersion goes up (copy the fixture as shipped). Never edit an old one.
"""
from __future__ import annotations

import json
import pathlib
import re

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[1]
HISTORY = ROOT / "tests" / "fixtures" / "native_bridge_history"
LEDGER = ROOT / "docs" / "native_capabilities.json"
SRC = ROOT / "app" / "src"
BRIDGE_FILE = SRC / "lib" / "nativeBridge.js"


def _history() -> list[tuple[str, int, dict]]:
    out = []
    for f in sorted(HISTORY.glob("*/v*.json")):
        m = re.fullmatch(r"v(\d+)\.json", f.name)
        assert m, f"{f}: history files are named v<N>.json"
        out.append((f.parent.name, int(m.group(1)), json.loads(f.read_text(encoding="utf-8"))))
    return out


def test_history_exists_and_each_file_names_its_own_version():
    rows = _history()
    assert rows, "no frozen bridge versions under tests/fixtures/native_bridge_history/"
    for platform, n, fx in rows:
        assert fx.get("platform") == platform, f"{platform}/v{n}.json says platform {fx.get('platform')!r}"
        assert fx.get("bridgeVersion") == n, f"{platform}/v{n}.json carries bridgeVersion {fx.get('bridgeVersion')}"
        assert isinstance(fx.get("capabilities"), list), f"{platform}/v{n}.json has no capabilities list"


@pytest.mark.parametrize("platform", sorted({p for p, _, _ in _history()}))
def test_the_current_contract_is_frozen_and_never_goes_back(platform):
    current = ROOT / "tests" / "fixtures" / f"{platform}_bridge.json"
    if not current.exists():
        pytest.skip(f"{current.name} is not in the tree yet (lands with the native bridge PR)")
    cur = json.loads(current.read_text(encoding="utf-8"))
    versions = {n: fx for p, n, fx in _history() if p == platform}
    newest = max(versions)
    assert cur["bridgeVersion"] >= newest, (
        f"{current.name} went BACK to bridgeVersion {cur['bridgeVersion']} (history has v{newest})")
    assert cur["bridgeVersion"] in versions, (
        f"{current.name} is bridgeVersion {cur['bridgeVersion']} but tests/fixtures/native_bridge_history/"
        f"{platform}/v{cur['bridgeVersion']}.json does not exist: freeze it (copy the fixture) before it ships")
    frozen = versions[cur["bridgeVersion"]]
    if cur["bridgeVersion"] == newest:
        assert frozen == cur, (
            f"{current.name} changed without a version bump: the shell already shipping v{newest} cannot have "
            "the new contract. Bump bridgeVersion (and freeze the new file) or put the change back")


def test_every_capability_an_installed_shell_offers_has_a_web_fallback():
    if not LEDGER.exists():
        pytest.skip("docs/native_capabilities.json is not in the tree yet (lands with the native bridge PR)")
    rows = json.loads(LEDGER.read_text(encoding="utf-8"))["capabilities"]
    missing = []
    for platform, n, fx in _history():
        for cap in fx["capabilities"]:
            row = rows.get(cap)
            if not row or not (row.get("web_fallback") or "").strip():
                missing.append(f"{platform} v{n}: {cap}")
    assert not missing, ("an installed app offers these but the site has no row / web fallback for them: "
                         + ", ".join(missing))


def test_only_the_bridge_module_touches_the_native_global():
    offenders = []
    for f in SRC.rglob("*"):
        if f.suffix not in {".js", ".jsx", ".ts", ".tsx"} or ".test." in f.name or f == BRIDGE_FILE:
            continue
        if "uctNative" in f.read_text(encoding="utf-8", errors="replace"):
            offenders.append(str(f.relative_to(ROOT)))
    assert not offenders, ("window.uctNative is read outside app/src/lib/nativeBridge.js; ask by capability "
                           "instead (hasNativeCapability): " + ", ".join(sorted(offenders)))

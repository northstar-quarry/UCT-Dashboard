"""The website's half of the native-shell contracts: desktop, iOS and Android.

Every shell ships on its own release train, so a website change can never assume a shell was
updated with it. tests/fixtures/{desktop,ios,android}_bridge.json are copies of each shell's
contract/bridge.json (desktop: uct-desktop; iOS / Android: uct-ios, later uct-mobile). This file
refuses a website that:

  * names the phone global `uctNative` anywhere but app/src/lib/nativeBridge.js,
  * asks for a capability (`hasNativeCapability('x')`) that no platform declares,
  * maps a capability to a method the platform declaring it does not carry,
  * branches on a platform STRING outside the allowlisted doors (branch on capabilities),
  * ships a capability without a docs/native_capabilities.json row saying what a browser member
    gets instead (the "every native branch is declared" parity gate),
  * leaves any shell (desktop, iOS, Android) UNDECIDED on a capability: each row names every shell in
    exactly one of `platforms` (it has it), `not_applicable` (reason) or `gap` (reason + where queued),
    so a capability added to one shell is a visible decision for the other two
    (docs/runbooks/one-change-everywhere.md),
  * or a contract that drops a method a released shell already answers.

test_desktop_contract.py keeps its own, stricter desktop rails unchanged. Stdlib only.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
FIXTURES = REPO / "tests" / "fixtures"
PLATFORMS = ("desktop", "ios", "android")
MOBILE = ("ios", "android")
APP_SRC = REPO / "app" / "src"
NATIVE_MODULE = APP_SRC / "lib" / "nativeBridge.js"
LEDGER = REPO / "docs" / "native_capabilities.json"

# Append-only per platform: a shell in members' hands calls and answers these for as long as it is
# installed. EMPTY until the first TestFlight / Play build ships; then frozen and only ever added to.
RELEASED_METHODS: dict[str, frozenset[str]] = {"ios": frozenset(), "android": frozenset()}
RELEASED_CAPABILITIES: dict[str, frozenset[str]] = {"ios": frozenset(), "android": frozenset()}

# The only files allowed to compare a platform string (everything else asks for a capability).
PLATFORM_COMPARE_ALLOWLIST = frozenset({
    "app/src/lib/nativeBridge.js",
    "app/src/lib/billingMode.js",
    "app/src/lib/perfBeacon.js",
})

_SOURCE_SUFFIXES = {".js", ".jsx", ".ts", ".tsx"}
_CAPABILITY_CALL = re.compile(r"""hasNativeCapability\(\s*['"]([^'"]+)['"]\s*\)""")
_FEATURE_TABLE = re.compile(r"const NATIVE_FEATURE_METHODS = \{(.*?)\n\}", re.S)
_FEATURE_ROW = re.compile(r"""['"]([^'"]+)['"]\s*:\s*\[([^\]]*)\]""")
_STRING = re.compile(r"""['"]([^'"]+)['"]""")
# nativeBridge.js reads the phone global through a local named `n` or getMobileBridge(): both scanned.
_MEMBER_ON_MOBILE = re.compile(r"(?:\bn|\bgetMobileBridge\(\))\.([A-Za-z_]\w*)")
_COMPUTED_ON_MOBILE = re.compile(r"\bgetMobileBridge\(\)\s*\[")
# ...and calls a contract method by its DOTTED path: method(n, 'push.onToken') or ask/done/fire/listen('cap', 'path'
_PATH_CALL = re.compile(r"""\b(?:method\(\s*(?:n|getMobileBridge\(\))\s*,|(?:ask|done|fire|listen)\(\s*['"][^'"]+['"]\s*,)\s*['"]([^'"]+)['"]""")
_PLATFORM_COMPARE = re.compile(
    r"""nativePlatform\(\)\s*[!=]==?\s*['"]|['"](?:ios|android|desktop)['"]\s*[!=]==?\s*nativePlatform\(\)"""
)


def load_fixture(platform: str) -> dict:
    return json.loads((FIXTURES / f"{platform}_bridge.json").read_text(encoding="utf-8"))


def load_ledger() -> dict:
    return json.loads(LEDGER.read_text(encoding="utf-8"))["capabilities"]


def source_files(root: Path) -> list[Path]:
    return [
        p
        for p in root.rglob("*")
        if p.suffix in _SOURCE_SUFFIXES and ".test." not in p.name and "__tests__" not in p.parts
    ]


def rel(p: Path) -> str:
    return p.relative_to(REPO).as_posix()


def declared_capabilities(fixtures: dict[str, dict]) -> set[str]:
    return {c for f in fixtures.values() for c in f.get("capabilities", [])}


def missing_released(platform: str, contract: dict) -> set[str]:
    return (RELEASED_METHODS.get(platform, frozenset()) - set(contract.get("methods", []))) | (
        RELEASED_CAPABILITIES.get(platform, frozenset()) - set(contract.get("capabilities", []))
    )


def unknown_capability_calls(text: str, fixtures: dict[str, dict]) -> set[str]:
    return set(_CAPABILITY_CALL.findall(text)) - declared_capabilities(fixtures)


def feature_table_errors(module_text: str, mobile: dict[str, dict]) -> set[str]:
    """Each row's capability must be declared by a phone platform, and its methods must be EXACTLY the
    contract's `features` row on every phone platform that declares the capability."""
    table = _FEATURE_TABLE.search(module_text)
    if not table:
        return {"NATIVE_FEATURE_METHODS table not found"}
    rows = _FEATURE_ROW.findall(table.group(1))
    if not rows:
        return {"NATIVE_FEATURE_METHODS has no rows"}
    errors: set[str] = set()
    for capability, methods in rows:
        owners = [f for f in mobile.values() if capability in f.get("capabilities", [])]
        if not owners:
            errors.add(f"{capability}: no phone platform declares it")
            continue
        mine = set(_STRING.findall(methods))
        for f in owners:
            errors |= {f"{capability}: {m} not a contract method" for m in mine - set(f.get("methods", []))}
            theirs = set(f.get("features", {}).get(capability, mine))
            if mine != theirs:
                errors.add(f"{capability}: table {sorted(mine)} != contract features {sorted(theirs)}")
    return errors


def unknown_mobile_members(module_text: str, mobile: dict[str, dict]) -> set[str]:
    methods = {m for f in mobile.values() for m in f.get("methods", [])}
    props = {p for f in mobile.values() for p in f.get("properties", [])}
    unknown = set(_MEMBER_ON_MOBILE.findall(module_text)) - props - {m.split(".")[0] for m in methods}
    unknown |= set(_PATH_CALL.findall(module_text)) - methods
    if _COMPUTED_ON_MOBILE.search(module_text):
        unknown.add("getMobileBridge()[...]: a computed member the scan cannot read")
    return unknown


def ledger_errors(ledger: dict, fixtures: dict[str, dict]) -> set[str]:
    errors: set[str] = set()
    for platform, f in fixtures.items():
        for cap in f.get("capabilities", []):
            row = ledger.get(cap)
            if row is None:
                errors.add(f"{cap}: no docs/native_capabilities.json row")
            elif platform not in row.get("platforms", []):
                errors.add(f"{cap}: row does not list {platform}")
    for cap, row in ledger.items():
        if not str(row.get("web_fallback", "")).strip():
            errors.add(f"{cap}: web_fallback is empty")
        if not str(row.get("added", "")).strip():
            errors.add(f"{cap}: added is empty")
        for platform in row.get("platforms", []):
            if platform not in fixtures:
                errors.add(f"{cap}: unknown platform {platform}")
            elif cap not in fixtures[platform].get("capabilities", []) \
                    and cap not in fixtures[platform].get("conditional", {}):
                # a CONDITIONAL capability (Android native-push: only a build with google-services.json
                # reports it) is declared too: the site must already have its fallback when it appears
                errors.add(f"{cap}: {platform} fixture does not declare it")
    return errors


SHELL_DECISIONS = ("platforms", "not_applicable", "gap")
_MIN_REASON = 15


def shell_decision_errors(ledger: dict, fixtures: dict[str, dict]) -> set[str]:
    """Every capability row decides every shell exactly once, with a reason when the shell lacks it, and agrees
    with the shell's own contract: a shell whose contract marks it `unsupported` is NOT in `platforms` (that shell
    said it lacks it). A `conditional` one (only some builds report it, e.g. Android native-push without
    google-services.json) may be in `platforms` or `gap`: the site keeps its fallback either way."""
    errors: set[str] = set()
    for cap, row in ledger.items():
        for platform in PLATFORMS:
            homes = [k for k in SHELL_DECISIONS if platform in (row.get(k) or ())]
            if len(homes) != 1:
                errors.add(f"{cap}: {platform} must be in exactly one of {'/'.join(SHELL_DECISIONS)} (found {homes or 'none'})")
            for k in ("not_applicable", "gap"):
                reason = (row.get(k) or {}).get(platform)
                if platform in (row.get(k) or {}) and len(str(reason or "").strip()) < _MIN_REASON:
                    errors.add(f"{cap}: {k}.{platform} needs a reason")
            f = fixtures.get(platform, {})
            said_no = f.get("unsupported") or {}
            if cap in said_no and platform in row.get("platforms", []):
                errors.add(f"{cap}: {platform}'s contract says it lacks it ({said_no[cap][:60]}), but the row lists it")
    return errors


def platform_compare_offenders(files: dict[str, str]) -> list[str]:
    return sorted(path for path, text in files.items()
                  if path not in PLATFORM_COMPARE_ALLOWLIST and _PLATFORM_COMPARE.search(text))


def _fixtures() -> dict[str, dict]:
    return {p: load_fixture(p) for p in PLATFORMS}


def _mobile() -> dict[str, dict]:
    return {p: load_fixture(p) for p in MOBILE}


# --- the rails ---

def test_fixtures_name_their_platform():
    for p in MOBILE:
        f = load_fixture(p)
        assert f["platform"] == p
        assert isinstance(f["bridgeVersion"], int)
        assert {"platform", "bridgeVersion", "capabilities"} <= set(f["properties"])


def test_contracts_still_carry_every_released_name():
    for p in MOBILE:
        assert missing_released(p, load_fixture(p)) == set(), p


def test_only_the_native_module_names_the_phone_global():
    offenders = [rel(p) for p in source_files(APP_SRC) if p != NATIVE_MODULE and "uctNative" in p.read_text(encoding="utf-8")]
    assert offenders == []


def test_every_capability_asked_for_is_in_a_contract():
    fixtures = _fixtures()
    unknown = {
        f"{rel(p)}: {name}"
        for p in source_files(APP_SRC)
        for name in unknown_capability_calls(p.read_text(encoding="utf-8"), fixtures)
    }
    assert unknown == set()


def test_feature_table_matches_the_phone_contracts():
    assert feature_table_errors(NATIVE_MODULE.read_text(encoding="utf-8"), _mobile()) == set()


def test_native_module_touches_only_contract_members():
    text = NATIVE_MODULE.read_text(encoding="utf-8")
    assert _MEMBER_ON_MOBILE.search(text), "the scan found no bridge access at all"
    assert _PATH_CALL.search(text), "the scan found no dotted method call at all"
    assert unknown_mobile_members(text, _mobile()) == set()


def test_every_declared_capability_has_a_web_fallback():
    assert ledger_errors(load_ledger(), _fixtures()) == set()


def test_every_capability_is_decided_for_every_shell():
    assert shell_decision_errors(load_ledger(), _fixtures()) == set()


def test_no_platform_string_branching_outside_the_doors():
    files = {rel(p): p.read_text(encoding="utf-8") for p in source_files(APP_SRC)}
    assert platform_compare_offenders(files) == []


# --- each rail against a planted defect: each must be able to say no ---

_IOS = {"platform": "ios", "bridgeVersion": 1, "properties": ["platform", "bridgeVersion", "capabilities"],
        "methods": ["haptic", "push.onToken"], "capabilities": ["haptics"], "features": {"haptics": ["haptic"]}}


def test_rail_refuses_a_removed_released_method(monkeypatch):
    monkeypatch.setitem(RELEASED_METHODS, "ios", frozenset({"haptic", "share"}))
    assert missing_released("ios", _IOS) == {"share"}


def test_rail_catches_an_unknown_capability_call():
    assert unknown_capability_calls("hasNativeCapability('teleport')", {"ios": _IOS}) == {"teleport"}
    assert unknown_capability_calls("hasNativeCapability('haptics')", {"ios": _IOS}) == set()


def test_rail_catches_a_feature_table_that_drifted():
    table = "const NATIVE_FEATURE_METHODS = {\n  'haptics': ['haptic', 'buzz'],\n  'teleport': ['warp'],\n}"
    assert feature_table_errors(table, {"ios": _IOS}) == {
        "haptics: buzz not a contract method", "haptics: table ['buzz', 'haptic'] != contract features ['haptic']",
        "teleport: no phone platform declares it"}
    ok = "const NATIVE_FEATURE_METHODS = {\n  'haptics': ['haptic'],\n}"
    assert feature_table_errors(ok, {"ios": _IOS}) == set()
    assert feature_table_errors("nothing", {"ios": _IOS}) == {"NATIVE_FEATURE_METHODS table not found"}


def test_rail_catches_an_unknown_member_on_the_phone_global():
    assert unknown_mobile_members("n.teleport()", {"ios": _IOS}) == {"teleport"}
    assert unknown_mobile_members("n.haptic('light')", {"ios": _IOS}) == set()
    assert unknown_mobile_members("n.push", {"ios": _IOS}) == set()                     # a namespace of a dotted method
    assert unknown_mobile_members("listen('native-push', 'push.onWarp', cb)", {"ios": _IOS}) == {"push.onWarp"}
    assert unknown_mobile_members("method(n, 'push.onToken')", {"ios": _IOS}) == set()
    assert unknown_mobile_members("getMobileBridge()[k]()", {"ios": _IOS}) == {
        "getMobileBridge()[...]: a computed member the scan cannot read"
    }


def test_rail_catches_a_planted_member_in_a_copy_of_the_module(tmp_path):
    copy = tmp_path / "nativeBridge.js"
    copy.write_text(NATIVE_MODULE.read_text(encoding="utf-8") + "\nn.warpDrive()\nask('haptics', 'haptics.warp')\n",
                    encoding="utf-8")
    planted = unknown_mobile_members(copy.read_text(encoding="utf-8"), _mobile())
    assert {"warpDrive", "haptics.warp"} <= planted


def test_rail_catches_a_capability_without_a_web_fallback():
    fixtures = {"ios": _IOS}
    assert ledger_errors({}, fixtures) == {"haptics: no docs/native_capabilities.json row"}
    row = {"platforms": ["ios"], "web_fallback": " ", "added": "2026-12-19"}
    assert ledger_errors({"haptics": row}, fixtures) == {"haptics: web_fallback is empty"}
    row = {"platforms": ["ios", "android"], "web_fallback": "none", "added": "2026-12-19"}
    assert ledger_errors({"haptics": row}, fixtures) == {"haptics: unknown platform android"}


def test_rail_catches_an_undecided_shell():
    fixtures = {"desktop": {}, "ios": _IOS, "android": {"unsupported": {"haptics": "no motor in this test phone"}}}
    decided = {"platforms": ["ios"], "not_applicable": {"desktop": "no haptic hardware on a PC"},
               "gap": {"android": "queued in uct-ios docs/android.md"}}
    assert shell_decision_errors({"haptics": decided}, fixtures) == set()
    # a capability added to iOS only, with no word about the other two shells
    assert shell_decision_errors({"haptics": {"platforms": ["ios"]}}, fixtures) == {
        "haptics: desktop must be in exactly one of platforms/not_applicable/gap (found none)",
        "haptics: android must be in exactly one of platforms/not_applicable/gap (found none)"}
    # a shell in two places, and a reason that says nothing
    twice = {**decided, "platforms": ["ios", "desktop"], "not_applicable": {"desktop": "n/a"}}
    assert shell_decision_errors({"haptics": twice}, fixtures) == {
        "haptics: desktop must be in exactly one of platforms/not_applicable/gap (found ['platforms', 'not_applicable'])",
        "haptics: not_applicable.desktop needs a reason"}
    # the row claims a shell whose own contract declared the capability unsupported
    claims = {"platforms": ["ios", "android"], "not_applicable": {"desktop": "no haptic hardware on a PC"}}
    assert shell_decision_errors({"haptics": claims}, fixtures) == {
        "haptics: android's contract says it lacks it (no motor in this test phone), but the row lists it"}
    # a CONDITIONAL capability (some builds report it) may be listed: the site keeps its fallback
    cond = {"desktop": {}, "ios": _IOS, "android": {"conditional": {"haptics": "only builds with the motor plugin"}}}
    assert shell_decision_errors({"haptics": claims}, cond) == set()


def test_rail_catches_platform_string_branching():
    assert platform_compare_offenders({"app/src/x.jsx": "if (nativePlatform() === 'ios') go()"}) == ["app/src/x.jsx"]
    assert platform_compare_offenders({"app/src/x.jsx": "'android' !== nativePlatform()"}) == ["app/src/x.jsx"]
    assert platform_compare_offenders({"app/src/lib/billingMode.js": "nativePlatform() === 'ios'"}) == []
    assert platform_compare_offenders({"app/src/x.jsx": "hasNativeCapability('haptics')"}) == []


def test_rail_accepts_a_conditional_capability_and_still_refuses_an_undeclared_one():
    row = {"platforms": ["android"], "web_fallback": "browser push", "added": "2026-12-20"}
    android = {"capabilities": [], "conditional": {"native-push": "only with google-services.json"}}
    assert ledger_errors({"native-push": row}, {"android": android}) == set()
    assert ledger_errors({"native-push": row}, {"android": {"capabilities": []}}) == {
        "native-push: android fixture does not declare it"}

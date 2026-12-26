"""`tools/railway_stored_settings.py`: Railway's stored settings must equal the config files.

On 2026-12-01 Railway stops reading `railway.json` / `railway.toml`; from then a service runs on
what Railway has stored for it. These tests need no Railway. They pin:

  * the comparison (what counts as "the same", and that each kind of difference is reported);
  * the update the tool would store for a config file;
  * that EVERY key in the repo's real config files is one the tool can store. This is the rail
    that matters day to day: add a key to `railway.web.json` that the tool does not know, and
    this fails, instead of the key being merged and never reaching Railway.

Mutation proof (run before calling these done):
    1. `differences` ignores watchPatterns            -> test_each_kind_of_difference_is_reported RED
    2. `stored_replicas` returns the first region only -> test_replicas_are_counted_across_regions RED
    3. `to_update` writes builder "DOCKERFILE"         -> test_a_dockerfile_build_is_stored_as_its_path RED
    4. `to_update` skips unknown keys silently         -> test_a_setting_the_tool_cannot_store_is_refused RED
    5. "flow-worker" removed from SERVICES             -> test_the_three_services_built_from_a_file_are_listed RED

The per-service selector (`--service`, 2026-11-19). Mutation proof:
    6. `apply` with no service falls through to every service (refusal removed)
                                                      -> test_apply_without_a_service_refuses_before_touching_railway RED
    7. `apply` loops over SERVICES instead of the chosen ones
                                                      -> test_apply_writes_only_the_named_services RED
    8. `check` loops over SERVICES instead of the chosen ones
                                                      -> test_check_covers_only_the_named_services RED
    9. `selected` drops an unknown name instead of refusing it
                                                      -> test_an_unknown_service_is_refused_not_passed RED
   10. `main` drops `--service` on the way to `apply` -> test_the_command_line_passes_the_services_through RED

The streaming services' files equal what Railway stores for them (owner decision 2026-11-19). Mutation proof:
   11. `"builder": "NIXPACKS"` put back in railway.ingest.json
                                                      -> test_the_stream_services_files_change_nothing_but_watch_paths
                                                         and test_the_stream_services_files_name_no_builder RED
   12. `"builder": "RAILPACK"` put in railway.edge.json (equal to the stored value)
                                                      -> test_the_stream_services_files_name_no_builder RED
   13. `"drainingSeconds": 10` put back in railway.edge.json
                                                      -> test_the_stream_services_files_change_nothing_but_watch_paths RED
"""
from __future__ import annotations

import copy
import json
import os

import pytest

from tools import railway_stored_settings as rss

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

WEB_FILE = {
    "$schema": "https://railway.app/railway.schema.json",
    "build": {"builder": "DOCKERFILE", "dockerfilePath": "Dockerfile.web",
              "watchPatterns": ["api/**", "app/**", "Dockerfile.web"]},
    "deploy": {"numReplicas": 1, "drainingSeconds": 30, "healthcheckPath": "/api/health",
               "healthcheckTimeout": 600, "restartPolicyType": "ALWAYS"},
}
#: What Railway returns for a service whose stored settings match WEB_FILE (shape measured 2026-11-14).
WEB_STORED = {
    "build": {"buildEnvironment": "V3", "builder": "DOCKERFILE", "dockerfilePath": "Dockerfile.web",
              "watchPatterns": ["app/**", "Dockerfile.web", "api/**"]},
    "deploy": {"drainingSeconds": 30, "healthcheckPath": "/api/health", "healthcheckTimeout": 600,
               "ipv6EgressEnabled": False, "multiRegionConfig": {"us-east4-eqdc4a": {"numReplicas": 1}},
               "restartPolicyType": "ALWAYS", "runtime": "V2", "startCommand": "", "useLegacyStacker": False},
}
WORKER_FILE = {
    "build": {"builder": "NIXPACKS", "buildCommand": "pip install -r requirements.txt"},
    "deploy": {"startCommand": "exec python -m api.worker_main", "drainingSeconds": 30,
               "healthcheckPath": "/api/health", "healthcheckTimeout": 600, "restartPolicyType": "ALWAYS"},
}


# ── the comparison ────────────────────────────────────────────────────────────

def test_matching_settings_report_no_difference():
    """Watch paths in another order, and settings Railway stores that the file never mentions
    (runtime, IPv6, the per-region layout), are not differences."""
    assert rss.differences(WEB_FILE, WEB_STORED) == []


@pytest.mark.parametrize("section,key,value", [
    ("build", "builder", "RAILPACK"),
    ("build", "dockerfilePath", None),
    ("build", "watchPatterns", ["api/**", "app/**"]),
    ("build", "watchPatterns", []),
    ("deploy", "healthcheckPath", None),
    ("deploy", "healthcheckPath", "/internal/health"),
    ("deploy", "healthcheckTimeout", 300),
    ("deploy", "restartPolicyType", "ON_FAILURE"),
    ("deploy", "drainingSeconds", None),
])
def test_each_kind_of_difference_is_reported(section, key, value):
    stored = copy.deepcopy(WEB_STORED)
    stored[section][key] = value
    found = rss.differences(WEB_FILE, stored)
    assert len(found) == 1 and found[0].startswith(f"{section}.{key}:"), found


def test_a_service_with_nothing_stored_differs_on_every_file_setting():
    """flow-worker on 2026-11-14: no start command, no health check, nothing."""
    found = rss.differences(WORKER_FILE, {"build": {"builder": "RAILPACK"}, "deploy": {}})
    assert len(found) == 7 and any(line.startswith("deploy.startCommand:") and "nothing" in line for line in found)


def test_replicas_are_counted_across_regions():
    stored = copy.deepcopy(WEB_STORED)
    assert rss.stored_replicas(stored["deploy"]) == 1
    stored["deploy"]["multiRegionConfig"] = {"us-east4-eqdc4a": {"numReplicas": 1}, "europe-west4": {"numReplicas": 1}}
    assert rss.stored_replicas(stored["deploy"]) == 2
    assert [d for d in rss.differences(WEB_FILE, stored) if d.startswith("deploy.numReplicas:")]


# ── the update ────────────────────────────────────────────────────────────────

def test_a_dockerfile_build_is_stored_as_its_path():
    """Railway's update call has no builder named DOCKERFILE: a stored Dockerfile path selects it."""
    update = rss.to_update(WEB_FILE)
    assert "builder" not in update and update["dockerfilePath"] == "Dockerfile.web"
    assert update == {"dockerfilePath": "Dockerfile.web", "watchPatterns": ["api/**", "app/**", "Dockerfile.web"],
                      "drainingSeconds": 30, "healthcheckPath": "/api/health", "healthcheckTimeout": 600,
                      "restartPolicyType": "ALWAYS"}


def test_a_named_builder_and_the_start_command_are_stored():
    update = rss.to_update(WORKER_FILE)
    assert update["builder"] == "NIXPACKS"
    assert update["startCommand"] == "exec python -m api.worker_main"
    assert update["buildCommand"] == "pip install -r requirements.txt"


@pytest.mark.parametrize("config", [
    {"deploy": {"somethingRailwayAddsNextYear": 1}},
    {"build": {"builder": "DOCKERFILE"}},                 # a Dockerfile build with no path
    {"build": {"builder": "BUILDPACKS"}},
    {"environments": {"production": {}}},
])
def test_a_setting_the_tool_cannot_store_is_refused(config):
    with pytest.raises(rss.UnknownSetting):
        rss.to_update(config)


# ── the repo's real files ─────────────────────────────────────────────────────

def test_the_three_services_built_from_a_file_are_listed():
    assert rss.SERVICES == {"web": "railway.web.json", "worker": "railway.json", "flow-worker": "railway.json",
                            "stream-ingest": "railway.ingest.json", "stream-edge": "railway.edge.json",
                            "pine-runtime": "services/pine_runtime/railway.json",
                            "econ-ingest": "railway.econ.json", "bars-api": "railway.bars.json"}


def test_the_bars_api_file_is_the_shared_file_with_a_pip_only_build():
    """bars-api runs `python -m api.bars_api_main` through the shared start-command selector and never serves
    the frontend. Its file may differ from `railway.json` in TWO places, both in its build: the build command,
    which installs the Python requirements and builds nothing else, and its watch paths (2026-12-12), which
    `tests/test_bars_api_closure.py` pins to the files bars-api can run. Any other drift (a start command, a
    health check, a restart policy changed in one file only) would make bars-api start or be checked unlike
    its file's twin."""
    shared = rss.load_config("railway.json", ROOT)
    bars = rss.load_config(rss.SERVICES["bars-api"], ROOT)
    assert bars["build"]["buildCommand"] == "pip install -r requirements.txt"
    assert "npm" not in bars["build"]["buildCommand"]
    assert "watchPatterns" not in shared["build"], "railway.json is shared: it must never carry watch paths"
    twin = copy.deepcopy(bars)
    twin["build"]["buildCommand"] = shared["build"]["buildCommand"]
    twin["build"].pop("watchPatterns")
    assert twin == shared, "railway.bars.json drifted from railway.json beyond its build command and watch paths"
    update = rss.to_update(bars)
    assert "exec python -m api.bars_api_main" in update["startCommand"]
    assert update["watchPatterns"] == bars["build"]["watchPatterns"], "--apply must store the computed list"


def test_the_econ_ingest_file_stores_its_start_command_restart_health_and_draining():
    """2026-11-30: econ-ingest's STORED settings differed from railway.econ.json (restart ON_FAILURE,
    health timeout and draining unset). `--apply --service econ-ingest` must carry all four, and the
    start command it stores is the service's own entrypoint, never the shared railway.json selector."""
    update = rss.to_update(rss.load_config(rss.SERVICES["econ-ingest"], ROOT))
    assert update["startCommand"] == "python -m api.econ_main"
    assert update["restartPolicyType"] == "ALWAYS"
    assert update["healthcheckPath"] == "/api/health" and update["healthcheckTimeout"] == 600
    assert update["drainingSeconds"] == 30
    # what Railway had stored, read 2026-11-30 (serviceInstance + the last deployment's manifest, no variables)
    measured = {"build": {"builder": "RAILPACK", "buildCommand": None,
                          "watchPatterns": ["__econ_service_pinned_never_matches__/**"]},
                "deploy": {"startCommand": "python -m api.econ_main", "restartPolicyType": "ON_FAILURE",
                           "restartPolicyMaxRetries": 10, "healthcheckPath": "/api/health",
                           "healthcheckTimeout": None, "drainingSeconds": None}}
    assert "builder" not in update and "buildCommand" not in update and "watchPatterns" not in update, \
        "the file names no build: --apply must never change how econ-ingest builds or what restarts it"
    diff = rss.differences(rss.load_config("railway.econ.json", ROOT), measured)
    assert sorted(d.split(":")[0] for d in diff) == ["deploy.drainingSeconds", "deploy.healthcheckTimeout",
                                                     "deploy.restartPolicyType"], diff


def test_the_pine_runtime_file_stores_its_dockerfile_health_check_and_watch_paths():
    """Track 6: a new service reads no config file, so these three are what `--apply` must carry,
    or the service builds with Railway's default builder and is never health-checked."""
    update = rss.to_update(rss.load_config(rss.SERVICES["pine-runtime"], ROOT))
    assert update["dockerfilePath"] == "services/pine_runtime/Dockerfile"
    assert update["healthcheckPath"] == "/health", "liveness only: never /ready (the canary) and never /api/ready"
    assert "services/pine_runtime/**" in update["watchPatterns"]
    assert "app/src/components/chart/engine/**" in update["watchPatterns"]
    assert "builder" not in update and "startCommand" not in update, "the Dockerfile's CMD starts it"


@pytest.mark.parametrize("service,name", sorted(rss.SERVICES.items()))
def test_every_setting_in_the_real_config_files_can_be_stored(service, name):
    config = rss.load_config(name, ROOT)
    update = rss.to_update(config)                        # raises UnknownSetting on a key with no stored field
    assert update, f"{name} produced an empty update: the reader has gone blind"
    supplied = {(s, k) for s in ("build", "deploy") for k in (config.get(s) or {})}
    covered = {pair for pair, field in rss.STORED_FIELD.items() if field in update}
    covered |= {("build", "builder"), ("deploy", "numReplicas")} & supplied
    assert supplied == covered, f"{name}: supplied by the file but not carried: {sorted(supplied - covered)}"


def test_the_worker_services_keep_a_start_command_and_the_main_server_keeps_its_dockerfile():
    """The two losses that would have hurt most on the day Railway stops reading these files."""
    assert "exec python -m api.flow_worker_main" in rss.to_update(rss.load_config("railway.json", ROOT))["startCommand"]
    assert rss.to_update(rss.load_config("railway.web.json", ROOT))["dockerfilePath"] == "Dockerfile.web"


#: What Railway had STORED for the two streaming services, read 2026-11-19 with
#: `railway config pull --json --variables unmanaged` (no variable values), watch paths left out.
#: Both services were created by hand and have never read a config file (every deployment:
#: `configFile` null, `fileServiceManifest` {}). These are the settings they really run on.
STREAM_STORED = {
    "stream-ingest": {
        "build": {"buildCommand": "pip install -r requirements.txt", "buildEnvironment": "V3", "builder": "RAILPACK"},
        "deploy": {"drainingSeconds": 15, "healthcheckPath": "/api/health", "healthcheckTimeout": 120,
                   "ipv6EgressEnabled": False, "multiRegionConfig": {"us-east4-eqdc4a": {"numReplicas": 1}},
                   "overlapSeconds": 0, "restartPolicyType": "ALWAYS", "runtime": "V2",
                   "startCommand": "python -m api.stream_ingest_main", "useLegacyStacker": False},
    },
    "stream-edge": {
        "build": {"buildEnvironment": "V3", "builder": "RAILPACK"},
        "deploy": {"healthcheckPath": "/healthz", "ipv6EgressEnabled": False,
                   "multiRegionConfig": {"us-east4-eqdc4a": {"numReplicas": 1}}, "restartPolicyType": "ALWAYS",
                   "runtime": "V2", "startCommand": "python -m api.stream_edge_main", "useLegacyStacker": False},
    },
}


@pytest.mark.parametrize("service", sorted(STREAM_STORED))
def test_the_stream_services_files_change_nothing_but_watch_paths(service):
    """Owner decision 2026-11-19: the two live streaming services' files say what those services
    really run on, so `--apply --service <it>` can change ONLY watch paths, never how it builds
    or deploys. Every other setting the file supplies must equal the stored value."""
    config = rss.load_config(rss.SERVICES[service], ROOT)
    stored = copy.deepcopy(STREAM_STORED[service])
    stored["build"]["watchPatterns"] = config["build"]["watchPatterns"]
    assert rss.differences(config, stored) == [], f"{service}: the file would change a stored setting"
    assert "watchPatterns" in rss.to_update(config)


@pytest.mark.parametrize("service", sorted(STREAM_STORED))
def test_the_stream_services_files_name_no_builder(service):
    """Railway STORES `RAILPACK` for both, yet both build with nixpacks-v1.41.0 and /nixpacks.toml
    (build log of the last successful deployment, 2026-11-19: "using build driver nixpacks-v1.41.0").
    `tx-recap`, also stored `RAILPACK`, builds with railpack-v0.43.0. So which builder a stored value
    yields is not settled, and writing either name could change how a live service builds: the file
    names none, so `--apply` never writes one."""
    config = rss.load_config(rss.SERVICES[service], ROOT)
    assert "builder" not in (config.get("build") or {})
    assert "builder" not in rss.to_update(config)


# ── the tool's own answers ────────────────────────────────────────────────────

def test_self_check_passes():
    lines = []
    assert rss.self_check(lines.append) == 0, lines


def _patched(monkeypatch, stored):
    monkeypatch.setattr(rss, "read_stored", lambda cwd=None: stored)


def _real_stored() -> dict:
    """Stored settings that match the repo's real files, built the way Railway returns them."""
    out = {}
    for service, name in rss.SERVICES.items():
        config = rss.load_config(name, ROOT)
        deploy = dict(config.get("deploy") or {})
        replicas = deploy.pop("numReplicas", 1)
        deploy["multiRegionConfig"] = {"us-east4-eqdc4a": {"numReplicas": replicas}}
        out[service] = {"build": dict(config.get("build") or {}), "deploy": deploy}
    return out


def test_check_exits_0_same_1_different_2_could_not_tell(monkeypatch):
    lines = []
    _patched(monkeypatch, _real_stored())
    assert rss.check(lines.append, root=ROOT) == 0

    drifted = _real_stored()
    drifted["flow-worker"]["deploy"]["startCommand"] = ""
    _patched(monkeypatch, drifted)
    lines.clear()
    assert rss.check(lines.append, root=ROOT) == 1
    assert any("deploy.startCommand" in line for line in lines)

    def unreachable(cwd=None):
        raise rss.Inconclusive("this Railway CLI is too old")
    monkeypatch.setattr(rss, "read_stored", unreachable)
    lines.clear()
    assert rss.check(lines.append, root=ROOT) == 2 and lines[0].startswith("INCONCLUSIVE")

    missing = _real_stored()
    del missing["worker"]
    _patched(monkeypatch, missing)
    assert rss.check(lambda *_: None, root=ROOT) == 2     # a missing service is "could not tell", never "same"


def test_apply_stores_only_what_differs_and_then_checks(monkeypatch):
    state = _real_stored()
    state["worker"]["deploy"]["healthcheckPath"] = "/internal/health"
    sent = []
    monkeypatch.setattr(rss, "read_stored", lambda cwd=None: copy.deepcopy(state))
    monkeypatch.setattr(rss, "service_ids", lambda cwd=None: ({"web": "w", "worker": "k", "flow-worker": "f"}, "env"))

    def store(service_id, environment_id, update, cwd=None):
        sent.append((service_id, environment_id, json.loads(json.dumps(update))))
        state["worker"]["deploy"]["healthcheckPath"] = update["healthcheckPath"]
    monkeypatch.setattr(rss, "store", store)

    lines = []
    assert rss.apply(lines.append, root=ROOT, services=["web", "worker", "flow-worker"]) == 0
    assert [(s, e) for s, e, _ in sent] == [("k", "env")], "only the service that differed is written"
    assert sent[0][2]["healthcheckPath"] == "/api/health"
    assert any("do not deploy" in line for line in lines)


# ── the per-service selector ──────────────────────────────────────────────────

def _no_railway(monkeypatch):
    """Every Railway door raises: a test using this proves nothing reached Railway."""
    def forbidden(*_a, **_k):
        raise AssertionError("Railway was called")
    for name in ("read_stored", "service_ids", "store"):
        monkeypatch.setattr(rss, name, forbidden)


@pytest.mark.parametrize("services", [None, []])
def test_apply_without_a_service_refuses_before_touching_railway(monkeypatch, services):
    """A bare `--apply` would write every service whose stored settings differ, including ones
    nobody named (on 2026-11-19: stream-ingest and stream-edge). It must refuse, and refuse first."""
    _no_railway(monkeypatch)
    lines = []
    assert rss.apply(lines.append, root=ROOT, services=services) == 2
    assert lines and lines[0].startswith("REFUSED") and "--service" in lines[0]


def test_apply_writes_only_the_named_services(monkeypatch):
    state = _real_stored()
    state["worker"]["deploy"]["healthcheckPath"] = "/internal/health"
    state["stream-edge"]["build"]["watchPatterns"] = ["api/stream_edge_main.py"]   # differs too, but is not named
    assert rss.differences(rss.load_config("railway.edge.json", ROOT), state["stream-edge"]), \
        "the unnamed service must really differ, or this test proves nothing about skipping it"
    sent = []
    monkeypatch.setattr(rss, "read_stored", lambda cwd=None: copy.deepcopy(state))
    monkeypatch.setattr(rss, "service_ids", lambda cwd=None: (
        {"web": "w", "worker": "k", "flow-worker": "f", "stream-ingest": "i", "stream-edge": "e"}, "env"))

    def store(service_id, environment_id, update, cwd=None):
        sent.append(service_id)
        state["worker"]["deploy"]["healthcheckPath"] = update["healthcheckPath"]
    monkeypatch.setattr(rss, "store", store)

    lines = []
    assert rss.apply(lines.append, root=ROOT, services=["worker"]) == 0, lines
    assert sent == ["k"], "a service that was not named is never written, even when it differs"
    assert not any("stream-edge" in line for line in lines), "the closing check covers the named service only"


def test_check_covers_only_the_named_services(monkeypatch):
    drifted = _real_stored()
    drifted["flow-worker"]["deploy"]["startCommand"] = ""
    _patched(monkeypatch, drifted)
    lines = []
    assert rss.check(lines.append, root=ROOT, services=["web"]) == 0
    assert [line for line in lines if "flow-worker" in line] == []
    assert lines[-1].endswith("(only web)")
    lines.clear()
    assert rss.check(lines.append, root=ROOT, services=["web", "flow-worker", "web"]) == 1
    assert sum(1 for line in lines if line.split()[1:2] == ["web"]) == 1, "a repeated name is compared once"
    assert rss.check(lambda *_: None, root=ROOT) == 1, "no --service still compares every service"


def test_an_unknown_service_is_refused_not_passed(monkeypatch):
    """A typo must never read as "nothing differs"."""
    _no_railway(monkeypatch)
    with pytest.raises(ValueError):
        rss.selected(["webb"])
    lines = []
    assert rss.check(lines.append, root=ROOT, services=["webb"]) == 2 and lines[0].startswith("REFUSED")
    assert rss.apply(lines.append, root=ROOT, services=["web", "webb"]) == 2
    assert list(rss.selected(["stream-edge", "web"])) == ["web", "stream-edge"], "SERVICES order, not argument order"


def test_the_command_line_passes_the_services_through(monkeypatch):
    calls = []
    monkeypatch.setattr(rss, "check", lambda services=None, **_: calls.append(("check", services)) or 0)
    monkeypatch.setattr(rss, "apply", lambda services=None, **_: calls.append(("apply", services)) or 0)
    rss.main(["--service", "web", "--service", "stream-edge"])
    rss.main(["--apply", "--service", "worker"])
    rss.main([])
    assert calls == [("check", ["web", "stream-edge"]), ("apply", ["worker"]), ("check", None)]
    with pytest.raises(SystemExit) as exc:
        rss.main(["--service", "nope"])
    assert exc.value.code == 2


def test_a_bare_apply_on_the_command_line_refuses(monkeypatch):
    """Through `main`, with every Railway door patched to raise: nothing real is ever called."""
    _no_railway(monkeypatch)
    assert rss.main(["--apply"]) == 2


# ─────────────────────────────────────────────────────────────────────────────
# A SETTING THE READ CANNOT SEE IS INCONCLUSIVE, NOT A DIFFERENCE  (2026-12-26)
# ─────────────────────────────────────────────────────────────────────────────

def test_a_setting_the_read_cannot_supply_is_not_reported_as_a_difference():
    """`numReplicas` is not on `ServiceInstance` in the schema this CLI talks to.

    Reading it back as absent and calling that a difference would have `--apply`
    write a setting from a reading that never happened.
    """
    cfg = {"deploy": {"numReplicas": 1}}
    assert rss.unreadable_keys(cfg, {"deploy": {}}) == ["deploy.numReplicas"]


def test_a_reader_that_CAN_supply_it_is_still_compared():
    """⛔ The guard must not blind the tool to real drift when the value is readable."""
    cfg = {"deploy": {"numReplicas": 1}}
    assert rss.unreadable_keys(cfg, {"deploy": {"numReplicas": 4}}) == []
    assert rss.unreadable_keys(cfg, {"deploy": {"numReplicas": 1}}) == []
    # per-region is how Railway actually stores it, and stored_replicas reads that
    assert rss.unreadable_keys(cfg, {"deploy": {"multiRegionConfig": {"us-west": {"numReplicas": 2}}}}) == []
    # and the drift is then reported for real
    assert rss.differences(cfg, {"deploy": {"numReplicas": 4}})


def test_a_file_that_never_declares_it_is_never_blind():
    assert rss.unreadable_keys({"deploy": {"startCommand": "x"}}, {"deploy": {}}) == []
    assert rss.unreadable_keys({}, {}) == []


def test_the_read_query_asks_for_no_variable_values():
    """The old read passed `--variables unmanaged` to keep values out. The GraphQL
    read must not reintroduce them by selecting a variables field."""
    assert "variable" not in rss.READ.lower()
    for field in ("builder", "watchPatterns", "startCommand", "restartPolicyType"):
        assert field in rss.READ

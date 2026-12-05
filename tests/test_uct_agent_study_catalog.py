"""S1: the study dataset catalog and the schema-only `catalog.describe` kind (docs/agent/DATA_CATALOG.md).

AUDIT 2026-11-28 conditions covered here:
  * D1   the door census: `policy.project_for_model` is the only builder of model-facing study output (AST), with a
         source mutant that leaks a row count at `none` and a kinds mutant that builds its own text; both must fail.
  * Q-A3 no number in describe / index output except start YEARS and numerals inside the source registries' own keys
         and labels (definitional, e.g. a moving-average length), byte-equal to the code registry; pure function of
         the registry (five invented data worlds give identical output; a registry change shows only where it is).
  * IC-7 default-deny: a missing / unknown policy entry is `none`, and `none` projects a handle to `{type}` only.
  * D2   cross-user: a user not on the allowlist is refused even on another user's turn id; no per-user content.
  * D7   dark by default per kind and admin-only; arming is not done here.
  * 0 vendor calls on the request path (network blocked; provider_calls 0), and value-free logs.
Plus the design §1.5 per-dataset conformance suite and the completeness report against the 162-row inventory.
"""
from __future__ import annotations

import ast
import inspect
import json
import re
import socket
from pathlib import Path

import pytest

from api.services.uct_agent.marketdata import envelope as env
from api.services.uct_agent.marketdata import gateway as gw
from api.services.uct_agent.study import catalog, kinds as skinds, policy

#: UCT_AGENT_STUDY_DATASETS fails closed; this module's subject is the schema, so every dataset is listed by name
#: (the list's own narrowing is below; the access control is pinned in test_uct_agent_study_dataset_acl.py)
from tests._study_fixtures import study_datasets_listed  # noqa: F401 — fixture used by name
pytestmark = pytest.mark.usefixtures("study_datasets_listed")

REPO = Path(__file__).resolve().parents[1]
STUDY_DIR = REPO / "api" / "services" / "uct_agent" / "study"
INVENTORY = json.loads((REPO / "tests" / "fixtures" / "study_inventory_2026_11_28.json").read_text(encoding="utf-8"))["rows"]
KIND = skinds.KIND

ENVS = (gw.DATA_ENV, gw.SCAN_ENV, gw.ISOLATED_ENV, gw.ISOLATED_KINDS_ENV, gw.KINDS_ENV, skinds.STUDY_ENV,
        skinds.STUDY_USERS_ENV, catalog.DATASETS_ENV, "UCT_AGENT_MEMBERS_ENABLED", "ECON_SERVING_SOURCE",
        "FUNDAMENTALS_PIT_ENABLED", "FUNDAMENTALS_PIT_SOURCE", "MCAP_PIT_ENABLED", "MCAP_PIT_SOURCE", "UCT_AGENT_KNOWLEDGE")


@pytest.fixture(autouse=True)
def _clean(monkeypatch):
    for name in ENVS:
        monkeypatch.delenv(name, raising=False)
    gw._reset_for_test(None)
    catalog._reset_for_test(None)
    yield
    gw._reset_for_test(None)
    catalog._reset_for_test(None)


def _arm(monkeypatch, users="7"):
    monkeypatch.setenv(gw.DATA_ENV, "1")
    monkeypatch.setenv(gw.KINDS_ENV, KIND)
    monkeypatch.setenv(skinds.STUDY_ENV, "1")
    monkeypatch.setenv(skinds.STUDY_USERS_ENV, users)


def _read(params=None, user=7, turn="t-1", role="admin"):
    return gw.read(KIND, params or {}, user_id=user, turn_id=turn, purpose="answer", role=role)


def _queryable():
    r = catalog.registry()
    return [i for i in r.ids() if r.get(i).grain != "card"]


def _projected(ids=None, match=None):
    return policy.project_for_model("catalog.describe", catalog.describe(ids, match))


def _all_outputs():
    """Every describe output the catalog can give without a match, plus some narrowed ones, plus the index."""
    outs = [_projected()]
    outs += [_projected([i]) for i in catalog.registry().ids()]
    outs += [_projected(["breadth.daily"], "sma"), _projected(["price.daily", "screener.snapshot"], "pct"),
             _projected(["nope.dataset"])]
    return outs


# ── data functions the catalog must never touch (poisoned / invented worlds) ──────────────────────────────────

DATA_FUNCS = (
    ("api.services.breadth_symbols", "availability"), ("api.services.breadth_symbols", "build_breadth_bars"),
    ("api.services.market_intel.breadth_reads", "sealed_series"), ("api.services.market_intel.breadth_reads", "read"),
    ("api.services.market_intel.breadth_reads", "latest_finalized"),
    ("api.services.market_intel.price_reads", "daily_closes"), ("api.services.market_intel.price_reads", "daily_open_close"),
    ("api.services.market_intel.series_adapters", "load"), ("api.services.market_indicators.series", "cot_observations"),
    ("api.services.screener.query", "run_scan"), ("api.services.screener.query", "preview_count"),
    ("api.services.screener.query", "coverage_for"),
)


def _patch_data(monkeypatch, fn):
    import importlib
    for mod, attr in DATA_FUNCS:
        m = importlib.import_module(mod)
        assert callable(getattr(m, attr, None)), f"{mod}.{attr} moved: update DATA_FUNCS"
        monkeypatch.setattr(m, attr, fn)


def _raise(*_a, **_k):
    raise AssertionError("the catalog read a data store")


# ── §1.5 per-dataset conformance (runs over EVERY registered dataset automatically) ───────────────────────────

def test_describe_reads_no_data_every_loader_patched_to_raise(monkeypatch):
    _patch_data(monkeypatch, _raise)
    for out in _all_outputs():
        assert "datasets" in out or "refusal" in out
    assert catalog.index_text()


@pytest.mark.parametrize("ds_id", [pytest.param(i, id=i) for i in catalog.registry().ids()])
def test_every_dataset_conforms(ds_id):
    import importlib
    s = catalog.registry().get(ds_id)
    v = catalog.dataset_view(s)
    assert s.freshness["md1"] in catalog.MD1_FRESHNESS and s.freshness["basis"] in catalog.BASES
    # licensing: a row exists, else every field is display:false
    cls = catalog.licensing_class(s.source)
    assert cls in ("A", "LA", "R", "U", "X", "inherited", "per_field")
    for f in v["fields"]:
        assert f["display"] == (catalog.licensing_class(f["_source"]) in catalog.DISPLAY_CLASSES)
    # gates resolve to known kinds / flags
    names = set(gw.registry().names())
    for g in s.gate:
        assert (g.startswith("kind:") and g[5:] in names) or g == "scan" or g.startswith(("flag:", "envin:", "enveq:")), g
    # the loader is a real callable, resolved by path only
    if s.loader:
        mod, _, attr = s.loader.rpartition(".")
        assert callable(getattr(importlib.import_module(mod), attr))
    elif s.grain != "card":
        pytest.fail(f"{ds_id} has no loader")
    # no field duplicates a hidden key; keys unique; no RS kin (O-2)
    from api.services.uct_agent.scan import hidden
    keys = [f.key for f in s.fields()]
    assert len(keys) == len(set(keys))
    assert not set(keys) & hidden.hidden_keys()
    assert all(getattr(f, "group", None) != "relative_strength" for f in s.fields())
    assert set(s.inventory_rows) <= set(range(1, 163))


def test_a_drifted_index_names_the_registry_and_the_exact_command():
    pinned = (REPO / catalog.INDEX_PIN).read_text(encoding="utf-8")
    assert catalog.index_drift(pinned) == []
    lines = pinned.rstrip("\n").split("\n")
    moved = "\n".join(x.replace("pct_above_5sma", "pct_above_6sma") if x.startswith("breadth.daily") else x for x in lines)
    msg = catalog.index_drift_message(moved)
    assert "breadth.daily: derived from api.services.market_intel.breadth_reads.SLICE1_METRICS" in msg
    assert "python -m api.services.uct_agent.study.catalog --write-index" in msg
    cards = "\n".join(x for x in lines if not x.startswith("cards bars:"))
    assert catalog.index_drift(cards) == [("card:bars", "api.services.uct_agent.marketdata.gateway.REGISTRARS (gateway.describe kinds)")]
    assert catalog.index_drift(pinned + "screener.retired · table\n") == [
        ("screener.retired", "a dataset that is no longer registered (DATASET_REGISTRARS)")]


def test_registration_refuses_numbers_in_authored_text_and_duplicates():
    r = catalog.CatalogRegistry()
    good = dict(id="x.y", family="x", title="A title", grain="series", keys=(), fields=lambda: [], alignment="session",
                history=lambda: {"since_year": None}, cadence="daily", freshness={"md1": "periodic", "basis": "final"},
                source=("massive", "bars"), member_source_name="UCT", derived_from="a.registry",
                known_after_close=False)            # the knowability rail: every non-card dataset declares it
    r.register(catalog.DatasetSpec(**good))
    with pytest.raises(ValueError):
        r.register(catalog.DatasetSpec(**good))
    for k, bad in (("title", "Top 5 movers"), ("cadence", "every 15 minutes"), ("member_source_name", "UCT 20"),
                   ("derived_from", "")):
        with pytest.raises(ValueError):
            catalog.CatalogRegistry().register(catalog.DatasetSpec(**{**good, k: bad}))


def test_the_registry_is_derived_from_its_sources():
    from api.services import breadth_metrics as bm
    from api.services.market_intel import breadth_reads as br, series_adapters as sa
    from api.services.screener import filters
    from api.services.uct_agent.scan import hidden
    r = catalog.registry()
    from api.services.uct_agent.study.datasets import breadth as dsb
    from api.services.uct_agent.study import series as S
    # breadth thrust (P3): the SLICE1 metrics, then the fields study/series.py derives from two of them
    assert [f.key for f in r.get("breadth.daily").fields()] == list(br.SLICE1_METRICS) + list(S.DERIVED_BREADTH)
    assert [f.key for f in dsb.DERIVED] == list(S.DERIVED_BREADTH)
    assert {"advancing", "declining"} <= set(br.SLICE1_METRICS)
    n = len(br.SLICE1_METRICS)
    assert [f.label for f in r.get("breadth.daily").fields()][:n] == [bm.get(m)["name"] for m in br.SLICE1_METRICS]
    assert {f.key for f in r.get("price.daily").fields()} >= set(sa._TECH)
    want = [x["key"] for x in filters.field_catalog() if x["key"] not in hidden.hidden_keys() and not x.get("agent_omit")
            and x.get("category") != "relative_strength"]
    assert [f.key for f in r.get("screener.snapshot").fields()] == want
    assert {f.key for f in r.get("econ.series").fields()} == set(sa.research_catalog()["econ"]["fields"]["symbol"])
    # every gateway kind except the study layer's own is a card
    cards = {i[len("card:"):] for i in r.ids() if i.startswith("card:")}
    assert cards == {n for n in gw.registry().names() if not n.startswith(("catalog.", "study."))}


# ── completeness against the inventory (reporting, pinned) ────────────────────────────────────────────────────

def test_catalog_coverage_against_the_inventory():
    assert len(INVENTORY) == 162 and [r["row"] for r in INVENTORY] == list(range(1, 163))
    cov = catalog.coverage(INVENTORY)
    print(f"\nS1 catalog coverage: {len(cov['queryable'])} queryable + {len(cov['card_only'])} card-only = "
          f"{len(cov['queryable']) + len(cov['card_only'])} of {cov['total']} inventory rows; "
          f"{len(cov['uncovered'])} uncovered; fields {catalog.field_counts()}")
    # row 18 (financial statements) became queryable with fundamentals.quarterly / .annual (it was card-only);
    # row 71 became queryable with analogs.breadth (S7; it was card-only). Union of both: 12 queryable, 75 card-only.
    assert cov["queryable"] == [1, 18, 21, 22, 23, 28, 58, 66, 71, 103, 110, 128]
    assert len(cov["card_only"]) == 75 and len(cov["uncovered"]) == 75
    # every row the Agent serves today (A-vis / A-iso) is reachable through the catalog
    served = [r["row"] for r in INVENTORY if r["status"] in ("A-vis", "A-iso")]
    assert not set(served) & set(cov["uncovered"])
    # every kind the inventory names that is registered is a card
    cards = {i[len("card:"):] for i in catalog.registry().ids() if i.startswith("card:")}
    named = {k for r in INVENTORY for k in r["kinds"]}
    assert named <= cards


def test_the_index_is_pinned_so_every_diff_is_reviewed():
    pinned = (REPO / catalog.INDEX_PIN).read_text(encoding="utf-8").rstrip("\n")
    assert catalog.index_text() == pinned, catalog.index_drift_message(pinned)
    assert len(catalog.index_text()) <= 4800          # about 1,200 tokens (design §1.4)


# ── AUDIT Q-A3: no numbers, pure function of the registry ───────────────────────────────────────────────────────

FREE_TEXT = frozenset({"title", "cadence", "member_source", "family", "refusal", "licensing", "basis", "md1", "grain",
                       "alignment", "type", "model"})
YEAR_KEYS = frozenset({"since_year"})


def _registry_strings() -> set:
    """Every string the code registries supply (ids, keys, enums, labels, units, domains, groups, params)."""
    out: set = set()
    r = catalog.registry()
    for i in r.ids():
        s = r.get(i)
        out.add(i)
        if i.startswith("card:"):
            fam, _, rest = i[5:].partition(".")
            out.update({i[5:], fam, rest})
        for k in s.keys:
            out.add(k["name"])
            out.update(k.get("enum") or ())
            if k.get("type"):
                out.add(k["type"])
        for f in s.fields():
            out.update(x for x in (f.key, f.label, f.unit, f.domain, getattr(f, "group", None)) if x)
            out.update(f.enum or ())
            out.update(f.params or ())
    return out


def _numbers_violations(obj, allowed: set, parent: str = "") -> list:
    bad = []
    if isinstance(obj, dict):
        for k, v in obj.items():
            if k == "since_year_by_key" and isinstance(v, dict):
                bad += [f"{k}.{kk}={vv}" for kk, vv in v.items() if not (isinstance(vv, int) and 1900 <= vv <= 2100)]
                bad += _numbers_violations(list(v), allowed, k)
                continue
            bad += _numbers_violations(v, allowed, k)
    elif isinstance(obj, list):
        for x in obj:
            bad += _numbers_violations(x, allowed, parent)
    elif isinstance(obj, bool) or obj is None:
        pass
    elif isinstance(obj, int):
        if not (parent in YEAR_KEYS and 1900 <= obj <= 2100):
            bad.append(f"{parent}={obj}")
    elif isinstance(obj, float):
        bad.append(f"{parent}={obj} (float)")
    elif isinstance(obj, str) and re.search(r"\d", obj):
        if parent in FREE_TEXT or obj not in allowed:
            bad.append(f"{parent}={obj!r}")
    return bad


def _index_violations(text: str, allowed: set) -> list:
    return [t for t in re.findall(r"[A-Za-z0-9_.%:-]+", text) if re.search(r"\d", t) and t.strip(".:") not in allowed]


def test_describe_and_index_carry_no_number_but_years_and_registry_keys():
    allowed = _registry_strings()
    for out in _all_outputs():
        assert _numbers_violations(out, allowed) == []
    assert _index_violations(catalog.index_text(), allowed) == []


def test_the_no_number_check_catches_a_planted_number():
    allowed = _registry_strings()
    out = _projected(["breadth.daily"])
    out["datasets"][0]["title"] = "Breadth, 5 sessions old"
    assert _numbers_violations(out, allowed)
    out = _projected(["breadth.daily"])
    out["datasets"][0]["fields"][0]["label"] = "Value 61.4"
    assert _numbers_violations(out, allowed)
    out = _projected(["breadth.daily"])
    out["datasets"][0]["since_year"] = 61.4
    assert _numbers_violations(out, allowed)
    assert _index_violations(catalog.index_text() + "\nbreadth.daily rows 4700", allowed)


@pytest.mark.parametrize("world", range(5))
def test_five_invented_data_worlds_give_byte_identical_output(monkeypatch, world):
    baseline = json.dumps(_all_outputs(), sort_keys=True) + catalog.index_text()
    invented = [{"us": {"first": "1999-01-04", "last": "2026-11-27", "authority": "x"}}, {"bars": [{"t": "2020-03-16", "c": 3.1}]},
                {"status": "ok", "rows": [("2008-10-10", 1.0)]}, [], None][world]
    _patch_data(monkeypatch, lambda *_a, **_k: invented)
    catalog._reset_for_test(None)
    assert json.dumps(_all_outputs(), sort_keys=True) + catalog.index_text() == baseline


def test_output_differs_only_where_the_registry_differs(monkeypatch):
    def spec(label):
        return catalog.DatasetSpec(id="t.one", family="t", title="Invented", grain="series", keys=(),
                                   fields=lambda: [catalog.FieldSpec(key="k", label=label, type="number")],
                                   alignment="session", history=lambda: {"since_year": None}, cadence="daily",
                                   freshness={"md1": "periodic", "basis": "final"}, source=("massive", "bars"),
                                   member_source_name="UCT", loader="x.y", derived_from="a.registry",
                                   known_after_close=False)
    outs = []
    for label in ("First label", "Second label"):
        r = catalog.CatalogRegistry()
        r.register(spec(label))
        catalog._reset_for_test(r)
        monkeypatch.setenv(catalog.DATASETS_ENV, "t.one")     # the list fails closed (2026-12-01): name the invented id
        outs.append(_projected(["t.one"]))
    a, b = outs
    assert a != b
    assert (a["datasets"][0]["fields"][0].pop("label"), b["datasets"][0]["fields"][0].pop("label")) == ("First label", "Second label")
    assert a == b


def test_describe_output_names_no_infrastructure():
    bad = re.compile(r"https?:|UCT_|_ENV|[A-Za-z]:\\|/[a-z_]+/|\.py\b|\.db\b|\.json\b|railway|localhost")
    for out in _all_outputs():
        assert not bad.search(json.dumps(out)), bad.search(json.dumps(out))
    assert not bad.search(catalog.index_text())


def test_describe_is_capped_at_the_model_result_limit():
    from api.services.uct_agent import turn_v2
    assert catalog.MAX_DESCRIBE_CHARS == turn_v2.MAX_RESULT_CHARS
    for out in _all_outputs():
        assert len(json.dumps(out, separators=(",", ":"), ensure_ascii=False)) <= catalog.MAX_DESCRIBE_CHARS
    big = _projected(["screener.snapshot"])
    assert big.get("truncated") is True and "fields" in big["datasets"][0]


# ── IC-7: default-deny ──────────────────────────────────────────────────────────────────────────────────────────

#: the first per-source AI_USE PR (ADR-005 amendment 2026-11-29): exactly these move, to `values`; every other stays none
RAISED = {("fmp", "fundamentals"): "values", ("sec_edgar", "fundamentals"): "values"}


def test_every_ai_use_entry_is_none_but_the_fundamentals_pair_and_unknown_sources_are_none():
    assert {k: v for k, v in policy.AI_USE.items() if v != "none"} == RAISED
    assert set(policy.AI_USE.values()) <= set(policy.LEVELS)
    for src in (None, (), ("nope", "nope"), ("massive",), "massive", 7, ("massive", "bars", "x")):
        assert policy.level_of(src) == "none"
    assert policy.min_level([]) == "none"
    assert policy.min_level([("massive", "bars"), ("nope", "x")]) == "none"


# ── ADR-005 amendment 2026-11-29: an AI_USE entry above `none` needs AUTHORITY (catalog.ai_authority) ─────────────

def _unauthorized(ai_use: dict) -> list:
    """Every AI_USE entry above `none` whose source has no AI authority (the vendor's AI row AND its own row in A/LA)."""
    return sorted(k for k, v in ai_use.items() if v != "none" and not catalog.ai_authority(k))


def test_every_ai_use_entry_above_none_has_ai_authority():
    assert _unauthorized(policy.AI_USE) == []
    assert all(catalog.ai_authority(k) for k in RAISED)


@pytest.mark.parametrize("source", [("fmp", "transcripts"), ("alphavantage", "commodities"), ("uct", "screener"),
                                    ("econ", "public_domain"), ("cftc", "cot"), ("nope", "x")])
def test_mutant_raising_an_unauthorized_source_fails_the_rail(source):
    """FMP transcripts (T-43 / ESC-11) and FRED-via-AV commodities (T-59 / ESC-15) are held by the register; UCT, econ
    and CFTC sources have no AI row yet; an unknown pair has nothing. Raising any of them must fail the rail."""
    assert not catalog.ai_authority(source)
    assert _unauthorized({**policy.AI_USE, source: "values"}) == [source]
    assert _unauthorized({**policy.AI_USE, source: "shape"}) == [source]


def test_ai_authority_needs_both_the_vendor_ai_row_and_the_source_row():
    from api.services import provider_licensing_class as plc
    assert plc.licensing_class_for("fmp", "ai_processing") == "LA"          # the vendor is authorized ...
    assert plc.licensing_class_for("fmp", "transcripts") == "R"             # ... but this data class is held
    assert catalog.ai_authority(("fmp", "fundamentals")) and not catalog.ai_authority(("fmp", "transcripts"))
    assert plc.licensing_class_for("sec_edgar", "ai_processing") == "A"
    for bad in (None, (), ("fmp",), ("fmp", "fundamentals", "x")):
        assert catalog.ai_authority(bad) is False


# ── the `rows` subject: the ONLY place a row value may leave ─────────────────────────────────────────────────────

FUND = ("fmp", "fundamentals")
BARS = ("massive", "bars")                                  # AI_USE none


def _rows_payload(n=3, extra=None):
    cols = [{"key": "symbol"}, {"key": "date"}, {"key": "revenue", "source": FUND}] + list(extra or [])
    rows = [{"symbol": f"S{i}", "date": "2025-12-31", "revenue": 1000.123456789 + i, "close": 9.5, "note": "free text"}
            for i in range(n)]
    return {"type": "table", "columns": cols, "rows": rows}


def _rows_violations(project) -> list:
    """`rows` below `values` must be EXACTLY the handle projection (no row value, no count at none)."""
    bad = []
    for level in (None, "none", "bogus", "", 3, "full", "NONE", "shape"):
        got = project("rows", _rows_payload(), level=level)
        want = project("handle", {"type": "table", "columns": ["symbol", "date", "revenue"], "rowCount": 3}, level=level)
        if got != want or "rows" in got:
            bad.append((level, got))
    return bad


def test_rows_below_values_is_the_handle_projection():
    assert _rows_violations(policy.project_for_model) == []
    assert policy.project_for_model("rows", _rows_payload(), level="none") == {"type": "table"}


def test_rows_at_values_keeps_only_values_columns_and_row_keys_capped_and_rounded():
    extra = [{"key": "close", "source": BARS}, {"key": "note"}, {"key": "Bad Key", "source": FUND}]
    out = policy.project_for_model("rows", _rows_payload(n=policy.MAX_MODEL_ROWS + 7, extra=extra), level="values")
    assert out["columns"] == ["symbol", "date", "revenue"]               # BARS (none), unsourced and malformed: dropped
    assert out["rowCount"] == policy.MAX_MODEL_ROWS + 7 and out["truncated"] is True
    assert len(out["rows"]) == policy.MAX_MODEL_ROWS
    assert out["rows"][0] == {"symbol": "S0", "date": "2025-12-31", "revenue": 1000.12}
    assert all(set(r) == {"symbol", "date", "revenue"} for r in out["rows"])
    # values that are not finite numbers never pass in a value column; key strings are capped
    weird = {"type": "table", "columns": [{"key": "symbol"}, {"key": "revenue", "source": FUND}],
             "rows": [{"symbol": "X" * 99, "revenue": float("nan")}, {"symbol": 5, "revenue": "1e9"},
                      {"symbol": "A", "revenue": True}, {"symbol": "B", "revenue": 10 ** 18}]}
    got = policy.project_for_model("rows", weird, level="values")["rows"]
    assert got == [{"symbol": "X" * policy.MAX_KEY_TEXT, "revenue": None}, {"symbol": None, "revenue": None},
                   {"symbol": "A", "revenue": None}, {"symbol": "B", "revenue": None}]


def test_census_mutant_a_rows_door_leaking_below_values_fails():
    src = inspect.getsource(policy)
    good = '    if grant_for(level) != "full":\n'
    assert src.count(good) == 1
    mutant = src.replace(good, '    if False:\n')
    ns: dict = {}
    exec(compile(mutant, "policy_mutant.py", "exec"), ns)  # noqa: S102 — a test mutant of our own module
    assert _rows_violations(ns["project_for_model"])
    # and a door that keeps every column at values (ignoring each column's own level) is caught too
    mutant2 = src.replace('and (c["key"] in ROW_KEYS or level_of(c.get("source")) == "values")', '')
    assert mutant2 != src
    ns2: dict = {}
    exec(compile(mutant2, "policy_mutant2.py", "exec"), ns2)  # noqa: S102
    out = ns2["project_for_model"]("rows", _rows_payload(extra=[{"key": "close", "source": BARS}]), level="values")
    assert "close" in out["columns"], "the mutant must visibly leak the none column (the real door does not)"
    assert "close" not in policy.project_for_model("rows", _rows_payload(extra=[{"key": "close", "source": BARS}]),
                                                   level="values")["columns"]


def _rows_calls(source: str) -> list:
    """Every `project_for_model("rows", ...)` call in a module: [(line, level-argument ok?)]. The level must be the
    result's own `model_level(...)` (the min over every source that shaped it), never a literal or a guess."""
    out = []
    for node in ast.walk(ast.parse(source)):
        if (isinstance(node, ast.Call) and _call_name(node) == "project_for_model" and node.args
                and isinstance(node.args[0], ast.Constant) and node.args[0].value == "rows"):
            kw = {k.arg: k.value for k in node.keywords}
            lv = kw.get("level")
            out.append((node.lineno, isinstance(lv, ast.Call) and _call_name(lv) == "model_level"))
    return out


def test_every_rows_projection_takes_the_results_own_model_level():
    """Forward rail: no study module projects rows yet (forwarding to the planner is a later step); any that does must
    pass `level=model_level(table)`."""
    for p in _study_files():
        if p.name == "policy.py":
            continue
        assert [c for c in _rows_calls(p.read_text(encoding="utf-8")) if not c[1]] == [], p
    assert _rows_calls('policy.project_for_model("rows", view, level=model_level(t))') == [(1, True)]
    assert _rows_calls('policy.project_for_model("rows", view, level="values")') == [(1, False)]
    assert _rows_calls('project_for_model("rows", view)') == [(1, False)]


def test_end_to_end_an_unauthorized_column_in_the_same_result_taints_it_to_none():
    """A result built from the authorized fundamentals AND one column from a `none` source (the market-data vendor's
    bars, AI not switched on) is `none` as a whole: its handle is {type} and `rows` gives no value at all."""
    from api.services.uct_agent.study import exec as X
    from api.services.uct_agent.study.ops import Table
    from api.services.uct_agent.study.store import ResultStore
    clean = Table(type="table", columns=[{"key": "symbol", "type": "str"}, {"key": "revenue", "type": "num", "source": FUND}],
                  rows=[{"symbol": "S1", "revenue": 12.5}], sources=frozenset({FUND}))
    mixed = Table(type="table", columns=clean.columns + [{"key": "close", "type": "num", "source": BARS}],
                  rows=[{"symbol": "S1", "revenue": 12.5, "close": 3.25}], sources=frozenset({FUND, BARS}))
    unsourced = Table(type="table", columns=clean.columns + [{"key": "period_end", "type": "date"}],
                      rows=[{"symbol": "S1", "revenue": 12.5, "period_end": "2025-12-31"}], sources=frozenset({FUND}))
    assert X.model_level(clean) == "values"
    assert X.model_level(mixed) == "none" and X.model_level(unsourced) == "none"
    for t in (mixed, unsourced):
        view = {"type": t.type, "columns": t.columns, "rows": t.rows}
        assert policy.project_for_model("rows", view, level=X.model_level(t)) == {"type": "table"}
    got = policy.project_for_model("rows", {"type": "table", "columns": clean.columns, "rows": clean.rows},
                                   level=X.model_level(clean))
    assert got["rows"] == [{"symbol": "S1", "revenue": 12.5}]
    st = ResultStore()
    ref = st.put(7, "t-e2e", "n1", mixed)
    assert st.describe(7, ref, for_model=True) == {"type": "table"}
    ref2 = st.put(7, "t-e2e", "n2", clean)
    assert st.describe(7, ref2, for_model=True) == {"type": "table", "columns": ["symbol", "revenue"], "rowCount": 1}


def test_grants_match_the_browser_projection_words():
    # app/src/agent/ledger/types.js MODEL_PROJECTIONS = ['none', 'shape', 'full'] (M1 PR1, frozen)
    assert tuple(policy.GRANTS.values()) == ("none", "shape", "full")
    for bad in (None, "", "full", "values ", "NONE", 1, "bogus"):
        assert policy.grant_for(bad) == "none"
    assert policy.grant_for("values") == "full"


def _handle_violations(project) -> list:
    """A handle at any level that is not a granted one must project to {type} only."""
    p = {"type": "table", "rowCount": 5, "columns": ["symbol", "close"]}
    bad = []
    for level in (None, "none", "bogus", "", 3, "full", "NONE"):
        got = project("handle", dict(p), level=level)
        if got != {"type": "table"}:
            bad.append((level, got))
    return bad


def test_a_handle_at_none_is_type_only():
    assert _handle_violations(policy.project_for_model) == []
    assert policy.project_for_model("handle", {"type": "table", "columns": ["a"]}, level="shape") == {"type": "table", "columns": ["a"]}
    assert policy.project_for_model("unknown.subject", {"type": "table"}) == {}


def test_every_field_is_stamped_from_ai_use_and_private_keys_never_leave():
    for out in _all_outputs():
        s = json.dumps(out)
        assert "\"_source\"" not in s
        for d in out.get("datasets") or []:
            for f in d.get("fields") or []:
                assert f["model"] in ("none", "values")
    # each field's stamp is its own source's AI_USE level, recomputed at the door (never the builder's)
    seen = set()
    for i in catalog.registry().ids():
        raw = catalog.describe([i])
        stamped = policy.project_for_model("catalog.describe", raw)
        for d_raw, d_out in zip(raw["datasets"], stamped["datasets"]):
            for f_raw, f_out in zip(d_raw.get("fields") or [], d_out.get("fields") or []):
                assert f_out["model"] == policy.level_of(f_raw.get("_source")), (i, f_raw.get("key"))
                seen.add(f_out["model"])
    assert seen == {"none", "values"}, seen
    leaky = {"datasets": [{"id": "x", "rows": [[1, 2]], "values": [61.4], "fields": [{"key": "k", "_source": ("a", "b"),
                                                                                     "sample": 3.2}]}]}
    assert policy.project_for_model("catalog.describe", leaky) == {"datasets": [{"id": "x", "fields": [{"key": "k", "model": "none"}]}]}


def test_the_none_notes_are_byte_identical_to_todays():
    from api.services.uct_agent import turn, turn_v2
    assert policy.note_for_model("v2") == turn_v2.ISOLATED_NOTE
    assert policy.note_for_model("v1") == turn.LOCAL_RESULT_NOTE


# ── D1: the door census ─────────────────────────────────────────────────────────────────────────────────────────

NOTE_NAMES = {"ISOLATED_NOTE", "LOCAL_RESULT_NOTE"}


def _isolated_fns(tree) -> set:
    """Functions registered as the fn of a model_isolated=True Kind in this module."""
    out = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Call) and _call_name(node) == "Kind":
            kw = {k.arg: k.value for k in node.keywords}
            iso = kw.get("model_isolated")
            if isinstance(iso, ast.Constant) and iso.value is True and isinstance(kw.get("fn"), ast.Name):
                out.add(kw["fn"].id)
    return out


def _call_name(v) -> str:
    return (getattr(v.func, "attr", None) or getattr(v.func, "id", None) or "") if isinstance(v, ast.Call) else ""


def _census(path: Path, source: str) -> list:
    """Model-text builders other than the door, in one study module.

    Envelope `data` is either `project_for_model(...)` (model-visible kinds) or `present.for_member(...)`, and the
    latter ONLY inside the fn of a kind registered model_isolated=True (the member answer, stamped by the gateway)."""
    bad = []
    tree = ast.parse(source)
    is_policy = path.name == "policy.py" and path.parent == STUDY_DIR
    isolated = _isolated_fns(tree)
    for node in ast.walk(tree):
        if not is_policy:
            if isinstance(node, (ast.Name, ast.Attribute)) and (getattr(node, "id", None) in NOTE_NAMES or getattr(node, "attr", None) in NOTE_NAMES):
                bad.append(f"{path.name}:{node.lineno} names a model note")
            if isinstance(node, (ast.Import, ast.ImportFrom)):
                names = [a.name for a in node.names] + [getattr(node, "module", "") or ""]
                if any(n.split(".")[-1] in ("turn", "turn_v2") for n in names):
                    bad.append(f"{path.name}:{node.lineno} imports a planner module")
            if isinstance(node, ast.FunctionDef) and node.name == "project_for_model":
                bad.append(f"{path.name}:{node.lineno} defines a second door")
    owner = {}
    for fn in ast.walk(tree):
        if isinstance(fn, ast.FunctionDef):
            for node in ast.walk(fn):
                owner.setdefault(id(node), fn.name)       # innermost wins below: walk order is outer first
            for inner in ast.walk(fn):
                if isinstance(inner, ast.FunctionDef) and inner is not fn:
                    for node in ast.walk(inner):
                        owner[id(node)] = inner.name
    for node in ast.walk(tree):
        if not (isinstance(node, ast.Call) and _call_name(node) == "make_envelope"):
            continue
        for kw in node.keywords:
            if kw.arg != "data":
                continue
            v, name = kw.value, _call_name(kw.value)
            ok = (isinstance(v, ast.Constant) and v.value is None) or name == "project_for_model" or (
                name == "for_member" and owner.get(id(node)) in isolated)
            if not ok:
                bad.append(f"{path.name}:{node.lineno} builds envelope data outside the door")
    return bad


def _study_files():
    return sorted(p for p in STUDY_DIR.rglob("*.py"))


def test_project_for_model_is_the_only_builder_of_model_facing_study_output():
    assert len(_study_files()) >= 6
    for p in _study_files():
        assert _census(p, p.read_text(encoding="utf-8")) == [], p
    # the kind's envelope data actually goes through the door
    src = (STUDY_DIR / "kinds.py").read_text(encoding="utf-8")
    assert "data=policy.project_for_model(" in src
    # nothing outside study/ builds study output: only the gateway names the registrar (a string)
    hits = [p for p in (REPO / "api").rglob("*.py") if STUDY_DIR not in p.parents
            and "uct_agent.study" in p.read_text(encoding="utf-8", errors="ignore")]
    assert sorted(p.relative_to(REPO).as_posix() for p in hits) == [
        "api/routers/uct_agent.py", "api/services/uct_agent/marketdata/gateway.py"]
    # Research S4-1: the router reads ONLY the study switch (kinds.study_allowed, for /config's `study` key), never output
    router = (REPO / "api" / "routers" / "uct_agent.py").read_text(encoding="utf-8")
    uses = set()
    for node in ast.walk(ast.parse(router)):
        if isinstance(node, ast.ImportFrom) and "uct_agent.study" in (node.module or ""):
            uses.add(f"from {node.module} import " + ",".join(f"{a.name} as {a.asname}" for a in node.names))
        elif isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name) and node.value.id == "study_kinds":
            uses.add(f"study_kinds.{node.attr}")
    assert uses == {"from api.services.uct_agent.study import kinds as study_kinds", "study_kinds.study_allowed"}, uses


def test_census_mutant_a_kind_building_its_own_text_fails():
    src = (STUDY_DIR / "kinds.py").read_text(encoding="utf-8")
    mutant = src.replace("data=policy.project_for_model(\"catalog.describe\", ", "data=dict(rows=len(params), text=")
    assert mutant != src
    assert _census(STUDY_DIR / "kinds.py", mutant)
    mutant2 = src.replace("import logging", "import logging\nfrom api.services.uct_agent.turn_v2 import ISOLATED_NOTE")
    assert _census(STUDY_DIR / "kinds.py", mutant2)
    if "model_isolated=True" in src:
        # the member answer in a kind that is NOT isolated would reach the model: flagged
        mutant3 = src.replace("model_isolated=True", "model_isolated=False")
        assert _census(STUDY_DIR / "kinds.py", mutant3)
        assert _census(STUDY_DIR / "kinds.py", src) == []


def test_census_mutant_a_door_returning_a_row_count_at_none_fails():
    src = inspect.getsource(policy)
    mutant = src.replace('            return {"type": t}\n', '            return {"type": t, "rowCount": p.get("rowCount")}\n')
    assert mutant != src
    ns: dict = {}
    exec(compile(mutant, "policy_mutant.py", "exec"), ns)  # noqa: S102 — a test mutant of our own module
    assert _handle_violations(ns["project_for_model"])
    assert _handle_violations(policy.project_for_model) == []


# ── the kind: dark by default, admin-only (D7), not isolated, licensing recorded ──────────────────────────────

def test_the_kind_registers_dark_not_isolated_with_its_licensing_recorded():
    k = gw.registry().get(KIND)
    assert k is not None and k.owner == "agent-lead" and k.model_isolated is False and k.category == "market"
    assert KIND not in gw.enabled_kinds()
    assert skinds.KIND_LICENSING[KIND]["class"] == "A"
    assert "api.services.uct_agent.study.kinds" in gw.REGISTRARS


@pytest.mark.parametrize("setup", ["nothing", "data_only", "listed_no_study", "study_no_users", "wrong_user",
                                   "members_on_wrong_user", "wildcard"])
def test_refused_unless_every_gate_holds(monkeypatch, setup):
    if setup != "nothing":
        monkeypatch.setenv(gw.DATA_ENV, "1")
    if setup not in ("nothing", "data_only"):
        monkeypatch.setenv(gw.KINDS_ENV, KIND)
    if setup in ("study_no_users", "wrong_user", "members_on_wrong_user", "wildcard"):
        monkeypatch.setenv(skinds.STUDY_ENV, "1")
    if setup in ("wrong_user", "members_on_wrong_user"):
        monkeypatch.setenv(skinds.STUDY_USERS_ENV, "8")
    if setup == "wildcard":
        monkeypatch.setenv(skinds.STUDY_USERS_ENV, "*")
    if setup == "members_on_wrong_user":
        monkeypatch.setenv("UCT_AGENT_MEMBERS_ENABLED", "1")
    out = _read()
    assert out["status"] == "refused" and out["data"] is None and env.validate_envelope(out) == []


def test_armed_for_the_allowlisted_admin_it_serves_schema_only(monkeypatch):
    _arm(monkeypatch)
    out = _read({"ids": ["breadth.daily"]})
    assert out["status"] == "ok" and env.validate_envelope(out) == [] and "isolated" not in out
    assert out["provider_calls"] == 0 and out["freshness"] == "periodic" and out["as_of"] is None
    assert out["data"]["datasets"][0]["id"] == "breadth.daily"
    assert out["data"] == _projected(["breadth.daily"])


def test_a_malformed_request_is_refused_before_admission(monkeypatch):
    _arm(monkeypatch)
    for bad in ({"ids": ["a", "b", "c", "d"]}, {"ids": "breadth.daily"}, {"match": "x" * 41}, {"match": "drop;table"},
                {"spec": {}}, {"ids": []}):
        out = _read(bad, turn="t-bad")
        assert out["status"] == "refused"
    assert (7, "t-bad") not in gw._turns or gw._turns[(7, "t-bad")].reads == 0


def test_config_advertises_nothing_new_while_unset(monkeypatch):
    from api.routers import uct_agent as router
    assert router.agent_config(user={"id": 1})["data_kinds"] == []
    monkeypatch.setenv(gw.DATA_ENV, "1")
    monkeypatch.setenv(gw.KINDS_ENV, "quote,quotes")
    assert router.agent_config(user={"id": 1})["data_kinds"] == ["quote", "quotes"]


def test_the_dataset_list_narrows_and_fails_closed(monkeypatch):
    monkeypatch.setenv(catalog.DATASETS_ENV, "breadth.daily, nope")
    assert catalog.listed_ids() == ["breadth.daily"]
    assert _projected(["price.daily"]).get("refusal") == "unknown dataset"
    # 2026-12-01 (AUDIT-1): the list is an access control; empty or unset lists NOTHING (was: every dataset)
    monkeypatch.setenv(catalog.DATASETS_ENV, "")
    assert catalog.listed_ids() == []
    monkeypatch.delenv(catalog.DATASETS_ENV)
    assert catalog.listed_ids() == []


def test_availability_follows_the_inherited_kind_arming(monkeypatch):
    r = catalog.registry()
    assert catalog.available(r.get("price.daily")) is False
    monkeypatch.setenv(gw.DATA_ENV, "1")
    monkeypatch.setenv(gw.KINDS_ENV, "bars.daily")
    assert catalog.available(r.get("price.daily")) is True
    # an isolated kind's card needs its own isolation entry too
    iso = next(i for i in r.ids() if i.startswith("card:") and r.get(i).member_only)
    monkeypatch.setenv(gw.KINDS_ENV, iso[5:])
    assert catalog.available(r.get(iso)) is False
    monkeypatch.setenv(gw.ISOLATED_ENV, "1")
    monkeypatch.setenv(gw.ISOLATED_KINDS_ENV, iso[5:])
    assert catalog.available(r.get(iso)) is True


@pytest.mark.parametrize("role", [None, "", "member", "Admin", "admin ", True, "owner"])
def test_a_listed_user_who_is_not_an_admin_is_refused(monkeypatch, role):
    _arm(monkeypatch, users="7")
    monkeypatch.setenv("UCT_AGENT_MEMBERS_ENABLED", "1")
    out = _read({"ids": ["breadth.daily"]}, user=7, role=role)
    assert out["status"] == "refused" and out["data"] is None
    assert _read({"ids": ["breadth.daily"]}, user=7, role="admin")["status"] == "ok"


def test_the_router_passes_the_callers_role(monkeypatch):
    from api.routers import uct_agent as router
    _arm(monkeypatch, users="7")
    body = router.DataReadIn(kind=KIND, params={"ids": ["breadth.daily"]}, turn_id="t-router", purpose="answer")
    assert router.agent_data(body, user={"id": 7, "role": "admin"})["status"] == "ok"
    assert router.agent_data(body, user={"id": 7, "role": "member"})["status"] == "refused"


def test_only_study_kinds_receive_the_role_in_ctx(monkeypatch):
    seen = {}
    r = gw.Registry()
    for name in ("quote", KIND):
        r.register(gw.Kind(name=name, freshness="live", fn=lambda p, ctx, _n=name: (
            seen.__setitem__(_n, dict(ctx)), env.make_envelope(_n, p, status="ok", freshness="live",
                                                               as_of="2026-11-27T20:00:00Z", source="fixture"))[1]))
    gw._reset_for_test(r)
    monkeypatch.setenv(gw.DATA_ENV, "1")
    monkeypatch.setenv(gw.KINDS_ENV, f"quote,{KIND}")
    gw.read("quote", {}, user_id=7, turn_id="t", purpose="answer", role="admin")
    gw.read(KIND, {}, user_id=7, turn_id="t", purpose="answer", role="admin")
    assert set(seen["quote"]) == {"user_id", "turn_id", "purpose"}
    assert seen[KIND]["role"] == "admin"


# ── D2: cross-user isolation ────────────────────────────────────────────────────────────────────────────────────

def test_user_b_cannot_ride_user_a_turn_or_read_anything_per_user(monkeypatch):
    _arm(monkeypatch, users="7,8")
    a = _read({"ids": ["breadth.daily"]}, user=7, turn="shared-turn")
    b_forged = _read({"ids": ["breadth.daily"]}, user=9, turn="shared-turn")
    assert a["status"] == "ok" and b_forged["status"] == "refused" and b_forged["data"] is None
    other = _read({"ids": ["breadth.daily"]}, user=8, turn="shared-turn")
    assert other["data"] == a["data"]                         # no per-user content in the schema
    # budgets are per (user, turn): A spending its reads does not spend B's
    for _ in range(gw.MAX_READS_PER_TURN - 1):
        _read({}, user=7, turn="shared-turn")
    assert _read({}, user=7, turn="shared-turn")["status"] == "refused"
    assert _read({}, user=8, turn="shared-turn")["status"] == "ok"


def test_the_catalog_imports_no_auth_module():
    for p in _study_files():
        tree = ast.parse(p.read_text(encoding="utf-8"))
        mods = [getattr(n, "module", None) or "" for n in ast.walk(tree) if isinstance(n, ast.ImportFrom)]
        mods += [a.name for n in ast.walk(tree) if isinstance(n, ast.Import) for a in n.names]
        assert not [m for m in mods if "auth" in m or "saved_screens" in m or "watchlist" in m], p


# ── 0 vendor calls on the request path; value-free logs ─────────────────────────────────────────────────────────

def test_zero_vendor_calls_with_the_network_blocked(monkeypatch):
    attempts = []

    def blocked(*a, **k):
        attempts.append(a[:1])
        raise OSError("network blocked in this test")
    monkeypatch.setattr(socket.socket, "connect", blocked)
    monkeypatch.setattr(socket, "create_connection", blocked)
    try:
        import requests
        monkeypatch.setattr(requests.sessions.Session, "request", blocked)
    except ImportError:  # pragma: no cover
        pass
    try:
        import httpx
        monkeypatch.setattr(httpx.Client, "send", blocked)
    except ImportError:  # pragma: no cover
        pass
    _patch_data(monkeypatch, _raise)
    _arm(monkeypatch)
    outs = [_read({"ids": [i]}, turn=f"t-{n}") for n, i in enumerate(catalog.registry().ids()[:20])]
    outs.append(_read({}, turn="t-list"))
    assert all(o["status"] == "ok" and o["provider_calls"] == 0 for o in outs)
    catalog.index_text()
    assert attempts == []


def test_logs_are_value_free(monkeypatch, caplog):
    _arm(monkeypatch)
    caplog.set_level("INFO", logger="uct_agent.study")
    _read({"ids": ["breadth.daily", "price.daily"]})
    _read({}, user=99)
    msgs = [r.getMessage() for r in caplog.records if r.name == "uct_agent.study"]
    assert msgs and all(re.fullmatch(r"uct_agent\.study op=\w+ status=\w+( code=\w+| ms=\d+)", m) for m in msgs), msgs


# ── #3213 AUDIT: the model door never consults the licensing class ─────────────────────────────────────────────

#: names that carry (or decide from) the member-display licensing class; only catalog.py may read them
_CLASS_NAMES = frozenset({"licensing_class", "licensing_class_for", "entry_for", "displayable", "display_rank",
                          "DISPLAY_CLASSES", "DISPLAY_RANK", "provider_licensing_class"})


def _class_reads(src: str) -> list:
    """Every import of the licensing table or the study catalog, and every name / attribute that reads the class,
    in a module's source: [(line, what)]."""
    import ast
    out = []
    for node in ast.walk(ast.parse(src)):
        if isinstance(node, ast.ImportFrom):
            names = {a.name for a in node.names}
            if (node.module or "").endswith("provider_licensing_class") or names & {"provider_licensing_class", "catalog"} \
                    or (node.module or "").endswith("study.catalog") or names & _CLASS_NAMES:
                out.append((node.lineno, f"import {node.module}:{sorted(names)}"))
        elif isinstance(node, ast.Import):
            out += [(node.lineno, f"import {a.name}") for a in node.names
                    if a.name.endswith(("provider_licensing_class", "study.catalog"))]
        elif isinstance(node, ast.Name) and node.id in _CLASS_NAMES:
            out.append((node.lineno, node.id))
        elif isinstance(node, ast.Attribute) and node.attr in _CLASS_NAMES:
            out.append((node.lineno, node.attr))
    return out


def test_the_model_door_has_no_import_or_read_of_the_licensing_class():
    """project_for_model, level_of and AI_USE (study/policy.py) decide what reaches a model from policy.AI_USE alone;
    the licensing class is member display only and is read in catalog.py (the declared gate) and nowhere on the door."""
    import inspect
    from api.services.uct_agent.study import policy as door
    assert _class_reads(inspect.getsource(door)) == []
    # the door's own functions are really in that module (the scan is not looking at a re-export)
    for fn in (door.project_for_model, door.level_of, door.min_level, door.grant_for):
        assert fn.__module__ == door.__name__


def test_mutant_level_of_consulting_the_licensing_class_is_caught():
    import inspect
    from api.services.uct_agent.study import policy as door
    src = inspect.getsource(door)
    good = '    return lv if lv in LEVELS else "none"\n'
    assert src.count(good) == 1
    mutant = src.replace(good, '    from api.services.uct_agent.study import catalog\n'
                               '    if catalog.licensing_class(tuple(source)) in ("A", "LA"):\n'
                               '        return "values"\n' + good)
    assert _class_reads(mutant), "a level_of that consults the licensing class must be caught"
    # and the other spellings of the same leak
    for leak in ('    from api.services import provider_licensing_class as plc\n',
                 '    import api.services.provider_licensing_class\n',
                 '    x = displayable\n', '    x = obj.display_rank\n'):
        assert _class_reads(src.replace(good, leak + good)), leak


# ── fundamental.pit: the SOURCE gate (AUDIT 11-29) ───────────────────────────────────────────────────────────────────
# Its loader (series_adapters._fund_load) reads a LOCAL source only and refuses every other value of FUNDAMENTALS_PIT_SOURCE, as
# fundamentals_pit.serving._mode() returns it: the RAW env value (unset = "r2"). Gated by FUNDAMENTALS_PIT_ENABLED alone, a
# cloud-sourced server LISTED it as available while every read was refused. The gate is `enveq:` (the raw value, exactly), never
# the case-folding `envin:`: "LOCAL" or " local" is refused by the loader, so it must be closed here too (AUDIT NO-GO 11-29).
SOURCES = [None, "r2", "R2", "", "cloud", "db", "local", "LOCAL", " local", "local "]


def _fund_pit_listed() -> bool:
    """catalog.describe's own view of the dataset (the list form is size-capped): `available` is what it is listed as."""
    out = catalog.describe(["fundamental.pit"])
    row = [d for d in out["datasets"] if d["id"] == "fundamental.pit"]
    assert len(row) == 1, out
    return row[0]["available"]


def _fund_pit_refused() -> bool:
    from api.services.uct_agent.study import series as study_series
    why = study_series.check_ref({"ds": "fundamental.pit", "key": {"symbol": "AAPL"}, "field": "x"})
    return why == "UCT fundamentals isn't available for studies right now"


class _ReachedTheRead(Exception):
    """The loader got PAST its source check: it would now read (patched to raise — nothing is fetched or opened)."""


def _loader_accepts_source(monkeypatch) -> bool:
    """ASK the loader (series_adapters._fund_load) — never restate its rule: True when it does NOT refuse with
    fundamentals_source_not_local. Its only IO past that check (serving.series_response) is patched to raise."""
    from api.services.fundamentals_pit import serving as _F
    from api.services.market_intel import series_adapters as sa

    def _no_io(*_a, **_k):
        raise _ReachedTheRead()
    monkeypatch.setattr(_F, "series_response", _no_io)
    try:
        out = sa._fund_load({"symbol": "AAPL", "series_id": "x"})
    except _ReachedTheRead:
        return True
    return out.get("reason") != "fundamentals_source_not_local"


def _set(monkeypatch, source, enabled):
    if source is not None:
        monkeypatch.setenv("FUNDAMENTALS_PIT_SOURCE", source)
    if enabled:
        monkeypatch.setenv("FUNDAMENTALS_PIT_ENABLED", "1")


@pytest.mark.parametrize("source", SOURCES)
@pytest.mark.parametrize("enabled", [False, True])
def test_fundamental_pit_availability_AGREES_with_its_loader(monkeypatch, source, enabled):
    """The AGREEMENT: with the flag on, the catalog lists the dataset as available exactly when the loader does not refuse
    its source; with the flag off, it is never available. Asked of the loader itself (above)."""
    _set(monkeypatch, source, enabled)
    spec = catalog.registry().get("fundamental.pit")
    accepts = _loader_accepts_source(monkeypatch)
    assert catalog.available(spec) is (enabled and accepts), (source, enabled, accepts)
    if enabled:
        assert catalog.available(spec) is accepts


@pytest.mark.parametrize("source", SOURCES)
@pytest.mark.parametrize("enabled", [False, True])
def test_fundamental_pit_is_available_only_on_a_local_source_with_its_flag(monkeypatch, source, enabled):
    _set(monkeypatch, source, enabled)
    spec = catalog.registry().get("fundamental.pit")
    assert "enveq:FUNDAMENTALS_PIT_SOURCE=db|local" in spec.gate and "flag:FUNDAMENTALS_PIT_ENABLED" in spec.gate
    # exactly "db" or "local" (raw): "LOCAL", " local", "local " are refused by the loader, so unavailable
    want = enabled and source in ("db", "local")
    assert catalog.available(spec) is want
    assert _fund_pit_listed() is want
    assert _fund_pit_refused() is (not want)


def test_fundamental_pit_without_its_source_gate_would_be_listed_on_r2_mutant(monkeypatch):
    """Mutant 1 (the source gate dropped): on the production r2 source with the flag on it reads as AVAILABLE while the
    loader refuses — the listed-but-every-read-refused state the gate exists to prevent. The real spec is not."""
    import dataclasses
    _set(monkeypatch, "r2", True)
    spec = catalog.registry().get("fundamental.pit")
    mutant = dataclasses.replace(spec, gate=tuple(g for g in spec.gate if not g.startswith("enveq:FUNDAMENTALS_PIT_SOURCE")))
    assert catalog.available(mutant) is True
    assert catalog.available(spec) is False
    assert _loader_accepts_source(monkeypatch) is False


@pytest.mark.parametrize("source", ["LOCAL", " local", "local "])
def test_the_case_folding_envin_gate_would_disagree_with_the_loader_mutant(monkeypatch, source):
    """Mutant 2 (back to the case-folding `envin:` of e9ed09deae): on "LOCAL" / " local" / "local " with the flag on it reads
    as AVAILABLE while the loader refuses that source — the AGREEMENT above fails on it. The real (`enveq:`) spec agrees."""
    import dataclasses
    _set(monkeypatch, source, True)
    spec = catalog.registry().get("fundamental.pit")
    mutant = dataclasses.replace(spec, gate=tuple(g.replace("enveq:", "envin:", 1) if g.startswith("enveq:FUNDAMENTALS_PIT_SOURCE") else g
                                                  for g in spec.gate))
    accepts = _loader_accepts_source(monkeypatch)
    assert accepts is False
    assert catalog.available(mutant) is True            # the mutant lists what the loader refuses
    assert catalog.available(spec) is accepts            # the real gate agrees

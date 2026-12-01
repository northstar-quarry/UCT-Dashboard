"""UCT_AGENT_STUDY_DATASETS is an ACCESS CONTROL (AUDIT-1, 2026-12-01), not a describe filter.

Before: the list narrowed only `catalog.describe`; `study.run` resolved ANY registered dataset whose own gates were open
(`breadth.daily` has no gate, so an armed admin could always read it). Now:

* ONE check, `catalog.dataset_refusal`: a registered dataset NAMED in the list (and, where the op checks gates, armed).
  `catalog.resolve` is the only way study code outside catalog.py turns a dataset id into its spec (and so its loader),
  and it goes through the check. `plan.access_refusal` runs it on every step `plan.validate` admits (study.run) and on
  study.explain's scan.find / scan.explain steps.
* FAILS CLOSED: unset or empty lists NOTHING and runs NOTHING (was: every dataset).
* RAILS, enumerated FROM THE CODE, not from a hand list:
    - every builtin operator in the op registry declares `reads`; every operator that takes an inline series reference,
      and every operator whose `reads` names a dataset, is refused for an unlisted dataset;
    - every function in api/ that touches the catalog's `registry` is found by walking the source (ast), and must be one
      of catalog.py's guard / schema-only functions: a new resolver (an op, a loader, a card path) that skips the check
      fails here;
    - every gateway kind the study layer registers is enumerated from its registrar and refuses with the list unset.
No data store, no provider, no network: the one runnable pin reads an invented breadth series through a patched reader.
"""
from __future__ import annotations

import ast
import math
from datetime import datetime
from pathlib import Path

import pytest

from api.services.market_intel import breadth_reads
from api.services.uct_agent.marketdata import gateway as gw
from api.services.uct_agent.study import catalog
from api.services.uct_agent.study import kinds as skinds
from api.services.uct_agent.study import ops as O
from api.services.uct_agent.study import plan as P
from api.services.uct_agent.study import series as S
from api.services.uct_agent.study import today as T
from api.services.uct_agent.study.store import STORE

REPO = Path(__file__).resolve().parents[1]
API = REPO / "api"
CATALOG_PY = REPO / "api" / "services" / "uct_agent" / "study" / "catalog.py"
ME = 7
NOW = datetime(2026, 11, 25, 18, 0, tzinfo=T.ET)
UNAVAILABLE = "isn't available for studies right now"
BREADTH = {"ds": "breadth.daily", "key": {"universe": "us"}, "field": "pct_above_50sma"}
ENVS = (gw.DATA_ENV, gw.KINDS_ENV, gw.ISOLATED_ENV, gw.ISOLATED_KINDS_ENV, gw.SCAN_ENV, skinds.STUDY_ENV,
        skinds.STUDY_USERS_ENV, catalog.DATASETS_ENV, "UCT_AGENT_MEMBERS_ENABLED")


@pytest.fixture(autouse=True)
def armed(monkeypatch):
    """An ARMED admin study (switch, allowlisted uid, every study kind served) and NO dataset list."""
    for name in ENVS:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv(gw.DATA_ENV, "1")
    monkeypatch.setenv(gw.KINDS_ENV, ",".join((skinds.KIND, skinds.RUN_KIND, skinds.EXPLAIN_KIND)))
    monkeypatch.setenv(gw.ISOLATED_ENV, "1")
    monkeypatch.setenv(gw.ISOLATED_KINDS_ENV, skinds.RUN_KIND)
    monkeypatch.setenv(skinds.STUDY_ENV, "1")
    monkeypatch.setenv(skinds.STUDY_USERS_ENV, str(ME))
    monkeypatch.setattr(T, "now_et", lambda: NOW)
    cal = [d for d in T.calendar_through("2026-11-24") if d >= "2024-01-02"]
    rows = [(d, 50.0 + 30.0 * math.sin(i / 17.0)) for i, d in enumerate(cal)]       # invented, not market data
    monkeypatch.setattr(breadth_reads, "sealed_series",
                        lambda universe, metric: {"status": "ok", "rows": rows, "coverage": {"authority": "fixture"}})
    gw._reset_for_test(None)
    catalog._reset_for_test(None)
    STORE.clear()
    yield
    gw._reset_for_test(None)
    catalog._reset_for_test(None)
    STORE.clear()


def _list(monkeypatch, *ids):
    monkeypatch.setenv(catalog.DATASETS_ENV, ",".join(ids))


def _read(kind, params, turn="t-acl"):
    return gw.read(kind, params, user_id=ME, turn_id=turn, purpose="answer", role="admin")


def _plan(*nodes):
    return {"v": 1, "nodes": list(nodes), "show": {"tables": [f"${nodes[-1]['id']}"]}}


READ_BREADTH = _plan({"id": "n1", "op": "read", "in": {"s": BREADTH}, "args": {}})


def _refused(out) -> bool:
    return out["status"] == "refused" and any(UNAVAILABLE in n for n in out.get("notes") or [])


# ── (a) a listed dataset runs ─────────────────────────────────────────────────────────────────────────────────────

def test_a_listed_dataset_runs_end_to_end(monkeypatch):
    _list(monkeypatch, "breadth.daily")
    assert P.validate(READ_BREADTH)[1] is None
    out = _read(skinds.RUN_KIND, READ_BREADTH)
    assert out["status"] == "ok" and out["provider_calls"] == 0, out.get("notes")
    assert catalog.resolve("breadth.daily") is not None


# ── (b) an unlisted dataset is refused by every entry point ───────────────────────────────────────────────────────

def test_an_unlisted_dataset_is_refused_by_study_run(monkeypatch):
    _list(monkeypatch, "price.daily")                       # a list that does NOT name breadth.daily
    _n, why = P.validate(READ_BREADTH)
    assert why is not None and UNAVAILABLE in why["detail"]
    assert _refused(_read(skinds.RUN_KIND, READ_BREADTH))


def test_an_unlisted_dataset_is_refused_by_study_explain(monkeypatch):
    _list(monkeypatch, "breadth.daily")                     # screener.snapshot (what explain reads) is not listed
    assert skinds.explain_precheck({"name": "big caps"}) and UNAVAILABLE in skinds.explain_precheck({"name": "big caps"})
    direct = skinds._explain({"name": "big caps"}, {"user_id": ME, "role": "admin"})
    assert direct["status"] == "refused" and UNAVAILABLE in direct["notes"][0]
    assert _refused(_read(skinds.EXPLAIN_KIND, {"name": "big caps"}))


def test_an_unlisted_dataset_is_refused_by_describe(monkeypatch):
    _list(monkeypatch, "price.daily")
    assert catalog.describe(["breadth.daily"]).get("refusal") == "unknown dataset"
    out = _read(skinds.KIND, {"ids": ["breadth.daily"]})
    assert out["data"].get("refusal") == "unknown dataset"


def test_an_unlisted_dataset_is_refused_by_the_loaders_and_resolvers(monkeypatch):
    _list(monkeypatch, "price.daily")
    assert catalog.resolve("breadth.daily") is None
    t, err = S.load(BREADTH)
    assert t is None and err["code"] == "dataset_unavailable" and UNAVAILABLE in err["detail"]
    assert UNAVAILABLE in S.check_ref(BREADTH)
    from api.services.uct_agent.study.datasets import analogs
    assert analogs.spec() is None and analogs.check_available()
    from api.services.uct_agent.study.ops import periods as OP
    with pytest.raises(O.OpRefused) as e:
        OP._read_periods({}, {"ds": "fundamentals.quarterly", "symbols": ["AAA"], "fields": ["revenue"]}, {})
    assert e.value.code == "dataset_unavailable"


# ── (b2) an UNREGISTERED dataset id is refused with the exact reason "unknown dataset" ──────────────────────────

def _without(monkeypatch, missing: str) -> None:
    """The real catalog minus one dataset, which stays LISTED: an id the list names but the catalog does not register."""
    full = catalog.registry()
    r = catalog.CatalogRegistry()
    for i in full.ids():
        if i != missing:
            r.register(full.get(i))
    catalog._reset_for_test(r)
    _list(monkeypatch, *full.ids())


def test_an_unregistered_dataset_is_refused_as_unknown_by_the_one_check(monkeypatch):
    _list(monkeypatch, "nope.dataset", "breadth.daily")
    assert catalog.dataset_refusal("nope.dataset") == "unknown dataset"
    assert catalog.dataset_refusal("nope.dataset", gates=False) == "unknown dataset"
    assert catalog.resolve("nope.dataset") is None
    assert P.access_refusal({"op": "read_periods", "args": {"ds": "nope.dataset"}}) == "unknown dataset"


def test_an_unregistered_dataset_is_refused_as_unknown_by_study_run(monkeypatch):
    _without(monkeypatch, "screener.snapshot")
    plan = _plan({"id": "n1", "op": "scan.run", "args": {"text": "price above 10"}})
    assert P.validate(plan)[1] == {"code": "dataset_unavailable", "detail": "step n1: unknown dataset"}
    out = _read(skinds.RUN_KIND, plan)
    assert out["status"] == "refused" and out["notes"] and "unknown dataset" in out["notes"][0], out.get("notes")


def test_an_unregistered_dataset_is_refused_as_unknown_by_study_explain(monkeypatch):
    _without(monkeypatch, "screener.snapshot")
    assert skinds.explain_precheck({"name": "big caps"}) == "unknown dataset"
    direct = skinds._explain({"name": "big caps"}, {"user_id": ME, "role": "admin"})
    assert direct["status"] == "refused" and direct["notes"] == ["unknown dataset"]
    out = _read(skinds.EXPLAIN_KIND, {"name": "big caps"})
    assert out["status"] == "refused" and out["notes"] and "unknown dataset" in out["notes"][0], out.get("notes")


def test_an_unregistered_dataset_is_refused_as_unknown_by_describe(monkeypatch):
    _list(monkeypatch, "nope.dataset", "breadth.daily")
    assert catalog.describe(["nope.dataset"]).get("refusal") == "unknown dataset"
    assert _read(skinds.KIND, {"ids": ["nope.dataset"]})["data"].get("refusal") == "unknown dataset"
    _without(monkeypatch, "price.daily")                     # listed by name, not registered
    assert catalog.describe(["price.daily"]).get("refusal") == "unknown dataset"
    assert "price.daily" not in [d["id"] for d in catalog.describe()["datasets"]]


# ── (c) unset under an armed study: nothing is runnable ───────────────────────────────────────────────────────────

@pytest.mark.parametrize("raw", [None, "", " , "])
def test_unset_or_empty_list_runs_nothing(monkeypatch, raw):
    if raw is not None:
        monkeypatch.setenv(catalog.DATASETS_ENV, raw)
    assert skinds.study_allowed(ME, "admin")                # the study IS armed for this admin
    assert catalog.listed_ids() == []
    for ds in catalog.registry().ids():
        assert catalog.dataset_refusal(ds, gates=False) is not None, ds
        assert catalog.resolve(ds) is None, ds
    assert _refused(_read(skinds.RUN_KIND, READ_BREADTH))
    assert _refused(_read(skinds.EXPLAIN_KIND, {"name": "big caps"}, turn="t-acl2"))
    assert _read(skinds.KIND, {}, turn="t-acl3")["data"]["datasets"] == []


# ── (d) describe lists exactly the list ───────────────────────────────────────────────────────────────────────────

def test_describe_lists_exactly_the_list(monkeypatch):
    every = catalog.registry().ids()
    pick = [every[0], every[len(every) // 2], every[-1]]
    _list(monkeypatch, *reversed(pick), "not.a.dataset")
    assert [d["id"] for d in catalog.describe()["datasets"]] == sorted(pick)
    served = _read(skinds.KIND, {})
    assert [d["id"] for d in served["data"]["datasets"]] == sorted(pick)


# ── (e) rails, enumerated from the code ───────────────────────────────────────────────────────────────────────────

def _builtin_ops() -> dict:
    return {n: s for n, s in O.OPS.items() if getattr(s.run, "__module__", "").startswith("api.services.uct_agent.study.ops")}


#: args that make a reading op name its dataset. Keyed by op; an op whose `reads` names a dataset and is MISSING here
#: fails `test_rail_every_op_is_classified_and_every_reading_op_is_refused_unlisted` (classify it, then add it).
READ_SAMPLES = {
    "read_periods": {"ds": "fundamentals.quarterly", "symbols": ["AAA"], "fields": ["revenue"]},
    "similar": {"preset": "analogs.breadth"},
    "scan.find": {"name": "big caps"},
    "scan.explain": {},
    "scan.run": {"text": "price above 10"},
}


def test_rail_every_op_is_classified_and_every_reading_op_is_refused_unlisted(monkeypatch):
    ops = _builtin_ops()
    assert len(ops) >= 20
    unclassified = sorted(n for n, s in ops.items() if s.reads is None)
    assert unclassified == [], f"ops without a `reads` declaration: {unclassified}"
    readers = sorted(n for n, s in ops.items() if s.reads is not O.reads_nothing)
    assert sorted(READ_SAMPLES) == readers, "an op that reads a dataset by its args needs a READ_SAMPLES entry"
    ref_takers = sorted(n for n, s in ops.items()
                        if any(O.SERIES_REF in k or O.SERIES_REF1 in k for k in s.inputs.values()))
    assert {"read", "find", "values_at", "compare", "forward", "backward", "event_study", "similar"} <= set(ref_takers)
    for name in readers:
        node = {"id": "n1", "op": name, "args": READ_SAMPLES[name]}
        assert P.datasets_of(node), name
        assert P.access_refusal(node) is not None, name                       # list unset: refused
        _list(monkeypatch, *P.datasets_of(node))
        assert P.access_refusal(node) is None, name                           # listed: the list admits it
        monkeypatch.delenv(catalog.DATASETS_ENV)
    for name in ref_takers:
        slot = next(k for k, v in ops[name].inputs.items() if O.SERIES_REF in v or O.SERIES_REF1 in v)
        node = {"id": "n1", "op": name, "in": {(slot if slot != "*" else "x"): BREADTH}, "args": {}}
        assert P.datasets_of(node) == ["breadth.daily"], name
        assert P.access_refusal(node) is not None, name
        if set(ops[name].inputs) - set(ops[name].optional) <= {slot}:      # the ref alone is a whole step: validate it
            why = P.validate(_plan(node))[1]
            assert why is not None and UNAVAILABLE in why["detail"], (name, why)


def test_rail_plan_validate_refuses_every_reading_op_through_the_shared_check(monkeypatch):
    """Every step validate admits goes through plan.access_refusal: with the check made to refuse everything, every
    reading op's sample plan is refused with the dataset code (so validate cannot skip it for any op)."""
    seen = []
    monkeypatch.setattr(P, "access_refusal", lambda node: seen.append(node.get("op")) or "SENTINEL")
    _list(monkeypatch, *catalog.registry().ids())
    monkeypatch.setenv(gw.KINDS_ENV, ",".join((skinds.RUN_KIND, "fundamentals")))   # read_periods' own gate open
    for name, args in READ_SAMPLES.items():
        why = P.validate(_plan({"id": "n1", "op": name, "args": args}))[1]
        if why is not None and why["code"] != "dataset_unavailable":
            continue                                    # a shape refusal before the step (sample needs inputs)
        assert why == {"code": "dataset_unavailable", "detail": "step n1: SENTINEL"}, (name, why)
    assert {"read_periods", "scan.find", "scan.run"} <= set(seen)


def _catalog_aliases(tree: ast.AST) -> tuple:
    mods, funcs = set(), set()
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and node.module == "api.services.uct_agent.study":
            mods |= {a.asname or a.name for a in node.names if a.name == "catalog"}
        elif isinstance(node, ast.ImportFrom) and node.module == "api.services.uct_agent.study.catalog":
            funcs |= {a.asname or a.name for a in node.names if a.name in ("registry", "_registry", "CatalogRegistry")}
        elif isinstance(node, ast.Import):
            mods |= {a.asname for a in node.names if a.name == "api.services.uct_agent.study.catalog" and a.asname}
    return mods, funcs


def _registry_users(path: Path) -> set:
    """Qualified names of the functions in `path` that touch the STUDY CATALOG's registry (by any import alias)."""
    tree = ast.parse(path.read_text(encoding="utf-8"))
    own = path.resolve() == CATALOG_PY.resolve()
    mods, funcs = _catalog_aliases(tree)
    if own:
        funcs |= {"registry", "_registry"}
    found: set = set()

    def visit(node, scope):
        for child in ast.iter_child_nodes(node):
            name = scope
            if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                name = f"{scope}.{child.name}" if scope else child.name
            hit = (isinstance(child, ast.Attribute) and child.attr in ("registry", "_registry")
                   and isinstance(child.value, ast.Name) and child.value.id in mods) \
                or (isinstance(child, ast.Name) and child.id in funcs and not isinstance(child.ctx, ast.Store))
            if hit:
                found.add(scope or "<module>")
            visit(child, name)
    visit(tree, "")
    return found


#: catalog.py's functions that may touch the registry: the registry itself, THE guard and its one lookup door, the
#: list-bound describe, and schema-only reporting that has no loader path (pure functions of the registry, no values).
CATALOG_ALLOWED = {"registry", "_reset_for_test", "listed_ids", "dataset_refusal", "resolve", "describe",
                   "index_text", "coverage", "field_counts", "index_drift"}


def registry_users_outside_the_guard(root: Path = API) -> dict:
    bad = {}
    for path in sorted(root.rglob("*.py")):
        if "__pycache__" in path.parts:
            continue
        try:
            users = _registry_users(path)
        except (SyntaxError, UnicodeDecodeError):
            continue
        if path.resolve() == CATALOG_PY.resolve():
            users = {u for u in users if u.split(".")[0] not in CATALOG_ALLOWED and u != "CatalogRegistry"}
        if users:
            bad[path.relative_to(root.parent).as_posix()] = sorted(users)
    return bad


def test_rail_no_dataset_resolver_outside_the_guard():
    """Walks EVERY .py under api/: a function that turns a dataset id into its spec without `catalog.resolve` /
    `catalog.dataset_refusal` (an op, a loader, a card path, a router) fails here."""
    assert registry_users_outside_the_guard() == {}
    # the walk sees the guard itself (so it is not vacuous)
    assert {"dataset_refusal", "resolve", "listed_ids"} <= _registry_users(CATALOG_PY)


def test_rail_catches_a_planted_unguarded_resolver(tmp_path):
    """The rail's own mutation: a new op module (and a new catalog function) that resolve a dataset without the check."""
    pkg = tmp_path / "api" / "services" / "uct_agent" / "study" / "ops"
    pkg.mkdir(parents=True)
    (pkg / "planted.py").write_text(
        "from api.services.uct_agent.study import catalog as C\n\n"
        "def _peek(ds):\n    return C.registry().get(ds)\n", encoding="utf-8")
    (pkg / "planted_card.py").write_text(
        "from api.services.uct_agent.study.catalog import registry\n\n"
        "def card_for(ds):\n    return registry().get('card:' + ds)\n", encoding="utf-8")
    assert registry_users_outside_the_guard(tmp_path / "api") == {
        "api/services/uct_agent/study/ops/planted.py": ["_peek"],
        "api/services/uct_agent/study/ops/planted_card.py": ["card_for"]}


class _KindSink:
    def __init__(self):
        self.kinds = []

    def register(self, k):
        self.kinds.append(k)


#: one request per study gateway kind; a NEW kind the study registrar adds must be given one here (and refuse unlisted)
KIND_SAMPLES = {
    skinds.KIND: {"ids": ["breadth.daily"]},
    skinds.RUN_KIND: READ_BREADTH,
    skinds.EXPLAIN_KIND: {"name": "big caps"},
}


def test_rail_every_study_gateway_kind_refuses_with_the_list_unset():
    sink = _KindSink()
    skinds.register(sink)
    names = sorted(k.name for k in sink.kinds)
    assert names == sorted(KIND_SAMPLES), "a new study gateway kind needs a KIND_SAMPLES entry and an access check"
    for i, name in enumerate(names):
        out = _read(name, KIND_SAMPLES[name], turn=f"t-kind{i}")
        data = out.get("data") or {}
        assert _refused(out) or data.get("refusal") == "unknown dataset", (name, out.get("status"), out.get("notes"))

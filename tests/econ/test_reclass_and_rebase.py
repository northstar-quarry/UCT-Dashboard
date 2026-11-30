"""2026-11-30 production fixes, on fixture rows shaped like production's (no network, no production store):

  1. CPI YoY stuck at Aug 2026 for a formula: NSA CPI Sep-2025..Feb-2026 were stored L because the 2025/2026
     funding lapses forced L, although BLS never revises NSA CPI (registry: revision none -> U). A derived value
     is as PIT-safe as its WEAKEST input (`model.weakest`), so USCPIYOY Sep-2026 (inputs Sep-2026 V + Sep-2025 L)
     was L and a formula (V/U only) could not read it. The rule is fixed (`backfill_timing.pit_for`), the stored
     rows are re-classed append-only (`ingest.reclassify_backfill`), the YoY follows (`derive._reconcile`), and
     the never-published Oct-2025 makes Oct-2026 YoY a GAP the formula reads by name.
  2. A declared index rebase (Fed G.17 to 2022=100): only a full-history payload may be written while the
     stored history is in the old base (`validate.check_rebase`), and the scheduler plans exactly that pull.
"""
from __future__ import annotations

import calendar
import copy
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import pine_financial_econ as pe
from api.services.econ import derive, ingest, registry, validate as va
from api.services.econ import scheduler as sch
from api.services.econ import store as st
from api.services.econ.model import FetchResult, RawObs

ET = ZoneInfo("America/New_York")
NOW = int(datetime(2026, 11, 30, 12, 0, tzinfo=ET).timestamp())


def et(y, m, d, hh=8, mm=30):
    return int(datetime(y, m, d, hh, mm, tzinfo=ET).timestamp())


def mon(y, m):
    return f"{y:04d}-{m:02d}-01", f"{y:04d}-{m:02d}-{calendar.monthrange(y, m)[1]:02d}"


def months(y0, m0, n):
    y, m = y0, m0
    for _ in range(n):
        yield y, m
        m += 1
        if m == 13:
            y, m = y + 1, 1


@pytest.fixture
def s(tmp_path):
    db = st.connect(str(tmp_path / "econ.db"))
    yield db
    db.close()


def entries():
    return [copy.deepcopy(registry.get("USCPINSA")), copy.deepcopy(registry.get("USCPIYOY"))]


# the months production held as L (2026-11-30 probe): the 2025-10 and 2026-01 lapse windows
LAPSE_L = {"2025-09-01", "2025-10-01", "2025-11-01", "2025-12-01", "2026-01-01", "2026-02-01"}


def seed_production_shape(s):
    """USCPINSA as production stored it: one backfill release 2024-08..2026-08 (the lapse months L, Oct-2025 a
    NULL: never published), Sep/Oct-2026 captured live (V); USCPIYOY derived from it."""
    rid = s.upsert_release("backfill:USCPINSA:run1", None, "backfill", None, None)
    rows = []
    for i, (y, m) in enumerate(months(2024, 8, 25)):
        ps, pe_ = mon(y, m)
        value = None if ps == "2025-10-01" else 300.0 + i
        avail = et(y + (m == 12), m % 12 + 1, 12)
        if ps == "2025-10-01":
            avail = et(2026, 1, 30, 23, 59)                   # rule:lapse, window end
        rows.append((ps, pe_, value, "", avail, "scheduled:history", "L" if ps in LAPSE_L else "U", None, None))
    s.write_observations("USCPINSA", rid, rows)
    for ps, pe_, v, t in (("2026-09-01", "2026-09-30", 336.94, et(2026, 10, 24)),
                          ("2026-10-01", "2026-10-31", 337.511, et(2026, 11, 13))):
        r = s.upsert_release(f"bls:cpi:{ps[:7]}", "bls:cpi", "live", t, None)
        s.write_observations("USCPINSA", r, [(ps, pe_, v, "", t, "detected", "V", None, None)])
    derive.derive_and_write(s, registry.get("USCPIYOY"))


def latest(s, sym):
    return {r.period_start: r for r in s.latest_rows(sym)}


def formula_kv(s):
    rows = [[o.period_start, o.period_end, int(o.available_at), o.value, o.pit_class, int(o.release_id)]
            for o in s.vintages("USCPIYOY")]
    r = pe.field({"series": "cpi_yoy"}, {"store": "econ_release"}, {"cpi_yoy": rows})
    return [(p["periodEnd"], p["v"]) for p in r["points"]]


def test_production_shape_before_the_fix_the_yoy_is_L_and_the_formula_stops_at_august(s):
    seed_production_shape(s)
    y = latest(s, "USCPIYOY")
    assert y["2026-08-01"].pit_class == "U"
    assert y["2026-09-01"].pit_class == "L", "weakest input: Sep-2025 is L"
    assert y["2026-10-01"].value is None and y["2026-10-01"].pit_class == "L"
    kv = formula_kv(s)
    assert [k for k, v in kv if v is not None][-1] == "2026-08-31"


def test_reclass_makes_nsa_cpi_U_and_the_yoy_readable_append_only_and_idempotent(s):
    seed_production_shape(s)
    n_before = len(s.vintages("USCPINSA"))
    moved = ingest.reclassify_backfill(s, NOW, entries=entries(), publish=False)
    assert moved["USCPINSA"] == len(LAPSE_L)
    x = latest(s, "USCPINSA")
    assert all(x[p].pit_class == "U" for p in LAPSE_L)
    assert x["2025-09-01"].value == 313.0 and x["2025-10-01"].value is None
    # append-only: the old L rows are still there, same value and instant, under the older release
    old = [o for o in s.vintages("USCPINSA") if o.period_start == "2025-09-01"]
    assert [o.pit_class for o in old] == ["L", "U"] and old[0].value == old[1].value
    assert old[0].available_at == old[1].available_at
    assert len(s.vintages("USCPINSA")) == n_before + len(LAPSE_L)
    # the YoY follows its weakest input: Sep and Nov+ readable, Oct-2026 still NULL (Oct-2025 never published)
    y = latest(s, "USCPIYOY")
    assert y["2026-09-01"].pit_class == "U" and y["2026-09-01"].value == pytest.approx((336.94 / 313.0 - 1) * 100)
    assert y["2026-10-01"].value is None and y["2026-10-01"].pit_class == "U"
    assert derive.audit_derived(s, "USCPIYOY") == []
    # idempotent: nothing left to re-class, nothing left to derive
    assert ingest.reclassify_backfill(s, NOW + 60, entries=entries(), publish=False) == {}
    assert derive.compute_derived(s, registry.get("USCPIYOY")) == []


def test_after_the_fix_the_formula_reads_september_and_says_october_is_a_gap(s):
    seed_production_shape(s)
    ingest.reclassify_backfill(s, NOW, entries=entries(), publish=False)
    kv = formula_kv(s)
    assert kv[-2] == ("2026-09-30", pytest.approx((336.94 / 313.0 - 1) * 100))
    assert kv[-1] == ("2026-10-31", None), "Oct-2026 YoY is withheld BY NAME (a gap), never September carried"


def test_negative_control_without_the_rule_fix_reclass_changes_nothing(s, monkeypatch):
    """If `pit_for` still downgraded the lapse months, the re-class pass would find nothing to correct: the
    test above fails exactly on the rule, not on the plumbing."""
    from api.services.econ import backfill_timing as bt
    real = bt.pit_for
    monkeypatch.setattr(bt, "pit_for", lambda spec, ps: ("L", "lapse") if str(ps) in LAPSE_L
                        and spec["symbol"] == "USCPINSA" else real(spec, ps))
    seed_production_shape(s)
    assert ingest.reclassify_backfill(s, NOW, entries=entries(), publish=False) == {}
    assert latest(s, "USCPIYOY")["2026-09-01"].pit_class == "L"


def test_a_class_only_correction_gets_its_own_derived_release(s):
    """The derived release at t already holds the same value: re-using its key would be skipped as identical and
    the old class would stand."""
    seed_production_shape(s)
    ingest.reclassify_backfill(s, NOW, entries=entries(), publish=False)
    sep = [o for o in s.vintages("USCPIYOY") if o.period_start == "2026-09-01"]
    assert [o.pit_class for o in sep] == ["L", "U"] and sep[0].available_at == sep[1].available_at
    keys = [s.get_release(o.release_id)["release_key"] for o in sep]
    assert keys[0] != keys[1] and "#pit-U-" in keys[1]


# ── the rebase ───────────────────────────────────────────────────────────────────────────────────────────────────
SINCE = "2026-11-24"


def ip_spec(rebase=True):
    d = {"symbol": "USINDPRO", "frequency": "M", "week_anchor": "", "revision": {"type": "annual_benchmark"},
         "units": {"raw": "Index 2022=100", "display": "index", "fmt": "num1", "scale": 1}}
    if rebase:
        d["units"]["rebase"] = {"from": "Index 2017=100", "to": "Index 2022=100", "since": SINCE, "evidence": "x"}
    return d


def ip_series(k=1.0, n=240, y0=2005):
    return [RawObs("USINDPRO", *mon(y, m), round((80.0 + i * 0.1) * k, 4)) for i, (y, m) in enumerate(months(y0, 1, n))]


def fr(obs):
    return FetchResult(adapter="fed_ddp", request_key="fed_ddp:test", observations=list(obs))


def seed_old_base(s):
    r = s.upsert_release("backfill:USINDPRO:run1", None, "backfill", None, None)
    s.write_observations("USINDPRO", r, [(o.period_start, o.period_end, o.value, "", et(2026, 9, 1), "rule", "L",
                                          None, None) for o in ip_series()])


def test_a_pending_rebase_refuses_every_payload_but_the_full_history(s):
    seed_old_base(s)
    new = ip_series(k=0.98)
    acc, reasons = va.validate_fetch(ip_spec(), fr(new[-13:]), s, now=NOW, mode="latest")
    assert acc == [] and reasons[0].startswith("rebase:")
    acc, reasons = va.validate_fetch(ip_spec(), fr(new[-120:]), s, now=NOW, mode="history", start="2016-01-01")
    assert acc == [] and reasons[0].startswith("rebase:")
    acc, reasons = va.validate_fetch(ip_spec(), fr(new), s, now=NOW, mode="history")
    assert reasons == [] and len(acc) == 240, "the full history in the new base: every period, mutation waived"
    acc, reasons = va.validate_fetch(ip_spec(), fr(new[1:]), s, now=NOW, mode="history")
    assert acc == [] and any(r.startswith("partial:") for r in reasons), "a period left in the old base is refused"


def test_negative_control_without_the_declaration_the_rebased_history_is_a_mutation(s):
    seed_old_base(s)
    acc, reasons = va.validate_fetch(ip_spec(rebase=False), fr(ip_series(k=0.98)), s, now=NOW, mode="history")
    assert acc == [] and any(r.startswith("mutation:") for r in reasons)


def test_once_the_full_history_is_stored_the_rebase_is_done_and_the_poll_is_normal_again(s):
    seed_old_base(s)
    assert va.rebase_pending(ip_spec(), {r.period_start: r for r in s.latest_rows("USINDPRO")})
    r = s.upsert_release("fed_ddp:USINDPRO:rebase", None, "live", None, None)
    s.write_observations("USINDPRO", r, [(o.period_start, o.period_end, o.value, "", NOW, "detected", "V", None,
                                          None) for o in ip_series(k=0.98)])
    assert not va.rebase_pending(ip_spec(), {r.period_start: r for r in s.latest_rows("USINDPRO")})
    nxt = ip_series(k=0.98, n=241)[-13:]
    acc, reasons = va.validate_fetch(ip_spec(), fr(nxt), s, now=NOW + 86400, mode="latest")
    assert reasons == [] and len(acc) == 13


def test_the_scheduler_plans_the_full_history_pull_while_a_rebase_is_pending(s):
    e = copy.deepcopy(registry.get("USINDPRO"))
    assert e["units"]["rebase"]["since"] == SINCE and e["units"]["raw"] == "Index 2022=100"
    seed_old_base(s)
    sc = sch.Scheduler(s, entries=[e], adapter_for=lambda n: None, publish=False)
    spec = next(x for x in sc.enabled_specs() if x.symbol == "USINDPRO")
    p = sc.plan(spec, NOW)
    assert (p.mode, p.purpose, p.start) == ("history", "reconcile", None) and p.reason.startswith("rebase")
    r = s.upsert_release("fed_ddp:USINDPRO:rebase", None, "live", None, None)
    s.write_observations("USINDPRO", r, [(o.period_start, o.period_end, o.value, "", NOW, "detected", "V", None,
                                          None) for o in ip_series(k=0.98)])
    p = sc.plan(spec, NOW + 60)
    assert p is None or not p.reason.startswith("rebase")


def test_the_registry_refuses_a_rebase_block_that_does_not_name_both_bases():
    ents = copy.deepcopy(registry.load_registry())
    e = next(x for x in ents if x["symbol"] == "USINDPRO")
    assert not [m for m in registry.validate_registry(ents) if "rebase" in m]
    e["units"]["rebase"]["to"] = "Index 2017=100"
    e["units"]["rebase"]["since"] = "Nov 24"
    errs = [m for m in registry.validate_registry(ents) if "rebase" in m]
    assert any("rebase.to" in m for m in errs) and any("rebase.since" in m for m in errs)

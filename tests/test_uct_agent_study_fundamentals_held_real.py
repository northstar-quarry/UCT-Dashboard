"""The OWED SEC integration test: a study's `read_periods` over the REAL point-in-time reader, not the patched seam.

tests/test_uct_agent_study_fundamentals.py patches `periods.held_sec`. Here nothing between the study and the PIT
service's own cache is patched: the plan runs `read_periods` -> `periods.load` -> `periods.held_sec` ->
`fundamentals_pit.serving_held.held_series`, which reads ONLY what `fundamentals_pit.serving._cache` holds.

The world (no real company, no market value; the same INVENTED figures as the seam test, ticker AAA):
  * a local PIT store in tmp_path (FUNDAMENTALS_PIT_SOURCE=local, FUNDAMENTALS_PIT_ARTIFACT_DIR) holding one artifact,
    written in the publisher's own key layout (publish.index_key / publish.key_for);
  * the cache filled the way a member's FUND panel read fills it: the service's own `series_response`.
Then every path that could BUILD, REFRESH, PUBLISH or DOWNLOAD is made to raise: the study is held-only.
Asserted: the filing date is carried (the latest filing's day), the latest-filed value wins on a restatement and the
period is flagged, a period with no filing is absent, and not_held / no_data are said, never fetched.
"""
from __future__ import annotations

import json

import pytest

from api.services import financial_statements as fs
from api.services.fundamentals_pit import serving as SV
from api.services.uct_agent.marketdata import gateway as gw
from api.services.uct_agent.study import catalog, exec as X, kinds as skinds, periods as PR, plan as P
from api.services.uct_agent.study import today as T
from api.services.uct_agent.study.store import STORE
from tests.test_uct_agent_study_fundamentals import (ENVS, NOW, RESTATED, SEC_ENDS, SEC_FIELDS, SEC_MISSING, SYM,
                                                     _filed, _rev, eight_quarters, sec_answer)

#: UCT_AGENT_STUDY_DATASETS fails closed; this module studies other things, so every dataset is listed by name
from tests._study_fixtures import study_datasets_listed  # noqa: F401 — fixture used by name
pytestmark = pytest.mark.usefixtures("study_datasets_listed")

CIK = 990001


def _write_store(root, answer: dict) -> None:
    """One company's artifact + the ticker index, in the publisher's own key layout (no real company)."""
    from api.services.fundamentals_pit import publish as PUB
    art = {"v": 1, "cik": CIK, "tickers": [SYM], "name": "Invented Results Inc", "derivation_version": 4,
           "input_hash": "x", "built_at": "2026-11-20T00:00:00Z", "split_status": "verified",
           "withheld_split_sensitive": False, "metrics": answer["metrics"]}
    for key, body in ((PUB.index_key(), {"tickers": {SYM: CIK}}), (PUB.key_for(CIK), art)):
        p = root.joinpath(*key.split("/"))
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(body), encoding="utf-8")


def _forbid(monkeypatch, mod, names):
    for name in names:
        if hasattr(mod, name):
            def f(*_a, _n=f"{mod.__name__}.{name}", **_k):
                raise AssertionError(f"{_n} was called: a study read must be held-only")
            monkeypatch.setattr(mod, name, f)


@pytest.fixture()
def real(monkeypatch, tmp_path):
    for name in ENVS:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv(catalog.DATASETS_ENV, "fundamentals.quarterly,fundamentals.annual")   # the list fails closed (2026-12-01)
    monkeypatch.setenv(gw.DATA_ENV, "1")
    monkeypatch.setenv(gw.KINDS_ENV, f"fundamentals,{skinds.RUN_KIND}")
    monkeypatch.setenv(PR.PIT_ENABLED_ENV, "1")
    monkeypatch.setattr(T, "now_et", lambda: NOW)
    monkeypatch.setenv("FUNDAMENTALS_PIT_SOURCE", "local")
    monkeypatch.setenv("FUNDAMENTALS_PIT_ARTIFACT_DIR", str(tmp_path / "pit"))
    monkeypatch.delenv("FUNDAMENTALS_PIT_SERVE", raising=False)
    SV.clear_cache()
    gw._reset_for_test(None)
    catalog._reset_for_test(None)
    STORE.clear()
    _write_store(tmp_path / "pit", sec_answer())
    yield tmp_path
    SV.clear_cache()
    gw._reset_for_test(None)
    catalog._reset_for_test(None)
    STORE.clear()


def _member_fund_read(series):
    """The member's FUND panel read (the service's own route body): this is what fills the held cache."""
    status, _body, _etag = SV.series_response(SYM, list(series))
    assert status == 200


def _held_only(monkeypatch):
    """From here on, nothing may build, refresh, publish or download."""
    from api.services.fundamentals_pit import derive, incremental, ingest, jobs, publish
    monkeypatch.setattr(SV, "_read_key", lambda k: (_ for _ in ()).throw(AssertionError(f"downloaded {k}")))
    _forbid(monkeypatch, derive, ["build_company"])
    _forbid(monkeypatch, incremental, ["refresh_company", "refresh_beta_all", "enqueue"])
    _forbid(monkeypatch, ingest, ["ingest_company", "ingest_parsed"])
    _forbid(monkeypatch, jobs, ["publish_all"])
    _forbid(monkeypatch, publish, ["publish_company", "publish_index", "publish_beta"])
    _forbid(monkeypatch, fs, ["get_statements", "_build_first", "_schedule_refresh", "_build"])


def _run(plan, turn="t-real", user=7):
    norm, why = P.validate(plan)
    assert why is None, why
    return norm, X.run(norm, user_id=user, turn_id=turn)


SERIES = [f[len("sec."):] for f in SEC_FIELDS]


def test_read_periods_over_the_real_held_reader_carries_filing_dates_and_latest_filed_wins(real, monkeypatch):
    _member_fund_read(SERIES)
    _held_only(monkeypatch)
    _norm, res = _run({"v": 1, "nodes": [{"id": "n1", "op": "read_periods",
                                          "args": {"ds": "fundamentals.quarterly", "symbols": [SYM], "fields": SEC_FIELDS, "last": 12}}],
                       "show": {"tables": ["$n1"]}})
    assert [(n["status"], n.get("code")) for n in res["nodes"]] == [("ok", None)]
    t = res["tables"]["n1"]
    by = {r["period_end"]: r for r in t.rows}
    held = [e for e in SEC_ENDS if e != SEC_MISSING]
    # every held quarter, oldest first; the quarter with no filing is absent (never a zero, never invented)
    assert [r["period_end"] for r in t.rows] == held
    assert SEC_MISSING not in by
    # the filing date is carried: each period's is its filing's day
    for e in held:
        if e != RESTATED:
            assert by[e]["filed"] == _filed(e), e
            assert by[e]["restated"] is False, e
    # a restatement: the value filed LAST wins, the period is flagged, and its filed date is the later filing's
    i = SEC_ENDS.index(RESTATED)
    later = _filed(SEC_ENDS[i + 4])
    assert by[RESTATED]["restated"] is True
    assert by[RESTATED]["sec.revenue_q"] == _rev(i) + 7.0
    assert by[RESTATED]["filed"] == later
    # an unrestated field of the restated period keeps its only filing's figure
    assert by[RESTATED]["sec.gross_margin_ttm"] == 40.0 + i


def test_eight_quarters_end_to_end_match_the_seam_test_over_the_real_reader(real, monkeypatch):
    """The same plan the seam test runs, now through the real reader: the same rows and the same growth."""
    _member_fund_read(SERIES)
    _held_only(monkeypatch)
    _norm, res = _run(eight_quarters(SEC_FIELDS))
    assert [(n["status"], n.get("code")) for n in res["nodes"]] == [("ok", None), ("ok", None)]
    t = res["tables"]["n2"]
    held = [e for e in SEC_ENDS if e != SEC_MISSING]
    assert [r["period_end"] for r in t.rows] == held[-8:]
    by = {r["period_end"]: r for r in t.rows}
    assert by["2026-11-01"]["sec.revenue_q.yoy"] == pytest.approx((_rev(11) - _rev(7)) / _rev(7) * 100)
    assert by[RESTATED]["restated"] is True and by[RESTATED]["sec.revenue_q"] == _rev(SEC_ENDS.index(RESTATED)) + 7.0
    assert by["2026-05-03"]["sec.revenue_q.yoy"] is None


def test_not_held_until_a_member_read_and_never_fetched(real, monkeypatch):
    """No member FUND read yet: nothing is held, so the study says not_held and downloads nothing."""
    _held_only(monkeypatch)
    _norm, res = _run({"v": 1, "nodes": [{"id": "n1", "op": "read_periods",
                                          "args": {"ds": "fundamentals.quarterly", "symbols": [SYM], "fields": SEC_FIELDS, "last": 4}}],
                       "show": {"tables": ["$n1"]}})
    n1 = res["nodes"][0]
    assert (n1["status"], n1["code"]) == ("unavailable", "not_held")


def test_no_data_for_a_ticker_the_held_index_does_not_list(real, monkeypatch):
    _member_fund_read(SERIES)
    _held_only(monkeypatch)
    rec, err = PR.load("fundamentals.quarterly", "ZZZZ", SEC_FIELDS, now=NOW)
    assert rec is None and err["code"] == "no_data"


def test_the_held_reader_is_the_real_one_here(real):
    """Guard: this file exercises the reader, not a stand-in (the seam test is the one that patches it)."""
    from api.services.fundamentals_pit import serving_held
    assert PR.held_sec.__module__ == PR.__name__
    assert serving_held.held_series.__module__ == "api.services.fundamentals_pit.serving_held"

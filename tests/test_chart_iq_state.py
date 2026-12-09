"""Chart IQ v6 state table (api/services/chart_iq/state.py): the compact row per (ticker, session) and its read API.

Synthetic payloads only (the v6 contract's shape, made-up prices): no bars.db, no network, no real chart.
"""
from __future__ import annotations

import copy
import sqlite3

import pytest

from api.services.chart_iq import state as S


def _bars(n=40, last="2026-11-30", close=100.0):
    import datetime
    d = datetime.date.fromisoformat(last)
    out = []
    for k in range(n):
        day = (d - datetime.timedelta(days=n - 1 - k)).isoformat()
        c = close - (n - 1 - k) * 0.1
        out.append({"t": day, "o": c - 0.5, "h": c + 1.0, "l": c - 1.0, "c": c, "v": 1000})
    return out


def payload(ticker="AAA", asof="2026-11-30", close=100.0, trigger=101.0, trig_state="waiting", stop_pct=2.0,
            support=98.0, resistance=105.0, pattern_id="pattern:base:2026-11-01", pattern_state="forming", trend="Uptrend",
            tone="up", cycle="Up phase", gap=(99.0, 99.5), rs=91):
    bars = _bars(last=asof, close=close)
    sr = []
    if support is not None:
        sr.append({"id": "sr:%.2f" % support, "area": "sr", "type": "level", "role": "support", "label": "S %.2f" % support,
                   "price": support, "status": "active", "detail": {"structural": "hold"}})
    if resistance is not None:
        sr.append({"id": "sr:%.2f" % resistance, "area": "sr", "type": "level", "role": "resistance",
                   "label": "R %.2f" % resistance, "price": resistance, "status": "active", "detail": {}})
    pattern = []
    if pattern_id:
        pattern = [{"id": pattern_id, "area": "pattern", "type": "box", "role": "bull", "label": "Flat base 4w",
                    "status": pattern_state, "detail": {"name": "Flat base", "state": pattern_state, "current": True,
                                                        "pivot": trigger, "low": 95.0}},
                   {"id": pattern_id.replace("base", "pivot"), "area": "pattern", "type": "pivot", "role": "pivot",
                    "label": "Pivot", "price": trigger, "status": "active", "detail": {}}]
    gaps = []
    if gap:
        gaps = [{"id": "gap:2026-11-20", "area": "gap", "type": "band", "role": "support", "label": "Gap 11/20",
                 "lo": gap[0], "hi": gap[1], "status": "active", "detail": {"dir": "up", "state": "support", "key": True}}]
    plan = {"status": "trigger" if trigger else "no trigger", "close": close, "atr": 2.0, "atr_pct": 2.0, "adr_pct": 2.1,
            "trigger": ({"price": trigger, "source": "pivot", "state": trig_state, "dist_pct": round((trigger / close - 1) * 100, 2),
                         "dist_atr": round((trigger - close) / 2.0, 2), "mark_id": pattern_id.replace("base", "pivot")
                         if pattern_id else None} if trigger else None),
            "fails_below": {"price": 95.0}, "stops": [{"kind": "tight", "price": close - close * stop_pct / 100,
                                                        "pct": stop_pct},
                                                       {"kind": "structure", "price": 96.0, "pct": 5.0, "mark_id": None}],
            "room": {"price": resistance, "pct": 4.0} if resistance else None}
    return {"engine": "v6", "version": "v6.11", "ticker": ticker, "asof": asof, "bars": bars, "read_line": "x",
            "trend_state": {"label": trend, "tone": tone}, "cycle_now": {"phase": cycle, "tone": "bull", "line": "l"},
            "candle_now": {"id": "candle:%s" % asof, "text": "Inside day", "confirm": 101.0, "cancel": 97.0},
            "areas": {"sr": sr, "trend": [], "pattern": pattern, "candle": [], "cycle": [], "gap": gaps},
            "plan": plan, "context": {"rs_rating": {"rating": rs, "asof": asof}, "rs_line": {"new_high": True},
                                      "group": {"rank": 12}, "earnings": {"days": 30}}}


def test_row_carries_the_facts_the_next_phase_reads():
    r = S.row_from_payload(payload())
    assert r["ticker"] == "AAA" and r["asof"] == "2026-11-30" and r["version"] == "v6.11"
    assert r["pattern"] == "Flat base" and r["pattern_stage"] == "forming" and r["pivot"] == 101.0 and r["base_low"] == 95.0
    assert r["trigger"] == 101.0 and r["trigger_src"] == "pivot" and r["trigger_state"] == "waiting" and r["trigger_dist_atr"] == 0.5
    assert r["stop_tight_pct"] == 2.0 and r["stop_struct"] == 96.0 and r["fails_below"] == 95.0
    assert r["support"] == 98.0 and r["support_dist_atr"] == 1.0 and r["resistance"] == 105.0 and r["resistance_dist_atr"] == 2.5
    assert r["trend"] == "Uptrend" and r["cycle"] == "Up phase" and r["candle_id"] == "candle:2026-11-30"
    assert r["rs_rating"] == 91 and r["rs_new_high"] == 1 and r["group_rank"] == 12 and r["er_days"] == 30
    assert [g["id"] for g in r["gaps"]] == ["gap:2026-11-20"]
    assert "pattern:base:2026-11-01" in r["focus_ids"]
    assert r["extra"]["plan"]["status"] == "trigger" and r["extra"]["candle"]["text"] == "Inside day"


def test_row_is_none_for_an_error_and_leaves_the_payload_alone():
    assert S.row_from_payload({"error": "x"}) is None
    assert S.row_from_payload({"ticker": "A", "bars": []}) is None
    p = payload()
    before = copy.deepcopy(p)
    S.row_from_payload(p)
    assert p == before


def test_row_without_pattern_trigger_or_context_is_null_not_invented():
    p = payload(pattern_id=None, trigger=None, gap=None)
    p["context"] = None
    r = S.row_from_payload(p)
    assert r["pattern"] is None and r["trigger"] is None and r["plan_status"] == "no trigger"
    assert r["rs_rating"] is None and r["group_rank"] is None and r["gaps"] == []


def _db(tmp_path, *payloads):
    p = tmp_path / "state.db"
    c = sqlite3.connect(p)
    S.write_rows(c, [S.row_from_payload(x) for x in payloads])
    c.commit()
    c.close()
    return str(p)


def test_latest_history_sessions(tmp_path):
    db = _db(tmp_path, payload(asof="2026-11-27", close=99), payload(asof="2026-11-30"), payload("BBB", asof="2026-11-30"))
    assert S.latest("aaa", db=db)["asof"] == "2026-11-30"
    assert [r["asof"] for r in S.history("AAA", db=db)] == ["2026-11-30", "2026-11-27"]
    assert S.history("AAA", n=1, db=db)[0]["asof"] == "2026-11-30"
    assert S.sessions(db=db) == ["2026-11-30", "2026-11-27"]
    assert S.latest("ZZZ", db=db) is None
    assert isinstance(S.latest("AAA", db=db)["gaps"], list)          # JSON columns come back decoded


def test_reads_never_raise_on_a_missing_or_foreign_file(tmp_path):
    assert S.latest("AAA", db=str(tmp_path / "nope.db")) is None
    empty = tmp_path / "empty.db"
    sqlite3.connect(empty).close()
    assert S.history("AAA", db=str(empty)) == [] and S.scan(db=str(empty)) == [] and S.diff("a", "b", db=str(empty)) == []


def test_default_source_is_the_installed_pack_only_while_its_flag_is_on(monkeypatch):
    monkeypatch.delenv("CHART_IQ_V6_PACK_ENABLED", raising=False)
    assert S.latest("AAA") is None and S.scan() == []


def test_scan_lists_names_at_a_waiting_trigger_tightest_stop_first(tmp_path):
    db = _db(tmp_path,
             payload("AAA", stop_pct=3.0),                                   # 0.5 ATR under its pivot
             payload("BBB", stop_pct=1.0),                                   # same, tighter stop
             payload("CCC", trigger=104.0),                                  # 2 ATR away: not at a trigger
             payload("DDD", trig_state="fired"),                             # already fired
             payload("EEE", trend="Downtrend", tone="down"),                 # downtrend: out by default
             payload("FFF", rs=40))
    got = [r["ticker"] for r in S.scan(db=db)]
    assert got[0] == "BBB" and set(got) == {"AAA", "BBB", "FFF"}
    assert [r["ticker"] for r in S.scan(db=db, min_rs=80)] == ["BBB", "AAA"]
    assert "EEE" in [r["ticker"] for r in S.scan(db=db, exclude_downtrend=False)]
    assert "CCC" in [r["ticker"] for r in S.scan(db=db, max_dist_atr=2.5)]
    assert [r["ticker"] for r in S.scan(db=db, pattern="flat base", min_rs=80)] == ["BBB", "AAA"]
    assert S.scan(db=db, pattern="cup with handle") == []
    assert S.scan(db=db, asof="2020-01-02") == []
    assert len(S.scan(db=db, at_trigger=False, exclude_downtrend=False)) == 6


def test_diff_names_the_transitions_between_two_sessions(tmp_path):
    a = payload(asof="2026-11-27", close=100, trigger=101, support=98, resistance=105, gap=(99.0, 99.5))
    b_up = payload(asof="2026-11-30", close=106, trigger=101, trig_state="fired", support=101, resistance=110,
                   pattern_state="buy zone", gap=None, cycle="Extension")
    other = payload("BBB", asof="2026-11-27", close=100)
    other_b = payload("BBB", asof="2026-11-30", close=97, support=95, resistance=100, gap=None, trend="Sideways",
                      tone="sideways")
    db = _db(tmp_path, a, b_up, other, other_b, payload("NEW", asof="2026-11-30"))
    d = S.diff("2026-11-27", "2026-11-30", db=db)
    kinds = {(t["ticker"], t["kind"]) for t in d}
    assert ("AAA", "trigger_fired") in kinds and ("AAA", "resistance_cleared") in kinds
    assert ("AAA", "pattern_stage") in kinds and ("AAA", "cycle_change") in kinds
    assert ("BBB", "support_lost") in kinds and ("BBB", "trend_change") in kinds and ("BBB", "gap_filled") in kinds
    assert ("NEW", "pattern_new") in kinds and ("NEW", "trigger_new") in kinds
    assert ("AAA", "support_lost") not in kinds
    assert all(t["from"] in ("2026-11-27", None) and t["to"] == "2026-11-30" for t in d)
    assert {t["ticker"] for t in S.diff("2026-11-27", "2026-11-30", tickers=["bbb"], db=db)} == {"BBB"}
    assert S.diff("2026-11-27", "2026-11-30", tickers=[], db=db) == []


def test_the_same_session_twice_is_no_change(tmp_path):
    # a close inside a support band (under its near edge) and a waiting trigger are states, not new events
    p = payload(close=98.5, support=None)
    p["areas"]["sr"].append({"id": "sr:98.00", "area": "sr", "type": "band", "role": "support", "label": "S 98.00",
                             "lo": 98.0, "hi": 99.0, "status": "active", "detail": {}})
    db = _db(tmp_path, p, payload("BBB"))
    assert S.latest("AAA", db=db)["support"] == 99.0
    assert S.diff("2026-11-30", "2026-11-30", db=db) == []


def test_transitions_are_listed_in_the_declared_order():
    a = S.row_from_payload(payload(asof="2026-11-27", trend="Uptrend"))
    b = S.row_from_payload(payload(asof="2026-11-30", pattern_id="pattern:base:2026-11-25", trend="Sideways",
                                   tone="sideways"))
    kinds = [t["kind"] for t in S.transitions(a, b)]
    assert kinds == sorted(kinds, key=S.TRANSITIONS.index)
    assert S.transitions(a, None) == []


def test_prune_keeps_the_newest_sessions(tmp_path):
    c = sqlite3.connect(tmp_path / "m.db")
    S.write_rows(c, [S.row_from_payload(payload(asof=d)) for d in ("2026-11-25", "2026-11-26", "2026-11-27")])
    assert S.prune(c, 2) == 1
    assert [d for (d,) in c.execute("SELECT DISTINCT asof FROM state ORDER BY asof")] == ["2026-11-26", "2026-11-27"]
    assert S.prune(c, 5) == 0


@pytest.mark.parametrize("word", ["odds", "probability", "win rate", "score"])
def test_the_row_carries_no_odds(word):
    import json
    assert word not in json.dumps(S.row_from_payload(payload())).lower()
    assert word not in " ".join(S.COLUMN_NAMES)

"""Custom breadth metrics (owner 2026-12-04): rule grammar, templates, read-back, the minute store and paths."""
import json

import numpy as np
import pytest

from api.services import breadth_custom as bc


@pytest.fixture(autouse=True)
def _store(tmp_path, monkeypatch, request):
    monkeypatch.setenv("BREADTH_CUSTOM_DB", str(tmp_path / "custom.db"))
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    # the store / route mechanics use toy epochs (1_000…): the 9:35 start of a day-range line is tested on its own
    if "real_start" not in request.keywords:
        monkeypatch.setattr(bc, "_start_epoch", lambda d, m=5: 0)
    bc.reset()
    yield
    bc.reset()


TICKERS = ["AAA", "BBB", "CCC", "DDD"]


def _levels():
    n = len(TICKERS)
    sums = {w: np.full(n, 100.0 * (w - 1)) for w in bc.SMA_WINDOWS}     # every prior close = 100
    oks = {w: np.ones(n, bool) for w in bc.SMA_WINDOWS}
    return {"tickers": TICKERS, "prev_close": np.full(n, 100.0), "ema20_prev": np.full(n, 100.0),
            "max52": np.full(n, 120.0), "max52_ok": np.ones(n, bool), "min52": np.full(n, 80.0),
            "min52_ok": np.ones(n, bool), "max20": np.full(n, 110.0), "max20_ok": np.ones(n, bool),
            "min20": np.full(n, 90.0), "min20_ok": np.ones(n, bool), "vol_avg20": np.full(n, 1000.0),
            "sma_prev_sum": sums, "sma_ok": oks, "back": {5: np.full(n, 95.0), 21: np.full(n, 90.0),
                                                          65: np.full(n, 85.0)}}


def _frame(price, high, low=None, open_=None, vol=None):
    lv = _levels()
    d = lambda xs: dict(zip(TICKERS, xs))                                      # noqa: E731
    return bc.build_frame(lv, d(price), d(open_ or [100.0] * 4), d(high), d(low or [99.0] * 4),
                          d(vol or [500.0] * 4))


AT_HIGH = {"measure": "count", "when": {"cmp": [{"field": "price"}, ">=", {"field": "day_high", "pct": -0.25}]}}


def test_validate_refuses_anything_outside_the_grammar():
    for bad in ({"measure": "sum", "when": AT_HIGH["when"]},
                {"measure": "count", "when": {"cmp": [{"field": "rsi"}, ">", {"num": 70}]}},
                {"measure": "count", "when": {"cmp": [{"field": "price"}, "==", {"num": 1}]}},
                {"measure": "count", "when": {"exec": "import os"}},
                {"measure": "count", "when": {"cmp": [{"field": "price"}, ">", {"num": float("nan")}]}},
                {"measure": "net", "when": AT_HIGH["when"]}):
        with pytest.raises(bc.RuleError):
            bc.validate(bad)
    deep = {"all": [AT_HIGH["when"]] * 9}
    with pytest.raises(bc.RuleError):
        bc.validate({"measure": "count", "when": deep})


def test_templates_compile_the_common_asks_instantly():
    cases = {
        "stocks at the high of the day": ("count", "At high of day"),
        "How many stocks are trading within 1% of their high of the day": ("count", "Within 1% of high"),
        "number of stocks making lows of the day": ("count", "At low of day"),
        "% of stocks up 3% from the open": ("pct", "Up 3% from open"),
        "down 2% from yesterday's close": ("count", "Down 2% from yesterday"),
        "above the 50-day moving average": ("count", "Above 50-day"),
        "new 52 week highs": ("count", "New 52w highs today"),
        "highs of the day minus lows of the day": ("net", "Highs vs lows of day"),
    }
    for text, (measure, name) in cases.items():
        out = bc.compile_text(text)
        assert out["ok"] and out["source"] == "template", text
        assert out["rule"]["measure"] == measure and out["name"] == name, text
    within = bc.compile_text("within 1% of the high of the day")["rule"]["when"]["cmp"]
    assert within[2] == {"field": "day_high", "pct": -1.0}


def test_without_a_key_an_unusual_ask_says_what_works():
    out = bc.compile_text("stocks whose volume is twice normal and that gapped up")
    assert not out["ok"] and "at the high of the day" in out["reason"]


class _Resp:
    def __init__(self, payload):
        self.content = [type("B", (), {"type": "text", "text": json.dumps(payload)})()]
        self.stop_reason = "end_turn"


class _Client:
    def __init__(self, *payloads):
        self.payloads, self.calls = list(payloads), []
        self.messages = self

    def create(self, **kw):
        self.calls.append(kw)
        return _Resp(self.payloads.pop(0))


def test_claude_compiles_the_long_tail_and_a_bad_rule_is_sent_back_once():
    good = {"measure": "count", "when": {"all": [
        {"cmp": [{"field": "volume"}, ">", {"times": ["avg_volume_20d", 2]}]},
        {"cmp": [{"field": "day_open"}, ">", {"field": "prev_close", "pct": 1}]}]}}
    client = _Client({"ok": True, "reason": "", "name": "Gap ups on volume", "rule": json.dumps({"measure": "x"})},
                     {"ok": True, "reason": "", "name": "Gap ups on volume", "rule": json.dumps(good)})
    out = bc.compile_text("gapped up on twice normal volume", client=client)
    assert out["ok"] and out["source"] == "claude" and out["name"] == "Gap ups on volume"
    assert len(client.calls) == 2 and "rejected" in client.calls[1]["messages"][0]["content"]
    assert "2x the 20-day average volume" in out["readback"] and "1% above yesterday's close" in out["readback"]


def test_claude_can_say_no():
    client = _Client({"ok": False, "reason": "News isn't something we can count per stock.", "name": "", "rule": ""})
    out = bc.compile_text("stocks with good news today", client=client)
    assert not out["ok"] and "News" in out["reason"]


def test_readback_says_exactly_what_is_counted():
    assert bc.readback(bc.validate(AT_HIGH)) == \
        "Each minute, the number of stocks where price now is at or above 0.25% below today's high."
    up = bc.compile_text("% of stocks up 3% from the open")["rule"]
    assert bc.readback(up) == "Each minute, the % of stocks where price now is up 3% or more from today's open."


def test_evaluate_counts_and_shares_out_of_the_stocks_that_printed():
    f = _frame([110.0, 100.0, 99.9, np.nan], [110.0, 105.0, 100.0, 101.0])
    lv = bc._unpack(bc._pack(bc._level_arrays(_levels())), len(bc._LEVEL_ROWS))
    fr = bc._unpack(bc._pack([f[k] for k in bc.FRAME_KEYS]), len(bc.FRAME_KEYS))
    r = bc.evaluate(bc.validate(AT_HIGH), fr, lv)
    assert (r["count"], r["of"]) == (2, 3)              # AAA at its high, CCC within 0.25%; DDD never printed
    pct = bc.evaluate(bc.validate(dict(AT_HIGH, measure="pct")), fr, lv)
    assert pct["value"] == pytest.approx(66.7)
    above50 = bc.validate({"measure": "count", "when": {"cmp": [{"field": "price"}, ">", {"field": "sma_50"}]}})
    assert bc.evaluate(above50, fr, lv)["count"] == 1   # only AAA's 110 lifts it over its 50-day (~100.2)


def test_a_new_metric_fills_the_whole_session_from_the_store_at_once():
    lv = _levels()
    bc.record_frame("2026-12-04", _frame([100.0] * 4, [101.0] * 4), lv, now=1_000)
    bc.record_frame("2026-12-04", _frame([101.0] * 4, [101.0] * 4), lv, now=1_030)     # too soon: skipped
    bc.record_frame("2026-12-04", _frame([101.0, 101.0, 100.0, 100.0], [101.0] * 4), lv, now=1_060)
    p = bc.path(bc.validate(AT_HIGH))
    assert p["session"] == "2026-12-04"
    assert [(pt["t"], pt["v"]) for pt in p["points"]] == [(1_000, 0), (1_060, 2)]
    bc.record_frame("2026-12-04", _frame([101.0] * 4, [101.0] * 4), lv, now=1_120)
    p2 = bc.path(bc.validate(AT_HIGH))                  # incremental: only the new minute is read
    assert [pt["v"] for pt in p2["points"]] == [0, 2, 4] and p2["last"]["of"] == 4


def test_the_store_is_self_contained_per_session():
    """After the close the live levels roll; the session's own stored levels keep its MA metrics right."""
    lv = _levels()
    bc.record_frame("2026-12-04", _frame([110.0] * 4, [110.0] * 4), lv, now=2_000)
    bc._frames_cache.clear()                            # a different worker, nothing in memory
    above50 = bc.validate({"measure": "count", "when": {"cmp": [{"field": "price"}, ">", {"field": "sma_50"}]}})
    assert bc.path(above50)["last"]["count"] == 4


def test_old_sessions_are_pruned():
    lv = _levels()
    for i in range(bc.RETENTION_SESSIONS + 2):
        bc.record_frame(f"2026-11-{10 + i:02d}", _frame([100.0] * 4, [100.0] * 4), lv, now=10_000 + i * 100)
    with bc._conn() as c:
        sessions = [r[0] for r in c.execute("SELECT DISTINCT session_date FROM frame")]
    assert len(sessions) == bc.RETENTION_SESSIONS and min(sessions) == "2026-11-12"


def test_members_keep_their_own_metrics_up_to_the_cap():
    m = bc.save_metric("u1", "  At   high  ", AT_HIGH, "at the high of the day")
    assert m["name"] == "At high" and m["key"] == f"custom:{m['id']}" and m["measure"] == "count"
    assert bc.list_metrics("u2") == [] and bc.get_metric("u2", m["id"]) is None
    for i in range(bc.MAX_METRICS_PER_MEMBER - 1):
        bc.save_metric("u1", f"m{i}", AT_HIGH)
    with pytest.raises(bc.RuleError):
        bc.save_metric("u1", "one too many", AT_HIGH)
    assert not bc.delete_metric("u2", m["id"]) and bc.delete_metric("u1", m["id"])
    with pytest.raises(bc.RuleError):
        bc.save_metric("u1", "bad", {"measure": "count", "when": {"cmp": [{"field": "nope"}, ">", {"num": 1}]}})


def test_the_dev_demo_seeds_a_session_only_behind_its_flag(monkeypatch):
    from api.services import breadth_custom_demo as demo
    monkeypatch.delenv("BREADTH_CUSTOM_DEMO", raising=False)
    assert demo.ensure_session("2026-12-03") is None and bc.latest_session() is None
    monkeypatch.setenv("BREADTH_CUSTOM_DEMO", "1")
    demo.seed("2026-12-03", n=200, minutes=30)
    p = bc.path(bc.validate(AT_HIGH))
    assert p["session"] == "2026-12-03" and len(p["points"]) == 30
    assert 0 <= p["last"]["count"] <= p["last"]["of"] == 200


def test_the_routes_build_save_draw_and_delete_a_metric(monkeypatch):
    """compile → preview → save → path → list → delete, through the real app with a signed-in member."""
    from fastapi.testclient import TestClient
    import api.main as main
    from api.routers import breadth_monitor as rm
    lv = _levels()
    bc.record_frame("2026-12-04", _frame([100.0] * 4, [101.0] * 4), lv, now=5_000)
    bc.record_frame("2026-12-04", _frame([101.0, 101.0, 100.0, 100.0], [101.0] * 4), lv, now=5_060)
    main.app.dependency_overrides[rm.require_paid] = lambda: {"id": "member-1", "plan": "pro"}
    try:
        c = TestClient(main.app)
        built = c.post("/api/breadth-monitor/custom/compile", json={"text": "stocks at the high of the day"}).json()
        assert built["ok"] and built["now"]["value"] == 2 and built["now"]["session"] == "2026-12-04"
        pct = c.post("/api/breadth-monitor/custom/preview", json={"rule": dict(built["rule"], measure="pct")}).json()
        assert pct["ok"] and pct["now"]["value"] == 50.0 and "% of stocks" in pct["readback"]
        bad = c.post("/api/breadth-monitor/custom/preview", json={"rule": {"measure": "count", "when": {"x": 1}}}).json()
        assert not bad["ok"]
        saved = c.post("/api/breadth-monitor/custom", json={"name": "At HOD", "rule": built["rule"],
                                                           "text": "stocks at the high of the day"}).json()
        key = saved["key"]
        line = c.get(f"/api/breadth-monitor/custom/{saved['id']}/path").json()
        assert line["ok"] and line["date"] == "2026-12-04" and line["path"][key] == [[5_000, 0], [5_060, 2]]
        assert line["open"][key] == 0
        assert [m["key"] for m in c.get("/api/breadth-monitor/custom").json()["metrics"]] == [key]
        assert c.get("/api/breadth-monitor/custom/zzz/path").status_code == 404
        assert c.delete(f"/api/breadth-monitor/custom/{saved['id']}").json() == {"ok": True}
        assert c.get("/api/breadth-monitor/custom").json()["metrics"] == []
    finally:
        main.app.dependency_overrides.pop(rm.require_paid, None)


def test_members_are_the_stocks_behind_the_count_biggest_volume_first():
    lv = _levels()
    bc.record_frame("2026-12-04", _frame([101.0, 101.0, 100.0, 101.0], [101.0] * 4, vol=[10.0, 30.0, 99.0, 20.0]),
                    lv, now=7_000)
    who = bc.members(bc.validate(AT_HIGH))
    assert who == {"tickers": ["BBB", "DDD", "AAA"], "total": 3}
    assert bc.members(bc.validate(AT_HIGH), limit=1)["tickers"] == ["BBB"]


def test_ask_answers_in_one_call(monkeypatch):
    from fastapi.testclient import TestClient
    import api.main as main
    from api.routers import breadth_monitor as rm
    lv = _levels()
    bc.record_frame("2026-12-04", _frame([100.0] * 4, [101.0] * 4), lv, now=8_000)
    bc.record_frame("2026-12-04", _frame([101.0, 101.0, 100.0, 100.0], [101.0] * 4), lv, now=8_060)
    main.app.dependency_overrides[rm.require_paid] = lambda: {"id": "member-2", "plan": "pro"}
    try:
        a = TestClient(main.app).post("/api/breadth-monitor/custom/ask",
                                      json={"text": "how many stocks are at their high of the day?"}).json()
        assert a["ok"] and a["name"] == "At high of day" and a["date"] == "2026-12-04"
        assert a["now"]["value"] == 2 and a["open"] == 0 and a["points"] == [[8_000, 0], [8_060, 2]]
        assert sorted(a["members"]["tickers"]) == ["AAA", "BBB"] and a["members"]["total"] == 2
        no = TestClient(main.app).post("/api/breadth-monitor/custom/ask", json={"text": ""}).json()
        assert not no["ok"]
    finally:
        main.app.dependency_overrides.pop(rm.require_paid, None)


def test_a_metric_is_edited_in_place_and_only_by_its_owner(monkeypatch):
    from fastapi.testclient import TestClient
    import api.main as main
    from api.routers import breadth_monitor as rm
    m = bc.save_metric("member-4", "At HOD", AT_HIGH, "at the high of the day")
    low = {"measure": "pct", "when": {"cmp": [{"field": "price"}, "<=", {"field": "day_low", "pct": 0.25}]}}
    main.app.dependency_overrides[rm.require_paid] = lambda: {"id": "member-4", "plan": "pro"}
    try:
        c = TestClient(main.app)
        out = c.put(f"/api/breadth-monitor/custom/{m['id']}", json={"name": "At LOD", "rule": low,
                                                                   "text": "at the low of the day"}).json()
        assert out["id"] == m["id"] and out["key"] == m["key"] and out["name"] == "At LOD" and out["measure"] == "pct"
        assert c.put(f"/api/breadth-monitor/custom/{m['id']}", json={"name": "x", "rule": {"bad": 1}}).status_code == 400
        assert c.put("/api/breadth-monitor/custom/0123456789ab", json={"name": "x", "rule": low}).status_code == 404
    finally:
        main.app.dependency_overrides.pop(rm.require_paid, None)
    assert bc.update_metric("someone-else", m["id"], "x", low) is None


# ── (owner 2026-12-05) which way is good, and the 9:35 start ───────────────────────────────────────

AT_LOW = {"measure": "count", "when": {"cmp": [{"field": "price"}, "<=", {"field": "day_low", "pct": 0.25}]}}


@pytest.mark.parametrize("text, better, late", [
    ("at the low of the day", "lower", True),
    ("at the high of the day", "higher", True),
    ("within 2% of the low of the day", "lower", True),
    ("down 4% from the open", "lower", False),
    ("up 4% from yesterday's close", "higher", False),
    ("below the 50-day", "lower", False),
    ("above the 200-day", "higher", False),
    ("new 52-week lows", "lower", False),           # a fixed level: real at 9:31, no late start
    ("new 52-week highs", "higher", False),
    ("highs of the day minus lows of the day", "higher", True),
])
def test_the_good_direction_and_late_start_are_read_off_the_rule(text, better, late):
    r = bc.validate(bc.template(text)["rule"])
    assert bc.better_of(r) == better and bc.late_start(r) is late


def test_the_members_own_direction_wins_and_is_kept_through_validation():
    r = bc.validate({**AT_LOW, "better": "higher"})
    assert r["better"] == "higher" and bc.better_of(r) == "higher"
    assert "better" not in bc.validate({**AT_LOW, "better": "sideways"})


@pytest.mark.real_start
def test_a_day_range_line_starts_at_935(monkeypatch):
    open_ = bc._start_epoch("2026-12-07") - 5 * 60
    s = {"as_of": [open_ + 60 * i for i in range(10)], "frames": [None] * 10, "fps": ["f"] * 10,
         "levels": {"f": (TICKERS, None, {})}}
    monkeypatch.setattr(bc, "_session", lambda d: s)
    monkeypatch.setattr(bc, "evaluate", lambda rule, fr, lv, ctx=None: {"value": 1, "count": 1, "of": 4})
    p = bc.path(AT_LOW, "2026-12-07")
    assert [pt["t"] for pt in p["points"]] == s["as_of"][5:]
    assert len(bc.path(AT_HIGH | {"measure": "pct"}, "2026-12-07")["points"]) == 5       # same rule family
    below = {"measure": "count", "when": {"cmp": [{"field": "price"}, "<", {"field": "sma_50"}]}}
    assert len(bc.path(below, "2026-12-07")["points"]) == 10                              # from the open

"""A new rule run over every stock now (`api/services/screener/own_run.py`), and the helper that does it."""
from __future__ import annotations

import contextlib
import datetime
import threading
import time
from zoneinfo import ZoneInfo

import pytest

from api.services import daily_counters
from api.services.journal_two.calendar import et_today
from api.services.screener import own_rules, own_run, own_run_child, query, scan_store, snapshot_db

DAY = 20261224
STOCKS = [f"S{i:03d}" for i in range(200)]
DOC = own_rules.definition("every(close > close[1], 3)", "Three up days")
NAME = own_rules.handle(DOC)


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "screener.db"))
    monkeypatch.setattr(scan_store, "_INITED", set())
    monkeypatch.setattr(own_run, "finished_day", lambda now=None: DAY)
    monkeypatch.setattr(own_run, "IDLE_S", .05)
    daily_counters.clear()
    yield
    deadline = time.monotonic() + 5
    while own_run._WORKERS and time.monotonic() < deadline:
        time.sleep(.01)
    with own_run._LOCK:
        own_run._JOBS.clear()
        own_run._DAY.clear()


class Helper:
    """Answers as the helper does: every tenth stock is on the list, one in fifty has no price."""
    asked, wait, drop, fail, day, cpu, late, slow, die = [], None, 50, 0, DAY, .001, False, False, 0

    def __init__(self):
        pass

    def ask(self, q):
        type(self).asked.append(q)
        if type(self).fail:
            type(self).fail -= 1
            raise RuntimeError("no")
        if q["ask"] == "day":
            return {"day": self.day, "stocks": STOCKS}
        if type(self).slow:
            raise own_run.TooSlow("no")
        if type(self).late:
            return {"late": True}
        if type(self).die:
            type(self).die -= 1
            raise RuntimeError("the helper is gone")
        if type(self).wait and STOCKS[-1] in q["stocks"]:
            type(self).wait.wait(5)
        nums = [int(s[1:]) for s in q["stocks"]]
        gone = [n for n in nums if n % self.drop == 1]
        return {"evaluated": len(nums), "answered": len(nums) - len(gone), "dropped": len(gone), "not_computable": 0, "freshness": "live", "cpu": self.cpu * len(q["stocks"]),
                "hits": {f"S{n:03d}": 1.0 for n in nums if n % 10 == 0}, "missed": [{"ticker": f"S{n:03d}", "reason": "no-bars"} for n in gone]}

    def stop(self):
        pass


@pytest.fixture
def helper(store, monkeypatch):
    kind = type("H", (Helper,), {"asked": []})
    monkeypatch.setattr(own_run, "Child", kind)
    return kind


def until(ask, what=lambda g: g["state"] != "running", secs=8):
    end = time.monotonic() + secs
    while time.monotonic() < end:
        got = ask()
        if what(got):
            return got
        time.sleep(.01)
    raise AssertionError(f"still {got}")


def spent(member):
    return daily_counters.value(et_today(), own_run.SCOPE, member)


def filed(name=NAME):
    return scan_store.latest_coverage_for([name], "D").get(name)


# ── the run ───────────────────────────────────────────────────────────────────────────────────────────

def test_a_rule_is_run_over_every_stock_and_filed_where_a_list_reads_it(helper):
    first = own_run.ask("m1", DOC)
    assert first["state"] == "running" and first["handle"] == NAME
    got = until(lambda: own_run.ask("m1", DOC))
    assert got == {"handle": NAME, "state": "done", "checked": 200, "of": 200, "found": 20, "day": DAY, "missing": 4, "unjudged": 0}
    assert sorted(s for q in helper.asked if q["ask"] == "run" for s in q["stocks"]) == STOCKS, "every stock once"
    assert {k: filed()[k] for k in ("as_of", "evaluated", "answered", "dropped")} == {"as_of": DAY, "evaluated": 200, "answered": 196, "dropped": 4}
    joins: list = []
    query._scan_clauses({"key": "scan", "op": "in", "value": NAME, "label": "Three up days", "rule": "kept by the page"}, [], [], joins)
    assert joins == [{"def_hash": NAME, "as_of": DAY, "applied": True}]
    with contextlib.closing(snapshot_db.connect()) as conn:
        assert [r[0] for r in conn.execute("SELECT ticker FROM scan_hits WHERE def_hash=? ORDER BY ticker", (NAME,))] == STOCKS[::10]


OLD_NAME = "sha256:" + "a1" * 32 + "~s2"                                         # what these words were filed under when a list was saved


def _list(*own, value=None):
    """A list as a page asks for it: stocks that are not ETFs, by rules in the member's own words."""
    names = [r["handle"] for r in own]
    return {"filters": [{"key": "security_type", "op": "not_in", "values": ["ETF"]}, {"key": "scan", "op": "in", "value": value or names, "own": list(own)}]}


def _held(name=OLD_NAME, rule="every(close > close[1], 3)"):
    return {"handle": name, "name": "Three up days", "rule": rule, "lines": []}


def _file(name, day, stocks):
    scan_store.record_hits(name, "D", day, stocks)
    scan_store.record_coverage(name, "D", day, evaluated=4, answered=4, dropped=0, not_computable=0, dropped_symbols=[])


@pytest.fixture
def market(store):
    snapshot_db.init_db()
    snapshot_db.upsert_rows([{"ticker": t, "security_type": kind, "price": 10.0, "snapshot_date": "2026-12-24", "bars_asof": "2026-12-24"}
                             for t, kind in (("AAA", "Stock"), ("BBB", "ADR"), ("CCC", "Stock"), ("FUND", "ETF"))])


def _read(spec):
    got = query.run_scan(spec)
    return sorted(r["ticker"] for r in got["rows"]), got["total"], got["scan_joins"]


def test_a_list_saved_under_an_older_handle_still_finds_its_stocks(market):
    """The run files a rule under what its words give today. The list keeps the handle of the day it was made (seen live 2026-12-25)."""
    _file(NAME, DAY, ["AAA", "BBB", "FUND"])
    assert _read(_list(_held())) == (["AAA", "BBB"], 2, [{"def_hash": OLD_NAME, "as_of": DAY, "applied": True}]), "told by the handle the page knows"
    assert query.preview_count(_list(_held()))["count"] == 2


@pytest.mark.parametrize("old_day,now_day,stocks", [(20261223, DAY, ["AAA"]), (DAY, 20261223, ["CCC"]), (DAY, DAY, ["AAA"]), (DAY, None, ["CCC"])])
def test_of_an_old_answer_and_todays_the_newer_is_read(market, old_day, now_day, stocks):
    """The nightly run goes on filing a scan the member kept under its old handle: its newer answer is not thrown away."""
    _file(OLD_NAME, old_day, ["CCC"])
    if now_day:
        _file(NAME, now_day, ["AAA"])
    assert _read(_list(_held()))[0] == stocks


def test_a_rule_whose_words_can_no_longer_be_read_is_read_by_its_handle(market):
    _file(OLD_NAME, DAY, ["CCC"])
    for rule in ("no such words", "", None, 7):
        assert _read(_list(_held(rule=rule)))[0] == ["CCC"], rule
        assert query._own_handles({"own": [_held(rule=rule)]}, {OLD_NAME}) == {OLD_NAME: OLD_NAME}, "the store is never asked for a name that is none"


def test_a_rule_nobody_has_checked_yet_shows_no_stock(market):
    assert _read(_list(_held())) == ([], 0, [{"def_hash": OLD_NAME, "as_of": None, "applied": False}])


def test_only_the_scans_a_list_asks_for_are_joined(market):
    """Words beside the filter that it does not name change nothing, and a saved scan is never read as somebody's words."""
    _file(OLD_NAME, DAY, ["CCC"])
    _file(NAME, DAY, ["AAA"])
    assert _read(_list(_held(name="sha256:" + "b2" * 32), value=OLD_NAME))[0] == ["CCC"]


def test_a_list_of_very_many_rules_works_out_a_few_again(market, monkeypatch):
    asked = []
    monkeypatch.setattr(own_rules, "handle_now", lambda text: asked.append(text))
    query._scan_clauses({"key": "scan", "op": "in", "value": [f"h{i}" for i in range(40)], "own": [_held(f"h{i}", f"close > {i}") for i in range(40)]}, [], [], None)
    assert len(asked) == query.OWN_READ_AGAIN


def test_nothing_is_filed_until_the_last_stock_is_checked(helper, monkeypatch):
    """A list reads a scan by its receipt: half a market must never read as the market."""
    monkeypatch.setattr(own_run, "FIRST_PIECE", 20)
    monkeypatch.setattr(own_run, "PIECE", 20)
    helper.wait = threading.Event()
    got = until(lambda: own_run.ask("m1", DOC), lambda g: g["checked"] == 180)
    assert got["state"] == "running" and got["found"] == 18 and filed() is None
    helper.wait.set()
    until(lambda: own_run.ask("m1", DOC))
    assert filed()["evaluated"] == 200


def test_asking_again_starts_nothing(helper):
    until(lambda: own_run.ask("m1", DOC))
    n = len(helper.asked)
    assert own_run.ask("m2", DOC)["state"] == "done"
    with own_run._LOCK:
        own_run._JOBS.clear()
    assert own_run.ask("m2", DOC) == {"handle": NAME, "state": "done", "checked": 200, "of": 200, "day": DAY, "missing": 4, "unjudged": 0}, "read off the receipt"
    assert len(helper.asked) == n


def test_an_answer_from_an_older_day_is_run_again(helper):
    scan_store.record_hits(NAME, "D", 20261223, ["OLD"])
    scan_store.record_coverage(NAME, "D", 20261223, evaluated=1, answered=1, dropped=0, not_computable=0, dropped_symbols=[])
    until(lambda: own_run.ask("m1", DOC))
    assert filed()["as_of"] == DAY


def test_an_answer_from_the_newest_day_held_is_not_run_again(helper):
    """The clock says the 24th is over, the store's newest day is still the 23rd."""
    helper.day = 20261223
    scan_store.record_hits(NAME, "D", 20261223, ["AAA"])
    scan_store.record_coverage(NAME, "D", 20261223, evaluated=3, answered=1, dropped=0, not_computable=2, dropped_symbols=[])
    got = until(lambda: own_run.ask("m1", DOC))
    assert got["state"] == "done" and got["unjudged"] == 2 and "found" not in got, "it counted nothing itself"
    assert [q["ask"] for q in helper.asked] == ["day"] and spent("m1") == 0, "nothing was run, so nothing is taken from the day"


def test_a_day_whose_prices_are_not_in_is_said_and_not_filed(helper):
    helper.drop = 3
    got = until(lambda: own_run.ask("m1", DOC))
    assert (got["state"], got["why"]) == ("failed", own_run.NO_PRICES) and filed() is None
    until(lambda: {"state": "done" if spent("m1") == 0 else "running"})      # the run is the member's again


def test_a_market_without_the_days_price_is_said_as_that_and_the_run_given_back_once(helper):
    """Several helpers can find it at the same moment."""
    helper.late = True
    for _ in range(3):
        daily_counters.take(et_today(), [daily_counters.Charge(own_run.SCOPE, "m1", 1, 80)])
    got = until(lambda: own_run.ask("m1", DOC))
    assert (got["state"], got["why"]) == ("failed", own_run.NO_PRICES) and filed() is None
    until(lambda: {"state": "done" if spent("m1") == 3 else "running"})
    own_run._not_in(own_run._JOBS[NAME])                                     # another helper, a moment later
    assert spent("m1") == 3


def test_a_rule_that_would_take_too_long_is_ended_after_its_first_pieces(helper, monkeypatch):
    monkeypatch.setattr(own_run, "HELPERS", 1)
    monkeypatch.setattr(own_run, "JUDGED_AT", 40)
    helper.cpu = own_run.BUDGET_S / len(STOCKS) * 1.01                      # over every stock, just too much
    got = until(lambda: own_run.ask("m1", DOC))
    assert (got["state"], got["why"], got["checked"]) == ("failed", own_run.TOO_HEAVY, 40) and filed() is None
    with own_run._LOCK:
        own_run._JOBS.clear()
    helper.cpu = own_run.BUDGET_S / len(STOCKS) * .99
    assert until(lambda: own_run.ask("m1", DOC))["state"] == "done"


@pytest.mark.parametrize("cpu, sizes", [(.001, [15, 120, 65]), (.05, [15] + [30] * 6 + [5]), (9, [15] + [5] * 37)])
def test_a_piece_is_as_many_stocks_as_a_turn_has_time_for(helper, monkeypatch, cpu, sizes):
    """So a heavy rule does not hold every helper while an ordinary one waits."""
    monkeypatch.setattr(own_run, "HELPERS", 1)
    monkeypatch.setattr(own_run, "JUDGED_AT", 10_000)
    helper.cpu = cpu
    assert until(lambda: own_run.ask("m1", DOC))["state"] == "done"
    cut = [q["stocks"] for q in helper.asked if q["ask"] == "run"]
    assert [len(c) for c in cut] == sizes and sum(cut, []) == STOCKS, "every stock once, in order"


def test_a_piece_whose_helper_died_is_done_again_whole(helper):
    helper.die = 2
    got = until(lambda: own_run.ask("m1", DOC))
    assert (got["state"], got["checked"], got["found"]) == ("done", 200, 20) and filed()["evaluated"] == 200


def test_a_piece_that_never_ends_ends_the_rule_and_is_not_tried_again(helper, monkeypatch):
    monkeypatch.setattr(own_run, "HELPERS", 1)
    helper.slow = True
    got = until(lambda: own_run.ask("m1", DOC))
    assert (got["state"], got["why"]) == ("failed", own_run.TOO_HEAVY)
    assert [q["ask"] for q in helper.asked] == ["day", "run"]


def test_a_piece_that_fails_is_tried_again_and_a_rule_that_keeps_failing_says_so(helper):
    helper.fail = 2
    assert until(lambda: own_run.ask("m1", DOC))["state"] == "done"
    other = own_rules.definition("close > 5")
    helper.fail = 99
    got = until(lambda: own_run.ask("m1", other))
    assert (got["state"], got["why"]) == ("failed", own_run.BROKE) and filed(own_rules.handle(other)) is None


# ── how much of it ────────────────────────────────────────────────────────────────────────────────────

def _docs(n): return [own_rules.definition(f"close > {i + 1}") for i in range(n)]


def test_asked_for_all_at_once_a_member_still_has_no_more_than_their_places(helper, monkeypatch):
    """The places are looked at and taken in one go."""
    helper.wait, went, docs = threading.Event(), [], _docs(20)
    real = daily_counters.take
    monkeypatch.setattr(daily_counters, "take", lambda *a: time.sleep(.05) or real(*a))
    together = threading.Barrier(len(docs))

    def one(d):
        together.wait()
        went.append(own_run.standing("m1", d)["state"])
    ts = [threading.Thread(target=one, args=(d,)) for d in docs]
    try:
        [t.start() for t in ts]
        [t.join() for t in ts]
    finally:
        helper.wait.set()
    assert sorted(went) == ["running"] * own_run.MEMBER_WAITING + ["waiting"] * (20 - own_run.MEMBER_WAITING)
    until(lambda: {"state": "running" if any(j["state"] == "running" for j in own_run._JOBS.values()) else "done"})
    assert spent("m1") == own_run.MEMBER_WAITING


def test_two_who_ask_for_the_same_rule_at_once_share_one_run(helper):
    together = threading.Barrier(2)
    ts = [threading.Thread(target=lambda m=m: (together.wait(), own_run.ask(m, DOC))) for m in ("a", "b")]
    [t.start() for t in ts]
    [t.join() for t in ts]
    until(lambda: own_run.ask("a", DOC))
    assert spent("a") + spent("b") == 1


def test_one_member_and_everybody_have_a_limit_at_once(helper, monkeypatch):
    helper.wait = threading.Event()
    docs = _docs(own_run.MAX_WAITING + 1)
    try:
        for d in docs[:own_run.MEMBER_WAITING]:
            own_run.ask("m1", d)
        with pytest.raises(own_run.RunRefused, match="other scans"):
            own_run.ask("m1", docs[own_run.MEMBER_WAITING])
        assert own_run.ask("m1", docs[0])["state"] == "running", "asking how it stands is not a new run"
        for i, d in enumerate(docs[own_run.MEMBER_WAITING:own_run.MAX_WAITING]):
            own_run.ask(f"other{i}", d)
        with pytest.raises(own_run.RunRefused, match="Many scans"):
            own_run.ask("last", docs[-1])
    finally:
        helper.wait.set()
    until(lambda: {"state": "running" if any(j["state"] == "running" for j in own_run._JOBS.values()) else "done"})


def test_a_member_has_a_day_of_new_runs(helper, monkeypatch):
    monkeypatch.setattr(own_run, "MEMBER_DAY", 1)
    docs = _docs(2)
    until(lambda: own_run.ask("once a day", docs[0]))
    got = until(lambda: own_run.ask("once a day", docs[1]))
    assert (got["state"], got["why"]) == ("failed", own_run.DAY_CAP)
    assert own_run.ask("once a day", docs[0])["state"] == "done"
    assert until(lambda: own_run.ask("another", docs[1]))["state"] == "done", "one member's limit is not another's"


@pytest.mark.parametrize("when, day", [
    ((2026, 12, 18, 17, 59), 20261217), ((2026, 12, 18, 18, 0), 20261218), ((2026, 12, 19, 12, 0), 20261218), ((2026, 12, 21, 9, 0), 20261218),
    ((2026, 12, 21, 12, 0), 20261218), ((2026, 12, 25, 20, 0), 20261224),
])
def test_a_day_counts_once_it_is_over(when, day):
    assert own_run.finished_day(datetime.datetime(*when, tzinfo=ZoneInfo("America/New_York"))) == day


# ── the helper ────────────────────────────────────────────────────────────────────────────────────────

def _prices(closes, last=DAY):
    day, out = datetime.datetime.strptime(str(last), "%Y%m%d").date(), []
    for c in reversed(closes):
        out.append({"t": int(day.strftime("%Y%m%d")), "o": c, "h": c + 1, "l": c - 1, "c": c, "v": 1000})
        day -= datetime.timedelta(days=3 if day.weekday() == 0 else 1)
    return out[::-1]


def test_the_helper_answers_with_the_sweeps_own_evaluator(monkeypatch):
    from api.services import local_bars
    flat = [50.0] * 440
    held = {"UP": _prices(flat + [51, 52, 53]), "DOWN": _prices(flat + [51, 52, 51]), "LATE": _prices(flat + [51, 52, 53], last=20261223),
            "EXTRA": _prices(flat + [51, 52, 53, 40], last=20261228)}
    monkeypatch.setattr(local_bars, "read_bars", lambda s, tf, n: held.get(s, []))
    got = own_run_child.answer({"ask": "run", "doc": DOC, "stocks": ["UP", "DOWN", "LATE", "NONE", "EXTRA"], "day": DAY})
    assert set(got["hits"]) == {"UP"} and (got["evaluated"], got["answered"], got["dropped"]) == (5, 3, 2) and got["cpu"] >= 0
    assert {m["ticker"] for m in got["missed"]} == {"LATE", "NONE"}


def test_a_market_the_rule_names_must_have_the_day_too(monkeypatch):
    from api.services import local_bars
    held = {"UP": _prices([50.0] * 440), "SPY": _prices([50.0] * 440, last=20261223)}
    monkeypatch.setattr(local_bars, "read_bars", lambda s, tf, n: held.get(s, []))
    q = {"ask": "run", "doc": own_rules.definition('market("SPY", close > close[1]) or close > 1'), "stocks": ["UP"], "day": DAY}
    assert own_run_child.answer(q) == {"late": True}
    held["SPY"] = _prices([50.0] * 440)
    assert own_run_child.answer(q)["evaluated"] == 1


def test_the_day_is_one_nearly_every_stock_has(monkeypatch):
    """Nearly as many as have the fullest of the last days: on any day some stocks have no price at all."""
    from api.services import local_bars
    monkeypatch.setattr(own_run, "finished_day", lambda now=None: DAY)
    late, stocks = {"n": 6}, [f"S{i:03d}" for i in range(100)]
    never = lambda s: int(s[1:]) >= 90                                      # noqa: E731 - last traded in the spring
    monkeypatch.setattr(local_bars, "read_bars", lambda s, tf, n: _prices([1.0] * 8, last=20260415 if never(s) else 20261223 if int(s[1:]) < late["n"] else DAY))
    assert own_run_child.newest_day(stocks) == 20261223
    late["n"] = 3
    assert own_run_child.newest_day(stocks) == DAY


def test_a_real_helper_process_answers(store, tmp_path, monkeypatch):
    """The process itself: started, asked, answered over the pipe, stopped."""
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    child = own_run.Child()
    try:
        got = child.ask({"ask": "run", "doc": DOC, "stocks": ["NOPE"], "day": DAY})
        assert (got["evaluated"], got["dropped"], got["hits"]) == (1, 1, {})
        with pytest.raises(RuntimeError):
            child.ask({"ask": "run", "doc": {}, "stocks": ["NOPE"], "day": DAY})
        assert child.ask({"ask": "run", "doc": DOC, "stocks": ["NOPE"], "day": DAY})["evaluated"] == 1, "one bad question does not end it"
    finally:
        proc = child.proc
        child.stop()
    assert proc.poll() is not None


def test_why_one_stock_passes_is_read_on_the_day_and_the_bars_the_list_was(store, monkeypatch):
    from api.services import local_bars
    from api.services.screener import scan_evaluator
    asked = []
    days = [50.0] * 440 + [51, 52, 53]
    held = {"UP": _prices(days) + [{"t": 20261228, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1}]}
    monkeypatch.setattr(local_bars, "read_bars", lambda s, tf, n: asked.append((s, n)) or held.get(s, []))
    doc = own_rules.definition("count(close > close[1], 5) >= 3", "Mostly up")
    scan_store.record_coverage(own_rules.handle(doc), "D", DAY, evaluated=1, answered=1, dropped=0, not_computable=0, dropped_symbols=[])
    got = own_run.why("up", doc)
    assert got["day"] == DAY and [(p["days"], p["n"]) for p in got["parts"]] == [(["2026-12-22", "2026-12-23", "2026-12-24"], 3)]
    assert own_run.BARS_BESIDE == scan_evaluator._MIN_BARS and asked[0][0] == "UP"
    assert own_run.why("nope", doc) == {"day": None, "parts": []}
    asked.clear()
    assert own_run.why("up", DOC) == {"day": None, "parts": []} and not asked, "a rule that was never run has no list to ask about"


def test_a_member_reads_a_few_stocks_closely_at_once_and_everybody_a_few_more():
    with contextlib.ExitStack() as held:
        for _ in range(own_run.WHY_MEMBER):
            held.enter_context(own_run.reading("m1"))
        with pytest.raises(own_run.RunRefused):
            held.enter_context(own_run.reading("m1"))
        for i in range(own_run.WHY_ALL - own_run.WHY_MEMBER):
            held.enter_context(own_run.reading(f"o{i}"))
        with pytest.raises(own_run.RunRefused):
            held.enter_context(own_run.reading("last"))
    assert own_run._READING == {}
    with own_run.reading("m1"):
        pass


def test_the_market_is_read_for_a_rule_that_names_it(store, monkeypatch):
    from api.services import local_bars
    down = [50.0] * 440 + [49, 48, 47]
    held = {"UP": _prices([50.0] * 440 + [51, 52, 53]), "SPY": _prices(down)}
    monkeypatch.setattr(local_bars, "read_bars", lambda s, tf, n: held.get(s, []))
    doc = own_rules.definition('count(close > close[1] and market("SPY", close < close[1]), 5) >= 3', "Up when it falls")
    scan_store.record_coverage(own_rules.handle(doc), "D", DAY, evaluated=1, answered=1, dropped=0, not_computable=0, dropped_symbols=[])
    assert own_run.why("UP", doc)["parts"][0]["n"] == 3


def test_the_web_side_never_names_the_evaluator():
    import pathlib
    text = pathlib.Path(own_run.__file__).read_text(encoding="utf-8")
    assert "import scan_evaluator" not in text and "evaluate_one" not in text

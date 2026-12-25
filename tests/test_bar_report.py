"""
Release 4: "Report this bar" (the server half and the owner's check).

A member points at one bar of a chart and reports it. Pinned here:

- the bar is cleaned to its declared shape whatever the client sent, and a bar that is off the shape is dropped
  whole while the report is still stored;
- it is stored beside the context (report_context.payload_json), never in client_json, and never counts against
  the context's 8192 bytes; the owner's thread carries it with the sentence the member read; a member's own
  thread carries neither;
- storing a report with a bar reads no price, asks no provider and writes no bars;
- the words are the browser's words (docs/test-data/bar-report-words.json, read by both sides);
- the owner's check: what it answers for a match, a difference, a missing bar on either side, a timeframe or a
  series that cannot be checked, a bar that is still forming, and a provider that did not answer; that it makes
  ONE provider request through the shared bucket with an 8 second timeout; that it writes nothing; and that no
  reply it suggests judges a price or advises;
- the fix round after the review (2026-12-25): "matches" only when every printed number is equal, "small
  differences" inside the tolerance; a server with no row for the bar never says "we have no bar"; "forming" is
  the clock's word (the report's creation time against the bar's end), not the flag's alone; the daily read
  spans a day either side; a forming high above the final high is a difference; 15 minutes of grace before a
  bar the provider does not have yet reads as a difference;
- the route: admin only, not the synthetic smoke account, a JSON body only, 404 without a bar, 20 an hour;
- two source rails: the check cannot reach a bars writer, and the cleaner imports no bars or provider code.

No network: the provider is a stand-in in every test and the real transport raises if it is touched. The bar
store is a temporary one. Prices are made up, and every address is made up (the m@local.dev style).
"""
from __future__ import annotations

import ast
import json
import re
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from api.main import app
from api.routers import auth as auth_router
from api.routers.auth import get_current_user
from api.services import (
    auth_db, bar_report_check, bar_words, bars_corrections, bars_sqlite, client_errors, massive, provider_errors,
    report_context,
)
from api.services.auth_db import get_connection
from api.services.auth_service import create_user

REPO = Path(__file__).resolve().parents[1]
FIXTURE = json.loads((REPO / "docs" / "test-data" / "bar-report-words.json").read_text("utf-8"))
NOW = datetime.fromisoformat(FIXTURE["now"].replace("Z", "+00:00")).timestamp()      # 2026-12-23 12:00 in New York
BAR = FIXTURE["sentences"][0]["bar"]             # NVDA, 5 minute, Dec 22 10:30 ET, finished, candles
DAILY = FIXTURE["sentences"][1]["bar"]           # AAPL, Daily, Dec 22, 2026
KEY = bar_words.start_seconds(BAR["start"])
DAY = 20261222
OPAQUE = "-".join(["made", "up", "words"])       # what stands where the provider's credential goes
CONTEXT = {"v": 1, "page": {"path": "/charts", "name": "Charts"}, "symbol": "NVDA", "timeframe": "5m",
           "trail": [{"path": "/screener", "at": 1766500000}]}
RESULT_KEYS = {"verdict", "reason", "small", "headline", "caption", "basis", "columns", "notes", "reply", "check_again_at",
               "fix_action", "checked_at"}
NEVER_IN_A_REPLY = re.compile(r"\b(right|wrong|correct|accurate|should|buy|sell|hold|fixed)\b", re.I)
# Every function of the bar store that writes or deletes rows. Each is replaced with one that raises where a test
# says "nothing is written" (with raising=True, so a writer that is renamed fails the test instead of escaping it).
WRITERS = ("delete_bars", "delete_rows", "delete_rows_if_unchanged", "replace_ticker_tf_rows", "put_bars",
           "put_bars_many", "prune_before", "retain_before")


# ── stand-ins ────────────────────────────────────────────────────────────────

class Provider:
    """Stands where the shared provider client stands: it answers what the test hands it and keeps what it was
    asked. Only the bucketed transport exists on it; the two unbucketed ones raise."""

    def __init__(self, answer=None, raises=None):
        self._api_key = OPAQUE
        self.answer, self.raises, self.asked = answer, raises, []

    def _typed_get(self, path, *, timeout=None):
        self.asked.append((path, timeout))
        if self.raises is not None:
            raise self.raises
        return self.answer

    def _get(self, *args, **kwargs):
        raise AssertionError("the unbucketed transport was used")

    get_rest_json = _get


def _row(key, o, h, l, c, v):
    """One aggregate as the provider answers it: the time in milliseconds."""
    return {"t": key * 1000, "o": o, "h": h, "l": l, "c": c, "v": v}


def _says(*rows):
    return {"status": "OK", "results": list(rows)}


def _bar_row(bar=BAR, key=KEY, **over):
    values = {"o": bar["o"], "h": bar["h"], "l": bar["l"], "c": bar["c"], "v": bar["vol"], **over}
    return _row(key, **values)


# The provider stamps a daily bar at the start of its trading day: midnight in New York, 05:00 UTC in December.
DAY_STAMP = int(datetime(2026, 12, 22, 5, tzinfo=timezone.utc).timestamp())
DAILY_ROW = _row(DAY_STAMP, DAILY["o"], DAILY["h"], DAILY["l"], DAILY["c"], DAILY["vol"])


@pytest.fixture(autouse=True)
def nothing_real(monkeypatch):
    """No test here reaches the provider: the real transport raises, and a check starts with nothing kept."""
    def refused(*args, **kwargs):
        raise AssertionError("the provider was called from a test")
    monkeypatch.setattr(massive._http, "get", refused)
    bar_report_check.forget_kept()
    from api.limiter import limiter
    from tests._support_limits import fresh
    fresh(limiter)
    yield
    bar_report_check.forget_kept()
    limiter.reset()


@pytest.fixture()
def store(tmp_path, monkeypatch):
    """A temporary bar store holding the two reported bars as the provider has them, and a neighbour of each."""
    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(tmp_path / "bars.db"))
    bars_sqlite.bump_db_epoch()
    bars_sqlite.init_db()
    _put([("NVDA", "5", KEY, BAR["o"], BAR["h"], BAR["l"], BAR["c"], BAR["vol"]),
          ("NVDA", "5", KEY - 300, 134.0, 134.3, 133.8, 134.2, 900000),
          ("AAPL", "D", DAY, DAILY["o"], DAILY["h"], DAILY["l"], DAILY["c"], DAILY["vol"]),
          ("AAPL", "D", DAY - 1, 269.0, 271.5, 268.4, 271.0, 41000000)])
    yield tmp_path
    bars_sqlite.bump_db_epoch()


def _put(rows):
    conn = bars_sqlite._conn()
    with bars_sqlite._WRITE_LOCK:
        conn.executemany("INSERT OR REPLACE INTO ohlcv(ticker,tf,ts,o,h,l,c,v) VALUES(?,?,?,?,?,?,?,?)", rows)
        conn.commit()


def _take_out(ticker, tf, key):
    conn = bars_sqlite._conn()
    with bars_sqlite._WRITE_LOCK:
        conn.execute("DELETE FROM ohlcv WHERE ticker = ? AND tf = ? AND ts = ?", (ticker, tf, key))
        conn.commit()


def _stored_rows():
    return bars_sqlite._conn().execute("SELECT * FROM ohlcv ORDER BY ticker, tf, ts").fetchall()


@pytest.fixture()
def provider(monkeypatch):
    """The provider answers the reported 5 minute bar exactly as the member saw it, until a test says otherwise."""
    held = Provider(_says(_bar_row()))
    monkeypatch.setattr(massive, "_get_client", lambda: held)
    return held


def _check(bar=BAR, now=NOW):
    return bar_report_check.check_bar(bar, now=now)


def _column(answer, name):
    return next(c for c in answer["columns"] if c["key"] == name)


# ── the report: what is kept ─────────────────────────────────────────────────

def test_bar_is_kept_in_the_declared_shape():
    clean = report_context.clean_bar
    for row in FIXTURE["sentences"]:                         # every bar the browser's own tests send
        assert clean(row["bar"]) == row["bar"] and list(clean(row["bar"])) == list(row["bar"])
    # Anything more is dropped, and the version is written, never copied.
    assert clean({**BAR, "v": 7, "account": "m@local.dev", "note": "x" * 500, "adjusted": True}) == BAR
    # The three flags are true only for a JSON true; an unknown style is left out; an unknown pick reads "pointed".
    loose = clean({**BAR, "forming": 1, "ha": "true", "ext": None, "style": "renko", "pick": "guessed"})
    assert loose == {**{k: v for k, v in BAR.items() if k != "style"}, "forming": False, "ha": False, "ext": False,
                     "pick": "pointed"}
    # Open, high and low are kept together or not at all; a bad volume is dropped alone.
    assert clean({**BAR, "h": "134.8"}) == {k: v for k, v in BAR.items() if k not in ("o", "h", "l")}
    assert clean({**BAR, "vol": -1}) == {k: v for k, v in BAR.items() if k != "vol"}
    assert clean({**BAR, "vol": 1e14}) == {k: v for k, v in BAR.items() if k != "vol"}
    # It rides out of the cleaner under "bar", also when nothing else of the context is usable.
    assert report_context.clean_context({"bar": BAR, "symbol": "NVDA"}) == {"v": 1, "symbol": "NVDA", "bar": BAR}
    assert report_context.clean_context({"bar": BAR, "page": 5, "trail": "no"}) == {"v": 1, "bar": BAR}
    assert "bar" not in report_context.clean_context({"symbol": "NVDA"})


BAD_BARS = {
    "not an object": "NVDA 5 minute",
    "a list": [BAR],
    "a symbol in small letters": {**BAR, "sym": "nvda"},
    "a symbol with a space": {**BAR, "sym": "NV DA"},
    "a symbol that is a number": {**BAR, "sym": 5},
    "a timeframe label": {**BAR, "tf": "5m"},
    "a timeframe that is no code": {**BAR, "tf": "abc"},
    "a timeframe that is a number": {**BAR, "tf": 5},
    "a daily label": {**DAILY, "tf": "1d"},
    "a word for a timeframe": {**DAILY, "tf": "abc"},
    "a timeframe too long": {**DAILY, "tf": "12345678D"},
    "a date that does not exist": {**BAR, "start": "2026-02-30T15:30:00Z"},
    "a month that does not exist": {**DAILY, "start": "2026-13-01"},
    "the date form on a minute chart": {**BAR, "start": "2026-12-22"},
    "the Z form on a daily chart": {**DAILY, "start": "2026-12-22T15:30:00Z"},
    "a start with an offset": {**BAR, "start": "2026-12-22T10:30:00-05:00"},
    "a start before 1970": {**DAILY, "start": "1969-12-31"},
    "a start after 2100": {**DAILY, "start": "2101-01-01"},
    "a start that is a number": {**BAR, "start": KEY},
    "no close": {k: v for k, v in BAR.items() if k != "c"},
    "a close that is words": {**BAR, "c": "134.55"},
    "a close that is a bool": {**BAR, "c": True},
    "a close that is not a number": {**BAR, "c": float("nan")},
    "a close without end": {**BAR, "c": float("inf")},
    "a close too large": {**BAR, "c": 1e10},
    "a close past any double": {**BAR, "c": 10 ** 400},
}


@pytest.mark.parametrize("bad", list(BAD_BARS.values()), ids=list(BAD_BARS))
def test_a_bad_bar_is_dropped_whole(bad):
    assert report_context.clean_bar(bad) is None
    assert report_context.clean_context({**CONTEXT, "bar": bad}) == report_context.clean_context(CONTEXT)


# ── the report: where it is stored ───────────────────────────────────────────

class Who:
    def __init__(self, **accounts):
        self.__dict__.update(accounts)
        self.current = accounts["member"]

    def as_(self, who):
        self.current = getattr(self, who)
        return self


@pytest.fixture()
def env(tmp_path, monkeypatch):
    monkeypatch.setattr(auth_db, "_DB_PATH", str(tmp_path / "auth_test.db"))
    auth_db.init_db()
    monkeypatch.setenv("CLIENT_ERRORS_DB_PATH", str(tmp_path / "client_errors.db"))
    monkeypatch.delenv(client_errors.KILL_SWITCH, raising=False)
    sent, pings = [], []
    monkeypatch.setattr(auth_router, "send_support_reply_email",
                        lambda *args, **kwargs: sent.append((args, kwargs)) or True)
    from api.services import discord_notify
    monkeypatch.setattr(discord_notify, "_send_webhook", lambda payload: pings.append(payload))
    member = create_user("m@local.dev", "pw12345", display_name="Pat Member")
    admin = {**create_user("admin@local.dev", "pw12345"), "role": "admin"}
    smoke = {**create_user("smoke@local.dev", "pw12345"), "role": "admin"}
    monkeypatch.setenv("SMOKE_USER_ID", smoke["id"])
    who = Who(member=member, admin=admin, smoke=smoke)
    app.dependency_overrides[get_current_user] = lambda: who.current
    yield SimpleNamespace(client=TestClient(app), who=who, sent=sent, pings=pings)
    app.dependency_overrides.clear()


def _report(env, bar=BAR, n=0, message="This candle looks off to me", **context):
    env.who.as_("member")
    body = {"kind": "problem", "message": message, "token": f"draft-words-{n:08d}", "context": {**CONTEXT, **context}}
    if bar is not None:
        body["context"]["bar"] = bar
    sent = env.client.post("/api/auth/reports", json=body)
    assert sent.status_code == 200, sent.text
    return sent.json()["id"]


def _context_row(ticket_id):
    conn = get_connection()
    try:
        return dict(conn.execute("SELECT * FROM report_context WHERE ticket_id = ?", (ticket_id,)).fetchone())
    finally:
        conn.close()


@pytest.mark.parametrize("bad", ["a bool price", {**BAR, "c": True}, {**BAR, "c": 1e10},
                                 {**BAR, "start": "2026-02-30T15:30:00Z"}, {**DAILY, "start": "2026-12-22T15:30:00Z"}],
                         ids=["wrong type", "a bool price", "a huge number", "a bad date", "Z form on D"])
def test_a_bad_bar_is_dropped_and_the_report_still_goes(env, bad):
    row = _context_row(_report(env, bar=bad))
    assert row["payload_json"] is None
    assert json.loads(row["client_json"]) == report_context.clean_context(CONTEXT)
    assert row["symbol"] == "NVDA"                           # the rest of what was sent is kept


def test_bar_never_counts_against_the_8192_bytes(monkeypatch):
    whole = report_context.clean_context(CONTEXT)
    size = len(report_context.encoded(whole).encode("utf-8"))
    # Exactly full without the bar: nothing is dropped to make room for it.
    monkeypatch.setattr(report_context, "MAX_CLIENT_BYTES", size)
    assert report_context.clean_context({**CONTEXT, "bar": BAR}) == {**whole, "bar": BAR}
    # One byte short: the context loses its list, as it would without a bar, and the bar is still there.
    monkeypatch.setattr(report_context, "MAX_CLIENT_BYTES", size - 1)
    assert report_context.clean_context({**CONTEXT, "bar": BAR}) == {
        **{k: v for k, v in whole.items() if k != "trail"}, "bar": BAR}
    # A context that cannot be kept at all: the empty one, with the bar.
    monkeypatch.setattr(report_context, "MAX_CLIENT_BYTES", 1)
    assert report_context.clean_context({**CONTEXT, "bar": BAR}) == {"bar": BAR}
    assert len(report_context.encoded({"bar": report_context.clean_bar(
        {**BAR, "sym": "A" * 24, "tf": "1234567D", "start": "2026-12-22", "o": -1.2345678901234567e-300,
         "h": -1.2345678901234567e-300, "l": -1.2345678901234567e-300, "c": -1.2345678901234567e-300,
         "vol": 1.2345678901234567e-300, "style": "x" * 900, "note": "y" * 900})}).encode("utf-8")) < 400


def test_bar_lands_in_payload_json_and_not_in_client_json(env):
    row = _context_row(_report(env))
    assert json.loads(row["payload_json"]) == {"bar": BAR}
    assert json.loads(row["client_json"]) == report_context.clean_context(CONTEXT)
    assert "134.55" not in row["client_json"] and "134.55" not in row["server_json"]
    # A report with no bar stores nothing there.
    assert _context_row(_report(env, bar=None, n=1))["payload_json"] is None
    # The Support form's door passes its context through the same store.
    form = env.client.post("/api/auth/tickets", json={
        "subject": "A candle", "message": "It looks off", "category": "bug", "context": {**CONTEXT, "bar": DAILY}})
    assert json.loads(_context_row(form.json()["id"])["payload_json"]) == {"bar": DAILY}


def test_admin_thread_carries_the_bar_and_its_line(env):
    with_bar, without = _report(env), _report(env, bar=None, n=1)
    env.who.as_("admin")
    context = env.client.get(f"/api/auth/admin/tickets/{with_bar}").json()["context"]
    assert context["bar"] == BAR
    assert context["bar_line"] == bar_words.sentence(BAR) and context["bar_line"].startswith("Bar: NVDA, 5 minute, ")
    plain = env.client.get(f"/api/auth/admin/tickets/{without}").json()["context"]
    assert set(context) - set(plain) == {"bar", "bar_line"}                # every other report: neither key

    # A member's own JSON is a whitelist: neither their thread nor their list carries the bar or its values.
    env.who.as_("member")
    mine = env.client.get(f"/api/auth/tickets/{with_bar}")
    listed = env.client.get("/api/auth/tickets")
    assert (mine.status_code, listed.status_code) == (200, 200)
    for text in (mine.text, listed.text):
        assert "context" not in text and "bar_line" not in text and "134.55" not in text and "payload" not in text

    # A stored row that cannot be read back, or holds a bar off the shape, reads as no bar: never a broken thread.
    env.who.as_("admin")
    for damaged in ("not json", "[1, 2]", json.dumps({"bar": {**BAR, "sym": "nv da"}}), json.dumps({"bar": 5})):
        conn = get_connection()
        conn.execute("UPDATE report_context SET payload_json = ? WHERE ticket_id = ?", (damaged, with_bar))
        conn.commit()
        conn.close()
        again = env.client.get(f"/api/auth/admin/tickets/{with_bar}")
        assert again.status_code == 200 and "bar" not in again.json()["context"], damaged


def test_a_report_with_a_bar_calls_no_provider_and_writes_no_bars(env, store, monkeypatch):
    def touched(*args, **kwargs):
        raise AssertionError("a report touched the bars or the provider")
    monkeypatch.setattr(massive, "_get_client", touched)
    monkeypatch.setattr(bar_report_check, "check_bar", touched)
    for writer in WRITERS:
        monkeypatch.setattr(bars_sqlite, writer, touched, raising=True)      # a renamed writer fails this test
    monkeypatch.setattr(bars_sqlite, "get_bars_before", touched, raising=True)
    before = _stored_rows()
    ticket = _report(env)
    env.who.as_("admin")
    assert env.client.get(f"/api/auth/admin/tickets/{ticket}").json()["context"]["bar"] == BAR   # reading it: the same
    assert _stored_rows() == before and len(before) == 4
    assert len(env.pings) == 1 and env.sent == []            # the one notice a report always sends; no email


# ── the words ────────────────────────────────────────────────────────────────

def test_words_match_the_shared_fixture():
    for row in FIXTURE["sentences"]:
        assert bar_words.tf_words(row["bar"]["tf"]) == row["tf_words"]
        assert bar_words.when_words(row["bar"], NOW) == row["when"]
        assert bar_words.sentence(row["bar"], NOW) == row["sentence"]
    assert [bar_words.price(n) for n, _ in FIXTURE["prices"]] == [said for _, said in FIXTURE["prices"]]
    assert [bar_words.volume(n) for n, _ in FIXTURE["volumes"]] == [said for _, said in FIXTURE["volumes"]]
    assert [bar_words.tf_words(code) for code, _ in FIXTURE["tf_words"]] == [said for _, said in FIXTURE["tf_words"]]
    # When a bar's period ends: the rule the browser decides "still forming" by, and the server after it.
    assert len(FIXTURE["ends"]) >= 20
    for row in FIXTURE["ends"]:
        end = bar_words.bar_end({"tf": row["tf"], "start": row["start"]})
        said = None if end is None else datetime.fromtimestamp(end, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        assert said == row["end"], row
    assert [bar_words.bar_end(b) for b in (None, {"tf": "0", "start": BAR["start"]},
                                           {"tf": "9999999D", "start": "2026-12-22"})] == [None, None, None]
    assert [bar_words.price_step(n) for n in (134.2, 1, 0.5231, 0.01, 0.0099, -0.004)] == [
        0.01, 0.01, 0.0001, 0.0001, 0.000001, 0.000001]
    # What the browser's toFixed writes at the edges, and nothing raised for what is no number or no bar.
    assert (bar_words.price(-0.0), bar_words.price(-0.00000001), bar_words.volume(999.5)) == (
        "0.000000", "-0.000000", "1000")
    assert [bar_words.price(n) for n in (None, True, "1", float("nan"), float("inf"))] == [""] * 5
    assert [bar_words.volume(n) for n in (None, True, -1, float("nan"), 10 ** 400)] == [""] * 5
    assert (bar_words.sentence({}), bar_words.sentence(None), bar_words.sentence({"sym": "NVDA", "tf": "5"})) == ("", "", "")
    assert bar_words.when_words({"tf": "5", "start": "yesterday"}, NOW) == "yesterday"
    assert bar_words.caption(BAR, NOW) == "NVDA, 5 minute, Dec 22 10:30 ET"
    assert bar_words.values_line(BAR) == "Open 134.20, High 134.80, Low 133.90, Close 134.55, Volume 1.2M"


# ── the owner's check ────────────────────────────────────────────────────────

def test_match(store, provider):
    answer = _check()
    assert set(answer) == RESULT_KEYS
    assert (answer["verdict"], answer["reason"], answer["basis"]) == ("match", "", "seen")
    assert answer["headline"] == "This bar matches the provider."
    assert answer["caption"] == "NVDA, 5 minute, Dec 22 10:30 ET"
    values = {"o": "134.20", "h": "134.80", "l": "133.90", "c": "134.55", "vol": "1.2M"}
    assert answer["columns"] == [
        {"key": "seen", "title": "Member saw", "values": values, "differs": [], "empty": ""},
        {"key": "stored", "title": "Stored now", "values": values, "differs": [], "empty": ""},
        {"key": "provider", "title": "Provider", "values": values, "differs": [], "empty": ""}]
    assert answer["notes"] == [
        "Stored now is this web server's copy. The member's chart may have read another copy.",
        "Extended hours were showing."]
    assert answer["reply"] == (
        "This bar matches our data provider. We checked NVDA, 5 minute, Dec 22 10:30 ET: Open 134.20, High 134.80,"
        " Low 133.90, Close 134.55, Volume 1.2M. If it still looks off on your chart, reply here and tell us what"
        " you expected to see.")
    assert (answer["fix_action"], answer["check_again_at"], answer["checked_at"]) == (None, None, int(NOW))
    assert answer["small"] is False

    # A daily bar: the provider's bar is found by its session date, the stored one by its date key.
    provider.answer = _says(DAILY_ROW)
    daily = _check(DAILY)
    assert (daily["verdict"], daily["caption"], daily["notes"]) == ("match", "AAPL, Daily, Dec 22, 2026", [
        "Stored now is this web server's copy. The member's chart may have read another copy."])
    # A daily chart has no extended hours to show, whatever the flag says. How the bar was picked is said last.
    assert "Extended hours were showing." not in _check({**DAILY, "ext": True})["notes"]
    provider.answer = _says(_bar_row())
    assert [_check({**BAR, "pick": pick})["notes"][-1] for pick in ("held", "nearest", "newest", "pointed")] == [
        "Picked as: the last bar held on.", "Picked as: the nearest bar.", "Picked as: the newest bar.",
        "Extended hours were showing."]


def test_printed_numbers_that_differ_are_never_a_match(store, provider, monkeypatch):
    small_note = ("Differences this small (within {unit} or 0.05% on price, or within 100 shares or 1% on volume) are"
                  " usual between data feeds.")
    # Equal in print is a match, whatever the doubles are: 134.554 prints 134.55 and 1,240,000 prints 1.2M.
    provider.answer = _says(_bar_row(c=BAR["c"] + 0.004, v=BAR["vol"] + 40000))
    equal = _check()
    assert (equal["verdict"], equal["small"], [c["differs"] for c in equal["columns"]]) == ("match", False, [[], [], []])

    # Five cents apart on a $134 bar: the print differs, so it is not a match; inside the tolerance, so it is small.
    provider.answer = _says(_bar_row(c=134.6))
    close = _check()
    assert (close["verdict"], close["small"], close["basis"]) == ("difference", True, "seen")
    assert close["headline"] == "This bar is close to the provider, with small differences."
    assert [(c["key"], c["differs"]) for c in close["columns"]] == [("seen", ["c"]), ("stored", ["c"]), ("provider", [])]
    assert small_note.format(unit="a cent") in close["notes"]
    assert close["reply"] == (
        "We checked this bar against our data provider. The numbers are close but not the same: we showed Close"
        " 134.55, the provider has Close 134.60. That is NVDA, 5 minute, Dec 22 10:30 ET. Differences this small are"
        " usual between data feeds. If it still looks off on your chart, reply here and tell us what you expected to"
        " see.")
    assert close["fix_action"] is None                        # no fix line on a small difference
    # Past the tolerance (0.05% of 134.63 is under seven cents) it is a difference, in the old words.
    provider.answer = _says(_bar_row(c=134.63))
    real = _check()
    assert (real["verdict"], real["small"], real["headline"]) == ("difference", False, "This bar differs from the provider.")
    assert not any(n.startswith("Differences this small") for n in real["notes"])

    # Volume: 80 against 170 prints differently and is inside 100 shares. The reply says both numbers.
    _put([("NVDA", "5", KEY, BAR["o"], BAR["h"], BAR["l"], BAR["c"], 80)])
    provider.answer = _says(_bar_row(v=170))
    thin = _check({**BAR, "vol": 80})
    assert (thin["verdict"], thin["small"]) == ("difference", True)
    assert "we showed Volume 80, the provider has Volume 170." in thin["reply"]
    # A volume that differs anywhere is printed in full on every side, and the full digits are what is compared.
    _put([("NVDA", "5", KEY, BAR["o"], BAR["h"], BAR["l"], BAR["c"], 1900000)])
    provider.answer = _says(_bar_row(v=1204000))
    full = _check()
    assert [_column(full, name)["values"]["vol"] for name in ("seen", "stored", "provider")] == [
        "1,200,000", "1,900,000", "1,204,000"]
    assert (full["verdict"], full["small"], _column(full, "seen")["differs"], full["fix_action"]) == (
        "difference", True, ["vol"], None)

    # Under a dollar a cent is not small: the floor is one unit of the last printed decimal, or 0.05%.
    penny = {**BAR, "sym": "SNDL", "o": 0.05, "h": 0.052, "l": 0.048, "c": 0.05, "vol": 900000}
    _put([("SNDL", "5", KEY, 0.05, 0.052, 0.048, 0.05, 900000)])
    provider.answer = _says(_row(KEY, 0.05, 0.059, 0.048, 0.059, 900000))
    far = _check(penny)
    assert (far["verdict"], far["small"], _column(far, "seen")["differs"]) == ("difference", False, ["h", "c"])
    assert "we showed High 0.0520 and Close 0.0500, the provider has High 0.0590 and Close 0.0590." in far["reply"]
    provider.answer = _says(_row(KEY, 0.05, 0.0521, 0.048, 0.05, 900000))
    near = _check(penny)
    assert (near["verdict"], near["small"]) == ("difference", True)
    assert small_note.format(unit="0.0001") in near["notes"] and "a cent" not in " ".join(near["notes"])

    # A match is never inferred from "nothing differed": a stored row with no close was not compared.
    monkeypatch.setattr(bar_report_check, "_stored_bar", lambda served_as, tf, key: ({"t": key, "o": 134.2}, False))
    provider.answer = _says(_bar_row())
    unread = _check({**BAR, "ha": True})
    assert (unread["verdict"], unread["reason"], unread["reply"]) == ("unavailable", "store", None)


def test_a_correction_applied_on_serve_is_said(store, provider, monkeypatch):
    provider.answer = _says(DAILY_ROW)
    served = (DAY, DAILY["o"], DAILY["h"], DAILY["l"], DAILY["c"], DAILY["vol"])
    as_stored = (DAY, DAILY["o"], DAILY["h"], 260.0, DAILY["c"], DAILY["vol"])
    monkeypatch.setattr(bars_sqlite, "get_bars_before",
                        lambda ticker, tf, n, key: [as_stored if bars_corrections._raw.get() else served])
    answer = _check(DAILY)
    assert answer["verdict"] == "match" and "A correction is applied to this bar when it is served." in answer["notes"]


def test_difference_names_only_the_fields_that_differ(store, provider):
    provider.answer = _says(_bar_row(h=135.4, c=134.9))
    answer = _check()
    assert (answer["verdict"], answer["basis"], answer["headline"]) == (
        "difference", "seen", "This bar differs from the provider.")
    assert [(c["key"], c["differs"]) for c in answer["columns"]] == [
        ("seen", ["h", "c"]), ("stored", ["h", "c"]), ("provider", [])]
    assert _column(answer, "provider")["values"] == {
        "o": "134.20", "h": "135.40", "l": "133.90", "c": "134.90", "vol": "1.2M"}
    assert answer["reply"] == (
        "We found a difference on this bar: we showed High 134.80 and Close 134.55, the provider has High 135.40 and"
        " Close 134.90. That is NVDA, 5 minute, Dec 22 10:30 ET. We are looking into it and will reply here with"
        " what we find.")
    assert "What we have stored now differs from the provider: High 134.80 and Close 134.55." in answer["notes"]
    # The fix line: plain words for the owner first, then the line a developer needs. Text only.
    assert answer["fix_action"] == {
        "name": "refresh-bars",
        "how": "To correct our stored bars, send this report to the developers and ask for a bars refresh for NVDA,"
               " 5 minute. Nothing here runs it.",
        "detail": "For the developers: POST /api/admin/refresh-bars/NVDA?tf=5."}
    assert answer["small"] is False

    # The stored bar has since been corrected: the member's bar still differs, and the note says what is stored now.
    _put([("NVDA", "5", KEY, BAR["o"], 135.4, BAR["l"], 134.9, BAR["vol"])])
    later = _check()
    assert (later["verdict"], _column(later, "stored")["differs"], later["fix_action"]) == ("difference", [], None)
    assert "What we have stored now matches the provider, so this bar may already be corrected." in later["notes"]

    # Three fields read "a, b and c"; a volume that differs is written in full on every side.
    provider.answer = _says(_bar_row(o=134.5, h=135.4, c=134.9, v=1350000))
    three = _check()
    assert "we showed Open 134.20, High 134.80, Close 134.55 and Volume 1,200,000, the provider has Open 134.50," \
           " High 135.40, Close 134.90 and Volume 1,350,000." in three["reply"]
    assert [_column(three, name)["values"]["vol"] for name in ("seen", "stored", "provider")] == [
        "1,200,000", "1,200,000", "1,350,000"]


def test_provider_has_no_bar(store, provider):
    for said in (_says(), {"status": "OK", "resultsCount": 0}, _says(_bar_row(key=KEY + 300))):
        provider.answer = said
        answer = _check()
        assert (answer["verdict"], answer["basis"]) == ("difference", "seen")
        assert _column(answer, "provider") == {"key": "provider", "title": "Provider", "values": {}, "differs": [],
                                               "empty": "The provider has no bar at this time."}
        assert answer["reply"] == (
            "We found a difference on this bar: we showed a bar for NVDA, 5 minute, Dec 22 10:30 ET, and the provider"
            " has no bar for that time. We are looking into it and will reply here with what we find.")
        assert answer["fix_action"]["name"] == "refresh-bars"          # we store a bar the provider does not have


def test_a_bar_the_provider_does_not_have_yet_is_too_early_for_15_minutes(store, provider):
    provider.answer = _says()
    end = KEY + 300
    for now in (end, end + 1, end + 899):
        answer = _check(now=now)
        assert (answer["verdict"], answer["reason"], answer["reply"], answer["fix_action"], answer["basis"]) == (
            "too_early", "not_published", None, None, None)
        assert answer["headline"] == "The provider does not have this bar yet. Check again after 10:50 ET."
        assert answer["check_again_at"] == end + 900
        assert _column(answer, "provider")["empty"] == "The provider has no bar at this time."
        assert _column(answer, "stored")["values"]["c"] == "134.55"           # what was read is shown
    late = _check(now=end + 900)
    assert (late["verdict"], late["check_again_at"]) == ("difference", None)
    assert late["reply"].startswith("We found a difference on this bar: we showed a bar for NVDA, 5 minute")


def test_this_server_has_no_copy_of_the_bar(store, provider):
    _take_out("NVDA", "5", KEY)
    no_copy = "This web server has no copy of this bar. The member's chart may have read another copy."
    seen = _check()
    # A finished bar on real candles: what the member saw is compared, and it matches. No fix line on a match.
    assert (seen["verdict"], seen["basis"], seen["fix_action"]) == ("match", "seen", None)
    assert _column(seen, "stored") == {"key": "stored", "title": "Stored now", "values": {}, "differs": [],
                                       "empty": "Not on this server."}
    assert seen["notes"][0] == no_copy and not any(n.startswith("Stored now is") for n in seen["notes"])

    # Heikin-Ashi, a forming bar, a line chart whose close agrees: there is nothing here to compare instead.
    line = {k: v for k, v in BAR.items() if k not in ("o", "h", "l")} | {"style": "line"}
    cannot = (
        ({**BAR, "ha": True}, "The member had Heikin-Ashi on. Those values are calculated from several bars, so they"
                              " cannot be compared with the provider's bar."),
        ({**BAR, "forming": True, "c": 134.31}, "The bar was still forming when it was reported, so its values cannot"
                                                " be compared with the provider's finished bar."),
        (line, "The member's chart showed closes only, and what it showed is what the provider has."),
    )
    for report, why in cannot:
        answer = _check(report)
        assert (answer["verdict"], answer["reason"], answer["basis"], answer["reply"], answer["fix_action"]) == (
            "not_auditable", "no_copy", None, None, None)
        assert answer["headline"] == "This server has no copy of this bar to compare."
        assert answer["notes"][:2] == [no_copy, why]
        assert _column(answer, "provider")["values"]["c"] == "134.55"         # the provider was read, and is shown
        said = json.dumps(answer).lower()
        assert "no bar stored" not in said and "we have no bar" not in said and "uses our stored bar" not in said

    # A line chart's close that does NOT agree settles it: that close is compared, with no stored bar needed.
    off = _check({**line, "c": 131.0})
    assert (off["verdict"], off["basis"], off["fix_action"]) == ("difference", "seen", None)

    # The provider has none either: the member did see a bar, and that is what is said. Nothing to refresh here.
    provider.answer = _says()
    neither = _check({**BAR, "ha": True})
    assert (neither["verdict"], neither["basis"], neither["fix_action"]) == ("difference", "seen", None)
    assert neither["reply"].startswith("We found a difference on this bar: we showed a bar for NVDA, 5 minute")
    assert _column(neither, "stored")["empty"] == "Not on this server."


@pytest.mark.parametrize("bar", [FIXTURE["sentences"][i]["bar"] for i in (4, 2, 3, 10, 11, 12)],
                         ids=["hourly", "weekly", "monthly", "4 hour", "2 day", "6 month"])
def test_hourly_weekly_monthly_and_custom_get_the_not_yet_answer(store, provider, monkeypatch, bar):
    def read(*args, **kwargs):
        raise AssertionError("a bar that cannot be checked was read")
    monkeypatch.setattr(bars_sqlite, "get_bars_before", read)
    answer = _check(bar)
    assert (answer["verdict"], answer["reason"], answer["basis"]) == ("not_auditable", "timeframe", None)
    assert answer["headline"] == "This timeframe cannot be checked yet."
    which = bar_words.caption(bar, NOW)
    assert answer["reply"] == (f"This timeframe is not one we can audit yet. Your report on {which} is saved with the"
                               " values you saw, and a person will look at it.")
    assert [(c["key"], c["empty"]) for c in answer["columns"][1:]] == [("stored", "Not read."), ("provider", "Not read.")]
    assert _column(answer, "seen")["values"]["c"] == bar_words.price(bar["c"])
    assert provider.asked == [] and answer["fix_action"] is None


@pytest.mark.parametrize("sym", ["UCTA5", "SPX", "SPY/QQQ", "X:BTCUSD", "EURUSD=X", "^GSPC"])
def test_series_we_compute_get_the_not_yet_answer(store, provider, monkeypatch, sym):
    def read(*args, **kwargs):
        raise AssertionError("a series that cannot be checked was read")
    monkeypatch.setattr(bars_sqlite, "get_bars_before", read)
    answer = _check({**BAR, "sym": sym})
    assert (answer["verdict"], answer["reason"], answer["headline"]) == (
        "not_auditable", "series", "This series cannot be checked yet.")
    assert answer["reply"] == (f"This series is not one we can audit yet. Your report on {sym}, 5 minute, Dec 22 10:30"
                               " ET is saved with the values you saw, and a person will look at it.")
    assert provider.asked == []


def test_a_symbol_the_provider_does_not_know_is_a_series_too(store, provider):
    provider.raises = provider_errors.ProviderNotFound("not found", vendor="massive", status=404)
    answer = _check()
    assert (answer["verdict"], answer["reason"], len(provider.asked)) == ("not_auditable", "series", 1)
    assert answer["reply"].startswith("This series is not one we can audit yet.")


def test_heikin_ashi_forming_and_line_reports_compare_the_stored_bar(store, provider):
    ha = {**BAR, "ha": True, "o": 134.05, "h": 134.8, "l": 133.9, "c": 134.36}      # Heikin-Ashi values, as drawn
    answer = _check(ha)
    assert (answer["verdict"], answer["basis"]) == ("match", "stored")
    assert _column(answer, "seen")["differs"] == ["o", "c"]                   # they do differ; the note says why
    assert answer["notes"][:2] == [
        "Stored now is this web server's copy. The member's chart may have read another copy.",
        "The member had Heikin-Ashi on. Those values are calculated from several bars, so the comparison uses our"
        " stored bar."]
    assert " With Heikin-Ashi on, each candle is calculated from several bars, so its values differ from this" \
           " bar's. If it still looks off" in answer["reply"]

    forming = _check({**BAR, "forming": True, "c": 134.31})
    assert (forming["verdict"], forming["basis"]) == ("match", "stored")
    assert "The bar was still forming when it was reported, so the comparison uses our stored bar." in forming["notes"]
    assert " The bar was still forming when you reported it, so its values were changing at that moment. If it" \
           " still looks off" in forming["reply"]

    line = {k: v for k, v in BAR.items() if k not in ("o", "h", "l")} | {"style": "line"}
    closes = _check(line)
    assert (closes["verdict"], closes["basis"]) == ("match", "stored")
    assert "The member's chart showed closes only, so the comparison uses our stored bar." in closes["notes"]
    assert _column(closes, "seen") == {"key": "seen", "title": "Member saw", "values": {"c": "134.55", "vol": "1.2M"},
                                       "differs": [], "empty": "Close only (line chart)."}

    # The stored bar is the one compared: a stored value that is off is a difference in "our stored bar".
    _put([("NVDA", "5", KEY, BAR["o"], BAR["h"], 133.1, BAR["c"], BAR["vol"])])
    off = _check(ha)
    assert (off["verdict"], off["basis"]) == ("difference", "stored")
    assert off["reply"].startswith("We found a difference on this bar: our stored bar has Low 133.10, the provider"
                                   " has Low 133.90. That is NVDA")


def test_a_forming_high_above_the_final_high_is_a_difference(store, provider):
    rule = "A forming bar's high can only rise and its low can only fall, so this is a difference."
    high = _check({**BAR, "forming": True, "h": 139.9, "c": 134.31})
    assert (high["verdict"], high["small"], high["basis"]) == ("difference", False, "seen")
    assert rule in high["notes"]
    assert "The bar was still forming when it was reported, so the comparison uses our stored bar." not in high["notes"]
    assert high["reply"].startswith("We found a difference on this bar: we showed High 139.90, the provider has High"
                                    " 134.80. That is NVDA")
    low = _check({**BAR, "forming": True, "l": 131.0})
    assert (low["verdict"], low["basis"]) == ("difference", "seen")
    assert "we showed Low 131.00, the provider has Low 133.90." in low["reply"]
    # A high BELOW the final one and a low ABOVE it are what forming looks like: the stored bar is compared.
    inside = _check({**BAR, "forming": True, "h": 134.5, "l": 134.0, "c": 134.31})
    assert (inside["verdict"], inside["basis"]) == ("match", "stored") and rule not in inside["notes"]
    # A cent above the final high is still a difference, of the small kind: both rules hold together.
    cent = _check({**BAR, "forming": True, "h": 134.81})
    assert (cent["verdict"], cent["small"], cent["basis"], cent["fix_action"]) == ("difference", True, "seen", None)
    assert rule in cent["notes"] and cent["headline"] == "This bar is close to the provider, with small differences."
    # Heikin-Ashi highs and lows are not this bar's own: no such difference.
    assert _check({**BAR, "forming": True, "ha": True, "h": 139.9})["basis"] == "stored"


def test_forming_is_the_clocks_word_not_the_flags_alone(store, provider):
    end = KEY + 300
    flagged = {**BAR, "forming": True, "c": 134.31}
    # Made before the bar ended: forming, as the flag says.
    before = bar_report_check.check_bar(flagged, now=NOW, reported_at=end - 1)
    assert (before["verdict"], before["basis"]) == ("match", "stored")
    assert "The bar was still forming when you reported it" in before["reply"]
    # Made at the bar's end or after it: the flag does not count, and the values are compared as final.
    for made in (end, end + 3600):
        after = bar_report_check.check_bar(flagged, now=NOW, reported_at=made)
        assert (after["verdict"], after["basis"]) == ("difference", "seen")
        assert after["notes"][1] == (
            "The report said the bar was still forming, but it was sent after the bar's period ended, so its values"
            " are compared as final. If the report was opened before the bar ended, the values were still changing.")
        assert "still forming when" not in after["reply"] and "uses our stored bar" not in " ".join(after["notes"])
    # A daily bar is finished at 20:15 New York on its own date: a report at 21:30 is about a finished bar.
    provider.answer = _says(DAILY_ROW)
    daily_end = datetime.fromisoformat("2026-12-23T01:15:00+00:00").timestamp()
    late = bar_report_check.check_bar({**DAILY, "forming": True}, now=NOW, reported_at=daily_end + 4500)
    assert (late["verdict"], late["basis"]) == ("match", "seen") and "still forming" not in late["reply"]
    early = bar_report_check.check_bar({**DAILY, "forming": True}, now=NOW, reported_at=daily_end - 60)
    assert early["basis"] == "stored" and "The bar was still forming when you reported it" in early["reply"]
    # The stored creation time of a report, as the route hands it over.
    assert bar_report_check.reported_seconds("2026-12-22 15:35:00.000000") == end
    assert bar_report_check.reported_seconds("2026-12-22T15:35:00Z") == end
    assert [bar_report_check.reported_seconds(x) for x in (None, "", "soon", True)] == [None] * 4


def test_a_line_charts_close_that_is_off_is_what_gets_compared(store, provider):
    """The stored bar agrees with the provider, and the close the member saw does not: that is not a match."""
    line = {k: v for k, v in BAR.items() if k not in ("o", "h", "l")} | {"style": "line", "c": 131.0}
    answer = _check(line)
    assert (answer["verdict"], answer["basis"]) == ("difference", "seen")
    assert answer["reply"].startswith("We found a difference on this bar: we showed Close 131.00, the provider has"
                                      " Close 134.55.")
    assert "The member's chart showed closes only, so the comparison uses our stored bar." not in answer["notes"]
    assert "What we have stored now matches the provider, so this bar may already be corrected." in answer["notes"]


def test_too_early_makes_no_read(store, provider, monkeypatch):
    def read(*args, **kwargs):
        raise AssertionError("a bar that is still forming was read")
    monkeypatch.setattr(bars_sqlite, "get_bars_before", read)
    answer = _check(now=KEY + 299)                           # one second before the 5 minute bar ends
    assert (answer["verdict"], answer["reason"], answer["reply"], answer["basis"]) == ("too_early", "", None, None)
    assert answer["headline"] == "This bar is still forming. Check again after 10:35 ET."
    assert (answer["check_again_at"], provider.asked) == (KEY + 300, [])
    # A daily bar is finished at 20:15 New York time on its own date (01:15 UTC the next day, in December).
    finished = datetime.fromisoformat("2026-12-23T01:15:00+00:00").timestamp()
    daily = _check(DAILY, now=finished - 1)
    assert (daily["verdict"], daily["headline"], daily["check_again_at"]) == (
        "too_early", "This bar is still forming. Check again after 20:15 ET.", int(finished))
    # A bar that ends on another New York day says which.
    ahead = _check({**BAR, "start": "2026-12-28T15:30:00Z"})
    assert ahead["headline"] == "This bar is still forming. Check again after Dec 28 10:35 ET."
    # And one that ends in another year says the year.
    far = _check({**BAR, "start": "2099-01-05T15:30:00Z"})
    assert far["headline"] == "This bar is still forming. Check again after Jan 5, 2099 10:35 ET."
    assert provider.asked == []


def test_provider_down_rate_limited_busy_and_not_configured_offer_no_reply(store, provider, monkeypatch):
    def unavailable(reason, headline, asked):
        answer = _check()
        assert (answer["verdict"], answer["reason"], answer["headline"]) == ("unavailable", reason, headline)
        assert (answer["reply"], answer["fix_action"], answer["basis"]) == (None, None, None)
        assert [(c["key"], c["empty"]) for c in answer["columns"][1:]] == [
            ("stored", "Not read."), ("provider", "Not read.")]            # nothing is shown as compared
        assert _column(answer, "seen")["values"]["c"] == "134.55"
        assert len(provider.asked) == asked

    down = "The data provider did not answer. Try again in a minute."
    for n, raised in enumerate((TimeoutError("timed out"),
                                provider_errors.ProviderTransient("502", vendor="massive", status=502),
                                provider_errors.ProviderAuthError("403", vendor="massive", status=403)), start=1):
        provider.raises = raised
        unavailable("provider", down, n)                     # one request each: no retry
    provider.raises = None
    for n, said in enumerate(({"__degraded__": "cached_forbidden"}, "not an answer",
                              _says({"t": KEY * 1000, "c": 134.55})), start=4):     # a bar without its prices
        provider.answer = said
        unavailable("provider", down, n)

    provider.raises = provider_errors.ProviderRateLimited("local budget", vendor="massive")
    unavailable("rate_limited", "Too many provider requests right now. Try again in a minute.", 7)

    def not_set_up():
        raise RuntimeError("Failed to initialize the client")
    monkeypatch.setattr(massive, "_get_client", not_set_up)
    unavailable("not_configured", "The data provider is not set up on this server.", 7)

    # Another check is running: this one answers at once, without waiting and without a read.
    assert bar_report_check._one_at_a_time.acquire(blocking=False)
    try:
        unavailable("busy", "A check is already running.", 7)
    finally:
        bar_report_check._one_at_a_time.release()

    # Our own store cannot be read: said as that, and the provider is not asked.
    monkeypatch.setattr(massive, "_get_client", lambda: provider)
    provider.raises, provider.answer = None, _says(_bar_row())

    def locked(*args, **kwargs):
        raise RuntimeError("database is locked")
    monkeypatch.setattr(bars_sqlite, "get_bars_before", locked)
    unavailable("store", "Our stored bars could not be read. Try again in a minute.", 7)
    assert bar_report_check._one_at_a_time.acquire(blocking=False)             # and the slot was given back
    bar_report_check._one_at_a_time.release()


class _Answered:
    status_code = 200

    def __init__(self, body):
        self._body = body

    def json(self):
        return self._body

    def raise_for_status(self):
        return None


def test_one_request_through_the_shared_bucket_with_an_8_second_timeout(store, monkeypatch):
    """The REAL client and its real bucket, with only the wire replaced."""
    calls = []

    def wire(url, timeout=None):
        calls.append((url, timeout))
        return _Answered(_says(_bar_row(bar=CLASS_SHARE, key=KEY)))
    CLASS_SHARE = {**BAR, "sym": "BRK-B", "o": 498.1, "h": 498.9, "l": 497.6, "c": 498.4, "vol": 52000}
    _put([("BRK-B", "5", KEY, 498.1, 498.9, 497.6, 498.4, 52000)])
    monkeypatch.setenv("MASSIVE_API_KEY", OPAQUE)
    monkeypatch.setattr(massive, "_client", None)
    monkeypatch.setattr(massive._http, "get", wire)
    served, tokens = massive._served_total, massive.budget()["tokens_remaining"]

    assert _check(CLASS_SHARE)["verdict"] == "match"
    assert calls == [(
        f"https://api.massive.com/v2/aggs/ticker/BRK.B/range/5/minute/{KEY * 1000}/{(KEY + 300) * 1000 - 1}"
        f"?adjusted=true&sort=asc&limit=5000&apiKey={OPAQUE}", 8.0)]
    assert massive._served_total == served + 1                               # counted by the shared transport
    assert massive.budget()["tokens_remaining"] <= tokens - 1 + 0.5          # and a token of the shared bucket taken

    # A daily bar asks for the day before through the day after (the bar is picked by its session date).
    _put([("BRK-B", "D", DAY, 498.1, 498.9, 497.6, 498.4, 52000)])
    monkeypatch.setattr(massive._http, "get", lambda url, timeout=None: calls.append((url, timeout)) or _Answered(
        _says(_row(DAY_STAMP, 498.1, 498.9, 497.6, 498.4, 52000))))
    assert _check({**CLASS_SHARE, "tf": "D", "start": "2026-12-22"})["verdict"] == "match"
    assert calls[1] == ("https://api.massive.com/v2/aggs/ticker/BRK.B/range/1/day/2026-12-21/2026-12-23"
                        f"?adjusted=true&sort=asc&limit=5000&apiKey={OPAQUE}", 8.0)

    # The bucket is empty: the check says so and nothing goes out on the wire.
    monkeypatch.setattr(massive, "_take_token", lambda: False)
    shed = _check(CLASS_SHARE)
    assert (shed["verdict"], shed["reason"], len(calls)) == ("unavailable", "rate_limited", 2)
    assert OPAQUE not in json.dumps(shed)                                    # nothing of the request is echoed


def test_the_daily_read_spans_a_day_either_side_and_picks_by_session_date(store, provider):
    """Since the 2026-12-07 session the provider stamps a daily bar at 21:00 New York the EVENING BEFORE
    (api/services/massive.py agg_bar_session_date): 02:00 UTC on the session's own date, in December."""
    def evening_before(day):
        return int(datetime(2026, 12, day, 2, tzinfo=timezone.utc).timestamp())
    assert massive.agg_bar_session_date({"t": evening_before(22) * 1000}).isoformat() == "2026-12-22"
    provider.answer = _says(_row(evening_before(21), 269.0, 271.5, 268.4, 271.0, 41000000),
                            _row(evening_before(22), DAILY["o"], DAILY["h"], DAILY["l"], DAILY["c"], DAILY["vol"]),
                            _row(evening_before(23), 272.9, 275.0, 272.1, 274.6, 39000000))
    answer = _check(DAILY)
    assert (answer["verdict"], _column(answer, "provider")["values"]["c"]) == ("match", "272.88")
    assert len(provider.asked) == 1 and "/range/1/day/2026-12-21/2026-12-23?" in provider.asked[0][0]
    # Only a neighbouring session comes back: the provider has no bar for this date.
    provider.answer = _says(_row(evening_before(23), 272.9, 275.0, 272.1, 274.6, 39000000))
    other = _check(DAILY)
    assert (other["verdict"], _column(other, "provider")["values"]) == ("difference", {})


def test_check_writes_nothing(store, provider, monkeypatch):
    def wrote(*args, **kwargs):
        raise AssertionError("the check called a bars writer")
    for writer in WRITERS:
        monkeypatch.setattr(bars_sqlite, writer, wrote, raising=True)
    before = _stored_rows()
    seen = set()
    cases = [
        (BAR, _says(_bar_row()), None, NOW),                                             # match
        (BAR, _says(_bar_row(c=136.0)), None, NOW),                                      # difference
        (BAR, _says(), None, NOW),                                                       # the provider has none
        ({**BAR, "ha": True, "start": "2026-12-22T15:40:00Z"}, _says(), None, NOW),      # nobody has one
        ({**BAR, "ha": True, "start": "2026-12-22T15:40:00Z"},
         _says(_bar_row(key=KEY + 600)), None, NOW),                                     # no copy on this server
        (BAR, _says(), None, KEY + 301),                                                 # the provider: not yet
        (FIXTURE["sentences"][4]["bar"], _says(), None, NOW),                            # not auditable
        (BAR, _says(), None, KEY + 10),                                                  # too early
        (BAR, None, TimeoutError("timed out"), NOW),                                     # unavailable
        (DAILY, _says(DAILY_ROW), None, NOW),                                            # a daily bar, both reads
    ]
    for bar, said, raised, now in cases:
        provider.answer, provider.raises = said, raised
        answer = _check(bar, now=now)
        seen.add((answer["verdict"], answer["reason"]))
        assert _stored_rows() == before, answer["verdict"]
    assert seen == {("match", ""), ("difference", ""), ("not_auditable", "no_copy"), ("not_auditable", "timeframe"),
                    ("too_early", ""), ("too_early", "not_published"), ("unavailable", "provider")}


def test_the_same_ratio_on_every_price_adds_the_split_note(store, provider):
    note = ("Every price differs by the same ratio (4). That is what a split or an adjustment between the report and"
            " now looks like.")
    provider.answer = _says(_bar_row(o=BAR["o"] / 4, h=BAR["h"] / 4, l=BAR["l"] / 4, c=BAR["c"] / 4))
    answer = _check()
    assert answer["verdict"] == "difference" and note in answer["notes"]     # still a difference: the owner decides
    provider.answer = _says(_bar_row(o=BAR["o"] * 4, h=BAR["h"] * 4, l=BAR["l"] * 4, c=BAR["c"] * 4))
    assert any(n.startswith("Every price differs by the same ratio (0.25).") for n in _check()["notes"])
    # One price off by another ratio, or every price off by a hair: no such note.
    provider.answer = _says(_bar_row(o=BAR["o"] / 4, h=BAR["h"] / 4, l=BAR["l"] / 4, c=BAR["c"] / 3))
    assert not any("same ratio" in n for n in _check()["notes"])
    provider.answer = _says(_bar_row(o=BAR["o"] * 1.004, h=BAR["h"] * 1.004, l=BAR["l"] * 1.004, c=BAR["c"] * 1.004))
    assert not any("same ratio" in n for n in _check()["notes"])


def test_replies_never_judge_a_price_or_advise(store, provider):
    replies = [_check()["reply"], _check({**BAR, "ha": True, "forming": True})["reply"],
               _check(FIXTURE["sentences"][4]["bar"])["reply"], _check({**BAR, "sym": "UCTA5"})["reply"]]
    provider.answer = _says(_bar_row(h=135.4))
    replies += [_check()["reply"], _check({**BAR, "ha": True})["reply"]]
    provider.answer = _says()
    replies.append(_check()["reply"])
    provider.answer = _says(_bar_row(c=134.6))
    replies.append(_check()["reply"])                        # close, with small differences
    assert replies[-1].startswith("We checked this bar against our data provider.")
    assert len(set(replies)) == 8 and all(isinstance(r, str) and r for r in replies)    # every reply there is
    for reply in replies:
        assert not NEVER_IN_A_REPLY.search(reply), reply
        assert chr(0x2014) not in reply and "ticket" not in reply.lower()
    assert NEVER_IN_A_REPLY.search("That price is wrong") and NEVER_IN_A_REPLY.search("It is fixed now")


def test_a_second_press_within_a_minute_reads_nothing(store, provider):
    first = bar_report_check.check_ticket_bar("report-one", BAR, now=NOW)
    again = bar_report_check.check_ticket_bar("report-one", BAR, now=NOW + 59)
    assert again is first and len(provider.asked) == 1 and again["checked_at"] == int(NOW)
    assert bar_report_check.check_ticket_bar("report-one", BAR, now=NOW + 61)["checked_at"] == int(NOW + 61)
    assert bar_report_check.check_ticket_bar("report-two", BAR, now=NOW)["verdict"] == "match"
    assert len(provider.asked) == 3
    # An answer that did not come from a finished check is asked again at once.
    provider.raises = TimeoutError("timed out")
    for _ in range(2):
        assert bar_report_check.check_ticket_bar("report-three", BAR, now=NOW)["verdict"] == "unavailable"
    assert len(provider.asked) == 5
    # Only the last 32 are kept.
    provider.raises = None
    for n in range(40):
        bar_report_check.check_ticket_bar(f"many-{n}", BAR, now=NOW)
    assert len(bar_report_check._kept) == 32 and "many-39" in bar_report_check._kept
    with pytest.raises(bar_report_check.NoBar):
        bar_report_check.check_bar({"sym": "NVDA"}, now=NOW)


# ── the route ────────────────────────────────────────────────────────────────

def _press(env, ticket_id, **kwargs):
    return env.client.post(f"/api/auth/admin/tickets/{ticket_id}/bar-check", **({"json": {}} | kwargs))


def test_route_is_admin_only_404_without_a_bar_and_limited_to_20_an_hour(env, store, provider):
    with_bar, without = _report(env), _report(env, bar=None, n=1)
    before = _stored_rows()

    env.who.as_("member")                                     # the member who sent it: not theirs to run
    assert _press(env, with_bar).status_code == 403
    env.who.as_("smoke")                                      # an admin by role, and a robot: it spends no request
    assert _press(env, with_bar).status_code == 403
    assert provider.asked == []

    env.who.as_("admin")
    assert (_press(env, "no-such-report").status_code, _press(env, "no-such-report").json()["detail"]) == (
        404, "This report was not found")
    assert (_press(env, without).status_code, _press(env, without).json()["detail"]) == (
        404, "This report has no bar")
    # A JSON object is the only body it takes.
    assert _press(env, with_bar, json=None, content="{}", headers={"content-type": "text/plain"}).status_code == 422
    assert _press(env, with_bar, json=[]).status_code == 422
    assert provider.asked == []

    pressed = _press(env, with_bar)
    assert pressed.status_code == 200 and set(pressed.json()) == RESULT_KEYS
    assert (pressed.json()["verdict"], pressed.json()["caption"].startswith("NVDA, 5 minute, Dec 22")) == ("match", True)
    # "Still forming" is decided by when the report was made, not by its flag alone. This one is made now, long
    # after its bar ended: the flag does not count. Made before the bar's end, it does.
    flagged = _report(env, bar={**BAR, "forming": True, "c": 134.31}, n=2)
    env.who.as_("admin")
    late = _press(env, flagged).json()
    assert (late["verdict"], late["basis"]) == ("difference", "seen")
    conn = get_connection()
    conn.execute("UPDATE support_tickets SET created_at = ? WHERE id = ?", ("2026-12-22 15:31:00.000000", flagged))
    conn.commit()
    conn.close()
    bar_report_check.forget_kept()
    early = _press(env, flagged).json()
    assert (early["verdict"], early["basis"]) == ("match", "stored")
    # Twenty an hour, the six refused presses above included; the same report within a minute costs one request.
    codes = [_press(env, with_bar).status_code for _ in range(12)]
    assert codes == [200] * 11 + [429] and len(provider.asked) == 4
    # Nothing was sent to anybody and nothing was written: no email, no notice beyond the three reports' own.
    assert (env.sent, len(env.pings), _stored_rows()) == ([], 3, before)
    env.who.as_("member")
    assert [m["sender_role"] for m in env.client.get(f"/api/auth/tickets/{with_bar}").json()["messages"]] == ["user"]


# ── source rails ─────────────────────────────────────────────────────────────

FORBIDDEN_MODULES = {"bars_reconciliation", "bar_self_heal", "bars_fetch", "bars_disk_cache", "data_sync", "cache",
                     "sqlite3", "requests", "httpx", "subprocess", "os", "pathlib", "shutil"}
FORBIDDEN_NAMES = {*WRITERS, "put_provenance", "audit_ticker", "fetch_canonical_bars", "refresh_bars", "open", "exec",
                   "eval"}
# Every name the check takes from a bars or provider module. A new one is a decision made here.
ALLOWED_FROM = {
    "bars": {"serve_family", "PROVIDER"},
    "bars_sqlite": {"get_bars_before"},
    "bars_corrections": {"raw_reads"},
    "audit": {"PRICE_ABS_TOLERANCE", "PRICE_PCT_TOLERANCE", "VOLUME_ABS_TOLERANCE", "VOLUME_PCT_TOLERANCE"},
    "massive": {"_get_client", "to_polygon_symbol", "agg_bar_session_date"},
    "provider_errors": {"ProviderRateLimited", "ProviderNotFound"},
}


def _reach(source):
    """(modules imported by their last name, names and attributes used, {module: attributes taken from it})."""
    tree = ast.parse(source)
    modules, names, taken = set(), set(), {}
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            modules |= {alias.name.split(".")[-1] for alias in node.names}
        elif isinstance(node, ast.ImportFrom):
            modules.add((node.module or "").split(".")[-1])
            modules |= {alias.name for alias in node.names}
            names |= {alias.name for alias in node.names}
        elif isinstance(node, ast.Name):
            names.add(node.id)
        elif isinstance(node, ast.Attribute):
            names.add(node.attr)
            if isinstance(node.value, ast.Name):
                taken.setdefault(node.value.id, set()).add(node.attr)
    return modules, names, taken


def test_bar_check_module_cannot_reach_a_writer():
    modules, names, taken = _reach((REPO / "api" / "services" / "bar_report_check.py").read_text("utf-8"))
    assert not modules & FORBIDDEN_MODULES, modules & FORBIDDEN_MODULES
    assert not names & FORBIDDEN_NAMES, names & FORBIDDEN_NAMES
    for module, allowed in ALLOWED_FROM.items():
        assert module in modules, f"the check no longer reads {module}: this rail has stopped watching it"
        assert taken.get(module, set()) == allowed, (module, taken.get(module))
    # The walker can say "forbidden": a writer imported, a writer called, a second name taken from the store.
    modules, names, taken = _reach(
        "from api.services import bars_sqlite\nfrom api.services.bars_fetch import x\nimport sqlite3\n"
        "def f():\n    bars_sqlite.put_bars('NVDA', '5', [])\n    return bars_sqlite.get_bars_before('NVDA', '5', 1, 2)\n")
    assert modules & FORBIDDEN_MODULES == {"bars_fetch", "sqlite3"} and names & FORBIDDEN_NAMES == {"put_bars"}
    assert taken["bars_sqlite"] == {"put_bars", "get_bars_before"}


def test_report_context_imports_no_bars_or_provider_code():
    tree = ast.parse((REPO / "api" / "services" / "report_context.py").read_text("utf-8"))
    imported = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            imported |= {alias.name for alias in node.names}
        elif isinstance(node, ast.ImportFrom):
            imported |= {f"{node.module}.{alias.name}" for alias in node.names}
    assert imported == {"__future__.annotations", "json", "math", "re", "time", "datetime.datetime", "typing.Any",
                        "api.services.client_errors"}

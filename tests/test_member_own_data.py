"""G14 (2026-11-30) -- the member's own journal, positions and alerts as series their own indicators read.

Held here (mutation-proved by ci/mutants/g14-i4.json):
  * READ FROM THE MODULES THAT OWN THE FACTS: trades and open positions through `journal_two.trades` /
    `journal_two.positions` on a real `j2_*` schema; nothing is copied into a second store;
  * POINT IN TIME: an entry on the session of its recorded day, never earlier; a weekend record on the NEXT session;
    a date-only record (midnight UTC) is its own day, not the evening before in New York; an exit and its R on the
    exit's session, never at the entry; a record after today is left out and counted;
  * ON THE CHART'S OWN SYMBOL: an AAPL entry is never drawn on an NVDA chart, and another member's trades are never
    counted;
  * REFUSED BY NAME: every code of `REFUSALS` is raised by exactly one function, and each reaches the member;
  * PRIVATE: a definition reading `MY:OWN_*` is refused at the share door, the library door, and a link minted
    before the rule (`resolve_share`), by name (`own-data`);
  * the chart's mirror of the chart-scoped names is the server's.
"""
from __future__ import annotations

import ast
import json
import re
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

import pytest

from api.services import member_own_data as own
from api.services import member_series as ms

ROOT = Path(__file__).resolve().parents[1]
A, B = "member-a", "member-b"
# 2026-11-30 is a Monday; "now" is that evening in New York
NOW = datetime(2026, 11, 30, 22, 0, tzinfo=timezone.utc)


@pytest.fixture
def jconn(tmp_path):
    from api.services.journal_two import db as j2db
    c = sqlite3.connect(str(tmp_path / "auth.db"))
    c.row_factory = sqlite3.Row
    c.executescript(j2db._J2_SCHEMA)
    for stmt in getattr(j2db, "_PHASE_2_ALTERS", ()):
        try:
            c.execute(stmt)
        except sqlite3.OperationalError:
            pass
    cols = {r[1] for r in c.execute("PRAGMA table_info(j2_trades)")}
    for col, typ in (("account_id", "TEXT"), ("fees", "REAL"), ("mistake_tags", "TEXT"), ("emotion_tags", "TEXT"),
                     ("source", "TEXT"), ("external_id", "TEXT"), ("regime", "TEXT"),
                     ("analytics_excluded", "INTEGER"), ("analytics_excluded_reason", "TEXT")):
        if col not in cols:
            c.execute(f"ALTER TABLE j2_trades ADD COLUMN {col} {typ}")
    pcols = {r[1] for r in c.execute("PRAGMA table_info(j2_positions)")}
    for col, typ in (("account_id", "TEXT"), ("broker_price", "REAL"), ("broker_price_session", "TEXT"),
                     ("broker_price_prev", "REAL"), ("broker_price_prev_session", "TEXT"),
                     ("entry_estimated", "INTEGER"), ("source", "TEXT"), ("external_id", "TEXT")):
        if col not in pcols:
            c.execute(f"ALTER TABLE j2_positions ADD COLUMN {col} {typ}")
    c.commit()
    yield c
    c.close()


_n = [0]


def trade(c, user, sym, entry, exit_, *, shares=100, r=None, setup=None, side="Long", position=None, excluded=0):
    _n[0] += 1
    tid = f"t{_n[0]}"
    c.execute(
        "INSERT INTO j2_trades (id, user_id, position_id, symbol, side, shares, entry_price, entry_date, exit_price, "
        "exit_date, original_stop, setup, notes, pnl_dollar, pnl_percent, r_multiple, hold_days, result, "
        "context_at_entry, created_at, analytics_excluded) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (tid, user, position or f"p{tid}", sym, side, shares, 10.0, entry, 11.0, exit_, 9.0, setup, None, 100.0,
         0.1, r, 1, "Win", "{}", "2026-11-30T00:00:00+00:00", excluded))
    c.commit()


def position(c, user, sym, entry, *, shares=50, side="Long", pid=None):
    _n[0] += 1
    c.execute(
        "INSERT INTO j2_positions (id, user_id, symbol, side, entry_date, shares, original_shares, entry_price, "
        "stop_price, raise_to_breakeven, context_at_entry, created_at, updated_at) "
        "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (pid or f"op{_n[0]}", user, sym, side, entry, shares, shares, 10.0, 9.0, 0, "{}", entry, entry))
    c.commit()


def bars_of(out):
    return {b["t"]: b["c"] for b in out["bars"]}


def read(c, ticker, user=A):
    return own.build_bars(user, ticker, "D", 5000, now=NOW, conn=c)


# ── the mirror ───────────────────────────────────────────────────────────────

def test_the_charts_chart_scoped_names_are_the_servers():
    src = (ROOT / "app/src/components/chart/engine/memberSeries.js").read_text(encoding="utf-8")
    line = next(ln for ln in src.splitlines() if ln.startswith("export const OWN_DATA_CHART_SCOPED"))
    assert re.findall(r"'(MY:[A-Z_]+)'", line) == [f"MY:{n}" for n in own.CHART_SCOPED]
    # and the chart's symbol shape (`ownDataFetchSymbol`) is the server's
    js = re.search(r"/\^\[A-Z\]\[A-Z0-9\.-\]\{0,9\}\$/", src)
    assert js and own.SYMBOL_RE.pattern == r"^[A-Z][A-Z0-9.\-]{0,9}$"


# ── when a record happened ───────────────────────────────────────────────────

def test_a_date_only_record_is_its_own_day_and_an_instant_is_its_new_york_day():
    assert own.day_of("2026-11-24") == datetime(2026, 11, 24).date()
    assert own.day_of("2026-11-24T00:00:00+00:00") == datetime(2026, 11, 24).date()   # not 11-23 in New York
    assert own.day_of("2026-11-25T02:30:00+00:00") == datetime(2026, 11, 24).date()   # 21:30 New York
    assert own.day_of("2026-11-24T14:30:00Z") == datetime(2026, 11, 24).date()
    assert own.day_of("") is None and own.day_of("soon") is None


def test_a_weekend_record_is_placed_on_the_next_session_never_the_one_before():
    assert own.session_of(datetime(2026, 11, 28).date()).isoformat() == "2026-11-30"   # Saturday -> Monday
    assert own.session_of(datetime(2026, 11, 26).date()).isoformat() == "2026-11-27"   # Thanksgiving -> Friday


# ── the journal, read through its own modules ────────────────────────────────

def test_entries_are_placed_on_their_session_on_the_charts_symbol_and_never_another_members(jconn):
    trade(jconn, A, "AAPL", "2026-11-17T00:00:00+00:00", "2026-11-20T00:00:00+00:00")
    # one position closed in two partial exits: ONE entry, two exits
    trade(jconn, A, "AAPL", "2026-11-21T15:00:00+00:00", "2026-11-24T00:00:00+00:00", position="P9")
    trade(jconn, A, "AAPL", "2026-11-21T15:00:00+00:00", "2026-11-25T00:00:00+00:00", position="P9")
    position(jconn, A, "AAPL", "2026-11-28T00:00:00+00:00")            # Saturday -> Monday 11-30
    position(jconn, A, "AAPL", "2026-12-03T00:00:00+00:00")            # after today: left out, counted
    trade(jconn, B, "AAPL", "2026-11-18T00:00:00+00:00", "2026-11-19T00:00:00+00:00")
    out = read(jconn, "MY:OWN_ENTRIES@AAPL")
    got = bars_of(out)
    assert got["2026-11-17"] == 1 and got["2026-11-18"] == 0       # B's trade is not A's
    assert "2026-11-21" not in got                                  # a Saturday is no session
    assert got["2026-11-20"] == 0                                   # never the session BEFORE a weekend record
    assert got["2026-11-23"] == 1                                   # Saturday 11-21's entry, on Monday, once
    assert got["2026-11-24"] == 0
    assert got["2026-11-30"] == 1
    assert min(got) == "2026-11-17" and max(got) == "2026-11-30"
    assert out["leftOut"] == {"undated": 0, "future": 1}
    assert "begins 2026-11-17" in out["history"] and "never earlier" in out["history"]
    exits = bars_of(read(jconn, "MY:OWN_EXITS@AAPL"))
    assert (exits["2026-11-20"], exits["2026-11-24"], exits["2026-11-25"], exits["2026-11-17"]) == (1, 1, 1, 0)
    nvda = bars_of(read(jconn, "MY:OWN_ENTRIES@NVDA"))
    assert set(nvda.values()) == {0.0} and min(nvda) == "2026-11-17"


def test_the_21st_is_a_friday_and_its_entry_is_on_it(jconn):
    trade(jconn, A, "MSFT", "2026-11-20T15:00:00+00:00", "2026-11-24T00:00:00+00:00")
    got = bars_of(read(jconn, "MY:OWN_ENTRIES@MSFT"))
    assert got == {"2026-11-20": 1.0, "2026-11-23": 0.0, "2026-11-24": 0.0, "2026-11-25": 0.0,
                   "2026-11-27": 0.0, "2026-11-30": 0.0}


def test_shares_are_held_from_the_entry_through_the_session_before_the_exit(jconn):
    trade(jconn, A, "TSLA", "2026-11-17", "2026-11-19", shares=100)
    trade(jconn, A, "TSLA", "2026-11-18", "2026-11-18", shares=40)        # same day: never held at a close
    trade(jconn, A, "TSLA", "2026-11-20", "2026-11-24", shares=30, side="Short")
    position(jconn, A, "TSLA", "2026-11-25", shares=10)
    got = bars_of(read(jconn, "MY:OWN_SHARES@TSLA"))
    assert got["2026-11-17"] == 100 and got["2026-11-18"] == 100 and got["2026-11-19"] == 0
    assert got["2026-11-20"] == -30 and got["2026-11-23"] == -30 and got["2026-11-24"] == 0
    assert got["2026-11-25"] == 10 and got["2026-11-30"] == 10


def test_an_r_counts_from_the_session_its_trade_closed_never_from_its_entry(jconn):
    trade(jconn, A, "AAPL", "2026-11-17", "2026-11-19", r=2.0, setup="VCP")
    trade(jconn, A, "NVDA", "2026-11-18", "2026-11-24", r=-1.0, setup="Flag")
    trade(jconn, A, "AMD", "2026-11-18", "2026-11-20", r=9.0, setup="VCP", excluded=1)   # the journal's own exclusion
    trade(jconn, A, "AMD", "2026-11-18", "2026-11-23", r=None, setup="VCP")              # no R: not counted
    out = read(jconn, "MY:OWN_AVG_R")
    got = bars_of(out)
    assert min(got) == "2026-11-19"                              # nothing at the entries (11-17, 11-18)
    assert got["2026-11-19"] == 2.0 and got["2026-11-23"] == 2.0
    assert got["2026-11-24"] == 0.5                              # (2 + -1) / 2, from the exit session on
    assert "never from its entry" in out["history"]
    vcp = bars_of(read(jconn, "MY:OWN_AVG_R_VCP"))
    assert set(vcp.values()) == {2.0} and min(vcp) == "2026-11-19"


def test_alerts_count_on_the_charts_symbol_and_a_full_window_says_where_it_begins():
    def at(day, hour=15):
        return datetime(2026, 11, day, hour, tzinfo=timezone.utc).timestamp()
    s7 = ([{"symbol": "AAPL", "at": at(24)}, {"symbol": "NVDA", "at": at(25)}, {"symbol": "AAPL", "at": at(25)}], False)
    ind = ([{"symbol": "AAPL", "at": at(20)}], False)
    out = own.build_bars(A, "MY:OWN_ALERTS@AAPL", "D", 5000, now=NOW, fires=[s7, ind])
    got = bars_of(out)
    assert min(got) == "2026-11-20" and got["2026-11-20"] == 1 and got["2026-11-24"] == 1 and got["2026-11-25"] == 1
    assert got["2026-11-23"] == 0
    full = own.build_bars(A, "MY:OWN_ALERTS@AAPL", "D", 5000, now=NOW, fires=[(s7[0], True), ind])
    assert min(bars_of(full)) == "2026-11-24"                    # never a 0 on a day it could not see
    assert "the oldest of the most recent alerts" in full["history"]


def test_the_alert_reader_asks_both_alert_stores(monkeypatch):
    from api.services import alert_fired_log
    from api.services.alert_taxonomy import receipts
    asked = []
    monkeypatch.setattr(receipts, "list_fires", lambda u, limit=50: asked.append(("s7", u, limit)) or [])
    monkeypatch.setattr(alert_fired_log, "list_fires", lambda u, limit=50: asked.append(("ind", u, limit)) or [])
    assert own.alert_fires(A) == [([], False), ([], False)]
    assert asked == [("s7", A, own.ALERT_WINDOW), ("ind", A, own.ALERT_WINDOW)]


def test_the_journal_reader_reads_through_the_journals_own_functions(monkeypatch, jconn):
    from api.services.journal_two import positions, trades
    seen = []
    monkeypatch.setattr(trades, "list_trades_for_user", lambda u, c=None: seen.append(("t", u, c)) or [])
    monkeypatch.setattr(positions, "list_open_positions", lambda u, c=None: seen.append(("p", u, c)) or [])
    out = read(jconn, "MY:OWN_ENTRIES@AAPL")
    assert seen == [("t", A, jconn), ("p", A, jconn)]
    assert out["bars"] == [] and "your journal holds no trades" in out["history"]


# ── refused by name ──────────────────────────────────────────────────────────

@pytest.mark.parametrize("ticker,tf,code", [
    ("MY:OWN_PROFIT@AAPL", "D", "own-data:unknown"),
    ("MY:OWN_ENTRIES", "D", "own-data:needs-chart"),
    ("MY:OWN_AVG_R@AAPL", "D", "own-data:not-chart-scoped"),
    ("MY:OWN_ENTRIES@AAPL", "W", "own-data:timeframe"),
    ("MY:OWN_AVG_R_GAPGO", "D", "own-data:no-setup"),
    ("MY:OWN_AVG_R_EP", "D", "own-data:setup-ambiguous"),
])
def test_each_refusal_reaches_the_member_by_name(jconn, ticker, tf, code):
    trade(jconn, A, "AAPL", "2026-11-17", "2026-11-19", r=1.0, setup="EP")
    trade(jconn, A, "AAPL", "2026-11-17", "2026-11-19", r=1.0, setup="ep")
    out = own.build_bars(A, ticker, tf, 5000, now=NOW, conn=jconn)
    assert out["bars"] == [] and out["refusal"] == code
    assert own.REFUSALS[code] in out["note"]


def test_every_refusal_code_is_raised_by_exactly_one_function():
    tree = ast.parse(Path(own.__file__).read_text(encoding="utf-8"))
    raised: dict[str, set] = {}
    for fn in tree.body:
        if isinstance(fn, ast.FunctionDef):
            for node in ast.walk(fn):
                if (isinstance(node, ast.Call) and getattr(node.func, "id", None) == "OwnDataRefused"
                        and node.args and isinstance(node.args[0], ast.Constant)):
                    raised.setdefault(node.args[0].value, set()).add(fn.name)
    assert set(raised) == set(own.REFUSALS) - {"own-data:private"}
    assert all(len(v) == 1 for v in raised.values()), raised
    # the private refusal is the share door's sentence
    assert own.REFUSALS["own-data:private"] in own.definition_refusal({"x": "sym('MY:OWN_ENTRIES', close)"})


def test_no_member_no_series():
    assert own.build_bars(None, "MY:OWN_AVG_R") == {"ticker": "MY:OWN_AVG_R", "tf": "D", "bars": []}


# ── the member-series door ───────────────────────────────────────────────────

def test_the_bars_door_hands_own_data_to_this_module_for_the_resolved_member(monkeypatch, tmp_path):
    monkeypatch.setenv("MEMBER_SERIES_DB_PATH", str(tmp_path / "ms.db"))
    calls = []
    monkeypatch.setattr(own, "build_bars", lambda u, t, tf, bars, now=None: calls.append((u, t)) or {"bars": []})
    assert ms.is_member_ticker("MY:OWN_ENTRIES@AAPL") and ms.is_member_ticker("MY:OWN_AVG_R")
    assert not ms.is_member_ticker("MY:OWN_ENTRIES@aapl lower")
    ms.build_bars(A, "MY:OWN_ENTRIES@AAPL")
    ms.build_bars(None, "MY:OWN_ENTRIES@AAPL")
    assert calls == [(A, "MY:OWN_ENTRIES@AAPL")]


def test_a_member_series_may_not_take_an_own_data_name():
    with pytest.raises(ms.MemberSeriesError) as e:
        ms.clean_name("own_entries")
    assert "journal's own series" in e.value.message


def test_the_server_lanes_refuse_an_own_data_read_by_name():
    from api.services import ast_interpret
    tree = {"type": "sym", "value": "MY:OWN_ENTRIES", "args": [{"type": "series", "name": "close"}]}
    with pytest.raises(ast_interpret.TableRefusal) as e:
        ast_interpret._assert_sym_placement(tree, evaluating=True)
    assert "your own data series" in str(e.value)


# ── never shared ─────────────────────────────────────────────────────────────

def _definition(svc, def_id, ticker="MY:OWN_ENTRIES"):
    close = {"type": "series", "name": "close"}
    tree = {"type": "op", "name": ">", "args": [{"type": "sym", "value": ticker, "args": [close]},
                                                {"type": "num", "value": 0}]}
    return {"schemaVersion": 1, "id": def_id, "version": 1,
            "meta": {"name": "My entries", "shortName": "ENT", "repaint": "non-repainting"},
            "compute": {"kind": "ast", "ast": tree, "fn": svc.ast_hash(tree)},
            "placement": {"target": "price"}, "plots": [{"key": "value", "style": "line", "role": "primary"}],
            "inputs": []}


@pytest.fixture
def defstore(tmp_path, monkeypatch):
    from api.services import indicator_alert_service as ias
    from api.services import user_definitions as svc
    monkeypatch.setattr(svc, "_DB_PATH", str(tmp_path / "user_definitions.db"))
    svc._init_db()
    alert_db = tmp_path / "auth_defs.db"
    monkeypatch.setenv("AUTH_DB_PATH", str(alert_db))
    monkeypatch.setattr(ias, "_DB_PATH", str(alert_db))
    ias.init_schema()
    return svc


def test_a_definition_reading_own_data_is_never_shared_listed_or_installed(defstore, monkeypatch):
    svc = defstore
    def_id = svc.new_def_id()
    svc.save(A, def_id, _definition(svc, def_id))
    with pytest.raises(svc.ShareRefused) as e:
        svc.share(A, def_id)
    assert e.value.reason == "own-data" and "MY:OWN_ENTRIES" in e.value.detail
    with pytest.raises(svc.ShareRefused) as e:
        svc.publish(A, def_id, role="admin")
    assert e.value.reason == "own-data"
    # a link minted before the rule: the recipient's preview and install refuse it by name
    real = own.definition_refusal
    own.definition_refusal = lambda d: None
    try:
        token = svc.share(A, def_id)["token"]
    finally:
        own.definition_refusal = real
    with pytest.raises(svc.ShareRefused) as e:
        svc.resolve_share(token)
    assert e.value.reason == "own-data"
    with pytest.raises(svc.ShareRefused):
        svc.install_share(B, token)


def test_an_ordinary_definition_still_shares(defstore):
    svc = defstore
    def_id = svc.new_def_id()
    svc.save(A, def_id, _definition(svc, def_id, ticker="SPY"))
    assert svc.share(A, def_id)["token"].startswith("sh_")


def test_the_refusal_reads_the_whole_document_and_fails_closed():
    assert own.own_reads({"a": [{"deep": {"value": "my:own_avg_r_vcp"}}]}) == ["MY:OWN_AVG_R_VCP"]
    assert own.definition_refusal({"value": "MY:VIX_TERM"}) is None
    assert own.definition_refusal(None) is None
    assert own.own_reads(json) == []                                # an unserialisable document is read as text

"""Gap #8 (2026-11-30) -- THE MEMBER'S OWN WATCHLIST BREADTH, ``MY:OWN_WL_A50`` (and A20 / A200, and one list's
``MY:OWN_WL_A50_<LIST>``), as private as the rest of their own data.

Held here (mutation-proved by ci/mutants/sector-universe.json):
  * THE GROUP BREADTH'S OWN RULE (``group_stats_calc.above_average`` / ``share``): the share equals a hand-computed
    fixture, session by session; fewer than ``MIN_MEMBERS`` symbols counted is no value;
  * POINT IN TIME: a symbol counts from the session it was added to the list (its close at or after the moment it was
    added), never earlier;
  * ONE LIST by its name; a name no list or two lists read as is refused by name; an over-large read is refused;
  * PRIVATE, through the guard every own-data read already passes (``member_own_data.own_reads``): a definition reading
    it is refused at the share, library and install doors and in a shared layout; ``/api/bars`` answers the viewer's
    own watchlists only, and a logged-out render nobody's.
"""
from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta, timezone

import pytest

from api.services import member_own_data as own
from api.services import member_series as ms
from tests.test_member_own_data import _definition, defstore  # noqa: F401 -- fixture by name
from tests.test_own_data_privacy_paths import _board, _client, layout_db  # noqa: F401 -- fixtures by name

A, B = "member-a", "member-b"
NOW = datetime(2026, 11, 30, 22, 0, tzinfo=timezone.utc)          # Monday 2026-11-30, that evening in New York


def _sessions(n, last="2026-11-30"):
    from api.services import data_freshness
    out, d = [], date.fromisoformat(last)
    while len(out) < n:
        if data_freshness.is_session(d):
            out.append(d.isoformat())
        d -= timedelta(days=1)
    return out[::-1]


DAYS = _sessions(30)
#: rising names close above their 20-day average every session from the 20th; falling names below it
UP = [50.0 + i for i in range(30)]
DN = [80.0 - i for i in range(30)]
CLOSES = {"AAA": UP, "BBB": UP, "CCC": UP, "DDD": DN, "EEE": DN, "FFF": UP}


def _closes(sym, keep):
    return dict(zip(DAYS, CLOSES[sym]))


def _item(lst, sym, added="2026-09-01 14:00:00"):
    return {"list": lst, "sym": sym, "added_at": added}


def read(ticker, items, user=A, bars=5000):
    return own.build_bars(user, ticker, "D", bars, now=NOW, watch=items, closes_of=_closes)


def test_the_share_equals_the_hand_computed_fixture_on_every_session():
    items = [_item("Leaders", s) for s in ("AAA", "BBB", "CCC", "DDD", "EEE")]
    out = read("MY:OWN_WL_A20", items)
    got = {b["t"]: b["c"] for b in out["bars"]}
    # 3 of 5 above their 20-day average from the 20th close on; before it no symbol has 20 closes (no value)
    assert got == {d: 60.0 for d in DAYS[19:]}
    assert out["history"].startswith(f"Your series MY:OWN_WL_A20 begins {DAYS[19]}")
    assert "never earlier" in out["history"] and "removed is not counted" in out["history"]


def test_a_symbol_counts_from_the_session_it_was_added_never_earlier():
    # FFF added on DAYS[25] at 17:30 New York (after the close): it counts from the NEXT session
    after_close = datetime.fromisoformat(DAYS[25] + "T22:30:00")           # 17:30 ET as the store writes it (UTC)
    items = [_item("L", s) for s in ("AAA", "BBB", "CCC", "DDD", "EEE")] + [
        _item("L", "FFF", after_close.strftime("%Y-%m-%d %H:%M:%S"))]
    got = {b["t"]: b["c"] for b in read("MY:OWN_WL_A20", items)["bars"]}
    assert got[DAYS[25]] == 60.0                                            # 3 of 5: FFF not on the list at that close
    assert got[DAYS[26]] == round(4 / 6 * 100, 1)                          # 4 of 6 from the next session
    assert own.added_session(f"{DAYS[25]} 15:00:00") == date.fromisoformat(DAYS[25])   # 10:00 ET: that session


def test_fewer_than_five_symbols_counted_is_no_value():
    out = read("MY:OWN_WL_A20", [_item("L", s) for s in ("AAA", "BBB", "DDD", "EEE")])
    assert out["bars"] == [] and "holds no values yet" in out["history"]


def test_one_list_by_its_name_and_refusals_by_name():
    items = ([_item("Leaders", s) for s in ("AAA", "BBB", "CCC", "FFF", "DDD")]
             + [_item("Laggards", s) for s in ("DDD", "EEE")] + [_item("leaders!", "EEE")])
    out = read("MY:OWN_WL_A20_LAGGARDS", items)
    assert out["bars"] == []                                                # 2 symbols: no value, not a refusal
    amb = read("MY:OWN_WL_A20_LEADERS", items)
    assert amb["refusal"] == "own-data:watchlist-ambiguous" and own.REFUSALS["own-data:watchlist-ambiguous"] in amb["note"]
    none = read("MY:OWN_WL_A50_NOPE", items)
    assert none["refusal"] == "own-data:no-watchlist" and own.REFUSALS["own-data:no-watchlist"] in none["note"]
    many = [_item("Big", f"S{i}") for i in range(own.WL_MAX_SYMBOLS + 1)]
    big = read("MY:OWN_WL_A50", many)
    assert big["refusal"] == "own-data:watchlist-too-large"
    assert "refusal" not in read("MY:OWN_WL_A20", items)                  # all lists together: no name to resolve


def test_the_list_form_is_a_door_ticker_and_the_browser_gate_reads_it():
    for t in ("MY:OWN_WL_A20", "MY:OWN_WL_A50", "MY:OWN_WL_A200", "MY:OWN_WL_A50_LEADERS"):
        assert own.is_door_ticker(t)
    for bad in ("MY:OWN_WL_A30", "MY:OWN_WL_A50_leaders", "MY:OWN_WL_A50_"):
        assert not own.is_door_ticker(bad)
    assert "MY:OWN_WL_A50_<LIST>" in [r["ticker"] for r in own.door_reads()]


# ── private ──────────────────────────────────────────────────────────────────────────────────────────────────────

def test_a_definition_reading_watchlist_breadth_is_never_shared_listed_or_installed(defstore):
    svc = defstore
    def_id = svc.new_def_id()
    svc.save(A, def_id, _definition(svc, def_id, ticker="MY:OWN_WL_A50"))
    with pytest.raises(svc.ShareRefused) as e:
        svc.share(A, def_id)
    assert e.value.reason == "own-data" and "MY:OWN_WL_A50" in e.value.detail
    with pytest.raises(svc.ShareRefused) as e:
        svc.publish(A, def_id, role="admin")
    assert e.value.reason == "own-data"


def test_a_shared_layout_naming_watchlist_breadth_is_refused_by_name(layout_db):
    from api.services import charts_layout_service as layouts
    owner = str(uuid.uuid4())
    client, app = _client({"id": owner, "role": "user", "email": "o@test"})
    try:
        board = _board()
        board["widgets"][0]["opts"]["sym"] = "MY:OWN_WL_A50_LEADERS"
        mine = layouts.upsert("user", owner, "My lists", board, {"A": "NVDA"}, "o")
        r = client.post(f"/api/charts/layouts/{mine['id']}/share")
        assert r.status_code == 403 and r.json()["detail"]["reason"] == "own-data"
    finally:
        app.dependency_overrides.clear()


def test_the_bars_door_reads_the_viewers_own_watchlists_and_a_logged_out_render_reads_nothing(monkeypatch):
    asked = []
    monkeypatch.setattr(own, "watchlist_items", lambda u: asked.append(u) or [])
    ms.build_bars(B, "MY:OWN_WL_A50")                  # B opened A's copy or layout: B's watchlists answer
    ms.build_bars(None, "MY:OWN_WL_A50")               # logged out: nobody's
    assert asked == [B]


def test_the_watchlist_reader_skips_the_admin_index_lists(tmp_path, monkeypatch):
    import sqlite3
    from api.services import auth_db
    path = tmp_path / "auth.db"
    c = sqlite3.connect(path)
    c.executescript("CREATE TABLE watchlists (id TEXT, user_id TEXT, name TEXT, is_prebuilt INTEGER);"
                    "CREATE TABLE watchlist_items (id TEXT, watchlist_id TEXT, sym TEXT, added_at TEXT);"
                    "INSERT INTO watchlists VALUES ('w1','member-a','Mine',0),('w2','member-a','Russell',1),"
                    "('w3','member-b','Theirs',0);"
                    "INSERT INTO watchlist_items VALUES ('i1','w1','AAA','2026-11-01 14:00:00'),"
                    "('i2','w2','BBB','2026-11-01 14:00:00'),('i3','w3','CCC','2026-11-01 14:00:00');")
    c.commit()
    c.close()

    def conn():
        k = sqlite3.connect(path)
        k.row_factory = sqlite3.Row
        return k
    monkeypatch.setattr(auth_db, "get_connection", conn)
    assert [i["sym"] for i in own.watchlist_items(A)] == ["AAA"]

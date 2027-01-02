"""New today: the nightly screen-membership record and the diff the Focus list reads."""
import pytest

from api.routers.screen_promote import screen_tickers
from api.services.screener import logic
from api.services.screener import membership as M
from api.services.screener import query, ranking
from api.services.screener import snapshot_db as db

SPEC = {"filters": [{"key": "price", "op": "gte", "min": 10}]}


def _row(t, d, **kw):
    return {"ticker": t, "snapshot_date": d, "price": 50.0, **kw}


@pytest.fixture
def snap(tmp_path, monkeypatch):
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "s.db"))
    monkeypatch.setenv(logic.FLAG, "1")
    db.init_db()
    M._CURRENT.clear()
    return tmp_path


def _build(day, tickers, session):
    """One nightly build: replace the snapshot, then record SPEC against it."""
    with db.connect() as c:
        c.execute("DELETE FROM screener_rows")
    db.upsert_rows([_row(t, day) for t in tickers])
    return M.record(SPEC, snapshot_date=day, session_date=session)


def test_the_hash_ignores_key_order_sort_and_view():
    a = {"filters": [{"op": "gte", "key": "price", "min": 10}], "sort": {"key": "x"}, "view": "v"}
    b = {"view": "w", "filters": [{"key": "price", "min": 10, "op": "gte"}]}
    assert M.spec_hash(a) == M.spec_hash(b)
    assert M.spec_hash(a) != M.spec_hash({"filters": [{"key": "price", "op": "gte", "min": 11}]})


def test_a_live_volume_clause_anywhere_makes_it_a_live_screen():
    nested = {"filters": [], "logic": {"any": [{"all": [{"key": "rvol_live", "op": "gte", "min": 2}]}]}}
    assert M.reads_live_only(nested) is True
    assert M.reads_live_only(SPEC) is False
    assert M.diff(nested)["state"] == "live_screen"


def test_new_is_against_the_PREVIOUS_build_and_names_its_session(snap):
    assert _build("2026-10-15", ["AAA", "BBB"], "2026-10-14") == "ok"
    assert _build("2026-10-16", ["AAA", "CCC"], "2026-10-15") == "ok"
    out = M.diff(SPEC)
    assert out["state"] == "ok"
    assert out["entered"] == ["CCC"] and out["exited"] == ["BBB"]
    assert out["prev_session"] == "2026-10-14"
    assert out["new_since_label"] == "New since Oct 14 close"


def test_one_recorded_build_says_nothing(snap):
    _build("2026-10-16", ["AAA"], "2026-10-15")
    assert M.diff(SPEC)["state"] == "no_history"


def test_a_screen_never_recorded_is_unsaved(snap):
    assert M.diff({"filters": [{"key": "price", "op": "gte", "min": 999}]})["state"] == "unsaved"


def test_a_screen_wider_than_the_cap_stores_no_list(snap, monkeypatch):
    monkeypatch.setattr(M, "TOO_WIDE", 1)
    assert _build("2026-10-15", ["AAA", "BBB"], "2026-10-14") == "too_wide"
    assert _build("2026-10-16", ["AAA", "BBB"], "2026-10-15") == "too_wide"
    assert M.diff(SPEC)["state"] == "too_wide"
    with db.connect() as c:
        assert c.execute("SELECT COUNT(*) FROM screen_membership WHERE tickers IS NOT NULL").fetchone()[0] == 0


def test_a_premarket_screen_is_a_live_screen():
    """Pre-market columns are blank in every nightly build, so a nightly comparison would
    mark every row New; the diff must answer live_screen instead."""
    spec = {"filters": [{"key": "premarket_chg_pct", "op": "gte", "min": 3}]}
    assert M.reads_live_only(spec) is True
    assert M.diff(spec)["state"] == "live_screen"


def test_a_live_screen_is_not_recorded(snap):
    live = {"filters": [{"key": "rvol_live", "op": "gte", "min": 2}]}
    assert M.record(live, snapshot_date="2026-10-16", session_date="2026-10-15") == "skipped_live"
    with db.connect() as c:
        M._ensure(c)
        assert c.execute("SELECT COUNT(*) FROM screen_membership").fetchone()[0] == 0


def test_a_watchlist_filter_is_never_recorded(snap):
    spec = {"filters": [{"key": "list", "op": "in", "values": ["wl:1"]}]}
    assert M.has_list_filter(spec) is True
    assert M.record(spec, snapshot_date="2026-10-16", session_date="2026-10-15") == "skipped_list"
    assert M.diff(spec)["state"] == "unsaved"
    with db.connect() as c:
        M._ensure(c)
        assert c.execute("SELECT COUNT(*) FROM screen_membership").fetchone()[0] == 0


def test_only_the_newest_dates_are_kept(snap, monkeypatch):
    monkeypatch.setattr(M, "KEEP_DATES", 2)
    for i, d in enumerate(["2026-10-13", "2026-10-14", "2026-10-15"]):
        _build(d, ["AAA"], f"2026-10-1{i}")
    with db.connect() as c:
        dates = [r[0] for r in c.execute("SELECT snapshot_date FROM screen_membership ORDER BY 1")]
    assert dates == ["2026-10-14", "2026-10-15"]


def test_record_all_covers_starters_and_saved_screens_once_each(snap, monkeypatch):
    from api.services.screener import saved_screens as SS
    dup = {"filters": [{"key": "price", "op": "gte", "min": 10}]}
    monkeypatch.setattr(SS, "starters", lambda: [{"spec": dup}, {"spec": SPEC}])
    monkeypatch.setattr(SS, "all_specs", lambda: [SPEC, {"filters": [{"key": "list", "op": "in", "values": ["x"]}]}])
    monkeypatch.setattr(M, "_build_identity", lambda: ("2026-10-16", "2026-10-15"))
    db.upsert_rows([_row("AAA", "2026-10-16")])
    r = M.record_all()
    assert r["recorded"] == 1 and r["skipped_list"] == 1 and r["errors"] == 0


def test_all_specs_reads_every_members_saved_screen():
    from api.services.screener import saved_screens as SS
    SS.init()
    a = {"filters": [{"key": "price", "op": "gte", "min": 123.5}]}
    b = {"filters": [{"key": "price", "op": "lte", "max": 7.25}]}
    SS.create("new-today-user-a", "A", a)
    SS.create("new-today-user-b", "B", b)
    specs = SS.all_specs()
    assert a in specs and b in specs


# ── same-session builds (2026-10-18): weekend/holiday builds run over the session before them.

def test_a_weekend_build_compares_against_the_last_EARLIER_session(snap):
    """Fri 03:00 (Thu's session), Sat and Sun (both Fri's session): Sunday's answer is
    Friday's real change, never the clock drift between Saturday and Sunday."""
    _build("2026-10-16", ["AAA", "BBB"], "2026-10-15")
    _build("2026-10-17", ["AAA", "CCC"], "2026-10-16")
    _build("2026-10-18", ["AAA", "CCC", "DDD"], "2026-10-16")    # clock-driven change
    out = M.diff(SPEC)
    assert out["state"] == "ok"
    assert out["prev_as_of"] == "2026-10-16" and out["prev_session"] == "2026-10-15"
    assert out["new_since_label"] == "New since Oct 15 close"
    assert out["entered"] == ["CCC", "DDD"] and out["exited"] == ["BBB"]


def test_CONTROL_two_builds_over_one_session_only_say_nothing_new(snap):
    _build("2026-10-17", ["AAA"], "2026-10-16")
    _build("2026-10-18", ["AAA", "DDD"], "2026-10-16")
    assert M.diff(SPEC)["state"] == "no_history"


def test_a_long_weekend_still_reaches_the_session_before_it(snap):
    _build("2026-10-09", ["AAA"], "2026-10-08")
    for d in ("2026-10-10", "2026-10-11", "2026-10-12", "2026-10-13"):  # Sat, Sun, holiday, Tue 03:00
        _build(d, ["AAA", "EEE"], "2026-10-09")
    out = M.diff(SPEC)
    assert out["prev_session"] == "2026-10-08" and out["entered"] == ["EEE"]


def test_a_build_without_a_session_falls_back_to_the_build_before(snap):
    _build("2026-10-15", ["AAA"], "2026-10-14")
    _build("2026-10-16", ["AAA", "BBB"], None)
    out = M.diff(SPEC)
    assert out["prev_as_of"] == "2026-10-15" and out["entered"] == ["BBB"]


# ── the whole list in one scan (2027-01-02) ────────────────────────────────

def _by_pages(spec, user, limit):
    """What `screen_tickers` did until then: a scan for every 500 stocks, with every column of the table."""
    out, total, snapshot, page = [], 0, None, 1
    while len(out) < limit:
        res = query.run_scan({**spec, "page_size": 500, "page": page}, user_id=user.get("id"), user=user)
        total, snapshot = res["total"] or total, snapshot or res["snapshot_date"]
        out += [r["ticker"] for r in res["rows"] if r["ticker"] not in out]
        if len(res["rows"]) < 500 or len(out) >= total:
            break
        page += 1
    return out[:limit], total, snapshot


@pytest.fixture
def wide(snap):
    """1,300 stocks: many at one price, every fifth without a change for the day, in seven groups."""
    db.upsert_rows([_row(f"T{i:04d}", "2027-01-01", price=10.0 + i % 7, chg_pct_1d=None if i % 5 == 0 else (i * 37 % 101) / 10 - 5,
                         industry=f"Industry {i * 13 % 7}", dollar_vol_30d=2e7, market_cap=1e9 + i % 11) for i in range(1300)])


_ANY = {"filters": [{"key": "price", "op": "gte", "min": 10}]}
_BY_CHANGE = {"criteria": [{"key": "chg_pct_1d", "weight": 1}]}
_TOP = {**_ANY, "rank": {**_BY_CHANGE, "top_n": ranking.MAX_TOP_N}}
_SCREENS = {
    "the usual order": _ANY,
    "ties": {**_ANY, "sort": {"key": "price", "dir": "asc"}},
    "two keys": {**_ANY, "sort": {"key": "price", "dir": "desc", "then": {"key": "chg_pct_1d", "dir": "asc"}}},
    "by change": {**_ANY, "sort": {"key": "chg_pct_1d", "dir": "desc"}},
    "by group": {**_ANY, "sort": {"key": "group_chg_1d", "dir": "desc"}},                # without groups it would be "by change"
    "ranked": {**_ANY, "rank": _BY_CHANGE},
    "the top of a ranking": _TOP,
    "the top in another order": {**_TOP, "sort": {"key": "price", "dir": "asc", "in_rank": True}},
    "part of a ranking": {**_TOP, "only": [{"key": "price", "op": "gte", "min": 14}]},
    "either or": {"filters": [], "logic": {"any": [{"key": "price", "op": "gte", "min": 15}, {"key": "chg_pct_1d", "op": "gte", "min": 1}]}},
    "columns of its own": {**_ANY, "view": "performance", "columns": ["chg_pct_1d", "market_cap"], "also": ["price"]},
    "nobody": {"filters": [{"key": "price", "op": "gte", "min": 999}]},
}


def test_one_scan_answers_what_page_after_page_did(wide):
    got = {}
    for name, spec in _SCREENS.items():
        for limit in (M.TOO_WIDE + 1, 700, 1):
            want = _by_pages(spec, {}, limit)
            assert screen_tickers(spec, {}, limit) == want, (name, limit)
            got.setdefault(name, want)
    # the cases are what they are called: pages really turned, and an order is really another one
    assert got["ties"][1] == 1300 and 500 < got["either or"][1] < 1300 and got["nobody"] == ([], 0, None)
    assert 0 < len(got["part of a ranking"][0]) < len(got["the top of a ranking"][0]) == ranking.MAX_TOP_N
    assert len({tuple(got[n][0]) for n in ("the usual order", "ties", "two keys", "by change", "by group", "the top of a ranking",
                                               "the top in another order")}) == 7


def test_the_names_come_in_one_row_and_for_the_member_who_asked(wide, monkeypatch):
    """However many they are: a row each would wait for its turn beside busy threads."""
    steps, who, connect, overlay, plan = [], [], db.connect, query._overlay, query.build_scan_sql

    def traced(*a, **k):
        conn = connect(*a, **k)
        conn.row_factory = lambda cur, row: steps.append(1) or db.sqlite3.Row(cur, row)
        return conn
    monkeypatch.setattr(db, "connect", traced)
    monkeypatch.setattr(query, "_overlay", lambda conn, user: who.append(user) or overlay(conn, user))
    monkeypatch.setattr(query, "build_scan_sql", lambda spec, *a, **k: who.append(k["user_id"]) or plan(spec, *a, **k))
    member = {"id": "u1"}

    assert len(screen_tickers(_ANY, member, 2001)[0]) == 1300

    assert who == [member, "u1"]
    assert len(steps) < 60, len(steps)

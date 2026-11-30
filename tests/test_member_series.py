"""H1 / H2 / I1 / I3 (2026-11-29) -- a member's own data series (`api/services/member_series.py`).

Point-in-time: a dated value on the day it was public (a weekend date on the next session), an undated value
from the day UCT recorded it and never earlier, a web revision of the past kept as first recorded, a late or
failed feed withheld and named. Privacy: one member's series is nobody else's. SSRF: http(s) public hosts only,
on every hop. Every fixture is offline (the fetcher and DNS are injected).
"""
from __future__ import annotations

import asyncio
import re
from datetime import datetime, timezone
from pathlib import Path

import httpx
import pytest

from api.services import data_freshness as df
from api.services import member_series as ms

REPO = Path(__file__).resolve().parents[1]


def at(day: str, hour: int = 22) -> datetime:
    """A UTC instant on `day` (22:00 UTC = 17:00 ET in winter, after the close)."""
    return datetime.fromisoformat(f"{day}T{hour:02d}:00:00+00:00")


@pytest.fixture(autouse=True)
def store(tmp_path, monkeypatch):
    monkeypatch.setenv("MEMBER_SERIES_DB_PATH", str(tmp_path / "member_series.db"))
    yield


def bars_of(user, ticker, now):
    return ms.build_bars(user, ticker, "D", 5000, now=now)


def closes(res):
    return {b["t"]: b["c"] for b in res["bars"]}


# ── parsing ──────────────────────────────────────────────────────────────────

def test_csv_dated_rows_are_read_and_unreadable_rows_are_counted_not_guessed():
    p = ms.parse_csv("date,value\n2026-11-02,1.5\n11/03/2026,\"1,200\"\n13/45/2026,3\n2026-11-05,abc\n")
    assert p["points"] == [(ms.date(2026, 11, 2), 1.5), (ms.date(2026, 11, 3), 1200.0)]
    assert p["refused"] == 2


def test_csv_named_columns_and_a_missing_column_is_refused_by_name():
    p = ms.parse_csv("Day,Close,Other\n2026-11-02,4,9\n", date_column="Day", value_column="Other")
    assert p["points"] == [(ms.date(2026, 11, 2), 9.0)]
    with pytest.raises(ms.MemberSeriesError, match="no column named"):
        ms.parse_csv("a,b\n1,2\n", date_column="when")


def test_row_cap_is_enforced():
    text = "date,value\n" + "".join(f"2020-01-01,{i}\n" for i in range(ms.MAX_ROWS + 1))
    with pytest.raises(ms.MemberSeriesError) as e:
        ms.parse_csv(text)
    assert e.value.status == 413


def test_json_records_and_a_now_value():
    j = ms.parse_json({"data": [{"d": "2026-11-02", "v": 2}, {"d": None, "v": 3}]}, "d", "v", "data")
    assert j["points"] == [(ms.date(2026, 11, 2), 2.0)] and j["refused"] == 1
    assert ms.parse_json({"quote": {"last": "41.5"}}, None, "last", "quote")["points"] == [(None, 41.5)]


# ── placement: the point-in-time rules ───────────────────────────────────────

def test_an_undated_value_is_placed_on_the_day_it_was_recorded_never_earlier():
    out = ms.place([(None, 7.0)], recorded_on=ms.date(2026, 11, 24), today=ms.date(2026, 11, 24))
    assert out["rows"] == [(ms.date(2026, 11, 24), 7.0, ms.BASIS_RECORDED)]


def test_a_future_date_is_refused_by_count():
    out = ms.place([(ms.date(2026, 11, 25), 1.0), (ms.date(2026, 11, 24), 2.0)],
                   recorded_on=ms.date(2026, 11, 24), today=ms.date(2026, 11, 24))
    assert out["future"] == 1 and [r[0] for r in out["rows"]] == [ms.date(2026, 11, 24)]


def test_upload_places_each_value_on_its_own_day_and_a_weekend_value_on_the_next_session():
    now = at("2026-11-11")
    ms.import_upload("alice", "breadth", "date,value\n2026-11-06,10\n2026-11-08,20\n2026-11-10,30\n", now=now)
    c = closes(bars_of("alice", "MY:BREADTH", now))
    # Friday 11-06 is 10; Sunday 11-08's value is first seen on Monday 11-09, never on Friday
    assert c["2026-11-06"] == 10 and c["2026-11-09"] == 20 and c["2026-11-10"] == 30
    assert "2026-11-05" not in c                       # nothing before the history begins
    d = ms.describe("alice", "BREADTH", now=now)
    assert d["historyBegins"] == "2026-11-06"
    assert d["history"] == "Your series MY:BREADTH begins 2026-11-06, the first dated value in your data."


def test_a_now_source_is_recorded_daily_from_the_day_it_was_connected_never_backfilled():
    vals = iter([b'{"v": 1}', b'{"v": 2}'])
    ms.connect_web("bob", "now_val", "https://example.com/x.json", fmt="json", value_field="v",
                   fetcher=lambda u: next(vals), now=at("2026-11-10"))
    c1 = closes(bars_of("bob", "MY:NOW_VAL", at("2026-11-10")))
    assert c1 == {"2026-11-10": 1.0}                    # one value, on the day UCT recorded it
    ms.refresh("bob", "NOW_VAL", fetcher=lambda u: next(vals), now=at("2026-11-11"))
    c2 = closes(bars_of("bob", "MY:NOW_VAL", at("2026-11-11")))
    assert c2 == {"2026-11-10": 1.0, "2026-11-11": 2.0}   # the new value never lands on 11-10
    d = ms.describe("bob", "NOW_VAL", now=at("2026-11-11"))
    assert d["historyBegins"] == "2026-11-10" and "the day UCT first recorded it" in d["history"]
    assert d["freshness"]["historyBasis"] == "recorded"


def test_a_web_source_revising_the_past_keeps_what_was_recorded_first():
    bodies = iter([b"date,value\n2026-11-09,5\n", b"date,value\n2026-11-09,99\n2026-11-10,6\n"])
    ms.connect_web("carol", "rev", "https://example.com/a.csv", date_field="date", value_field="value",
                   fetcher=lambda u: next(bodies), now=at("2026-11-09"))
    out = ms.refresh("carol", "REV", fetcher=lambda u: next(bodies), now=at("2026-11-10"))
    assert out["revisionsKept"] == 1
    assert closes(bars_of("carol", "MY:REV", at("2026-11-10"))) == {"2026-11-09": 5.0, "2026-11-10": 6.0}


# ── freshness: late or failed is named, never drawn stale ────────────────────

def test_a_series_stops_at_its_late_day_never_carried_forward():
    ms.import_upload("dan", "d", "date,value\n2026-11-02,1\n2026-11-03,2\n2026-11-04,3\n", now=at("2026-11-13"))
    res = bars_of("dan", "MY:D", at("2026-11-13"))
    f = res["freshness"]
    assert f["rule"] == df.RULE_MEMBER_SERIES and f["nextDue"] == "2026-11-05" and f["lateFrom"] == "2026-11-06"
    assert max(closes(res)) == "2026-11-05"              # carried one slack session, then a hole


def test_a_weekly_series_holds_its_value_until_the_next_week_then_stops():
    ms.import_upload("erin", "w", "date,value\n2026-10-21,1\n2026-10-28,2\n2026-11-04,3\n", now=at("2026-11-20"))
    res = bars_of("erin", "MY:W", at("2026-11-20"))
    c = closes(res)
    assert c["2026-10-27"] == 1 and c["2026-10-28"] == 2 and c["2026-11-11"] == 3
    assert res["freshness"]["nextDue"] == "2026-11-11" and "2026-11-12" not in c


def test_a_failed_fetch_on_the_due_day_is_named_and_withholds_from_that_day():
    ms.connect_web("fay", "f", "https://example.com/f.json", fmt="json", value_field="v",
                   fetcher=lambda u: b'{"v": 4}', now=at("2026-11-10"))

    def boom(u):
        raise ms.FetchFailed("the link answered HTTP 500")
    out = ms.refresh("fay", "F", fetcher=boom, now=at("2026-11-11"))
    assert out["ok"] is False and "HTTP 500" in out["error"]
    res = bars_of("fay", "MY:F", at("2026-11-11"))
    f = res["freshness"]
    assert f["failedOn"] == "2026-11-11" and "HTTP 500" in f["failedWhy"] and f["lateFrom"] == "2026-11-11"
    assert closes(res) == {"2026-11-10": 4.0}            # 11-10's value is never drawn on 11-11


def test_member_due_failed_before_due_changes_nothing():
    assert df.member_due("2026-11-02", 31, failed_on="2026-11-10") == df.member_due("2026-11-02", 31)


def test_due_connectors_once_a_day_after_the_close():
    ms.connect_web("gil", "g", "https://example.com/g.json", fmt="json", value_field="v",
                   fetcher=lambda u: b'{"v": 1}', now=at("2026-11-10"))
    assert ms.due_connectors(at("2026-11-10", 23)) == []           # fetched today
    assert ms.due_connectors(at("2026-11-11", 15)) == []           # 10:00 ET: before the close
    assert ms.due_connectors(at("2026-11-11", 22)) == [("gil", "G")]


# ── privacy ──────────────────────────────────────────────────────────────────

def test_another_member_and_no_member_read_an_empty_series():
    ms.import_upload("hal", "mine", "date,value\n2026-11-02,1\n", now=at("2026-11-03"))
    assert bars_of("hal", "MY:MINE", at("2026-11-03"))["bars"]
    assert bars_of("ivy", "MY:MINE", at("2026-11-03")) == {"ticker": "MY:MINE", "tf": "D", "bars": []}
    assert bars_of(None, "MY:MINE", at("2026-11-03"))["bars"] == []
    assert ms.list_series("ivy") == [] and not ms.delete_series("ivy", "MINE")
    assert ms.list_series("hal")[0]["name"] == "MINE"


def test_names_are_shaped_and_the_js_grammar_mirrors_the_server():
    assert ms.clean_name("my:vix term") == "VIX_TERM"
    with pytest.raises(ms.MemberSeriesError):
        ms.clean_name("1abc")
    js = (REPO / "app/src/components/chart/engine/ast/parse.js").read_text(encoding="utf-8")
    m = re.search(r"export const MEMBER_SERIES_TICKER = /(.+)/\n", js)
    assert m and m.group(1) == ms.TICKER_RE.pattern


def test_the_server_lanes_refuse_a_member_series_by_name():
    from api.services import ast_interpret
    tree = {"type": "sym", "value": "MY:X", "args": [{"type": "series", "name": "close"}]}
    with pytest.raises(Exception, match="your own data series"):
        ast_interpret._assert_sym_placement(tree, evaluating=True)
    ast_interpret._assert_sym_placement({**tree, "value": "SPY"}, evaluating=True)   # control: a plain symbol


# ── the URL rule (SSRF) ──────────────────────────────────────────────────────

@pytest.mark.parametrize("url", ["file:///etc/passwd", "ftp://example.com/a.csv", "gopher://x",
                                 "https://example.com:22/a", "https://u:p@example.com/a", "javascript:alert(1)",
                                 "https:///nohost"])
def test_only_http_s_on_standard_ports_without_credentials(url):
    with pytest.raises(ms.MemberSeriesError):
        ms.check_url(url)


def _transport(handler):
    from api.services.journal_two.note_connectors.providers.base import media_http_client
    return lambda: media_http_client(transport=httpx.MockTransport(handler), timeout=5)


@pytest.mark.parametrize("url", ["http://127.0.0.1/a.csv", "http://10.0.0.5/a.csv", "http://169.254.169.254/latest",
                                 "http://[::1]/a", "http://192.168.1.1/a", "http://100.64.0.1/a"])
def test_private_loopback_and_link_local_literals_are_never_fetched(url, monkeypatch):
    hits = []
    monkeypatch.setattr(ms, "_client", _transport(lambda r: hits.append(r) or httpx.Response(200, text="x")))
    with pytest.raises(ms.FetchFailed, match="private or internal"):
        ms.fetch_url(url)
    assert hits == []


def test_a_public_looking_name_that_resolves_private_is_refused(monkeypatch):
    from api.services.journal_two.note_connectors.providers import base

    async def resolve(host):
        return ["10.1.2.3"]
    monkeypatch.setattr(base, "_resolve_host", resolve)
    hits = []
    monkeypatch.setattr(ms, "_client", _transport(lambda r: hits.append(r) or httpx.Response(200, text="x")))
    with pytest.raises(ms.FetchFailed, match="private or internal"):
        ms.fetch_url("https://sheet.example.com/a.csv")
    assert hits == []


def test_a_redirect_to_a_private_address_is_refused_before_it_is_requested(monkeypatch):
    from api.services.journal_two.note_connectors.providers import base

    async def resolve(host):
        return ["93.184.216.34"]
    monkeypatch.setattr(base, "_resolve_host", resolve)
    hits = []

    def handler(r):
        hits.append(str(r.url))
        return httpx.Response(302, headers={"location": "http://169.254.169.254/latest/meta-data"})
    monkeypatch.setattr(ms, "_client", _transport(handler))
    with pytest.raises(ms.FetchFailed, match="private or internal"):
        ms.fetch_url("https://sheet.example.com/a.csv")
    assert hits == ["https://sheet.example.com/a.csv"]


def test_size_cap_and_public_fetch(monkeypatch):
    from api.services.journal_two.note_connectors.providers import base

    async def resolve(host):
        return ["93.184.216.34"]
    monkeypatch.setattr(base, "_resolve_host", resolve)
    monkeypatch.setattr(ms, "_client", _transport(lambda r: httpx.Response(200, content=b"date,value\n")))
    assert ms.fetch_url("https://sheet.example.com/a.csv") == b"date,value\n"
    monkeypatch.setattr(ms, "MAX_BYTES", 4)
    with pytest.raises(ms.FetchFailed, match="larger than"):
        ms.fetch_url("https://sheet.example.com/a.csv")


def test_a_link_whose_first_fetch_fails_saves_nothing():
    def boom(u):
        raise ms.FetchFailed("the link answered HTTP 404")
    with pytest.raises(ms.MemberSeriesError, match="HTTP 404"):
        ms.connect_web("jo", "x", "https://example.com/x.csv", date_field="date", fetcher=boom)
    assert ms.list_series("jo") == []


# ── H2: the Personal API door ────────────────────────────────────────────────

def test_push_dated_and_undated_points():
    out = ms.push_points("kim", "p", [{"date": "2026-11-09", "value": 1}, {"date": "bad", "value": 2},
                                      {"date": "2026-12-30", "value": 3}], now=at("2026-11-10"))
    assert out["placed"] == 1 and out["refused"] == 1 and out["future"] == 1
    ms.push_points("kim", "p", {"value": 5}, now=at("2026-11-10"))
    assert closes(bars_of("kim", "MY:P", at("2026-11-10"))) == {"2026-11-09": 1.0, "2026-11-10": 5.0}


def test_personal_api_route_writes_for_the_tokens_member_only(tmp_path, monkeypatch):
    import importlib
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    monkeypatch.setenv("AUTH_DB_PATH", str(tmp_path / "auth.db"))
    monkeypatch.setenv("NOTEBOOK_PERSONAL_API_ENABLED", "1")
    from api.services import auth_db
    importlib.reload(auth_db)
    auth_db.init_db()
    from api.limiter import limiter
    limiter.reset()
    from api.routers import notebook_personal_api
    from api.services.journal_two import capture_auth
    app = FastAPI()
    app.include_router(notebook_personal_api.router)
    c = TestClient(app)
    tok = capture_auth.mint_personal_token("lee", "t")["token"]
    r = c.post("/api/j2/personal/series/flows/points", headers={"Authorization": f"Bearer {tok}"},
               json={"points": [{"date": "2026-11-02", "value": 3}], "user_id": "mallory"})
    assert r.status_code == 200, r.text
    assert ms.list_series("lee")[0]["name"] == "FLOWS" and ms.list_series("mallory") == []
    assert c.post("/api/j2/personal/series/flows/points", json={"value": 1}).status_code == 401
    limiter.reset()

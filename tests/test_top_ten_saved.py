"""The day's Top 10 Flow Picks are saved to the Tracker after each close (owner, 2026-12-26).

The list is the page's own (flow-worker's TOP_PICKS), so what is held here is the choice of session, the shape saved,
that a failure or a restart loses nothing, and that the grade is the one the page draws. No network, no waiting."""
from __future__ import annotations

import asyncio
import datetime as dt
import json
import pathlib
import re

import pytest

import api.daily_tracker as daily
import api.top_flow_tracker as T

REPO = pathlib.Path(__file__).resolve().parents[1]
MON = "2026-12-28"
CLOSE = dt.datetime(2026, 12, 28, 16, 30, tzinfo=T.ET)


def cand(sym, day=MON, exp="4/16/27", **kw):
    top = {"cp": "C", "K": 60, "exp": exp, "hits": 2, "prem": 800000, "vol": 500, "lastDate": day + "T00:00:00.000Z"}
    return {"sym": sym, "dir": "BULL", "band": "Large", "purity": 71.0, "hasBoth": True, "confirmed": 52, "entry": 15.0,
            "topCDisplayHits": 3, "topCDisplayPrem": 906275, "lastDate": day + "T00:00:00.000Z", "topC": top, **kw}


def product(*cands):
    return {"generation": "g", "variants": {"stocks|All": {"candidates": list(cands), "adCount": 5},
                                            "index|All": {"candidates": [cand("SPY")], "adCount": 5}}}


@pytest.fixture
def rig(monkeypatch, tmp_path):
    path = tmp_path / "picks.json"
    monkeypatch.setattr(T, "PICKS_FILE", str(path))
    monkeypatch.setattr(T, "_data", {"active": [], "archived": []})
    monkeypatch.setattr(T, "_unread", False)

    class Rig:
        waits, asked, answers = [], 0, []

        def save(self, *answers, now=CLOSE):
            self.answers = list(answers)
            return asyncio.run(T.save_top_ten(now))

        def stored(self):
            return json.loads(path.read_text(encoding="utf-8")) if path.exists() else None
    r = Rig(); r.waits, r.path = [], path

    def fetch():
        r.asked += 1
        a = r.answers.pop(0) if len(r.answers) > 1 else r.answers[0]
        if isinstance(a, Exception):
            raise a
        return a

    async def wait(s):
        r.waits.append(s)
    monkeypatch.setattr(T, "_fetch_top_ten", fetch)
    monkeypatch.setattr(T.asyncio, "sleep", wait)
    return r


def test_the_first_ten_of_the_pages_list_are_saved_with_the_average_price_paid(rig):
    got = rig.save(product(*[cand(f"S{i:02d}") for i in range(14)]))
    assert (got["status"], got["day"], got["added"]) == ("ok", MON, 10)
    kept = rig.stored()
    assert [p["sym"] for p in kept["active"]] == [f"S{i:02d}" for i in range(10)] and kept["top_ten_day"] == MON
    p = kept["active"][0]
    assert {k: p[k] for k in ("id", "entry", "grade", "dir", "cap", "hits", "prem", "dateSaved", "history")} == {
        "id": "S00|C|60.0|4/16/27", "entry": 16.0, "grade": "B", "dir": "BULL", "cap": "Large", "hits": 3, "prem": 906275,
        "dateSaved": MON, "history": []}


def test_a_contract_that_expired_that_day_is_left_out_and_one_with_a_day_to_go_is_not(rig):
    rig.save(product(cand("LITE", exp="12/28"), cand("GEV", exp="12/29"), cand("NEXT", exp="1/15")))
    assert [p["sym"] for p in rig.stored()["active"]] == ["GEV", "NEXT"]


def test_a_session_is_saved_once_and_only_when_it_is_over(rig):
    p = product(cand("AAA"))
    assert rig.save(p, now=CLOSE.replace(hour=15, minute=59))["reason"] == "the session is not over"
    assert rig.stored() is None
    assert rig.save(p, now=CLOSE - dt.timedelta(seconds=2))["status"] == "ok"           # a timer that woke early
    assert rig.save(product(cand("BBB")))["reason"] == "already saved"
    assert [x["sym"] for x in rig.stored()["active"]] == ["AAA"]


def test_a_day_missed_is_caught_up_before_the_next_open_and_a_holiday_saves_nothing(rig):
    assert rig.save(product(cand("AAA")), now=dt.datetime(2026, 12, 29, 8, 0, tzinfo=T.ET))["day"] == MON
    assert rig.stored()["active"][0]["dateSaved"] == MON
    holiday = dt.datetime(2027, 1, 1, 16, 30, tzinfo=T.ET)
    rig.save(product(cand("CCC", day="2026-12-31")), now=holiday - dt.timedelta(days=1))
    assert rig.save(product(cand("DDD", day="2026-12-31")), now=holiday)["reason"] == "already saved"


def test_a_pick_flagged_again_keeps_its_first_day_and_price(rig):
    rig.save(product(cand("AAA")))
    again = cand("AAA", day="2026-12-29"); again["topC"] = {**again["topC"], "prem": 2_000_000}
    got = rig.save(product(again), now=CLOSE + dt.timedelta(days=1))
    assert (got["added"], got["updated"]) == (0, 1)
    (p,) = rig.stored()["active"]
    assert (p["entry"], p["dateSaved"]) == (16.0, MON) and rig.stored()["top_ten_day"] == "2026-12-29"


def test_a_worker_still_building_is_asked_again_and_one_that_never_answers_is_an_error(rig):
    busy = T.TopTenUnavailable("HTTP 503")
    assert rig.save(busy, busy, product(cand("AAA")))["status"] == "ok" and rig.waits == [T.TOP_TEN_WAIT_S] * 2
    rig.asked = 0
    assert rig.save(busy) == {"status": "error", "reason": "HTTP 503"} and rig.asked == T.TOP_TEN_TRIES


@pytest.mark.parametrize("bad", [{}, {"variants": {}}, product(), product({"sym": "X"}), [1], None])
def test_a_shape_it_does_not_know_saves_nothing_and_never_raises(rig, bad):
    assert rig.save(bad)["status"] == "error" and rig.stored() is None


def test_a_record_that_could_not_be_read_is_never_written_over(rig):
    rig.path.write_text('{"active": [{"id": "OLD"', encoding="utf-8")
    T._load()
    assert rig.save(product(cand("AAA")))["status"] == "error"
    T.save_picks([{"sym": "ZZZ", "cp": "C", "strike": 1, "exp": "1/15/27"}])            # nor by the admin's push
    assert rig.path.read_text(encoding="utf-8") == '{"active": [{"id": "OLD"'


def test_the_grade_is_the_one_the_page_draws():
    """The page's own expression, read from its source and worked out beside ours over every case that can differ."""
    src = (REPO / "app/src/pages/OptionsFlow.jsx").read_text(encoding="utf-8")
    js = re.findall(r"const grade=(p\.purity>=95[^;]+);", src)
    assert len(js) == 1
    arms = re.findall(r"([^?:]+)\?(\"[^\"]+\"):", js[0]); last = js[0].rsplit(":", 1)[1]
    assert len(arms) == 3

    def page(p):
        for test, grade in arms:
            if all(eval(t.replace("p.", "p.").replace("&&", " and "), {"p": type("P", (), p)}) for t in test.split("&&")):
                return json.loads(grade)
        return json.loads(last)
    for purity in (70, 74.9, 75, 84.9, 85, 94.9, 95, 100):
        for both in (True, False):
            for sure in (0, 1, 2, 3, 9):
                p = {"purity": purity, "hasBoth": both, "confirmed": sure}
                assert T._top_ten_grade(p) == page(p), p


def test_the_list_is_the_one_the_page_opens_on():
    from api.services.flow_aggregate import DEFAULT_VIEW
    src = (REPO / "app/src/pages/OptionsFlow.jsx").read_text(encoding="utf-8")
    assert DEFAULT_VIEW == ("stocks", 1, "Last1")
    assert 'const [capFilter, setCapFilter] = useState("All")' in src and "const picks = filtered.slice(0,10);" in src
    assert re.search(r'\[top5Filter, setTop5Filter\] = useState\("Both"\)', src)


def test_the_request_is_the_services_own_and_a_failure_names_no_address(monkeypatch):
    import httpx
    from api import flow_proxy
    monkeypatch.setattr(flow_proxy, "WORKER_INTERNAL_URL", "")
    with pytest.raises(T.TopTenUnavailable, match="no flow service"):
        T._fetch_top_ten()
    monkeypatch.setattr(flow_proxy, "WORKER_INTERNAL_URL", "http://flow.internal"); monkeypatch.setenv("PUSH_SECRET", "s3cret")
    seen = {}

    def get(url, **kw):
        seen.update(url=url, **kw)
        return httpx.Response(200, json={"ok": 1})
    monkeypatch.setattr(httpx, "get", get)
    assert T._fetch_top_ten() == {"ok": 1}
    assert seen["url"] == "http://flow.internal/api/flow/aggregate" and seen["headers"] == {"Authorization": "Bearer s3cret"}
    assert seen["params"] == {"source": "stocks", "days": 1, "date_filter": "Last1", "part": "TOP_PICKS"}

    def down(url, **kw):
        raise httpx.ConnectError("no route to http://flow.internal")
    monkeypatch.setattr(httpx, "get", down)
    with pytest.raises(T.TopTenUnavailable) as e:
        T._fetch_top_ten()
    assert str(e.value) == "ConnectError"


def test_prices_are_owed_only_after_a_saved_session_nobody_priced(rig):
    rig.save(product(cand("AAA")))
    assert T.needs_prices(CLOSE) is True
    assert T.needs_prices(CLOSE.replace(hour=11)) is False and T.needs_prices(CLOSE + dt.timedelta(days=1)) is False
    T._data["active"][0]["history"].append({"date": "12/28/2026", "price": 16})
    assert T.needs_prices(CLOSE) is False


@pytest.mark.parametrize("owed", [True, False])
def test_a_start_catches_up_and_the_daily_run_saves_before_it_prices(monkeypatch, owed):
    did = []

    async def step(name):
        did.append(name)
    monkeypatch.setattr(daily.asyncio, "sleep", lambda s: step("wait"))
    monkeypatch.setattr(T, "save_top_ten", lambda: step("save")); monkeypatch.setattr(T, "snapshot_prices", lambda: step("price"))
    monkeypatch.setattr(T, "needs_prices", lambda: owed)
    asyncio.run(daily._catch_up())
    assert did == ["wait", "save"] + ["price"] * owed
    src = pathlib.Path(daily.__file__).read_text(encoding="utf-8").split("async def _snapshot_loop")[1]
    assert 0 < src.index("await _save_top_ten()") < src.index("await store_daily_snapshot()") < src.index("await _tf_snapshot()")

"""The load harness's member model follows the members' own client and the field's switch mix (capacity-500, 2026-12-09).

* The pushed list prices are ON by default for every member since 2026-12-08 (app/src/lib/quotePushGate.js `_defaultOn`),
  so a simulated member holds /api/stream/quotes and polls /api/live-prices every 15 s unless told otherwise.
* `--field-mix` reads a saved GET /api/admin/perf/field-switches answer: the members' IN-SESSION timeframe classes and
  typed share replace the model's TF_MIX (api/services/perf_beacon.py SWITCH_TF x SWITCH_TRIGGER).
"""
import json
import random

import pytest

from tools.load import member_load as ml


def _cell(trigger, tf, rth, n):
    return {"day": "2026-12-08", "trigger": trigger, "tf": tf, "rth": rth, "n": n}


FIELD = {"days": 1, "goal_ms": 60, "by_day": [], "cells": [
    _cell("list-key", "daily-plus", True, [10, 10, 0, 0, 0, 0, 0, 0, 0, 0, 0]),       # 20 D
    _cell("click", "intraday-other", True, [5, 5, 5, 5, 0, 0, 0, 0, 0, 0, 0]),        # 20 intraday 5/15/60
    _cell("typed", "intraday-1m", True, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 10]),          # 10 1m, typed
    _cell("typed", "daily-plus", False, [500, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),         # off-session: never counted
]}


def test_quotes_push_is_the_default_and_can_be_turned_off():
    base = ["run", "--tokens", "t", "--symbols", "s", "--out", "o"]
    assert ml.build_parser().parse_args(base).quotes_push is True
    assert ml.build_parser().parse_args(base + ["--no-quotes-push"]).quotes_push is False


def test_field_mix_takes_the_in_session_shares():
    m = ml.field_mix(FIELD)
    mix = dict(m["tf_mix"])
    assert m["switches"] == 50
    assert mix["D"] == pytest.approx(0.4)
    assert mix["1"] == pytest.approx(0.2)
    # intraday-other keeps the model's own 5 : 15 : 60 split of its share (0.4)
    model = dict(ml.TF_MIX)
    inner = model["5"] + model["15"] + model["60"]
    for tf in ("5", "15", "60"):
        assert mix[tf] == pytest.approx(0.4 * model[tf] / inner, abs=1e-4)
    assert sum(mix.values()) == pytest.approx(1.0, abs=1e-3)
    assert m["typed"] == pytest.approx(0.2)


def test_field_mix_tfs_all_have_a_first_paint_count():
    for tf, _ in ml.field_mix(FIELD)["tf_mix"]:
        assert ml.FIRST_PAINT_BARS[tf] <= 1199          # under bars_fetch's deep-request threshold, like the client


@pytest.mark.parametrize("bad", [{}, {"cells": "x"}, {"cells": [_cell("typed", "daily-plus", False, [9])]},
                                 {"cells": [_cell("typed", "weekly", True, [9])]}, []])
def test_field_mix_refuses_a_file_that_is_not_the_answer_or_has_no_session(bad):
    with pytest.raises(ValueError):
        ml.field_mix(bad)


def test_pick_tf_follows_the_mix_it_is_given():
    rnd = random.Random(7)
    picks = [ml.pick_tf(rnd, (("1", 1.0),)) for _ in range(50)]
    assert set(picks) == {"1"}
    rnd = random.Random(7)
    picks = [ml.pick_tf(rnd, ml.field_mix(FIELD)["tf_mix"]) for _ in range(4000)]
    assert picks.count("D") / len(picks) == pytest.approx(0.4, abs=0.03)
    assert picks.count("1") / len(picks) == pytest.approx(0.2, abs=0.03)


def test_run_refuses_a_field_file_that_is_not_the_answer(tmp_path):
    tokens = tmp_path / "t.json"
    tokens.write_text('{"tokens": ["' + "x" * 64 + '"]}')
    syms = tmp_path / "s.txt"
    syms.write_text("AAPL,MSFT,NVDA,AMZN")
    bad = tmp_path / "f.json"
    bad.write_text(json.dumps({"rows": []}))
    with pytest.raises(SystemExit, match="cells"):
        ml.main(["run", "--target", "http://127.0.0.1:9", "--tokens", str(tokens), "--symbols", str(syms),
                 "--field-mix", str(bad), "--steps", "1", "--out", str(tmp_path / "o.json")])
    assert not (tmp_path / "o.json").exists()


def _one_switch(monkeypatch, typed_share):
    """Run one simulated member for its first switch only; return the paths it asked for."""
    import asyncio
    import types
    paths = []

    async def fake_get(client, tg, token, path, stats, parse=False):
        paths.append(path)
        return {"bars": [{"t": 1}]}

    async def fake_hold(client, tg, token, kind, path, stats, stop):
        paths.append(path)
        await stop.wait()

    monkeypatch.setattr(ml, "get", fake_get)
    monkeypatch.setattr(ml, "hold_stream", fake_hold)
    monkeypatch.setattr(ml, "STREAM_REBUILD_S", 0.0)
    a = types.SimpleNamespace(switch_s=1000.0, poll_s=1000.0, neighbors=1, side_rows=2, quotes_push=False,
                              tf_mix=(("5", 1.0),), typed_share=typed_share)
    syms = ["AAA", "BBB", "CCC", "DDD", "EEE"]

    async def go():
        quit_all = asyncio.Event()
        task = asyncio.create_task(ml.member(0, None, None, "tok", syms, None, quit_all, a))
        await asyncio.sleep(1.3)        # the member's start jitter is <= 1 s; its first switch fires at once after it
        quit_all.set()
        await task
    asyncio.run(go())
    return paths


def test_a_list_switch_prefetches_the_next_row_and_reads_two_rows_side_reads(monkeypatch):
    paths = _one_switch(monkeypatch, 0.0)
    first_paints = [p for p in paths if p.startswith("/api/bars/") and "since=" not in p]
    assert len(first_paints) == 2                                   # the row + its neighbour
    assert len([p for p in paths if p.startswith("/api/delisted/")]) == 2
    assert any("ahead=" in p for p in paths if p.startswith("/api/stream/bars"))


def test_a_typed_switch_asks_no_neighbour_and_only_its_own_side_reads(monkeypatch):
    paths = _one_switch(monkeypatch, 1.0)
    first_paints = [p for p in paths if p.startswith("/api/bars/") and "since=" not in p]
    assert len(first_paints) == 1
    sym = first_paints[0].split("/api/bars/")[1].split("?")[0]
    delisted = [p for p in paths if p.startswith("/api/delisted/")]
    assert delisted == [f"/api/delisted/{sym}"]
    bars_streams = [p for p in paths if p.startswith("/api/stream/bars")]
    assert bars_streams and not any("ahead=" in p for p in bars_streams)


def test_the_edge_cookie_from_auth_me_rides_on_every_later_request():
    cred = {"session": "S" * 8, "edge": None}
    assert ml.cookie_header(cred) == "uct_session=SSSSSSSS"
    ml.take_edge_cookie(cred, ["uct_session=x; Path=/", "uct_chart_edge=tok.sig; Path=/api/bars; HttpOnly"])
    assert ml.cookie_header(cred) == "uct_session=SSSSSSSS; uct_chart_edge=tok.sig"
    ml.take_edge_cookie(cred, ['uct_chart_edge=""; expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/api/bars'])
    assert cred["edge"] is None and ml.cookie_header(cred) == "uct_session=SSSSSSSS"


def test_a_revoked_edge_cookie_is_forgotten():
    cred = {"session": "S", "edge": "old"}
    ml.take_edge_cookie(cred, ["uct_chart_edge=; Max-Age=0; Path=/api/bars"])
    assert cred["edge"] is None
    assert ml.cookie_header("plain") == "uct_session=plain"

"""The daily pack's rule for the left-out names (api/services/ffseed_left_out_daily.py; FFSEED_LEFT_OUT).

What is pinned here (each proven able to fail):
  P  the two reads, and none before bars-api's final mark of the session
  T  the record: the whole stored daily through the as-of day, where the page's own first read says the same; else a reason
  W  whole only where nothing older can be had; PARTIAL otherwise; no other mark
  B  a record the server has moved on from is made again: which names, what replaces it, what it counted; a refusal or
     no word from the server leaves the pack's own bytes; the one writer never publishes the worker's rows of it
  K  a rebuild of the same session takes such a record over, unless the server moved on again
  N  without `renew` the step is what it was
"""
import importlib.util
import itertools
import json
import os
from datetime import date, datetime, timedelta, timezone

import pytest

from api.services import (bars_live_store, bars_sanitize, bars_sqlite, data_sync, ffseed, ffseed_format as fmt, ffseed_intraday,
                          ffseed_left_out as lo, ffseed_left_out_daily as d, ffseed_served as sv, ffseed_starts_late,
                          one_writer)
from tests.test_ffseed import _fake_read
from tests.test_ffseed_served import ASOF, Door, NIGHT, _daily, _ok, _same_record

ISO = ASOF.isoformat()
LISTS = ffseed_starts_late.LATE, ffseed_starts_late.ASKED
R2: dict = {}                       # what the bucket answers: {key: bytes}
OWN: dict = {}                      # this worker's store: {(ticker, tf): its first stored day}
_n = itertools.count()


class _Asked(dict):
    """Somebody has looked at every ticker, and has nothing older than what is served here."""

    def get(self, sym, other=None):
        return "9999-12-31"


def _back(n):
    """The session `n` sessions before the as-of one."""
    day = ASOF
    while n:
        day -= timedelta(days=1)
        n -= ffseed.is_trading_day(day)
    return day


def _mark(day=ASOF, at=NIGHT):
    return bars_live_store.final_mark(int(day.strftime("%Y%m%d")), at.timestamp(), 1, 0, 1)


@pytest.fixture(autouse=True)
def _offline(monkeypatch, tmp_path):
    """No vendor, no real door, no real data folder; bars-api's final mark of the as-of session is there; this worker's
    store holds nothing; no ticker is known to start too late."""
    def _no_vendor(session_iso):
        raise RuntimeError("offline in tests")
    monkeypatch.setattr(ffseed, "_massive_split_rows", _no_vendor)
    monkeypatch.setattr(ffseed, "_fmp_cached_splits", lambda sym: [])
    R2.clear()
    OWN.clear()
    R2[bars_live_store.FINAL_MARK_KEY] = _mark()
    monkeypatch.setattr(data_sync, "get_bytes", R2.get)
    monkeypatch.setattr(bars_sqlite, "get_first_ts", lambda sym, tf: OWN.get((sym, tf)))
    monkeypatch.setattr(ffseed_starts_late, "ASKED", _Asked())

    def _no_door(path):
        raise AssertionError(f"a test reached the real door: {path}")
    monkeypatch.setattr(sv, "_http_get", _no_door)
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    for k in ("FFSEED_LEFT_OUT", "FFSEED_LEFT_OUT_BUDGET_S", "FFSEED_LEFT_OUT_MAX", "FFSEED_LEFT_OUT_PACKS",
              "FFSEED_SERVED", "FFSEED_SERVED_PACE", "FFSEED_DEPTH_D"):
        monkeypatch.delenv(k, raising=False)


class Server(Door):
    """bars-api's daily: the newest `bars=` rows of each ticker's series, through `to=` where the read names it.
    `first_read`: {ticker: the answers its reads WITHOUT `to=` get instead, in turn (the last one stays)}."""

    def __init__(self, series, **kw):
        super().__init__(**kw)
        self.series, self.first_read = series, {}

    def fetch(self, path):
        sym, query = path.split("/api/bars/")[1].split("?")
        q = dict(x.split("=") for x in query.split("&"))
        rows = self.series.get(sym)
        if "to" in q:
            rows = rows and [b for b in rows if str(b["t"]) <= q["to"]]
        elif self.first_read.get(sym):
            said = self.first_read[sym]
            rows = said.pop(0) if len(said) > 1 else said[0]
        self.rows = {} if not rows else {(sym, "D"): rows[-int(q["bars"]):]}
        if "to" in q:                                          # (the cut is made above: an index's days are numbers)
            todo = self.script.get((sym, "D"))                 # a script here is this rule's reads in turn, dated or not
            self.script[(sym, "D", q["to"])] = [todo.pop(0)] if todo else [_ok(self.rows[(sym, "D")])] if rows else []
        return super().fetch(path)

    def names(self):
        return list(dict.fromkeys(c[1] for c in self.calls))


def _pack(series, partial=(), build="B"):
    """A finished daily pack of `series` ({ticker: rows}) and the stats `ffseed.build_tf` gives."""
    pb = fmt.PackBuilder("D", asof=ISO, build=build, depth=60000, whole=True)
    n = sum(pb.add_served(s, rows)["bars"] for s, rows in series.items())
    for s in partial:
        pb.mark_partial(s)
    stats = {"bars": n, "short": 0, "quiet": sum(rows[-1]["t"] < ISO for rows in series.values()), "reach_last": 0,
             "depth": 60000, "rth_whole": 0, "partial": len(partial), "last_bucket": None}
    ffseed.set_totals(stats, len(series))
    return pb.finish(), stats


def _run(door, names, how="on", rules=None, side=None):
    return lo.Run(ASOF, "B", {"D": list(names)}, how=how, order=lambda a, syms: sorted(syms), rule_of=rules,
                  side=os.path.join(os.environ["DATA_DIR"], side or f"side{next(_n)}"),
                  reads=lo.Reads(fetch=door.fetch, now=door.now, mono=door.mono, sleep=door.sleep),
                  lake=lo.LakeIndex(lambda: None))


def _answers(rows, asof=ISO):
    """What `ffseed_day_ok` leaves: {ticker: the server's newest daily row, or None}."""
    with open(os.path.join(os.environ["DATA_DIR"], "ffseed_day_ok.json"), "w", encoding="ascii") as f:
        json.dump({"asof": asof, "rows": {s: [1.0, r and [r["t"], *(r[k] for k in "ohlcv")], "sqlite"]
                                          for s, r in rows.items()}}, f)


def _rows(data, sym):
    return sv._record_rows(data, fmt.read_trailer(data), sym)


def _two(n, deep):
    """The two answers of a series of `deep` rows: its newest `n`, and all of it."""
    rows = _daily(deep)
    return [{"bars": rows[-n:]}, {"bars": rows}]


# ---- P: the reads ------------------------------------------------------------------------------------------

def test_P1_the_pages_own_first_read_then_the_whole_stored_daily():
    door = Server({"BRK.B": _daily(900)})
    new, _st, names = _run(door, ["BRK.B"]).fill("D", *_pack({"AAA": _daily(30)}))
    assert [c[3] for c in door.calls] == ["/api/bars/BRK.B?tf=D&bars=600",
                                          f"/api/bars/BRK.B?tf=D&bars=60000&warm=1&to={ISO}"]
    assert door.calls[0][3] == sv.url_for("BRK.B", "D") and names == {"BRK.B"} and _rows(new, "BRK.B") == _daily(900)
    assert d.paths(lo.Ctx(ASOF, "D", 60000), "^A/B") == [sv.url_for("^A/B", "D"),
                                                         f"/api/bars/%5EA%2FB?tf=D&bars=60000&warm=1&to={ISO}"]


@pytest.mark.parametrize("mark", [None, _mark(_back(1)), _mark(at=datetime(2026, 11, 18, 22, 0, tzinfo=timezone.utc))],
                         ids=["none", "of-another-day", "written-too-early"])
def test_P2_nothing_is_read_before_bars_apis_final_mark_of_the_session(mark, monkeypatch):
    R2[bars_live_store.FINAL_MARK_KEY], asked = mark, []
    monkeypatch.setattr(data_sync, "get_bytes", lambda key: asked.append(key) or R2.get(key))
    door = Server({"ACVA": _daily(900)})
    data, stats = _pack({"AAA": _daily(30)})
    run = _run(door, ["ACVA", "AES"])
    assert run.fill("D", data, stats) == (data, stats, frozenset()) and door.calls == []
    assert run.report["D"]["refused"] == {"not_final": 2} and asked.count(bars_live_store.FINAL_MARK_KEY) == 1


# ---- T: the record -----------------------------------------------------------------------------------------

def test_T1_the_rows_through_the_as_of_day_and_nothing_later():
    later = dict(_daily(1)[0], t=(ASOF + timedelta(days=1)).isoformat())
    door = Server({"ACVA": _daily(900) + [later], "ENDED": _daily(900, end=_back(40))})
    new, _st, names = _run(door, ["ACVA", "ENDED"]).fill("D", *_pack({"AAA": _daily(30)}))
    assert names == {"ACVA", "ENDED"} and _rows(new, "ACVA") == _daily(900)
    assert _rows(new, "ENDED") == _daily(900, end=_back(40))


def test_T2_two_answers_that_do_not_say_the_same_are_asked_again_and_then_no_copy():
    good = _daily(900)
    for other in (good[:-1],                                                   # the page's read ends a day earlier
                  good[:-1] + [dict(good[-1], c=good[-1]["c"] - 0.01)],        # another close on the last day
                  good[:-3] + [dict(good[-3], v=7)] + good[-2:],               # another volume a day before
                  good[:-5] + good[-4:]):                                      # a day less in the middle
        door = Server({"X": good})
        door.first_read["X"] = [other]
        run = _run(door, ["X"])
        data, stats = _pack({"AAA": _daily(30)})
        assert run.fill("D", data, stats) == (data, stats, frozenset()), other[-1]
        assert run.report["D"]["refused"] == {"two_answers": 1} and len(door.calls) == 6
        door = Server({"X": good})
        door.first_read["X"] = [other, good]                                   # ...and settled at the second look
        assert _run(door, ["X"]).fill("D", data, stats)[2] == {"X"} and len(door.calls) == 4


def test_T3_an_answer_the_pack_cannot_hold_or_the_lists_know_is_no_copy(monkeypatch):
    good = _daily(900)
    index = [dict(b, t=1_700_000_000 + 86400 * i) for i, b in enumerate(good)]         # an index: days as unix seconds
    old = [dict(good[0], t="1969-12-31")] + good
    monkeypatch.setattr(sv, "known_wrong", lambda sym, tf, rows: (sym, tf) == ("KNOWN", "D"))
    door = Server({"VIX": index, "OLD": old, "KNOWN": good, "FINE": good})
    run = _run(door, ["VIX", "OLD", "KNOWN", "NONE", "FINE"])
    _new, _st, names = run.fill("D", *_pack({"AAA": _daily(30)}))
    assert names == {"FINE"}
    assert run.report["D"]["examples"] == {"unencodable": ["VIX"], "before_1970": ["OLD"], "known_wrong": ["KNOWN"],
                                           "no_rows": ["NONE"]}


def test_T4_a_record_that_is_not_what_an_answer_says_is_no_copy_and_a_filling_one_waits(monkeypatch):
    payloads, ctx = _two(600, 900), lo.Ctx(ASOF, "D", 60000)
    assert isinstance(d.daily(ctx, "X", payloads), lo.Take)
    for i in (0, 1):
        some = [dict(p) for p in payloads]
        some[i]["filling"] = True
        assert d.daily(ctx, "X", some) == lo.Later("filling")
    # an answer whose rows all lie after the as-of day vouches for nothing, nor do two
    after = {"bars": [dict(_daily(1)[0], t="2027-01-04")]}
    assert d.daily(ctx, "X", [after, payloads[1]]) == d.daily(ctx, "X", [after, after]) == lo.Later("two_answers")
    clean = sv._clean                                                          # (a fault of our own cut)
    monkeypatch.setattr(sv, "_clean", lambda rows, tf: [dict(b, v=1) for b in clean(rows, tf)])
    assert d.daily(ctx, "X", payloads) == "record_fault"


@pytest.mark.parametrize("layer", ["delta-deadline", "sd-deadline", "cold-bg", "delta"])
def test_T5_an_answer_for_which_the_vendor_was_waited_in_vain_is_asked_again(layer):
    good, in_time = _daily(900), layer == "delta"
    data, stats = _pack({"AAA": _daily(30)})

    def look():                                       # both answers without the last session: the store has it only later
        for rows, how in ((good[-601:-1], layer), (good[:-1], "sqlite")):
            status, headers, body = _ok(rows)
            yield status, {**headers, "server-timing": f'bars;desc="{how}";dur=2800'}, body
    door = Server({"X": good})
    door.script[("X", "D")] = list(look())
    new, _st, names = _run(door, ["X"]).fill("D", data, stats)
    assert names == {"X"} and len(door.calls) == (2 if in_time else 4)
    assert _rows(new, "X") == (good[:-1] if in_time else good)
    door = Server({"X": good})
    door.script[("X", "D")] = [*look(), *look(), *look()]
    run = _run(door, ["X"])
    assert (run.fill("D", data, stats)[2] == frozenset()) != in_time
    assert run.report["D"]["refused"] == ({} if in_time else {"waited_out": 1})


# ---- W: whole or partial --------------------------------------------------------------------------------------

def test_W1_whole_only_where_nothing_older_can_be_had(monkeypatch):
    monkeypatch.setattr(ffseed_starts_late, "LATE", {"PTN": "1997-10-15"})
    from api.services import bars_series_start
    monkeypatch.setattr(bars_series_start, "_stitched", lambda: {"MS": ("1993-02-23", 0)})
    series = {s: _daily(700, end=_back(9)) for s in ("ACVA", "SAME", "OLDER", "PTN", "MS", "NOBODY", "LISTED", "AGAIN", "DFNS")}
    day = series["ACVA"][0]["t"]
    first = int(day.replace("-", ""))
    OWN.update({("SAME", "D"): first, ("OLDER", "D"): first - 1, ("ACVA", "W"): 1})
    # NOBODY has looked at, LISTED began to trade on its first day here, AGAIN is another company under a ticker looked at,
    # DFNS took this ticker on its first day here
    monkeypatch.setattr(ffseed_starts_late, "ASKED", {**dict.fromkeys(("ACVA", "SAME", "OLDER", "PTN", "MS"), day),
                                                      "AGAIN": (date.fromisoformat(day) - timedelta(days=1)).isoformat()})
    monkeypatch.setattr(bars_sanitize, "_meta_cached",
                        lambda s: None if s == "DFNS" else {"ipo": day if s == "LISTED" else "2001-05-04"})
    monkeypatch.setattr(bars_series_start, "start_of", lambda s: (day, 0) if s in ("DFNS", "LISTED") else None)
    new, st, names = _run(Server(series), series).fill("D", *_pack({"AAA": _daily(30), "CUT": _daily(20)}, ["CUT"]))
    tr = fmt.read_trailer(new)
    assert names == set(series) and tr["whole"] is True
    assert tr["partial"] == ["AGAIN", "CUT", "DFNS", "MS", "NOBODY", "OLDER", "PTN"]
    assert st["partial"] == 7 and st["left_out"]["whole"] == 3 and "ended" not in tr and "series_from" not in tr
    assert [ffseed_starts_late.mark(s, day) for s in ("PTN", "MS", "NOBODY", "SAME")] == [False, None, None, True]
    # an answer as deep as the pack may have been cut
    monkeypatch.setattr(ffseed_starts_late, "ASKED", _Asked())
    assert [d.daily(lo.Ctx(ASOF, "D", 700), "X", _two(600, n)).marks["partial"] for n in (900, 700, 699)] == [
        True, True, False]
    newest, deep = _two(600, 699)                                              # (counted as answered: a row of it is not taken)
    deep["bars"].append(dict(_daily(1)[0], t="2027-01-04"))
    assert d.daily(lo.Ctx(ASOF, "D", 700), "X", [newest, deep]).marks["partial"] is True


def test_W2_the_lists_name_a_day_for_a_ticker_once():
    late, asked = LISTS
    assert not set(late) & set(asked) and len(late) == 26 and len(asked) == 887
    assert all(s == s.upper() and date(1960, 1, 1) < date.fromisoformat(day) < date(2026, 12, 30)
               for box in LISTS for s, day in box.items())


# ---- B: a record the server has moved on from --------------------------------------------------------------------

def _night():
    """ARKB's copy ends three sessions back and the server's daily runs on; MGPI's last day has another close there;
    QUIET is silent on both sides; BUSY traded after the server was asked; MUTE got no answer."""
    old = {"ARKB": _daily(700, end=_back(3)), "MGPI": _daily(400, end=_back(5)), "QUIET": _daily(300, end=_back(6)),
           "BUSY": _daily(200), "MUTE": _daily(100, end=_back(2))}
    moved = dict(old["MGPI"][-1], c=old["MGPI"][-1]["c"] + 0.01)
    server = {"ARKB": old["ARKB"] + _daily(3, px=60.0), "MGPI": old["MGPI"][:-1] + [moved]}
    _answers({"ARKB": server["ARKB"][-2], "MGPI": moved, "QUIET": old["QUIET"][-1], "BUSY": old["BUSY"][-2], "MUTE": None})
    return old, server


def test_B1_it_is_read_again_and_takes_the_records_place(caplog):
    old, server = _night()
    door = Server({**server, "NEWS": _daily(50)})
    data, stats = _pack(old, partial=["ARKB"])
    run = _run(door, [*old, "NEWS"])
    new, st, names = run.fill("D", data, stats)
    assert door.names() == ["ARKB", "MGPI", "NEWS"] and names == {"ARKB", "MGPI", "NEWS"}
    assert _rows(new, "ARKB") == server["ARKB"] and _rows(new, "MGPI") == server["MGPI"]
    assert all(_same_record(new, data, s) for s in ("QUIET", "BUSY", "MUTE"))
    # the counts are those of a pack built with these records
    want = _pack({**old, **server, "NEWS": _daily(50)})[1]
    assert {k: st[k] for k in ("bars", "quiet", "partial", "symbols", "tail_share")} == {
        k: want[k] for k in ("bars", "quiet", "partial", "symbols", "tail_share")}
    assert (stats["partial"], stats["quiet"], st["quiet"]) == (1, 4, 3) and fmt.read_trailer(new)["partial"] == []
    rep = run.report["D"]
    assert (rep["left_out"], rep["asked"], rep["taken"], rep["whole"]) == (1, 3, 1, 3)
    assert rep["renewed"] == {"behind": ["ARKB", "MGPI"], "of": 2, "taken": 2}
    # and the worker's own rows of all three are the ones the one writer never publishes
    entry = dict(ffseed.manifest_entry("D", "B", new, st))
    assert entry["left_out"]["names"] == ["ARKB", "MGPI", "NEWS"]
    assert one_writer.packed_symbols({"build": "B", "tfs": {"D": entry}}, "D", lambda *a: new) == ["BUSY", "MUTE", "QUIET"]


def test_B2_a_refusal_leaves_the_packs_own_record():
    old, server = _night()
    door = Server(server)
    door.first_read = {"ARKB": [server["ARKB"][:-1]], "MGPI": [None]}
    data, stats = _pack(old)
    run = _run(door, old)
    assert run.fill("D", data, stats) == (data, stats, frozenset())
    assert run.report["D"]["refused"] == {"no_rows": 1, "two_answers": 1}
    assert run.report["D"]["renewed"]["taken"] == 0 and run.report["D"]["result"] == "nothing to add"
    # one refused, one taken
    door = Server(server)
    door.first_read = {"MGPI": [None]}
    new, _st, names = _run(door, old).fill("D", data, stats)
    assert names == {"ARKB"} and _same_record(new, data, "MGPI") and not _same_record(new, data, "ARKB")


@pytest.mark.parametrize("text", [None, "{", "[]", '{"rows": []}', '{"asof": "2026-11-18"}', '{"rows": {"ARKB": [1.0]}}',
                                  '{"rows": {"ARKB": [1.0, ["2026-11-18"], "fetch"]}}',
                                  '{"rows": {"ARKB": [1.0, [5, 1.0, 1.0, 1.0, 1.0, 1], "fetch"]}}'])
def test_B3_without_the_servers_word_nothing_is_asked(text):
    old, server = _night()
    path = os.path.join(os.environ["DATA_DIR"], "ffseed_day_ok.json")
    os.remove(path)
    if text is not None:
        with open(path, "w", encoding="ascii") as f:
            f.write(text)
    door = Server({**server, "NEWS": _daily(50)})
    data, stats = _pack(old)
    run = _run(door, [*old, "NEWS"])
    new, _st, names = run.fill("D", data, stats)                               # ...of a name the pack holds; NEWS is added
    assert names == {"NEWS"} and door.names() == ["NEWS"] and "renewed" not in run.report["D"]
    assert all(_same_record(new, data, s) for s in old)


def test_B4_dry_counts_added_and_renewed_apart_and_changes_nothing():
    old, server = _night()
    data, stats = _pack(old)
    run = _run(Server({**server, "NEWS": _daily(50)}), [*old, "NEWS"], how="dry")
    assert run.fill("D", data, stats) == (data, stats, frozenset())
    assert run.report["D"]["taken"] == 1 and run.report["D"]["renewed"] == {"behind": ["ARKB", "MGPI"], "of": 2, "taken": 2}


def test_B5_the_final_check_lets_only_the_renewed_names_differ():
    old, server = _night()
    data, _stats = _pack(old)
    judged = {"ARKB": sv._digest(server["ARKB"], "D")}
    new = _pack({**old, "ARKB": server["ARKB"]})[0]
    whole = {"ARKB": {"partial": False}}
    assert lo.added_fault(data, new, judged, whole, ["ARKB"]) is None
    assert lo.added_fault(data, new, judged, whole).startswith("the names")                    # nobody asked for it
    assert lo.added_fault(data, new, judged, whole, ["ARKB", "MGPI"]).startswith("the names")  # one was not made again
    assert lo.added_fault(data, new, judged, {"ARKB": {"partial": True}}, ["ARKB"]).startswith("the partial marks")
    assert lo.added_fault(data, data, judged, whole, ["ARKB"]).startswith("ARKB: the record in the final bytes")
    for rows in ({**old, "NEWS": _daily(5)}, {s: r for s, r in old.items() if s != "MUTE"}):       # one too many, one lost
        assert lo.added_fault(data, _pack({**rows, "ARKB": server["ARKB"]})[0], judged, whole, ["ARKB"]).startswith("the names")
    other = _pack({**old, "ARKB": server["ARKB"], "BUSY": _daily(199)})[0]
    assert lo.added_fault(data, other, judged, whole, ["ARKB"]).startswith("BUSY: a record the pack held changed")


def test_B6_the_file_is_the_one_ffseed_day_ok_writes(tmp_path):
    if importlib.util.find_spec("api.services.ffseed_day_ok") is None:
        return                                               # (its own change is not merged yet: the form is its header's)
    from api.services import ffseed_day_ok
    row = _daily(1)[0]
    ffseed_day_ok._answers(ISO)["rows"]["AAA"] = [1.0, ffseed_day_ok._row(row), "sqlite"]
    ffseed_day_ok._save()
    assert d._answered() == {"AAA": [row["t"], *(row[k] for k in "ohlcv")]}


def test_B7_any_one_value_of_the_last_day_that_differs_is_enough():
    rows = {"X": _daily(50, end=_back(2))}
    data, last, ctx = _pack(rows)[0], rows["X"][-1], lo.Ctx(ASOF, "D", 60000)
    for k in ("", *"ohlcv"):
        _answers({"X": {**last, k: last.get(k, 0) + (1 if k == "v" else 0.01)}})
        assert d.behind(ctx, data, fmt.read_trailer(data)) == ({"X"} if k else set()), k


# ---- K: a rebuild of the same session ------------------------------------------------------------------------------

def test_K1_a_rebuild_takes_the_record_over_unless_the_server_moved_on_again():
    old, server = _night()
    server["ARKB"] = server["ARKB"][:-1]                                        # silent on the as-of day, so far
    data, stats = _pack(old)
    door = Server(server)
    first = _run(door, old, side="night").fill("D", data, stats)[0]
    assert door.names() == ["ARKB", "MGPI"]
    door.calls.clear()
    run = _run(door, old, side="night")
    again = run.fill("D", data, stats)[0]                                       # the worker's own record is as it was
    assert door.calls == [] and run.report["D"]["kept"] == 2 and _same_record(again, first, "ARKB")
    # the pass has asked since, and the server holds the as-of day too
    server["ARKB"] = old["ARKB"] + _daily(3, px=60.0)
    _answers({"ARKB": server["ARKB"][-1], "MGPI": server["MGPI"][-1]})
    run = _run(door, old, side="night")
    third = run.fill("D", data, stats)[0]
    assert door.names() == ["ARKB"] and _rows(third, "ARKB") == server["ARKB"] and _same_record(third, first, "MGPI")


# ---- N: without `renew`, and the place of the rule ---------------------------------------------------------------------

def test_N1_the_rules_and_only_the_daily_one_makes_a_record_again():
    rules = lo.rules()
    assert set(rules) == {"1", "5", "15", "30", "60", "D"}
    assert rules["D"] == (d.paths, d.daily, d.behind) and all(rules[tf].renew is None for tf in rules if tf != "D")
    old, server = _night()
    data, stats = _pack(old)

    def out(renew):
        run = _run(Server({**server, "NEWS": _daily(50)}), [*old, "NEWS"], rules={"D": lo.Rule(d.paths, d.daily, renew)})
        return run.fill("D", data, stats), run.report["D"]
    assert out(None) == out(lambda *a: set()) and out(None)[0][2] == {"NEWS"}      # byte for byte, and the same line
    assert out(d.behind)[0][2] == {"ARKB", "MGPI", "NEWS"}

    def never(*a):
        raise AssertionError("an intraday pack's records are never made again here")
    pb = fmt.PackBuilder("5", asof=ISO, build="B", depth=1000)
    five = [{"t": ffseed.last_rth_bucket_ts("5", ASOF), "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1}]
    pb.add_served("AAA", five)
    st = {"bars": 1, "short": 1, "quiet": 0, "reach_last": 1, "depth": 1000, "rth_whole": 0, "last_bucket": five[0]["t"]}
    ffseed.set_totals(st, 1)
    run = lo.Run(ASOF, "B", {"5": ["AAA"]}, how="on", rule_of={"5": lo.Rule(lo._first_read, lo.intraday, never)},
                 reads=lo.Reads(fetch=lambda path: 1 / 0), lake=lo.LakeIndex(lambda: None))
    assert run.fill("5", pb.finish(), st)[2] == frozenset() and "result" in run.report["5"]
    assert not str(run.report["5"]["result"]).startswith("error")


def test_N2_through_the_build_the_manifest_names_them_and_the_pack_stays_whole(monkeypatch):
    old, server = _night()
    monkeypatch.setattr(ffseed_intraday, "quiet_day", lambda asof: lambda s: date.fromisoformat(old[s][-1]["t"]))
    table = {(s, "D"): rows for s, rows in old.items()}
    door = Server({**server, "NEWS": _daily(50)})
    runs = []

    def left_out(asof, build, by_key, store_only=()):
        assert asof == ASOF and sorted(by_key["D"]) == sorted([*old, "NEWS"])
        runs.append(lo.Run(asof, build, by_key, store_only, how="on", order=lambda a, syms: sorted(syms),
                           reads=lo.Reads(fetch=door.fetch, now=door.now, mono=door.mono, sleep=door.sleep),
                           lake=lo.LakeIndex(lambda: None)))
        return runs[0]

    def build(**kw):
        return ffseed.build(tfs=["D"], symbols=sorted([*old, "NEWS"]), asof=ASOF, read=_fake_read(table), now=NIGHT,
                            min_symbols=1, **kw)
    plain, got = build(), build(left_out=left_out)
    assert sorted(fmt.read_trailer(plain["packs"]["D"])["symbols"]) == sorted(old)
    new, entry = got["packs"]["D"], got["manifest"]["tfs"]["D"]
    assert sorted(fmt.read_trailer(new)["symbols"]) == sorted([*old, "NEWS"]) and entry["symbols"] == 6
    assert entry["left_out"]["names"] == ["ARKB", "MGPI", "NEWS"] and entry["bars"] == sum(
        len(r) for r in {**old, **server, "NEWS": _daily(50)}.values())
    assert _rows(new, "ARKB") == server["ARKB"] and _same_record(new, plain["packs"]["D"], "QUIET")

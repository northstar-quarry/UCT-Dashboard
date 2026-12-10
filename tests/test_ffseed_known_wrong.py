"""The device packs' known-wrong list (api/services/ffseed_known_wrong.py): a listed bar is corrected, or its ticker left
out, only while the store still holds the wrong bar."""
import gzip
import json
from datetime import date

import pytest

from api.services import ffseed, ffseed_format as fmt, ffseed_known_wrong as kw
from tests.test_ffseed import _ALL, _eth_day, _fake_read, _offline_split_sources, _trading_days  # noqa: F401

ASOF = date(2026, 11, 18)
DAYS = _trading_days(date(2026, 11, 2), 13)
ROWS = [b for d in DAYS for b in _eth_day(d, 15)]
BAD = dict([b for b in ROWS if ffseed.is_rth_bar(b["t"])][-60], h=140.0)          # one bar with a phantom wick
WRONG = [BAD if b["t"] == BAD["t"] else b for b in ROWS]
OHLC = lambda b: [b["o"], b["h"], b["l"], b["c"]]        # noqa: E731
TRUE = next(b for b in ROWS if b["t"] == BAD["t"])


@pytest.fixture
def listed(tmp_path, monkeypatch):
    def put(fix=None, out=None):
        p = tmp_path / f"{len(list(tmp_path.iterdir()))}.json"
        p.write_text(json.dumps({"fix": fix or {}, "out": out or {}}))
        monkeypatch.setattr(kw, "PATH", str(p))
    monkeypatch.delenv("FFSEED_KNOWN_WRONG", raising=False)
    return put


def build(tf="15", rows=WRONG, syms=("AAA", "BBB")):
    table = {("AAA", tf): rows, ("BBB", tf): WRONG}
    counts = {}
    data, st = ffseed.build_tf(tf, list(syms), ASOF, "B", depth=300, read=_fake_read(table), complete=_ALL,
                               per_symbol=counts)
    return data, st, counts


def high_at(data, sym, t):
    b = next(b for b in fmt.read_served(data, sym) if b["t"] == t)
    return b["h"], b["l"], float(b["v"])


def test_a_listed_bar_is_corrected_and_only_that_ticker(listed):
    listed(fix={"15": {"AAA": [[BAD["t"], OHLC(BAD), OHLC(TRUE)]]}})
    pack, st, _ = build()
    assert high_at(pack, "AAA", BAD["t"]) == (TRUE["h"], TRUE["l"], float(BAD["v"]))
    assert high_at(pack, "BBB", BAD["t"])[0] == 140.0
    assert st["symbols"] == 2 and st["known_wrong"] == 0


def test_a_correction_may_carry_the_volume(listed):
    listed(fix={"15": {"AAA": [[BAD["t"], OHLC(BAD), [*OHLC(TRUE), 77]]]}})
    pack, _, _ = build()
    assert high_at(pack, "AAA", BAD["t"]) == (TRUE["h"], TRUE["l"], 77.0)


def test_a_bar_the_store_no_longer_holds_wrong_is_not_touched(listed):
    other = dict(BAD, h=139.0)
    listed(fix={"15": {"AAA": [[BAD["t"], OHLC(BAD), OHLC(TRUE)]]}})
    pack, _, _ = build(rows=[other if b["t"] == BAD["t"] else b for b in ROWS])
    assert high_at(pack, "AAA", BAD["t"])[0] == 139.0


def test_a_ticker_is_left_out_while_it_holds_a_listed_bar_and_packed_once_it_does_not(listed):
    listed(out={"15": {"AAA": [[BAD["t"] + 900, [1.0, 1.0, 1.0, 1.0]], [BAD["t"], OHLC(BAD)]]}})
    pack, st, counts = build()
    assert st["known_wrong"] == 1 and st["symbols"] == 1 and counts["AAA"] == {("known_wrong", None): 1}
    assert set(fmt.read_trailer(pack)["symbols"]) == {"BBB"}
    _pack, st, _ = build(rows=ROWS)
    assert st["known_wrong"] == 0 and st["symbols"] == 2


def test_one_timeframe_never_answers_for_another(listed):
    listed(out={"60": {"AAA": [[BAD["t"], OHLC(BAD)]]}}, fix={"5": {"AAA": [[BAD["t"], OHLC(BAD), OHLC(TRUE)]]}})
    pack, st, _ = build()
    assert st["symbols"] == 2 and high_at(pack, "AAA", BAD["t"])[0] == 140.0


def test_the_off_switch_and_an_unreadable_list_change_nothing(listed, tmp_path, monkeypatch):
    listed(out={"15": {"AAA": [[BAD["t"], OHLC(BAD)]]}})
    monkeypatch.setenv("FFSEED_KNOWN_WRONG", "0")
    assert build()[1]["symbols"] == 2
    monkeypatch.delenv("FFSEED_KNOWN_WRONG")
    assert build()[1]["symbols"] == 1
    for text in ("", "{}", '{"fix": 1, "out": 2}'):
        p = tmp_path / f"broken{len(text)}.json"
        p.write_text(text)
        monkeypatch.setattr(kw, "PATH", str(p))
        assert build()[1]["symbols"] == 2


@pytest.mark.parametrize("entry", [
    7, "x", [7], [[BAD["t"]]], [["noon", OHLC(BAD), OHLC(TRUE)]], [[BAD["t"], ["x"], OHLC(TRUE)]],
    [[BAD["t"], OHLC(BAD), 5]], [[BAD["t"], [None] * 4, OHLC(TRUE)]]])
def test_one_bad_entry_costs_that_ticker_its_correction_and_nothing_else(listed, entry):
    listed(fix={"15": {"AAA": entry, "BBB": [[BAD["t"], OHLC(BAD), OHLC(TRUE)]]}}, out={"5": {"AAA": entry}})
    pack, st, _ = build()
    assert st["symbols"] == 2 and high_at(pack, "AAA", BAD["t"])[0] == 140.0
    assert high_at(pack, "BBB", BAD["t"])[0] == TRUE["h"]
    listed(out={"15": {"AAA": entry, "BBB": [[BAD["t"], OHLC(BAD)]]}})
    _pack, st, _ = build()
    assert st["symbols"] == 1 and st["known_wrong"] == 1


def test_the_manifest_says_how_many_were_left_out(listed):
    listed(out={"15": {"AAA": [[BAD["t"], OHLC(BAD)]]}})
    data, st = ffseed.build_tf("15", ["AAA", "BBB"], ASOF, "B", depth=300,
                               read=_fake_read({("AAA", "15"): WRONG, ("BBB", "15"): WRONG}), complete=_ALL)
    assert ffseed.manifest_entry("15", "B", data, st)["skipped"]["known_wrong"] == 1


# ---- bars-api's list -----------------------------------------------------------------------------------------------

def packed_feed(rows, at=123.5):
    """The list as `bars_vendor_check.publish` writes it."""
    lines = [json.dumps({"at": at})] + [f"{tf}\t{sym}\t{json.dumps(x)}" for (tf, sym), x in rows.items()]
    return gzip.compress("\n".join(lines).encode())


@pytest.fixture
def site(tmp_path, monkeypatch, listed):
    from api.services import data_sync
    monkeypatch.setenv("DATA_DIR", str(tmp_path / "data"))
    (tmp_path / "data").mkdir()
    listed()
    r2 = {}
    monkeypatch.setattr(data_sync, "get_bytes", r2.get)

    def put(rows, at=123.5):
        r2[kw.FEED_KEY] = rows if isinstance(rows, bytes) else packed_feed(rows, at)
        kw.fetch()
    return put


FIX = [BAD["t"], OHLC(BAD), [*OHLC(TRUE), 77]]


def test_a_bar_of_bars_apis_list_is_corrected(site):
    assert kw.feed_at() is None
    site({("15", "AAA"): [FIX], ("60", "BBB"): [FIX]})
    pack, st, _ = build()
    assert high_at(pack, "AAA", BAD["t"]) == (TRUE["h"], TRUE["l"], 77.0)
    assert high_at(pack, "BBB", BAD["t"])[0] == 140.0 and st["symbols"] == 2 and kw.feed_at() == 123.5


def test_one_of_its_wrong_forms_is_enough_and_another_bar_is_left(site):
    site({("15", "AAA"): [[BAD["t"], [1, 2, 1, 1], [9, 9, 9, 9, 9]], FIX]})
    assert high_at(build()[0], "AAA", BAD["t"])[0] == TRUE["h"]
    pack = build(rows=[dict(BAD, h=139.0) if b["t"] == BAD["t"] else b for b in ROWS])[0]
    assert high_at(pack, "AAA", BAD["t"])[0] == 139.0


def test_a_new_list_replaces_the_last_and_one_that_cannot_be_read_does_not(site):
    site({("15", "AAA"): [FIX]})
    for broken in (b"junk", gzip.compress(b"{}"), gzip.compress(b'{"at": 9}\nno tabs'), packed_feed({})[:20]):
        site(broken)
        assert kw.feed_at() == 123.5 and high_at(build()[0], "AAA", BAD["t"])[0] == TRUE["h"]
    site({}, at=200.0)
    assert kw.feed_at() == 200.0 and high_at(build()[0], "AAA", BAD["t"])[0] == 140.0


def test_no_list_published_changes_nothing(site, monkeypatch):
    site({("15", "AAA"): [FIX]})
    from api.services import data_sync

    def down(key):
        raise RuntimeError("r2")
    for get in (lambda key: None, down):
        monkeypatch.setattr(data_sync, "get_bytes", get)
        kw.fetch()
        assert kw.feed_at() == 123.5


@pytest.mark.parametrize("entry", ["7", '"x"', "[[1]]", "not json", "[[1, [1, 2, 3, 4], null]]",
                                   json.dumps([[BAD["t"], OHLC(BAD), ["a", "b", "c", "d", "e"]]])])
def test_one_bad_entry_of_it_costs_that_ticker_only(site, entry):
    lines = [json.dumps({"at": 5}), f"15\tAAA\t{entry}", f"15\tBBB\t{json.dumps([FIX])}"]
    site(gzip.compress("\n".join(lines).encode()))
    pack, st, _ = build()
    assert st["symbols"] == 2 and high_at(pack, "BBB", BAD["t"])[0] == TRUE["h"]
    assert high_at(pack, "AAA", BAD["t"])[0] == 140.0


def test_the_off_switch_covers_it(site, monkeypatch):
    site({("15", "AAA"): [FIX]})
    monkeypatch.setenv("FFSEED_KNOWN_WRONG", "0")
    assert kw.feed_at() is None and high_at(build()[0], "AAA", BAD["t"])[0] == 140.0
    site({}, at=900.0)
    monkeypatch.delenv("FFSEED_KNOWN_WRONG")
    assert kw.feed_at() == 123.5, "nor is a new one taken"


def manifest():
    table = {(s, tf): x for s in ("AAA", "BBB") for tf, x in (("15", WRONG), ("5", []), ("1", WRONG))}
    return ffseed.build(tfs=["15", "5", "1"], symbols=["AAA", "BBB"], asof=ASOF, read=_fake_read(table), min_symbols=2,
                        complete=_ALL, absent=lambda a, syms: None)["manifest"]


def test_each_packs_entry_names_the_list_it_was_built_with(site, monkeypatch):
    assert "site_fixes" not in json.dumps(manifest())
    site({("15", "AAA"): [FIX]})
    m = manifest()
    assert m["tfs"]["15"]["site_fixes"] == 123.5 and "site_fixes" not in m
    assert "5" not in m["tfs"] and "site_fixes" not in json.dumps(m.get("refused")), "a pack that is not published names none"
    assert "site_fixes" not in m["tfs"].get("1", {}), "nor one the list is not read for"
    monkeypatch.setenv("FFSEED_KNOWN_WRONG", "0")
    assert "site_fixes" not in json.dumps(manifest()), "bars-api must not write what these packs do not hold"


def test_the_night_takes_the_list_before_it_builds():
    import inspect
    body = inspect.getsource(ffseed._nightly)
    assert body.index("ffseed_known_wrong.fetch()") < body.index("build_and_publish(asof=asof)")


def test_from_bars_api_to_the_pack(site, tmp_path, monkeypatch):
    """The list as bars-api really writes it."""
    from api.services import bars_sqlite, bars_vendor_check as vc, data_sync
    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(tmp_path / "bars.db"))
    bars_sqlite.bump_db_epoch()
    bars_sqlite.init_db()
    sent = {}
    monkeypatch.setattr(data_sync, "put_bytes", lambda key, data, kind: sent.update({key: data}) is None)
    monkeypatch.setattr(data_sync, "get_bytes", sent.get)
    monkeypatch.setattr(vc, "SPAN_DAYS", 10 ** 4)
    try:
        bars_sqlite.put_bars("AAA", "15", [BAD])
        assert vc.plan("AAA", 20261118, {"15": [(BAD["t"], (BAD["t"], *OHLC(BAD), BAD["v"]), (*OHLC(TRUE), 77))]}) == 1
        assert vc.publish()
    finally:
        bars_sqlite.bump_db_epoch()
    kw.fetch()
    pack, _st, _ = build()
    assert high_at(pack, "AAA", BAD["t"]) == (TRUE["h"], TRUE["l"], 77.0) and high_at(pack, "BBB", BAD["t"])[0] == 140.0


def test_the_shipped_list_is_whole():
    """Every entry is (a grid time, four prices, four prices); a correction leaves a possible bar and changes one; no
    ticker is both corrected and left out; and what it leaves out keeps every timeframe above its publish floor."""
    got = json.loads(open(kw.PATH, encoding="ascii").read())
    assert set(got) >= {"fix", "out"}
    step = {"5": 300, "15": 900, "30": 1800, "60": 3600}
    for tf, by in got["fix"].items():
        assert tf in step and not set(by) & set(got["out"].get(tf, {}))
        for sym, rows in by.items():
            for t, old, new in rows:
                o, h, l, c = new[:4]
                assert ffseed.is_rth_bar(t) and len(old) == 4 and old != new[:4] and len(new) in (4, 5), sym
                assert 0 < l <= min(o, c) <= max(o, c) <= h, sym
    for tf, by in got["out"].items():
        assert tf in step and len(by) < 1500
        for sym, rows in by.items():
            assert rows and all(ffseed.is_rth_bar(t) and len(o) == 4 for t, o in rows), sym

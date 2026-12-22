"""tools/ffseed_d_parity.py: the comparison itself (the run is production HTTP; these are its pure parts)."""
from tools import ffseed_d_parity as tool


def _b(t, v=100, c=10.5):
    return {"t": t, "o": 10.0, "h": 11.0, "l": 9.5, "c": c, "v": v}


def test_a_row_differs_by_its_fields_and_only_the_packs_rows_are_judged():
    pack = [_b("2026-12-15"), _b("2026-12-16"), _b("2026-12-17"), _b("2026-12-18")]
    served = [_b("2026-12-15T00:00:00"), _b("2026-12-16", v=101), _b("2026-12-17", c=10.51),
              _b("2026-12-18", v=99, c=10.4), _b("2026-12-21")]                      # (a newer served session: not the pack's)
    got = tool.differing(pack, served)
    assert [(t, k) for t, k, _p, _q in got] == [("2026-12-16", "volume"), ("2026-12-17", "price"),
                                                ("2026-12-18", "price+volume")]
    assert tool.differing(pack, served[:1])[0][:2] == ("2026-12-16", "absent-on-server")
    assert tool.differing(pack, [dict(b, v=float(b["v"])) for b in pack]) == [], "100 and 100.0 are one volume"


def test_the_entry_a_current_client_reads_and_a_stable_sample():
    m = {"tfs": {"D": {"url": "d1"}}, "v2": {"tfs": {"D": {"url": "d2"}}}}
    assert tool.reader_entry(m) == {"url": "d2"} and tool.reader_entry({"tfs": {"D": {"url": "d1"}}}) == {"url": "d1"}
    names = [f"S{i:03d}" for i in range(50)] + ["AAPL", "SPY"]
    a, b = tool.pick(names, 10, 7), tool.pick(list(reversed(names)), 10, 7)
    assert a == b and a[:2] == ["AAPL", "SPY"] and len(set(a)) == 10, "the liquid ones first, then the same seeded sample"

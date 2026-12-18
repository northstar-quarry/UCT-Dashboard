"""The lake's 30m / 60m / 60e volume is bars-api's (2026-12-18, tools/history_lake/server_volume.py).

bars-api stores volumes truncated to whole shares and builds 30m / 60m from its stored 15m with
`bars_fetch._aggregate_buckets` (`_derive_from_stored_base`), and serves 60m extended as `_session_resample_hourly`
of its 15m. Since 2026-02-23 the vendor's minute volumes are fractional; the lake summed them exactly, so its 30 / 60 /
60e bars carried a share or a few more than bars-api's and a lake-first chart repainted on bars-api's answer. These
rails build a day of fractional volumes and ask bars-api's OWN functions, fed the lake's 15m bars as bars-api would
store them, for every 30 / 60 / 60e volume.
"""
import gzip
import random
from datetime import date, datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np
import pytest

from api.services import bars_fetch
from tools.history_lake import build as BLD
from tools.history_lake import piece as P
from tools.history_lake import server_volume as SV

ET = ZoneInfo("America/New_York")
HEADER = "ticker,volume,open,close,high,low,window_start,transactions\n"


def ts(day, h, m):
    return int(datetime(day.year, day.month, day.day, h, m, tzinfo=ET).timestamp())


def _raw(root, day, fractional, seed=7):
    rng = random.Random(seed)
    p = root / f"{day.year}" / f"{day.isoformat()}.csv.gz"
    p.parent.mkdir(parents=True, exist_ok=True)
    with gzip.open(p, "wt", encoding="ascii", newline="") as f:
        f.write(HEADER)
        for sym, base, keep in (("AAA", 100.0, 1.0), ("BBB", 12.5, 0.4)):
            for m in range(4 * 60, 20 * 60):
                if rng.random() > keep:
                    continue
                o, c = base + rng.randint(-50, 50) / 100, base + rng.randint(-50, 50) / 100
                v = rng.randint(1, 90000) + (rng.randint(1, 999999) / 1e6 if fractional and rng.random() < 0.6 else 0)
                f.write(f"{sym},{v:.6f},{o:.2f},{c:.2f},{max(o, c) + 0.05:.2f},{min(o, c) - 0.05:.2f},"
                        f"{ts(day, m // 60, m % 60) * 10**9},{rng.randint(1, 50)}\n")
    return root


def _build(raw, out, day):
    return BLD.Builder(Path(raw), Path(out), quality=5, log=lambda *_: None).run(day.isoformat())


def _bars(out, sym, series, day):
    dec = P.decode_piece((Path(out) / P.piece_relpath(series, sym, P.period_of(series, day.isoformat()))).read_bytes())
    vs = dec["header"]["vscale"]
    return {int(t): v / vs for t, v in zip(dec["t"], dec["v"])}


def _server(fifteen, series):
    """bars-api's 30 / 60 / 60e of these 15m bars (stored as bars-api stores them: whole shares)."""
    src = [{"t": t, "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": int(v)} for t, v in sorted(fifteen.items())]
    if series == "60e":
        got = bars_fetch._session_resample_hourly(src, grid="eth")
    else:
        got = bars_fetch._aggregate_buckets(src, lambda t: bars_fetch._derived_bucket_start(series, t))
    return {int(b["t"]): b["v"] for b in got}


@pytest.mark.parametrize("day", [date(2026, 12, 10), date(2026, 11, 27)])   # a full day, a 13:00 close
def test_every_30_60_60e_volume_is_bars_api_s_roll_up_of_its_15m(tmp_path, day):
    raw, out = _raw(tmp_path / "raw", day, fractional=True), tmp_path / "out"
    _build(raw, out, day)
    differs = 0
    for sym in ("AAA", "BBB"):
        fifteen = _bars(out, sym, "15", day)
        assert any(v != int(v) for v in fifteen.values())                  # the day's volumes are fractional
        minutes = _bars(out, sym, "1", day)
        for series in SV.ROLLED:
            lake, server = _bars(out, sym, series, day), _server(fifteen, series)
            assert lake == server, (sym, series)
            # what the exact sum would have been: bars-api's is short of it on some bars (the rail can tell)
            starts = BLD.bucketing.series_bucket_starts(np.array(sorted(minutes), dtype=np.int64), series, day)
            exact = {}
            for b, t in zip(starts, sorted(minutes)):
                exact[int(b)] = exact.get(int(b), 0) + minutes[t]
            differs += sum(int(exact[t]) != server[t] for t in server)
    assert differs > 0


def test_a_day_of_whole_shares_is_folded_as_before(tmp_path, monkeypatch):
    day = date(2025, 11, 4)
    raw = _raw(tmp_path / "raw", day, fractional=False)
    out, plain = tmp_path / "out", tmp_path / "plain"
    _build(raw, out, day)
    monkeypatch.setattr(BLD.server_volume, "apply", lambda *a, **k: None)
    _build(raw, plain, day)
    for p in sorted((plain / "v1").rglob("*.ubh")):
        assert (out / p.relative_to(plain)).read_bytes() == p.read_bytes(), p


def test_bars_that_are_not_the_15m_buckets_stop_the_build():
    rec = np.zeros(2, dtype=BLD.RECORD)
    base = np.zeros(3, dtype=BLD.RECORD)
    base["t"], base["v"] = [0, 900, 1800], [1_500_000, 2_500_000, 3_000_000]
    rec["t"] = [0, 1800]
    SV.apply("30", rec, np.array([0, 2]), base, np.array([0, 3]), lambda t: t // 1800 * 1800)
    assert rec["v"].tolist() == [3_000_000, 3_000_000]                    # 1 + 2 whole shares, then 3
    rec["t"] = [0, 3600]                                                   # a bucket the 15m bars do not hold
    with pytest.raises(SV.VolumeError):
        SV.apply("30", rec, np.array([0, 2]), base, np.array([0, 3]), lambda t: t // 1800 * 1800)


def test_a_day_folded_under_another_volume_rule_is_folded_again_by_the_next_run(tmp_path):
    """The rule's version is in the build ledger: a held day from CHECK_FROM on that a build of older code folded (no
    version, or another) is planned again (`volume`) and folded again by a plain build; one folded under it is not."""
    import json
    from tools.history_lake import daily as D
    day = date(2026, 12, 17)
    assert day.isoformat() >= SV.CHECK_FROM
    raw, out = _raw(tmp_path / "raw", day, fractional=True), tmp_path / "out"
    _build(raw, out, day)
    led = json.loads((out / "ledger.json").read_text())
    assert led["days"][day.isoformat()]["volume"] == SV.RULE
    assert _build(raw, out, day)["days"] == []                             # folded under the rule: nothing to do
    for old in (None, SV.RULE - 1):                                       # a build before the rule; an older rule
        entry = dict(led["days"][day.isoformat()])
        entry.pop("volume")
        if old is not None:
            entry["volume"] = old
        (out / "ledger.json").write_text(json.dumps({**led, "days": {day.isoformat(): entry}}))
        size = {day.isoformat(): entry["size"]}
        assert D.days_to_fold(size, {day.isoformat(): entry})["volume"] == [day.isoformat()]
        assert [d["day"] for d in _build(raw, out, day)["days"]] == [day.isoformat()]     # no --rebuild needed
        assert json.loads((out / "ledger.json").read_text())["days"][day.isoformat()]["volume"] == SV.RULE
    # a day before CHECK_FROM (refolded under the rule by the one-off refold of 2026-12-18) is never planned for it
    rule = {"size": 1, "session": D.bucketing.SESSION_RULE}
    assert D.days_to_fold({"2026-12-16": 1}, {"2026-12-16": rule})["volume"] == []

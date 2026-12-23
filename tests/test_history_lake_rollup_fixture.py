"""The device's split-adjusted 30m / 60m / 60e lake volume is bars-api's (2026-12-22, class i1 of the wrong-candle sweep).

bars-api stores its 15m bars split-adjusted (Massive `adjusted=true`) as whole shares (`bars_fetch._safe_volume`) and
rolls its 30m / 60m / 60e up from those stored 15m (`_aggregate_buckets` / `_session_resample_hourly`): the sum of
int(f * v15). The device used to draw int(f * sum of the raw 15m whole shares) for a split-adjusted lake bar, a few shares
off on a 60m. `app/src/data/historyLake/__fixtures__/rollup.json` holds the numbers the device must now draw
(source.rollup.test.js); these rails prove those numbers ARE bars-api's functions' answer on the fixture's own 15m, that
the fixture can tell the old rule from the new one, and that its generator still writes it byte for byte.
"""
import json
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from api.services import bars_fetch
from tools.history_lake import factors
from tools.history_lake import make_js_rollup_fixture as MK

ET = ZoneInfo("America/New_York")
FIX = Path(__file__).resolve().parents[1] / "app" / "src" / "data" / "historyLake" / "__fixtures__" / "rollup.json"


def _fixture():
    return json.loads(FIX.read_text(encoding="ascii"))


def _f(t):
    return factors.factor_for_date(MK.SPLITS, datetime.fromtimestamp(int(t), ET).date().isoformat())


def _bars_api(raw15, series):
    """bars-api's own answer: the 15m stored as its provider door stores Massive's adjusted bar, rolled up its way."""
    stored = [{"t": int(t), "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": bars_fetch._safe_volume(v * _f(t))}
              for t, v in sorted(raw15.items(), key=lambda kv: int(kv[0]))]
    if series == "15":
        got = stored
    elif series == "60e":
        got = bars_fetch._session_resample_hourly(stored, grid="eth")
    else:
        got = bars_fetch._aggregate_buckets(stored, lambda t: bars_fetch._derived_bucket_start(series, t))
    return {str(b["t"]): b["v"] for b in got}


def test_the_fixture_s_volumes_are_bars_api_s_functions_answer():
    fx = _fixture()
    for series in MK.SERIES:
        assert fx["expected"][series] == _bars_api(fx["raw_v"]["15"], series), series


def test_the_fixture_tells_the_old_rule_from_bars_api_s_and_leaves_unadjusted_bars_alone():
    fx = _fixture()
    for series in ("30", "60", "60e"):
        exp, old, fac = fx["expected"][series], fx["old"][series], fx["factor"][series]
        adjusted = [t for t in exp if fac[t] != 1.0]
        control = [t for t in exp if fac[t] == 1.0]
        assert adjusted and control
        assert sum(old[t] != exp[t] for t in adjusted) >= 10, series          # the rails can see the difference
        assert {fac[t] for t in adjusted} == {0.1 * 3.0, 3.0}                  # a compound and a whole-number factor
        assert all(old[t] == exp[t] == int(fx["raw_v"][series][t]) for t in control), series
    # whole-share days and fractional days are both in it
    raw15 = fx["raw_v"]["15"]
    assert any(v != int(v) for v in raw15.values()) and any(_f(t) != 1.0 and v == int(v) for t, v in raw15.items())


def test_the_generator_writes_the_same_file():
    assert MK.render() == FIX.read_text(encoding="ascii")


def test_the_device_s_fractional_cut_is_the_lake_s():
    """adjust.js reads 15m pieces for a whole-number factor only from FRACTIONAL_VOLUME_FROM on (review of #6030 F1); the
    day is the lake's own (server_volume.FRACTIONAL_FROM), never a second copy that can drift."""
    import re
    from tools.history_lake import server_volume as SV
    js = (FIX.parents[1] / "adjust.js").read_text(encoding="utf-8")
    got = re.findall(r"export const FRACTIONAL_VOLUME_FROM = '(\d{4}-\d{2}-\d{2})'", js)
    assert got == [SV.FRACTIONAL_FROM]


def test_before_the_cut_a_whole_factor_gives_bars_api_s_number_by_the_old_rule():
    """THE GATE'S PREMISE (review of #6030 F1): every fixture volume before the cut is whole shares, and with a whole-number
    f, int(f * the lake bar's raw volume) IS bars-api's sum of int(f * v15), so the device reads no 15m piece there."""
    from tools.history_lake import server_volume as SV
    fx = _fixture()
    before = lambda t: datetime.fromtimestamp(int(t), ET).date().isoformat() < SV.FRACTIONAL_FROM  # noqa: E731
    raw15 = {t: v for t, v in fx["raw_v"]["15"].items() if before(t)}
    assert raw15 and all(v == int(v) for v in raw15.values())
    for f in (2.0, 3.0, 4.0, 2.0 * 1.5):
        stored = [{"t": int(t), "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": bars_fetch._safe_volume(v * f)}
                  for t, v in sorted(raw15.items(), key=lambda kv: int(kv[0]))]
        for series in ("30", "60", "60e"):
            if series == "60e":
                got = bars_fetch._session_resample_hourly(stored, grid="eth")
            else:
                got = bars_fetch._aggregate_buckets(stored, lambda t: bars_fetch._derived_bucket_start(series, t))
            served = {str(b["t"]): b["v"] for b in got}
            old = {t: int(v * f) for t, v in fx["raw_v"][series].items() if before(t)}
            assert served == old, (f, series)

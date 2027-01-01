"""(2026-12-20, set n capability-N118) the server lane's twin of jsWorkerClient.withReadsAhead: a loop over days that stops at
its first missing value named one more day a round, ran out of its 12 rounds, and the self-check never ran ("No self-check
ran on either turn"). A read k back brings the same field's next ``scriptReadAhead`` days in the same round."""
import json
from pathlib import Path

from api.services import script_server_lane as ssl

CROSS = json.loads(Path("app/src/components/chart/builder/authoring/crossContext.json").read_text(encoding="utf-8"))

LOWEST = """indicator({ timeframes: ['D'], outputs: { m: {} }, compute(bar) {
  let m = Infinity
  for (let k = 0; k < 70; k++) { const l = bar.tf('D', 'low', k); if (l === null) return { m: null }; if (l < m) m = l }
  return { m } } })"""


def _bars(n=60):
    return [{"o": 10.0, "h": 11.0, "l": 9.0, "c": 10.5, "v": 100, "t": 1_765_000_000 + i * 300} for i in range(n)]


def test_a_loop_over_70_days_is_answered_in_a_few_rounds():
    asked = []

    def read(key):
        asked.append(key)
        p = ssl.parse_read_key(key)
        return {"v": [100.0 - p["back"]] * 60}

    out = ssl.run(LOWEST, _bars(), reads={"symbols": [], "timeframes": ["D"], "read": read})
    assert out["columns"]["m"][-1] == 31.0                     # the lowest of days 0..69 is day 69's
    assert len(asked) <= 4 * (1 + ssl.read_ahead())


def test_the_days_ahead_are_the_same_field_and_nothing_else():
    assert ssl.read_ahead() == CROSS["scriptReadAhead"]
    assert ssl.with_reads_ahead(["|D|low|3"]) == ["|D|low|3"] + [f"|D|low|{4 + j}" for j in range(ssl.read_ahead())]
    last = ssl.read_back_max()
    assert ssl.with_reads_ahead([f"|D|close|{last - 1}"]) == [f"|D|close|{last - 1}", f"|D|close|{last}"]
    # (2026-12-29) the newest finished period alone brings nothing with it; CONTROL: one asked beside it still does
    assert ssl.with_reads_ahead(["|D|close", "SPY|W|high"]) == ["|D|close", "SPY|W|high"]
    assert len(ssl.with_reads_ahead(["|D|close", "|D|close|1"])) == 2 + ssl.read_ahead()
    odd = ["|D|sma(close,20)", "|5|close[]", "|D|close|now", "|D|close|raw"]
    assert ssl.with_reads_ahead(odd) == odd

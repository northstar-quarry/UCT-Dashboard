"""Two Yahoo downloads made at once never mix their answers (`yf_util._own_download`, `api/index_bars.py`).

⚰️ 2026-12-25: `yfinance.download` collects its answer in module-level dicts that every call empties as it starts. The
guard's pool runs up to eight at once: 84 of 96 index reads made that way held another symbol's columns, `index_bars`
could read no row of them, and an index was served its ETF's scaled bars. No network here: `Ticker.history` is stubbed,
and the library's own download code runs.
"""
from __future__ import annotations

import ast
import concurrent.futures as cf
import threading
from pathlib import Path

import pandas as pd
import pytest

yf = pytest.importorskip("yfinance")

from api import index_bars                          # noqa: E402
from api.services import yf_util                    # noqa: E402

LEVEL = {"^RUT": 2100.0, "^DJI": 49000.0, "^GSPC": 7300.0, "^NDX": 26000.0, "IWM": 210.0}
STEP = {"60m": "60min", "30m": "30min", "1d": "1D"}


def _frame(symbol, interval):
    at = pd.date_range("2026-12-21 14:30", periods=20, freq=STEP[interval], tz="UTC")
    v = LEVEL[symbol]
    return pd.DataFrame({"Open": v, "High": v + 1, "Low": v - 1, "Close": v, "Volume": 5}, index=at)


@pytest.fixture
def yahoo(monkeypatch):
    """`Ticker.history` answers a level that names its symbol, and only once `together` calls are inside it: every
    download has then emptied the store and none has written its answer."""
    state = {"gate": None, "asked": [], "fail": set()}

    def history(self, period=None, interval="1d", **_kw):
        state["asked"].append((self.ticker, interval))
        if state["gate"] is not None:
            state["gate"].wait(timeout=20)
        if self.ticker in state["fail"]:
            raise RuntimeError("no data (stub)")
        return _frame(self.ticker, interval)

    monkeypatch.setattr(yf.Ticker, "history", history)
    yf_util.reset_guard_state()
    state["together"] = lambda n: state.__setitem__("gate", threading.Barrier(n) if n else None)
    yield state
    yf_util.reset_guard_state()


def _symbols(frame):
    return sorted(set(frame.columns.get_level_values(1)))


def _at_once(calls):
    with cf.ThreadPoolExecutor(len(calls)) as pool:
        return [f.result(timeout=60) for f in [pool.submit(c) for c in calls]]


KW = dict(period="60d", auto_adjust=False, progress=False, threads=False)
FOUR = ("^RUT", "^DJI", "^GSPC", "^NDX")


def test_the_librarys_own_download_mixes_them(yahoo):
    """THE CONTROL: this test can see the defect. The day it fails, yfinance keeps its answers apart itself and
    `_own_download` can go. (A call can also raise, when another writes into the dict it is reading.)"""
    def one(s):
        try:
            return _symbols(yf.download(s, interval="60m", **KW)) == [s]
        except Exception:  # noqa: BLE001
            return False

    yahoo["together"](4)
    assert not all(_at_once([lambda s=s: one(s) for s in FOUR]))


def test_downloads_made_at_once_each_answer_their_own_symbol(yahoo):
    for _ in range(3):                              # the pool's threads, and their copies, are used again
        yahoo["together"](4)
        got = _at_once([lambda s=s: yf_util.download(s, interval="60m", **KW) for s in FOUR])
        for s, f in zip(FOUR, got):
            assert _symbols(f) == [s]
            assert set(f["Close"][s]) == {LEVEL[s]}


def test_one_symbol_at_two_intervals_gets_each_its_own(yahoo):
    yahoo["together"](2)
    hour, half = _at_once([lambda: yf_util.download("^RUT", interval="60m", **KW),
                           lambda: yf_util.download("^RUT", interval="30m", **KW)])
    assert hour.index[1] - hour.index[0] == pd.Timedelta("60min")
    assert half.index[1] - half.index[0] == pd.Timedelta("30min")


def test_a_symbol_that_fails_leaves_the_other_answer_alone(yahoo):
    yahoo["fail"] = {"^DJI"}
    yahoo["together"](2)
    good, bad = _at_once([lambda: yf_util.download("^RUT", interval="60m", **KW),
                          lambda: yf_util.download("^DJI", interval="60m", **KW)])
    assert _symbols(good) == ["^RUT"] and len(good) == 20
    assert bad is None or bad.dropna(how="all").empty


def test_several_symbols_on_the_librarys_own_threads_still_come_back_whole(yahoo):
    """`threads=True` writes from threads yfinance starts: into the copy that started them, or the call never ends."""
    f = yf_util.download(["^RUT", "^DJI", "IWM"], period="60d", interval="60m", progress=False, threads=True)
    assert _symbols(f) == ["IWM", "^DJI", "^RUT"]
    assert {s: f["Close"][s].iloc[-1] for s in _symbols(f)} == {s: LEVEL[s] for s in _symbols(f)}


def test_two_index_refreshes_at_once_both_get_the_index(yahoo):
    yahoo["together"](2)
    rut, dji = _at_once([lambda: index_bars._fetch_yf("^RUT", "60m", "730d", 1.0),
                         lambda: index_bars._fetch_yf("^DJI", "60m", "730d", 100.0)])
    assert ({b["c"] for b in rut}, len(rut)) == ({2100.0}, 20)
    assert ({b["c"] for b in dji}, len(dji)) == ({490.0}, 20)


@pytest.mark.parametrize("empties, reads, proxy", [(0, 1, False), (1, 2, False), (2, 2, True)])
def test_the_etf_stands_in_only_after_two_empty_reads_and_says_so(monkeypatch, caplog, empties, reads, proxy):
    own = [{"t": 1798000000 + 3600 * i, "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 0} for i in range(40)]
    asked = []

    def fetch(symbol, *_a):
        asked.append(symbol)
        return [] if symbol == "^RUT" and asked.count("^RUT") <= empties else list(own)

    monkeypatch.setattr(index_bars, "_fetch_yf", fetch)
    monkeypatch.setattr(index_bars, "_proxy_ratio", lambda *_a: 10.0)
    monkeypatch.setattr(index_bars, "repair_rth_holes", lambda s, tf, out, now=None: (out, None))
    info: dict = {}
    with caplog.at_level("WARNING"):
        assert len(index_bars._fetch_full_series("RUT", "60", info)) == 40
    assert asked.count("^RUT") == reads
    assert info["proxy"] is proxy
    assert ("stand in" in caplog.text) is proxy


def test_nothing_in_the_app_downloads_past_the_door():
    """`yf.download` anywhere else under api/ is the defect again: it shares the library's one store."""
    root = Path(__file__).resolve().parents[1]
    stray, seen = [], 0
    for p in sorted((root / "api").rglob("*.py")):
        text = p.read_text(encoding="utf-8", errors="replace")
        if "yfinance" not in text:
            continue
        seen += 1
        tree = ast.parse(text)
        names = {a.asname or a.name for n in ast.walk(tree) if isinstance(n, ast.Import)
                 for a in n.names if a.name == "yfinance"}
        stray += [f"{p.relative_to(root).as_posix()}:{n.lineno}" for n in ast.walk(tree)
                  if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr == "download"
                  and isinstance(n.func.value, ast.Name) and n.func.value.id in names]
        stray += [f"{p.relative_to(root).as_posix()}:{n.lineno} (from-import)" for n in ast.walk(tree)
                  if isinstance(n, ast.ImportFrom) and (n.module or "").startswith("yfinance")
                  and any(a.name == "download" for a in n.names)]
    assert seen > 20
    assert stray == [], "use `yf_util.download`: " + ", ".join(stray)

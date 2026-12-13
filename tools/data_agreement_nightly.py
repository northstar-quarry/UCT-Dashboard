"""D3 (plan-beat-deepvue 2026-12-12) -- THE NIGHTLY AGREEMENT JOB: do OUR bars agree with the source?

Each night, a rotating sample (default 30) of the (symbol, timeframe) pairs UCT holds a TradingView capture of
(``tests/fixtures/vendor/harness``, each capture's own bars, read off TradingView's chart model) is compared bar by bar
with OUR bars for the same symbol and timeframe, and one report is written: per pair the coverage, the price match, the
every-bar match, the last-close match and the volume ratio; per registry source (``bars.daily``, ``bars.intraday``) the
pooled every-bar agreement against the source's bar (``dataRegistry.json``). A source below its bar reads "approximate"
in replies (the registry's own rule); ``--update-registry`` writes the measured agreement into the registry file of THIS
checkout (for a human to review and commit), never anywhere else.

Where OUR bars come from (one, named explicitly; there is no default):
  --ours-dir DIR   the exact JSON ``GET /api/bars/<TICKER>?tf=<tf>`` returns, saved as ``<TICKER>-<tf>.json`` (OUTSIDE
                   the repo: licensed vendor data is never committed; the ``STORE_INTRADAY_LOCAL`` precedent)
  --ours-url URL   that route itself, read-only, with the trusted-caller bearer (``bars_auth.bars_service_headers``,
                   ``PUSH_SECRET`` in the operator's environment). The same read the chart makes; nothing is written.

⛔ WHAT IT NEVER DOES: write any database (it imports no store; its only write is its own report file, and the registry
file only under ``--update-registry``); run on the production pod (it refuses by name when ``RAILWAY_ENVIRONMENT`` is set:
heavy work stays on this PC); write its report inside the repo (refused by name); put a bar value in the report (percents
and counts only).

    python -m tools.data_agreement_nightly --ours-url https://uctintelligence.com --out-dir C:/uct-runs/data-agreement
    python -m tools.data_agreement_nightly --ours-dir C:/uct-runs/bars-payloads --out-dir C:/uct-runs/data-agreement

Scheduling (NOT armed by this change; the owner's call): Task Scheduler, weekdays after the close, e.g.
    schtasks /Create /TN "UCT Data Agreement" /SC WEEKLY /D MON,TUE,WED,THU,FRI /ST 18:30 /TR "<python> -m
    tools.data_agreement_nightly --ours-url https://uctintelligence.com --out-dir C:\\uct-runs\\data-agreement"
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import statistics
import sys
import urllib.request
from pathlib import Path
from typing import Any, Callable, Dict, Iterable, List, Mapping, Optional, Sequence, Tuple

ROOT = Path(__file__).resolve().parents[1]
CAPTURES = ROOT / "tests" / "fixtures" / "vendor" / "harness"
REGISTRY = ROOT / "app" / "src" / "components" / "chart" / "builder" / "authoring" / "dataRegistry.json"
#: the store's price grain (``bars_fetch.PRICE_DP``, railed equal by storeIntradayAgreement.test.js)
PRICE_DP = 4
DAILY = ("D", "W", "M")
INTRADAY = ("1", "5", "15", "30", "60", "120", "240")
TF_ALIASES = {"1D": "D", "1W": "W", "1M": "M", "D": "D", "W": "W", "M": "M"}
US_VENUES = {"NASDAQ", "NYSE", "AMEX", "ARCA", "NYSEARCA", "BATS", "CBOE"}
TICKER = re.compile(r"^[A-Z]{1,5}(\.[A-Z])?$")
DEFAULT_SAMPLE = 30


class Refused(SystemExit):
    """A run refused by name (exit 2), never a partial report."""

    def __init__(self, why: str):
        super().__init__(2)
        self.why = why


# -- the captures -------------------------------------------------------------------------------------------------------
def norm_tf(tf: Any) -> Optional[str]:
    t = str(tf or "").strip().upper()
    if t in TF_ALIASES:
        return TF_ALIASES[t]
    return t if t in INTRADAY else None


def capture_index(root: Path = CAPTURES) -> Dict[Tuple[str, str], Path]:
    """``(ticker, tf) -> newest capture file`` holding bar rows, for US listings only."""
    best: Dict[Tuple[str, str], Tuple[str, Path]] = {}
    for p in sorted(root.glob("*.json")):
        try:
            d = json.loads(p.read_text(encoding="utf-8"))
        except Exception:                                    # noqa: BLE001 -- not a capture
            continue
        if not isinstance(d, dict):
            continue
        bars, sym = d.get("bars"), d.get("symbol")
        if not (isinstance(bars, dict) and bars.get("rows") and isinstance(sym, dict)):
            continue
        tf = norm_tf(d.get("timeframe"))
        ticker = str(sym.get("name") or "").upper()
        if tf is None or not TICKER.match(ticker) or str(sym.get("exchange") or "").upper() not in US_VENUES:
            continue
        key, stamp = (ticker, tf), str(d.get("capturedAtUTC") or "")
        if key not in best or stamp > best[key][0]:
            best[key] = (stamp, p)
    return {k: v[1] for k, v in best.items()}


def rotating_sample(keys: Iterable[Tuple[str, str]], day: dt.date, n: int = DEFAULT_SAMPLE) -> List[Tuple[str, str]]:
    """``n`` pairs, a different window each day, every pair visited in turn (deterministic: the same day, the same pairs)."""
    ordered = sorted(keys)
    if not ordered:
        return []
    n = min(n, len(ordered))
    start = (day.toordinal() * n) % len(ordered)
    return [ordered[(start + i) % len(ordered)] for i in range(n)]


def capture_bars(path: Path) -> Tuple[List[Dict[str, float]], bool]:
    d = json.loads(path.read_text(encoding="utf-8"))
    fields = [f.lower() for f in d["bars"]["fields"]]
    rows = [dict(zip(fields, r)) for r in d["bars"]["rows"]]
    out = [{"t": r["time"], "o": r["open"], "h": r["high"], "l": r["low"], "c": r["close"], "v": r.get("volume") or 0}
           for r in rows]
    return out, bool(d.get("newestBarIsForming"))


# -- the comparison -----------------------------------------------------------------------------------------------------
def _et_date(unix_s: float) -> str:
    from zoneinfo import ZoneInfo
    return dt.datetime.fromtimestamp(unix_s, tz=ZoneInfo("America/New_York")).strftime("%Y%m%d")


def bar_key(t: Any, tf: str) -> Any:
    """A bar's slot: its New York session date on D/W/M (``YYYYMMDD`` ints and unix stamps alike), unix seconds below."""
    x = float(t)
    if tf in DAILY:
        if 19000101 <= x <= 21001231:
            return str(int(x))
        return _et_date(x / 1000.0 if x > 1e11 else x)
    return int(x / 1000.0) if x > 1e11 else int(x)


def same_price(a: Any, b: Any) -> bool:
    try:
        return round(float(a), PRICE_DP) == round(float(b), PRICE_DP)
    except (TypeError, ValueError):
        return False


def compare(ours: Sequence[Mapping[str, Any]], source: Sequence[Mapping[str, Any]], tf: str,
            source_forming: bool = False) -> Dict[str, Any]:
    """Counts and percents over the slots inside BOTH supplies' spans (the source's forming bar left out)."""
    src = list(source)[:-1] if source_forming and source else list(source)
    a = {bar_key(b["t"], tf): b for b in ours}
    s = {bar_key(b["t"], tf): b for b in src}
    if not a or not s:
        return {"compared": 0, "status": "no-overlap", "sourceBars": len(s), "ourBars": len(a)}
    lo, hi = max(min(a), min(s)), min(max(a), max(s))
    s_in = [k for k in s if lo <= k <= hi]
    a_in = [k for k in a if lo <= k <= hi]
    both = sorted(set(s_in) & set(a_in))
    if not both:
        return {"compared": 0, "status": "no-overlap", "sourceBars": len(s_in), "ourBars": len(a_in)}
    price = sum(all(same_price(a[k][f], s[k][f]) for f in "ohlc") for k in both)
    every = sum(all(same_price(a[k][f], s[k][f]) for f in "ohlc") and float(a[k]["v"] or 0) == float(s[k]["v"] or 0)
                for k in both)
    ratios = [float(a[k]["v"]) / float(s[k]["v"]) for k in both if float(s[k]["v"] or 0) > 0 and a[k]["v"] is not None]
    last = both[-1]
    pct = lambda n, d: round(100.0 * n / d, 2) if d else None          # noqa: E731
    return {"compared": len(both), "status": "compared",
            "sourceBars": len(s_in), "ourBars": len(a_in), "onlySource": len(set(s_in) - set(a_in)),
            "onlyOurs": len(set(a_in) - set(s_in)),
            "coverage": pct(len(both), len(set(s_in) | set(a_in))),
            "price": pct(price, len(both)), "everyBar": pct(every, len(both)),
            "lastCloseEqual": same_price(a[last]["c"], s[last]["c"]),
            "volumeRatioMedian": round(statistics.median(ratios), 3) if ratios else None}


# -- our bars -----------------------------------------------------------------------------------------------------------
def ours_from_dir(directory: Path) -> Callable[[str, str, int], List[Dict[str, Any]]]:
    def read(ticker: str, tf: str, n: int) -> List[Dict[str, Any]]:
        p = directory / f"{ticker}-{tf}.json"
        if not p.exists():
            return []
        doc = json.loads(p.read_text(encoding="utf-8"))
        return list(doc.get("bars") or []) if isinstance(doc, dict) else []
    return read


def ours_from_url(base: str, opener: Callable[..., Any] = urllib.request.urlopen) -> Callable[[str, str, int], List[Dict[str, Any]]]:
    sys.path.insert(0, str(ROOT))
    from api.bars_auth import bars_service_headers          # the trusted-caller bearer; empty when unset
    headers = {"User-Agent": "uct-data-agreement/1", "Accept": "application/json", **bars_service_headers()}

    def read(ticker: str, tf: str, n: int) -> List[Dict[str, Any]]:
        url = f"{base.rstrip('/')}/api/bars/{ticker.replace('.', '-')}?tf={tf}&bars={int(n)}"
        with opener(urllib.request.Request(url, headers=headers, method="GET"), timeout=60) as r:
            doc = json.loads(r.read().decode("utf-8"))
        return list(doc.get("bars") or []) if isinstance(doc, dict) else []
    return read


# -- the run ------------------------------------------------------------------------------------------------------------
def _registry() -> Dict[str, Any]:
    return json.loads(REGISTRY.read_text(encoding="utf-8"))


def source_of(tf: str) -> str:
    return "bars.daily" if tf in DAILY else "bars.intraday"


def run(read_ours: Callable[[str, str, int], List[Dict[str, Any]]], day: dt.date, sample: int = DEFAULT_SAMPLE,
        captures: Optional[Dict[Tuple[str, str], Path]] = None) -> Dict[str, Any]:
    captures = capture_index() if captures is None else captures
    pairs = []
    for ticker, tf in rotating_sample(captures, day, sample):
        src, forming = capture_bars(captures[(ticker, tf)])
        try:
            ours = read_ours(ticker, tf, len(src) + 50)
            row = compare(ours, src, tf, forming)
        except Exception as exc:                             # noqa: BLE001 -- one pair's failure is that pair's row
            row = {"compared": 0, "status": "error", "error": type(exc).__name__}
        pairs.append({"ticker": ticker, "tf": tf, "source": source_of(tf), "capture": captures[(ticker, tf)].name, **row})
    reg = {s["id"]: s for s in _registry()["sources"]}
    sources: Dict[str, Any] = {}
    for sid in ("bars.daily", "bars.intraday"):
        rows = [p for p in pairs if p["source"] == sid and p["status"] == "compared"]
        n = sum(p["compared"] for p in rows)
        every = sum(round(p["everyBar"] * p["compared"] / 100.0) for p in rows)
        price = sum(round(p["price"] * p["compared"] / 100.0) for p in rows)
        bar = (reg[sid].get("verification") or {}).get("bar")
        agreement = round(100.0 * every / n, 2) if n else None
        sources[sid] = {"pairs": len(rows), "bars": n, "agreement": agreement,
                        "price": round(100.0 * price / n, 2) if n else None, "bar": bar,
                        "status": ("unmeasured" if agreement is None else
                                   "approximate" if bar is not None and agreement < bar else "meets-bar")}
    return {"schema": "uct.data-agreement/v1", "date": day.isoformat(), "sample": len(pairs),
            "against": "TradingView captures (tests/fixtures/vendor/harness)", "pairs": pairs, "sources": sources}


def _atomic_write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(text, encoding="utf-8", newline="\n")
    os.replace(tmp, path)


def write_report(report: Mapping[str, Any], out_dir: Path) -> Path:
    out_dir = out_dir.resolve()
    rel = os.path.relpath(out_dir, ROOT.resolve())
    if not rel.startswith("..") and not os.path.isabs(rel):
        raise Refused(f"the report directory {out_dir} is inside the repo; write it outside (e.g. C:/uct-runs/data-agreement)")
    text = json.dumps(report, indent=1) + "\n"
    path = out_dir / f"data-agreement-{report['date']}.json"
    _atomic_write(path, text)
    _atomic_write(out_dir / "latest.json", text)
    return path


def update_registry(report: Mapping[str, Any], path: Path = REGISTRY) -> List[str]:
    """Write each MEASURED source's agreement into the registry file of this checkout. Returns the source ids changed."""
    doc = json.loads(path.read_text(encoding="utf-8"))
    changed = []
    for s in doc["sources"]:
        m = report["sources"].get(s["id"])
        if not m or m["agreement"] is None:
            continue
        s["verification"] = {**s.get("verification", {}), "date": report["date"], "against": report["against"],
                             "sample": m["pairs"], "agreement": m["agreement"],
                             "metric": "every-bar match (nightly agreement job)"}
        changed.append(s["id"])
    if changed:
        _atomic_write(path, json.dumps(doc, indent=2, ensure_ascii=False) + "\n")
    return changed


def main(argv: Optional[Sequence[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    where = ap.add_mutually_exclusive_group(required=True)
    where.add_argument("--ours-dir", type=Path)
    where.add_argument("--ours-url")
    ap.add_argument("--out-dir", type=Path, required=True)
    ap.add_argument("--sample", type=int, default=DEFAULT_SAMPLE)
    ap.add_argument("--date", help="the sample's day (default today)")
    ap.add_argument("--update-registry", action="store_true")
    a = ap.parse_args(argv)
    try:
        if os.environ.get("RAILWAY_ENVIRONMENT") or os.environ.get("RAILWAY_SERVICE_NAME"):
            raise Refused("this is a Railway pod; the agreement job runs on the operator's PC, never on production")
        day = dt.date.fromisoformat(a.date) if a.date else dt.date.today()
        read = ours_from_dir(a.ours_dir) if a.ours_dir else ours_from_url(a.ours_url)
        report = run(read, day, a.sample)
        path = write_report(report, a.out_dir)
    except Refused as r:
        print(f"[data-agreement] REFUSED: {r.why}", file=sys.stderr)
        return 2
    for sid, m in report["sources"].items():
        print(f"[data-agreement] {sid}: {m['status']} agreement={m['agreement']} bar={m['bar']} pairs={m['pairs']}")
    print(f"[data-agreement] report {path}")
    if a.update_registry:
        print(f"[data-agreement] registry updated: {update_registry(report) or 'nothing measured'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

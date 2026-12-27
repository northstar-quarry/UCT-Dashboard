"""Where a symbol's intraday series starts when an earlier company held the symbol (2026-12-22; identity.py).

Two outputs, both from the lake's per-symbol indexes and the vendor's ticker events:

  holders   tools/history_lake/prior_holders.json: for every symbol whose bars stop at least HOLDER_MIN_DAYS (21)
            calendar days before its current run, who held it on the day of its last bar before the run, per the
            vendor's reference AS OF that day (/v3/reference/tickers/{ticker}?date=). A day the vendor holds no
            record of is written too (no name, no ids): the symbol was asked about. identity.plan reads them
            (`holder_says`). Read-only; the key is read from --env and never printed.
  table     api/data/bars_series_start.json: every symbol identity.plan cuts (the events' own cuts, HOLDER,
            DARK) that holds bars before its run, keyed by the run's first day; and, for the ones the lake
            also STITCHES a predecessor into, the day the stitched series begins. bars-api reads it
            (api/services/bars_series_start.py): a symbol's intraday rows before that day are never served as
            its own. The lake's publish makes the same plans from the same inputs (publish.proven_plans), so a
            device's pieces and the server's rows start on the same day.

    python tools/history_lake/series_start.py holders --index D:/uct-history/publish/v1/index \
        --events D:/uct-history/ref/ticker_events.jsonl --env C:/Users/Patrick/uct-intelligence/.env
    python tools/history_lake/series_start.py table --index D:/uct-history/publish/v1/index \
        --events D:/uct-history/ref/ticker_events.jsonl

Run `holders` first (the table reads its file).

THE TABLE'S VERSION AND ITS ROLLBACKS (review of #5884, M2; api/services/bars_series_start.py's module doc). The
`version` multiplies the server's history term, which only ever goes up: a rewrite keeps the version and the
`rolled_back` list of the file it replaces. After a rollback (BARS_SERIES_START=0), record it:

    python tools/history_lake/series_start.py rolled-back        # the current version joins `rolled_back`

and re-arm only with a NEW version: `table ... --next-version` (the server serves "1" at a listed version as "0", with
a log line). The version stays at or under bars_series_start.MAX_VERSION (49). An index already published with a cut keeps saying so in its
`identity` block, so the table does not shrink once the lake applies the cuts.
"""
from __future__ import annotations

import argparse
import datetime as _dt
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Callable, Dict, Iterable, List, Optional

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from tools.history_lake import identity  # noqa: E402

TABLE = Path(__file__).resolve().parents[2] / "api" / "data" / "bars_series_start.json"
#: The shortest dark stretch a prior-holder record is read for: the daily chart's own smallest listing gap
#: (api/services/listing_break.GAP_DAYS, pinned by test). Under it, a quiet symbol is not a handover.
HOLDER_MIN_DAYS = 21
BASE = "https://api.massive.com"


def read_indexes(root: Path) -> Dict[str, dict]:
    """{symbol: index document} of a published `v1/index` folder."""
    out = {}
    for e in os.scandir(root):
        if e.name.endswith(".json"):
            try:
                doc = json.loads(Path(e.path).read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            if isinstance(doc.get("symbol"), str):
                out[doc["symbol"]] = doc
    return out


def et_day(epoch: int) -> str:
    return _dt.datetime.fromtimestamp(int(epoch), identity.NY).strftime("%Y-%m-%d")


def holder_candidates(indexes: Dict[str, dict], records: Iterable[dict]) -> Dict[str, str]:
    """{symbol: the ET day of its last bar before the run} for every symbol dark at least HOLDER_MIN_DAYS before
    its current run (the long-dark ones too: DARK alone cuts nothing, review of #5858). The run is where the BARS
    start it (identity.current_runs, 2026-12-22: BEZ's event day sits four months into its run), and a symbol with no
    usable events record is asked about too when its bars are recent."""
    runs = identity.current_runs(indexes, list(records), gap_days=HOLDER_MIN_DAYS)
    return {t: et_day(d["last"]) for t, d in sorted(runs.items())}


#: A round trip's tolerance (calendar days): another symbol's own bars begin from 2 days before to ROUND_TRIP_START_DAYS
#: after the last bar before the gap and end within ROUND_TRIP_END_DAYS before the run's first bar (QQQQ: 2004-12-01 to
#: 2011-03-22 around QQQ's 2004-11-30 / 2011-03-23).
ROUND_TRIP_START_DAYS = 6
ROUND_TRIP_END_DAYS = 8


def round_trips(indexes: Dict[str, dict], records: Iterable[dict]) -> Dict[str, List[str]]:
    """{symbol: [other symbols whose whole own life fills its gap]} for every symbol asked about (`holder_candidates`'s
    runs): the candidates for a ROUND TRIP (QQQ -> QQQQ -> QQQ, 2026-12-23). Dates alone prove nothing (warrants and
    units of unrelated SPACs fit some gaps too): `holders` reads each candidate's record IN the gap (`via`), and only
    today's ids there keep the history (identity._proven)."""
    import bisect
    runs = identity.current_runs(indexes, list(records), gap_days=HOLDER_MIN_DAYS)
    life = {}
    for t, doc in indexes.items():
        spans = identity._own_spans(doc)
        if spans:
            life[t] = (spans[0][0], max(last for _f, last in spans))
    starts = sorted((f, t) for t, (f, _l) in life.items())
    firsts = [f for f, _t in starts]
    out: Dict[str, List[str]] = {}
    for t, run in sorted(runs.items()):
        lo = bisect.bisect_left(firsts, run["last"] - 2 * 86400)     # QQQQ's first bar: QQQ's last day, 2004-11-30
        hi = bisect.bisect_right(firsts, run["last"] + ROUND_TRIP_START_DAYS * 86400)
        got = [x for _f, x in starts[lo:hi] if x != t
               and run["first"] - ROUND_TRIP_END_DAYS * 86400 <= life[x][1] <= run["first"]]
        if got:
            out[t] = sorted(got)
    return out


def via_reads(holders: Dict[str, dict], trips: Dict[str, List[str]], read: Callable[[str, str], Optional[dict]],
              back: Dict[str, str]) -> int:
    """Adds `via` to each holder record with round-trip candidates: the vendor's records of up to three of them, as of
    the middle of the gap (`back`: {symbol: the run's first day}), those with ids. Returns how many were read."""
    n = 0
    for t, xs in trips.items():
        h = holders.get(t)
        if h is None or t not in back:
            continue
        a, b = _dt.date.fromisoformat(h["asof"]), _dt.date.fromisoformat(back[t])
        mid = (a + (b - a) / 2).isoformat()
        got = []
        for x in xs[:3]:
            res = read(x, mid) or {}
            n += 1
            if res.get("cik") or res.get("composite_figi"):
                got.append(dict(sym=x, asof=mid, **_ref(res)))
        if got:
            h["via"] = got
    return n


def needs_current(indexes: Dict[str, dict], records: Iterable[dict], candidates: Iterable[str]) -> List[str]:
    """The candidates with no events record at all: their CURRENT reference record is read too (`current`), the ids a
    prior holder is compared with (a noisy record carries its own)."""
    have = {r.get("ticker") for r in records}
    return sorted(t for t in candidates if t not in have)


def _key(env: Path) -> str:
    for line in open(env, encoding="utf-8", errors="ignore"):
        m = re.match(r"^MASSIVE_API_KEY=(.*)$", line.strip())
        if m:
            return m.group(1).strip().strip('"').strip("'")
    raise SystemExit("MASSIVE_API_KEY not found in --env")


def vendor_asof(key: str) -> Callable[[str, str], Optional[dict]]:
    """read(symbol, day) -> the vendor's reference record of `symbol` as of `day`; None when it has none (404).
    Raises on anything else after 4 tries (reported without the URL)."""
    def read(sym: str, day: str) -> Optional[dict]:
        url = f"{BASE}/v3/reference/tickers/{urllib.parse.quote(sym, safe='')}?date={day}"
        for attempt in range(4):
            try:
                req = urllib.request.Request(url, headers={"Authorization": "Bearer " + key,
                                                           "User-Agent": "history-lake/1"})
                with urllib.request.urlopen(req, timeout=30) as r:
                    return json.loads(r.read()).get("results") or None
            except urllib.error.HTTPError as e:
                if e.code == 404:
                    return None
                err = f"HTTP {e.code}"
            except Exception as e:  # noqa: BLE001 - retried, then reported without the URL
                err = type(e).__name__
            time.sleep(1 + 2 * attempt)
        raise RuntimeError(f"reference read failed for {sym} as of {day}: {err}")
    return read


def _ref(res: dict) -> dict:
    return {"name": res.get("name"), "cik": res.get("cik") or None, "composite_figi": res.get("composite_figi") or None,
            "type": res.get("type") or None, "list_date": res.get("list_date") or None}


def holders_doc(candidates: Dict[str, str], read: Callable[[str, str], Optional[dict]], today: str,
                current: Iterable[str] = ()) -> dict:
    """The prior-holder document: one record per candidate asked about. A day the vendor holds no record of is a
    record with no name and no ids (the symbol WAS asked about; a failed read raises and writes nothing). For the
    `current` symbols (no events record) the record of `today` is read too, as `current`: the ids to compare with,
    and its `list_date` a WITNESS of a new listing (never a cut day: CRTO's is 2026-07-29, trading since 2013)."""
    holders = {}
    current = set(current)
    for sym, day in candidates.items():
        holders[sym] = dict(asof=day, **_ref(read(sym, day) or {}))
        if sym in current:
            holders[sym]["current"] = _ref(read(sym, today) or {})
    return {"version": 2, "generated": today,
            "how": "tools/history_lake/series_start.py holders: who held each symbol on the day of its last bar "
                   f"before its current run, per the vendor's reference as of that day. Every symbol dark "
                   f"{HOLDER_MIN_DAYS} days or more before the run is read. identity.holder_says reads a record: "
                   "another company (CIK, or FIGI where a CIK is missing) cuts the symbol; the same company's own "
                   "shares keep its history; a record that cannot say cuts only a symbol dark "
                   f"{identity.DARK_DAYS} days.",
            "holders": holders}


def _index_cut_released(t: str, ident: dict, keep: Dict[str, dict], liquid: Optional[Dict[str, int]]) -> bool:
    """(review of #6233, F8) A published HOLDER / DARK cut (an index's identity block) that today's rules would not
    make: a KEEP entry whose gap (`asof`) lies before the cut's day (the cut drops the bars the KEEP says are the same
    company's: QQQ, DELL ... in the refused 11:20 CT run's indexes), or, with `liquid`, a liquid symbol no "cut"
    verdict covers (both writers skip those). A cut the plan can no longer re-derive is NOT stale by itself: once
    published, the bars that proved it are gone."""
    since = ident.get("since")
    if not (ident.get("cut") and ident.get("proof") in ("holder", "dark") and isinstance(since, str)):
        return False
    k = keep.get(t) or {}
    covers = isinstance(k.get("asof"), str) and k["asof"] < since
    if covers and k.get("verdict") != "cut":
        return True
    return liquid is not None and t in liquid and not (covers and k.get("verdict") == "cut")


def starts(indexes: Dict[str, dict], records: Iterable[dict], holders: Dict[str, dict],
           shipped: Optional[Dict[str, tuple]] = None, doubts: Optional[dict] = None,
           keep: Optional[Dict[str, dict]] = None, liquid: Optional[Dict[str, int]] = None,
           skipped: Optional[List[str]] = None) -> Dict[str, dict]:
    """{symbol: {"since": day, "proof": "events" | "holder" | "dark" | "shipped"}} for every symbol whose own bars
    before its run are another company's: the plans that cut (and hold such bars), and the indexes already published
    cut. `shipped` (`_days` of the table devices hold): a cut there never LEAVES on a doubt or a missing proof; only a
    reviewed keep-list "keep" entry OF THE CURRENT GAP (its `asof` = the last bar before the run) removes it (re-review of #6041: BCC, COHR, IHS, MEME, SUN were correct cuts the
    new rule could only doubt). Such a cut stays at its shipped day with "proof": "shipped". `doubts`: filled.

    `liquid` ({symbol: rank}, identity.liquid_symbols): a HOLDER / DARK cut of a liquid symbol with no reviewed verdict
    of its gap is left out, as both lake writers skip it (review of #6233, F7); `skipped` is filled with them.
    REFUSES (SystemExit) an index carrying a HOLDER / DARK cut the current plan does not make (F8): the refused 11:20 CT
    PROVEN run left such indexes in the local publish/v1/index, and reading them back would re-cut QQQ and the other
    12 the keep list releases."""
    records = list(records)
    keep = identity.load_keep() if keep is None else keep
    out: Dict[str, dict] = {}
    runs = identity.current_runs(indexes, records)
    plans = identity.plan(records, have=indexes.keys(), holders=holders, runs=runs, keep=keep,
                          dark=identity.dark_symbols(indexes, records, runs=runs), doubts=doubts)
    if liquid is not None:
        skip = identity.unreviewed_liquid_cuts(plans, liquid, keep, runs)
        plans = {t: p for t, p in plans.items() if t not in skip}
        if skipped is not None:
            skipped.extend(skip)
    for t, p in plans.items():
        if p["cut"] and any(first < identity.et_midnight(p["since"]) for first, _l in identity._own_spans(indexes[t])):
            since = p["since"]
            ident = indexes[t].get("identity") or {}
            if (identity.EVENTS_RUN_BOUND and not p.get("proof") and not p["segments"] and ident.get("cut")
                    and isinstance(ident.get("since"), str) and ident["since"] < since):
                # (2026-12-27, DD) an events cut a lake writer started at the bars' run (identity._events_cut_day,
                # from the UN-cut indexes it builds): the published index no longer holds the bars before that day,
                # so the run cannot be re-derived here. The index's day is the lake's: the table states the same
                since = ident["since"]
            out[t] = {"since": since, "proof": p.get("proof") or "events"}
            if p["segments"]:
                out[t]["from"] = p["segments"][0]["from"]      # the lake stitches a predecessor in from this day
    stale = sorted(t for t, doc in indexes.items() if _index_cut_released(t, doc.get("identity") or {}, keep, liquid))
    if stale:
        raise SystemExit(f"REFUSED: {len(stale)} index(es) carry a HOLDER / DARK cut the keep list releases or no "
                         "verdict covers (a refused or older proven publish wrote them; regenerate only over a clean "
                         "run's indexes): " + " ".join(stale[:20]) + (" ..." if len(stale) > 20 else ""))
    for t, doc in indexes.items():
        ident = doc.get("identity") or {}
        if t not in out and ident.get("cut") and isinstance(ident.get("since"), str):
            out[t] = {"since": ident["since"], "proof": ident.get("proof") or "events"}
            if ident.get("stitched"):
                out[t]["from"] = ident["stitched"][0]["from"]
    for t, (since, frm) in (shipped or {}).items():
        k = keep.get(t)
        reviewed = (k is not None and k.get("verdict") != "cut" and t in runs
                    and k.get("asof") == identity.et_day_of(runs[t]["last"]))
        if t in out or reviewed:
            continue                  # still cut, or a KEEP of THIS gap (its asof the last bar before the run) releases it
        out[t] = {"since": since, "proof": "shipped"}
        if frm < since:
            out[t]["from"] = frm
    return dict(sorted(out.items()))


#: The newest version the server's history term can carry (bars_series_start.MAX_VERSION, 2 x 49 + 1 units).
MAX_VERSION = 49


def table_doc(found: Dict[str, dict], today: str, version: int = 2, rolled_back=(), retired=()) -> dict:
    by_day: Dict[str, List[str]] = {}
    for t, s in found.items():
        by_day.setdefault(s["since"], []).append(t)
    n = {k: sum(1 for s in found.values() if s["proof"] == k) for k in ("events", "holder", "dark")}
    held = sum(1 for s in found.values() if s["proof"] == "shipped")
    if held:
        n["shipped"] = held                            # shipped cuts no proof removed (`starts`)
    stitched: Dict[str, List[str]] = {}
    for t, s in found.items():
        if s.get("from") and s["from"] < s["since"]:
            stitched.setdefault(s["from"], []).append(t)
    if not 1 <= int(version) <= MAX_VERSION:
        raise SystemExit(f"table version {version} is outside 1..{MAX_VERSION} (the server's history term)")
    return {"version": int(version), "rolled_back": sorted({int(v) for v in rolled_back}), "generated": today,
            "how": "tools/history_lake/series_start.py table over the lake's indexes, the vendor's ticker events and "
                   "prior_holders.json: the first day of each symbol's current company, for the symbols an EARLIER "
                   "company's bars sit under (identity.py: the events name the other company, or the symbol was "
                   f"dark {identity.DARK_DAYS} days before the run, or a prior-holder record names another company). "
                   "Keyed by day, the vendor's spelling (BRK.B), symbols space-separated. Read by "
                   "api/services/bars_series_start.py.",
            "counts": n,
            "start": {d: " ".join(sorted(v)) for d, v in sorted(by_day.items())},
            "stitched_how": "of those, the symbols the lake also STITCHES an earlier symbol of the same company into "
                            "(identity.py STITCH), by the day that stitched series begins: the device holds the "
                            "company's bars from there, so the server never states its own first row as the series' "
                            "start for them.",
            "stitched": {d: " ".join(sorted(v)) for d, v in sorted(stitched.items())},
            "retired": " ".join(sorted(set(retired) - set(found)))}


def _days(doc: dict) -> Dict[str, tuple]:
    """{symbol: (since, from)} of a table document (`from` = `since` unless stitched earlier)."""
    out: Dict[str, tuple] = {}
    for day, syms in (doc.get("start") or {}).items():
        for t in str(syms).split():
            out[t] = (day, day)
    for day, syms in (doc.get("stitched") or {}).items():
        for t in str(syms).split():
            if t in out and day < out[t][1]:
                out[t] = (out[t][0], day)
    return out


def _latest(out: Path) -> dict:
    """The table document with the highest version of the file replaced and the repo's table (the repo's on a tie)."""
    best: dict = {}
    for path in dict.fromkeys((Path(TABLE), Path(out))):
        try:
            doc = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if isinstance(doc, dict) and int(doc.get("version") or 0) > int(best.get("version") or 0):
            best = doc
    return best


def widened(prev: dict, found: Dict[str, dict]):
    """(review of #5949 r2, F4/F5) The symbols that LEAVE the table, and those whose start (`since` or the stitched
    `from`) moves EARLIER: at the same version a device keeps its "whole from" claims at the old start (a short chart)
    and the leaving symbol's history term falls. Either forces the next version."""
    old = _days(prev)
    new = {t: (s["since"], s["from"] if s.get("from") and s["from"] < s["since"] else s["since"]) for t, s in found.items()}
    left = sorted(set(old) - set(new))
    earlier = sorted(t for t in new if t in old and (new[t][0] < old[t][0] or new[t][1] < old[t][1]))
    return left, earlier


def _history(out: Path):
    """(version, rolled_back) a rewrite must keep: the HIGHEST version and EVERY rolled-back version of the file it
    replaces AND of the repo's table (review of #5949, M1: a new --out path, or an --out file behind the repo's table,
    read alone gave version 2 and an empty list). ⚠️ A checkout that is ITSELF behind master is not seen here (both
    files are behind): git's merge and the table rail (`version >= max(rolled_back)`) are what catch that."""
    version, rolled = 2, set()
    for path in dict.fromkeys((Path(out), Path(TABLE))):
        try:
            doc = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if not isinstance(doc, dict):
            continue
        try:
            version = max(version, int(doc.get("version") or 0))
        except (TypeError, ValueError):
            pass
        for v in doc.get("rolled_back") or []:
            try:
                rolled.add(int(v))
            except (TypeError, ValueError):
                continue
    return version, rolled


def _write(path: Path, doc: dict, indent=None) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        f.write(json.dumps(doc, indent=indent, separators=None if indent else (",", ":"), sort_keys=False) + "\n")
    os.replace(tmp, path)


def main(argv: Optional[List[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("what", choices=("holders", "table", "rolled-back"))
    ap.add_argument("--index", type=Path, help="the published v1/index folder (holders, table)")
    ap.add_argument("--events", type=Path, help="ref/ticker_events.jsonl (holders, table)")
    ap.add_argument("--next-version", action="store_true", help="table: write the next version (re-arming after a "
                    "rollback, or a table the devices must take as a newer history)")
    ap.add_argument("--env", type=Path, help="holders: the .env holding MASSIVE_API_KEY")
    ap.add_argument("--out", type=Path, help="write here (default: the file the repo reads)")
    ap.add_argument("--liquid-raw", type=Path, help="table: the vendor minute files (raw/) ranking the liquid names "
                    "whose unreviewed cuts are left out, as the lake writers skip them (required)")
    args = ap.parse_args(argv)
    if args.what == "rolled-back":
        out = args.out or TABLE
        doc = json.loads(out.read_text(encoding="utf-8"))
        version, rolled = _history(out)
        if int(doc.get("version") or 1) < version:
            raise SystemExit(f"{out} is at version {doc.get('version')}, behind version {version} (the repo's table): "
                             "record the rollback on the live version's file")
        doc["rolled_back"] = sorted(rolled | {int(doc.get("version") or 1)})
        _write(out, doc, indent=0)
        print(f"version {doc['version']} recorded as rolled back -> {out}; re-arm with `table --next-version`")
        return 0
    if not args.index or not args.events:
        raise SystemExit(f"{args.what} needs --index and --events")
    if args.what == "table" and not args.liquid_raw:
        raise SystemExit("table needs --liquid-raw (the liquid-name rule the lake writers apply)")
    indexes = read_indexes(args.index)
    records = identity.load_records(args.events)
    today = _dt.date.today().isoformat()
    if args.what == "holders":
        if not args.env:
            raise SystemExit("holders needs --env")
        cands = holder_candidates(indexes, records)
        read = vendor_asof(_key(args.env))
        doc = holders_doc(cands, read, today, current=needs_current(indexes, records, cands))
        runs = identity.current_runs(indexes, records, gap_days=HOLDER_MIN_DAYS)
        n_via = via_reads(doc["holders"], round_trips(indexes, records), read,
                          {t: et_day(r["first"]) for t, r in runs.items()})
        print(f"{n_via} round-trip record(s) read")
        out = args.out or identity.HOLDERS_FILE
        _write(out, doc, indent=1)
        print(f"{len(cands)} symbols asked, {len(doc['holders'])} answered -> {out}")
        return 0
    try:
        liquid = identity.liquid_symbols(args.liquid_raw)
    except identity.LiquidError as e:
        raise SystemExit(str(e)) from None
    out = args.out or TABLE
    prev = _latest(out)
    doubts: Dict[str, dict] = {}
    skipped: List[str] = []
    found = starts(indexes, records, identity.load_holders(), shipped=_days(prev), doubts=doubts, liquid=liquid,
                   skipped=skipped)
    if skipped:
        print(f"{len(skipped)} unreviewed cut(s) of liquid symbols left out (no verdict of their gap): "
              + " ".join(skipped))
    unreviewed = identity.needs_verdict(doubts)
    if unreviewed:
        raise SystemExit(f"REFUSED: {len(unreviewed)} same-name return(s) under a new CIK after {identity.DARK_DAYS}+ "
                         f"dark days, or similar-name one(s) after any gap, have no keep-list verdict (tools/history_lake/same_company_keep.json, keep or "
                         f"\"verdict\": \"cut\", with evidence): " + " ".join(
                             f"{t}(asof {doubts[t]['asof']}, back {doubts[t]['back']})" for t in unreviewed))
    version, rolled = _history(out)
    left, earlier = widened(prev, found)
    bump = args.next_version or bool(left or earlier)
    if bump and not args.next_version:
        print(f"the next version is FORCED: {len(left)} symbol(s) leave the table ({' '.join(left[:10])}), "
              f"{len(earlier)} start(s) move earlier ({' '.join(earlier[:10])}). Ship it only while "
              "BARS_SERIES_START is 1 or unset, NEVER while 0 (2(v+1)+1 then sits above the re-armed 2(v+1): "
              "one more version spent); each version spends one of 49 (docs/runbooks/series-start-arming.md).")
    retired = set(str(prev.get("retired") or "").split()) | set(left)
    doc = table_doc(found, today, version=version + (1 if bump else 0), rolled_back=rolled, retired=retired)
    _write(out, doc, indent=0)
    print(f"{len(found)} symbols {doc['counts']} over {len(doc['start'])} days -> {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

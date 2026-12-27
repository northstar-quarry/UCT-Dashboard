"""Owner ruling 2026-09-30: log the WHOLE options universe, every trading day, from now on.

Massive confirmed (2026-09-30 reply) that it sells no historical option chains, no
greeks, no IV and no open-interest history. The only way this product will ever have
options history -- for IV rank, for BRK-01's history half, for anything that looks back
-- is to record it forward. Every trading day not recorded is lost for good.

WHAT ONE RUN DOES
  1. Walks Massive's universe-wide options snapshot (`/v3/snapshot?type=options`,
     250 contracts a page, cursor-paginated). Measured 2026-09-30 from this box:
     2,018,713 contracts, 6,034 underlyings, 8,075 pages, 13 minutes, 0 errors.
  2. Streams one CSV row per contract into a gzip file on local disk -- never the
     whole chain in memory.
  3. Builds a per-underlying summary in the same pass: contracts, call/put open
     interest, the underlying's price, and one at-the-money IV (the expiry CLOSEST
     to 30 days out within 7-90 days, the strike closest to the underlying; mean of
     call and put IV), with the days-to-expiry it was read at.
     That summary is what an IV rank will read once history exists.
     It also carries the FRONT straddle: the first expiry strictly after the session,
     at the strike closest to the underlying that has a two-sided quote on both legs,
     priced off bid/ask MIDS (the method `implied_move` uses live). Straddle / price
     at a print's pre-print close IS that print's implied move (BRK-10).
  4. Builds the READINGS in the same pass (`_Readings`, see THE READING below): the same
     columns, with the ATM IV and the front straddle taken from contracts that can carry them.
     Every reader uses this file; the summary of step 3 is kept beside it, unchanged.
  5. Uploads the files plus a manifest to R2 (the DATA_SYNC_* bucket the store
     backups use) under `options_log/<YYYY>/<YYYY-MM-DD>.*`.

THE READING (2026-12-26, owner's go). The summary's ATM IV takes any contract with an IV at the
strike closest to the price. Measured over the log's first 50 sessions (103 million contracts):
adjusted contracts (UNIT1 delivers 60 shares) gave UNIT an IV of 201% beside 84-97% on its own
options, and most names were read off contracts with no real quote, so 301 names sat at IV rank 100
on 2026-12-24 (5 with the reading). The reading is one call and one put at the same strike and expiry:
  * ordinary contracts only (`polygon_options.is_standard_contract`);
  * both with a two-sided quote, the two spreads together at most PAIR_SPREAD_MAX of the two mids;
  * the strike within NEAR_LOG of the price the pair itself implies (put-call parity), or within
    NEAR_MOVES of the stock's own expected move by that expiry (a $1.20 stock has no nearer strike);
  * that implied price within FORWARD_MAX of the recorded one, or one that at least AGREE_STRIKES other
    strikes of the expiry imply too, within AGREE_WITHIN. A takeover target pinned at $327 whose stale
    quotes imply $251 at one strike and $301 at another is not a reading; a stock that reported after
    the close is (ADBE, 2026-12-09: its options stopped at 16:00 around $209, every strike saying so,
    and the price recorded at 16:30 was $196);
  * the expiry closest to 30 days out within 7-90 that has such a pair, at the strike where the call
    and the put cost most nearly the same.
  The IV is worked out from the pair's own two mids (`pair_iv`), never the vendor's per-contract IV:
  against names whose tight quotes settle the answer, a false one-day jump of 25% went from 0.69% of
  readings to 0.07%. A name with no such pair has NO reading that day: about 2,580 of 6,110 names are
  read on a day and 2,372 were ranked on 2026-12-24 (5,885 before), 95% of the 500 with the most open
  interest among them.

⛔ A PARTIAL RUN SAYS SO. A run that hit its time budget or lost pages still uploads
what it has, and the manifest carries `complete: false` with the reason. A day's file
is never silently short.
⛔ THE SUMMARY IS NEVER OVERWRITTEN BY A READING. `catch_up_readings` writes only a readings file a
session lacks, so going back to the old reading is reading the old file.
⛔ HEAVY, SO NEVER ON WEB. It runs from the terminal-next-monitor cron (`--once
options-log`), never on the member-facing web pod.
⛔ DARK behind `OPTIONS_UNIVERSE_LOG_ENABLED` (read per call, unset = OFF).
"""
from __future__ import annotations

import csv
import datetime as _dt
import gzip
import io
import json
import math
import os
import re
import shutil
import tempfile
import time
from typing import Callable, Iterable, Optional
from zoneinfo import ZoneInfo

FLAG = "OPTIONS_UNIVERSE_LOG_ENABLED"
BASE = "https://api.massive.com"
PAGE_LIMIT = 250
TIME_BUDGET_S = 40 * 60          # measured 13 min; 3x headroom before calling it partial
PAGE_RETRIES = 3
KEY_PREFIX = "options_log"
#: The ATM read takes the expiry closest to ATM_DTE_TARGET within [MIN, MAX].
#: First run (2026-09-30) used a fixed 20-45 day window and found an ATM IV for only
#: 687 of 6,034 underlyings: most names list monthlies only, and that day the
#: monthlies sat at 16 and 51 days. "Closest to 30" is the standard constant-maturity
#: read, and the DTE travels with the number so two days are comparable.
ATM_DTE_MIN, ATM_DTE_MAX, ATM_DTE_TARGET = 7, 90, 30
#: THE READING's limits (see the module docstring; each measured over the first 50 sessions).
PAIR_SPREAD_MAX = 0.50           # (call ask - bid + put ask - bid) / (call mid + put mid)
NEAR_LOG = 0.10                  # |ln(strike / the price the pair implies)|
NEAR_MOVES = 0.60                # or this many of the stock's own expected moves to that expiry
FORWARD_MAX = 0.06               # |the price the pair implies / the recorded price - 1|
AGREE_STRIKES, AGREE_WITHIN = 2, 0.02   # or this many other strikes of the expiry imply that price too
#: The interest rate in the parity and the discounting. A reading barely depends on it: one whole
#: point either way moves a 30-day IV by about a thousandth of itself.
RATE = 0.04
#: The IV search's ends, a fraction a year. An answer at an end is no answer.
IV_LO, IV_HI = 0.005, 20.0
#: Sessions one evening's catch-up may rebuild (about a minute each).
READINGS_CATCH_UP = 3

_ET = ZoneInfo("America/New_York")

CONTRACT_FIELDS = ("contract", "underlying", "expiration", "strike", "type",
                   "open_interest", "iv", "delta", "gamma", "theta", "vega",
                   "bid", "ask", "last", "volume", "vwap", "underlying_price")
UNDERLYING_FIELDS = ("underlying", "contracts", "call_oi", "put_oi", "underlying_price",
                     "atm_iv", "atm_expiration", "atm_strike", "atm_dte",
                     "front_expiration", "front_dte", "front_strike", "front_straddle")
#: The readings file: the same columns, and the spread of the pair the ATM IV was read from. THE COLUMN IS THE
#: FILE'S RULE (`research/iv_history.summary_rule`), so it is written for every row, blank where there is no reading.
READING_FIELDS = UNDERLYING_FIELDS + ("atm_spread",)


def is_enabled() -> bool:
    return os.environ.get(FLAG, "0").strip().lower() in ("1", "true", "yes", "on")


def _num(v):
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def _mid(bid, ask):
    """Bid/ask mid, or None unless the quote is two-sided (bid > 0, ask >= bid)."""
    if bid is None or ask is None or bid <= 0 or ask < bid:
        return None
    return (bid + ask) / 2.0


def contract_row(x: dict) -> Optional[dict]:
    """One snapshot record -> one CSV row, or None when it names no contract."""
    d = x.get("details") or {}
    occ = d.get("ticker") or x.get("ticker")
    if not occ:
        return None
    g = x.get("greeks") or {}
    q = x.get("last_quote") or {}
    t = x.get("last_trade") or {}
    day = x.get("day") or {}
    u = x.get("underlying_asset") or {}
    return {
        "contract": occ, "underlying": u.get("ticker"),
        "expiration": d.get("expiration_date"), "strike": _num(d.get("strike_price")),
        "type": d.get("contract_type"), "open_interest": _num(x.get("open_interest")),
        "iv": _num(x.get("implied_volatility")), "delta": _num(g.get("delta")),
        "gamma": _num(g.get("gamma")), "theta": _num(g.get("theta")),
        "vega": _num(g.get("vega")), "bid": _num(q.get("bid")), "ask": _num(q.get("ask")),
        "last": _num(t.get("price")), "volume": _num(day.get("volume")),
        "vwap": _num(day.get("vwap")), "underlying_price": _num(u.get("price")),
    }


class _Summary:
    """Per-underlying running totals, built in the same pass as the rows."""

    def __init__(self, session: _dt.date):
        self.session = session
        self.by: dict[str, dict] = {}

    def add(self, row: dict) -> None:
        und = row.get("underlying")
        if not und:
            return
        s = self.by.setdefault(und, {"contracts": 0, "call_oi": 0, "put_oi": 0,
                                     "underlying_price": None, "_atm": {},
                                     "_front_exp": None, "_front": {}})
        s["contracts"] += 1
        oi = row.get("open_interest") or 0
        if row.get("type") == "call":
            s["call_oi"] += oi
        elif row.get("type") == "put":
            s["put_oi"] += oi
        if row.get("underlying_price") is not None:
            s["underlying_price"] = row["underlying_price"]
        if row.get("strike") is None or not row.get("expiration"):
            return
        try:
            dte = (_dt.date.fromisoformat(row["expiration"]) - self.session).days
        except ValueError:
            return
        if not self._reads(row):
            return
        self._add_front(s, row, dte)
        self._add_atm(s, row, dte)

    def _reads(self, row: dict) -> bool:
        """Whether a contract may carry the ATM IV or the front straddle: in the summary, every one."""
        return True

    def _add_atm(self, s: dict, row: dict, dte: int) -> None:
        if row.get("iv") is not None and ATM_DTE_MIN <= dte <= ATM_DTE_MAX:
            s["_atm"].setdefault((row["expiration"], row["strike"]), []).append(row["iv"])

    @staticmethod
    def _add_front(s: dict, row: dict, dte: int) -> None:
        """Keep only the FRONT expiry's legs (first expiry strictly after the session)."""
        if dte < 1 or row.get("type") not in ("call", "put"):
            return
        exp = row["expiration"]
        if s["_front_exp"] is None or exp < s["_front_exp"]:
            s["_front_exp"], s["_front"] = exp, {}
        if exp != s["_front_exp"]:
            return
        m = _mid(row.get("bid"), row.get("ask"))
        if m is not None:
            s["_front"].setdefault(row["strike"], {})[row["type"]] = m

    def _front_row(self, s: dict, px) -> dict:
        out = {"front_expiration": s["_front_exp"], "front_dte": None,
               "front_strike": None, "front_straddle": None}
        if s["_front_exp"] is not None:
            out["front_dte"] = (_dt.date.fromisoformat(s["_front_exp"]) - self.session).days
        both = [k for k, legs in s["_front"].items() if "call" in legs and "put" in legs]
        if px is not None and both:
            k = min(both, key=lambda k: (abs(k - px), k))
            out["front_strike"] = k
            out["front_straddle"] = round(s["_front"][k]["call"] + s["_front"][k]["put"], 4)
        return out

    def rows(self) -> Iterable[dict]:
        for und in sorted(self.by):
            s = self.by[und]
            px = s["underlying_price"]
            yield {"underlying": und, "contracts": s["contracts"], "call_oi": s["call_oi"],
                   "put_oi": s["put_oi"], "underlying_price": px,
                   **self._atm_row(s, px), **self._front_row(s, px)}

    def _atm_row(self, s: dict, px) -> dict:
        atm_iv = atm_exp = atm_strike = atm_dte = None
        if px is not None and s["_atm"]:
            dte_of = {e: (_dt.date.fromisoformat(e) - self.session).days
                      for e in {e for e, _ in s["_atm"]}}
            # closest to the target; an exact tie takes the NEARER expiry
            chosen = min(dte_of, key=lambda e: (abs(dte_of[e] - ATM_DTE_TARGET), dte_of[e]))
            strikes = [k for e, k in s["_atm"] if e == chosen]
            atm_strike = min(strikes, key=lambda k: abs(k - px))
            ivs = s["_atm"][(chosen, atm_strike)]
            atm_iv, atm_exp, atm_dte = round(sum(ivs) / len(ivs), 6), chosen, dte_of[chosen]
        return {"atm_iv": atm_iv, "atm_expiration": atm_exp, "atm_strike": atm_strike, "atm_dte": atm_dte}


def _straddle_value(forward: float, strike: float, sd: float) -> float:
    """Undiscounted call + put at `strike` for a price of `forward` and a deviation of `sd` (Black-76)."""
    d1 = math.log(forward / strike) / sd + sd / 2
    return forward * math.erf(d1 / math.sqrt(2)) - strike * math.erf((d1 - sd) / math.sqrt(2))


def pair_iv(call_mid: float, put_mid: float, strike: float, dte: int) -> Optional[tuple[float, float]]:
    """`(IV, the price the pair implies)` from one call and one put at the same strike and expiry, or None when their
    prices allow no IV. Parity gives the price (strike + call - put, carried to expiry); the IV is the one at which
    the two together are worth what they cost."""
    if dte <= 0 or strike <= 0:
        return None
    t = dte / 365.0
    grow = math.exp(RATE * t)
    forward, cost = strike + (call_mid - put_mid) * grow, (call_mid + put_mid) * grow
    if forward <= 0 or cost <= abs(forward - strike) * 1.0001:
        return None
    root, lo, hi = math.sqrt(t), IV_LO, IV_HI
    if not _straddle_value(forward, strike, lo * root) < cost < _straddle_value(forward, strike, hi * root):
        return None
    for _ in range(48):
        mid = (lo + hi) / 2
        if _straddle_value(forward, strike, mid * root) < cost:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2, forward


class _Readings(_Summary):
    """THE READING (module docstring): the summary's row for every name, with the ATM IV and the front straddle
    taken from ordinary contracts with usable quotes near the price. Contract and open-interest totals still
    count everything listed, exactly as the summary does."""

    def __init__(self, session: _dt.date):
        super().__init__(session)
        from api.services.polygon_options import is_standard_contract
        self._standard = is_standard_contract

    def _reads(self, row: dict) -> bool:
        return self._standard(row.get("contract"))

    def _add_atm(self, s: dict, row: dict, dte: int) -> None:
        px, k, side = row.get("underlying_price"), row["strike"], row.get("type")
        if not ATM_DTE_MIN <= dte <= ATM_DTE_MAX or side not in ("call", "put") or not px:
            return
        bid, ask = row.get("bid"), row.get("ask")
        # half to twice the price holds every strike the rule can take; the rest is only memory
        if _mid(bid, ask) is None or not px / 2 <= k <= px * 2:
            return
        s["_atm"].setdefault(row["expiration"], {}).setdefault(k, {}).setdefault(side, (bid, ask))

    @staticmethod
    def _pairs(strikes: dict, dte: int) -> list:
        """One expiry's usable pairs, `(strike, call mid, put mid, spread, the price it implies)`, the one whose call
        and put cost most nearly the same first: that is the strike the price sits on."""
        out, grow = [], math.exp(RATE * dte / 365.0)
        for k, legs in strikes.items():
            if len(legs) < 2:
                continue
            (cb, ca), (pb, pa) = legs["call"], legs["put"]
            c, p = (cb + ca) / 2.0, (pb + pa) / 2.0
            spread = ((ca - cb) + (pa - pb)) / (c + p)
            if spread <= PAIR_SPREAD_MAX:
                out.append((k, c, p, spread, k + (c - p) * grow))
        return sorted(out, key=lambda r: (round(abs(r[1] - r[2]), 6), r[0]))

    @staticmethod
    def _reading(pair: tuple, pairs: list, dte: int, px: float) -> Optional[float]:
        """The IV of one usable pair, or None when it is not near the money or implies a price nothing else does."""
        k, c, p, _spread, implied = pair
        got = pair_iv(c, p, k, dte)
        if got is None:
            return None
        away = abs(math.log(k / implied))
        if away > NEAR_LOG and away > NEAR_MOVES * got[0] * math.sqrt(dte / 365.0):
            return None
        if abs(implied / px - 1) > FORWARD_MAX:
            same = sum(r[0] != k and abs(r[4] / implied - 1) <= AGREE_WITHIN for r in pairs)
            if same < AGREE_STRIKES:
                return None
        return got[0]

    def _atm_row(self, s: dict, px) -> dict:
        out = {"atm_iv": None, "atm_expiration": None, "atm_strike": None, "atm_dte": None, "atm_spread": None}
        if not px:
            return out
        dte_of = {e: (_dt.date.fromisoformat(e) - self.session).days for e in s["_atm"]}
        # closest to the target first; an exact tie takes the NEARER expiry
        for exp in sorted(dte_of, key=lambda e: (abs(dte_of[e] - ATM_DTE_TARGET), dte_of[e])):
            pairs = self._pairs(s["_atm"][exp], dte_of[exp])
            for pair in pairs:
                iv = self._reading(pair, pairs, dte_of[exp], px)
                if iv is not None:
                    return {"atm_iv": round(iv, 6), "atm_expiration": exp, "atm_strike": pair[0],
                            "atm_dte": dte_of[exp], "atm_spread": round(pair[3], 4)}
        return out


def walk(get: Callable[[str], dict], api_key: str, *, budget_s: float = TIME_BUDGET_S,
         clock: Callable[[], float] = time.monotonic):
    """Yield every contract record; the LAST thing yielded is the walk's own receipt:
    `{"_receipt": {pages, complete, reason}}`. The cursor's own query is kept and
    only the key is appended (passing params= would replace it -- measured on the
    GEX walk 2026-09-29)."""
    url = f"{BASE}/v3/snapshot?type=options&limit={PAGE_LIMIT}&apiKey={api_key}"
    t0, pages, reason = clock(), 0, None
    while url:
        if clock() - t0 > budget_s:
            reason = f"time budget {int(budget_s)}s reached after {pages} pages"
            break
        body = None
        for attempt in range(PAGE_RETRIES):
            try:
                body = get(url)
                break
            except Exception as e:  # noqa: BLE001 -- retried, then named in the receipt
                last = f"{type(e).__name__}: {e}"
                time.sleep(min(2 ** attempt, 5))
        if body is None:
            reason = f"page {pages + 1} failed {PAGE_RETRIES}x ({last})"
            break
        pages += 1
        for rec in body.get("results") or []:
            yield rec
        nxt = body.get("next_url")
        url = f"{nxt}&apiKey={api_key}" if nxt else None
    yield {"_receipt": {"pages": pages, "complete": reason is None and url is None,
                        "reason": reason}}


def resummarize(contracts_gz_path: str, session: _dt.date, out_gz_path: str) -> int:
    """Rebuild the per-underlying summary FROM a stored contracts file -- the full
    record is the authority, so a summary rule can change without losing a day.
    Returns the number of underlyings written."""
    return _write_rows(_replay(contracts_gz_path, _Summary(session)), UNDERLYING_FIELDS, out_gz_path)


def build_readings(contracts_gz_path: str, session: _dt.date, out_gz_path: str) -> int:
    """The readings file (`_Readings`) FROM a stored contracts file, row for row what the evening's own pass writes.
    Returns the number of underlyings written."""
    return _write_rows(_replay(contracts_gz_path, _Readings(session)), READING_FIELDS, out_gz_path)


def _write_rows(summary: _Summary, fields: tuple, out_gz_path: str) -> int:
    n = 0
    with gzip.open(out_gz_path, "wt", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=fields)
        w.writeheader()
        for row in summary.rows():
            w.writerow(row)
            n += 1
    return n


def _replay(contracts_gz_path: str, summary: _Summary) -> _Summary:
    """Feed a stored contracts file to `summary`, each row as the evening's own pass handed it over."""
    num = ("strike", "open_interest", "iv", "underlying_price", "bid", "ask")
    with gzip.open(contracts_gz_path, "rt", newline="", encoding="utf-8") as fh:
        for r in csv.DictReader(fh):
            for k in num:
                v = r.get(k)
                # a whole number comes back as int, so a rebuilt summary is
                # byte-identical to one written in the original pass
                r[k] = None if v in (None, "") else (float(v) if "." in v or "e" in v.lower() else int(v))
            summary.add(r)
    return summary


def catch_up_readings(*, list_keys: Callable[[], list], download: Callable[[str, str], None],
                      upload: Callable[[str, str, str], None], limit: int = READINGS_CATCH_UP,
                      workdir: Optional[str] = None) -> dict:
    """Write the readings file of each logged session that lacks one, newest first, at most `limit` a run. A session
    that has one is never touched, and nothing else is ever written: the summary beside it stays as recorded. A
    failed session is named, never skipped silently."""
    keys = set(list_keys())
    lacking = sorted((m.group(1) for k in keys for m in [_CONTRACTS_KEY.match(k)]
                      if m and keys_for(_dt.date.fromisoformat(m.group(1)))["readings"] not in keys), reverse=True)
    built, failed = [], []
    for d in lacking[:limit]:
        session = _dt.date.fromisoformat(d)
        names = keys_for(session)
        tmp = tempfile.mkdtemp(prefix="options_readings_", dir=workdir)
        try:
            src, out = os.path.join(tmp, "contracts.csv.gz"), os.path.join(tmp, "readings.csv.gz")
            download(names["contracts"], src)
            n = build_readings(src, session, out)
            upload(out, names["readings"], "application/gzip")
            built.append({"session": d, "underlyings": n})
        except Exception as e:  # noqa: BLE001 -- named in the receipt
            failed.append({"session": d, "error": f"{type(e).__name__}: {e}"})
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
    return {"built": built, "failed": failed, "pending": max(0, len(lacking) - limit)}


def run_catch_up_readings(limit: int = READINGS_CATCH_UP) -> dict:
    """`catch_up_readings` over the production log (R2)."""
    from api import flow_backup
    client, bucket = flow_backup._r2_client(), flow_backup._bucket()
    if client is None or not bucket:
        raise RuntimeError("DATA_SYNC_* R2 credentials are not set on this service")

    def list_keys():
        return [o["Key"] for page in client.get_paginator("list_objects_v2").paginate(
            Bucket=bucket, Prefix=f"{KEY_PREFIX}/") for o in page.get("Contents") or []]
    return catch_up_readings(list_keys=list_keys, upload=_r2_upload, limit=limit,
                             download=lambda key, path: client.download_file(bucket, key, path))


_CONTRACTS_KEY = re.compile(rf"^{KEY_PREFIX}/\d{{4}}/(\d{{4}}-\d{{2}}-\d{{2}})\.contracts\.csv\.gz$")


def keys_for(session: _dt.date) -> dict:
    base = f"{KEY_PREFIX}/{session.year}/{session.isoformat()}"
    return {"contracts": f"{base}.contracts.csv.gz", "underlyings": f"{base}.underlyings.csv.gz",
            "readings": f"{base}.readings.csv.gz", "manifest": f"{base}.manifest.json"}


def run(*, now: Optional[_dt.datetime] = None, get=None, upload=None, api_key: Optional[str] = None,
        workdir: Optional[str] = None) -> dict:
    """One day's log. Returns the manifest (also uploaded). Never raises on a vendor
    failure -- that is a partial manifest; raises only on missing configuration."""
    from api.services import session_calendar

    now = now or _dt.datetime.now(_ET)
    session = now.astimezone(_ET).date()
    if not session_calendar.is_trading_day(session):
        return {"session": session.isoformat(), "skipped": "not a trading day"}
    api_key = api_key or os.environ.get("MASSIVE_API_KEY")
    if not api_key:
        raise RuntimeError("MASSIVE_API_KEY is not set on this service")
    if get is None:
        import httpx
        client = httpx.Client(timeout=60)

        def get(url):
            r = client.get(url)
            r.raise_for_status()
            return r.json()
    if upload is None:
        upload = _r2_upload

    started = time.time()
    tmp = workdir or tempfile.mkdtemp(prefix="options_log_")
    c_path = os.path.join(tmp, "contracts.csv.gz")
    u_path = os.path.join(tmp, "underlyings.csv.gz")
    r_path = os.path.join(tmp, "readings.csv.gz")
    summary, readings = _Summary(session), _Readings(session)
    n = with_iv = 0
    receipt = {"pages": 0, "complete": False, "reason": "walk did not finish"}
    with gzip.open(c_path, "wt", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=CONTRACT_FIELDS)
        w.writeheader()
        for rec in walk(get, api_key):
            if "_receipt" in rec:
                receipt = rec["_receipt"]
                continue
            row = contract_row(rec)
            if row is None:
                continue
            w.writerow(row)
            summary.add(row)
            readings.add(row)
            n += 1
            with_iv += row["iv"] is not None
    n_und = _write_rows(summary, UNDERLYING_FIELDS, u_path)
    _write_rows(readings, READING_FIELDS, r_path)
    keys = keys_for(session)
    manifest = {
        "session": session.isoformat(), "contracts": n, "underlyings": n_und,
        "with_iv": with_iv, "pages": receipt["pages"], "complete": receipt["complete"],
        "reason": receipt["reason"], "seconds": round(time.time() - started, 1),
        "bytes": {"contracts": os.path.getsize(c_path), "underlyings": os.path.getsize(u_path),
                  "readings": os.path.getsize(r_path)},
        "keys": keys, "source": "Massive /v3/snapshot?type=options",
    }
    upload(c_path, keys["contracts"], "application/gzip")
    upload(u_path, keys["underlyings"], "application/gzip")
    upload(r_path, keys["readings"], "application/gzip")
    m_path = os.path.join(tmp, "manifest.json")
    with open(m_path, "w", encoding="utf-8") as fh:
        json.dump(manifest, fh, indent=1)
    upload(m_path, keys["manifest"], "application/json")
    for p in (c_path, u_path, r_path, m_path):
        try:
            os.remove(p)
        except OSError:
            pass
    return manifest


def _r2_upload(path: str, key: str, content_type: str) -> None:
    from api import flow_backup
    client, bucket = flow_backup._r2_client(), flow_backup._bucket()
    if client is None or not bucket:
        raise RuntimeError("DATA_SYNC_* R2 credentials are not set on this service")
    client.upload_file(path, bucket, key, ExtraArgs={"ContentType": content_type})


def receipt_text(m: dict) -> tuple[str, str, bool]:
    """(title, body, alert) for the monitor's post."""
    if m.get("skipped"):
        return ("Options log: skipped", f"{m['session']}: {m['skipped']}.", False)
    mb = m["bytes"]["contracts"] / 1e6
    body = (f"{m['session']}: {m['contracts']:,} contracts across {m['underlyings']:,} underlyings "
            f"({m['with_iv']:,} with IV), {m['pages']:,} pages in {m['seconds']:.0f}s, "
            f"{mb:.0f} MB compressed -> `{m['keys']['contracts']}`.")
    if not m["complete"]:
        return ("Options log: PARTIAL", body + f" Incomplete: {m['reason']}.", True)
    return ("Options log: recorded", body, False)


def readings_text(rec: dict) -> tuple[str, bool]:
    """(sentence, alert) for the evening's catch-up; no sentence when no session lacked its readings."""
    parts = []
    if rec["built"]:
        parts.append("Readings rebuilt for " + ", ".join(b["session"] for b in rec["built"]) + ".")
    if rec["failed"]:
        parts.append("Readings FAILED for " + "; ".join(f"{f['session']}: {f['error']}" for f in rec["failed"]) + ".")
    if rec["pending"]:
        parts.append(f"{rec['pending']} more session(s) still lack them.")
    return " ".join(parts), bool(rec["failed"])

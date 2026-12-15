"""The second source: each company's quarterly sales as it filed them with the SEC.

EDGAR's XBRL "frames" answer one line item for one period for EVERY company at once, so the whole
market is checked with a few dozen public-domain reads (licensing register T-83), none of them
metered. Read in web's jobs process, ahead of the earnings pack; `earnings_intel` reads what is held.

⛔ It confirms; it does not correct, with THREE exceptions (`repair`, `slips`, and in `mark` a figure
the feed printed rounded, which takes the filed figure it is a rounding of). A bank's or an insurer's headline
sales are not its XBRL "revenues", and a spin-off's history is refiled, so a figure that differs is not
thereby wrong. A quarter is marked only where the two agree. The exception is a figure the feed
placed twice: two neighbouring quarters with the same sales to the dollar are one quarter's figure
copied (MMC, XOM), so at least one of them is wrong whatever the definitions. The other is a
quarter tenfold off both its neighbours: definitions differ by percents, a unit slip by thousands.
"""
from __future__ import annotations

import logging
import time
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from api.services import fundamentals_snapshot_store as snap_store

_log = logging.getLogger(__name__)

_KIND = "earnings_sec_sales"         # symbol -> {"2026-09-30": [sales as filed, ...]}
_ET = ZoneInfo("America/New_York")
_DONE = "earnings_sec_done"          # "*" -> the day of the last whole read
KEEP_DAYS = 120
QUARTERS, RECENT = 13, 3             # three years once a week; the newest three quarters every night
AGREE = 0.01                         # a figure is the same within a percent
_NEAR_DAYS = 12                      # two sources' dates for one quarter's end

TAGS = ("RevenueFromContractWithCustomerExcludingAssessedTax", "Revenues",
        "RevenueFromContractWithCustomerIncludingAssessedTax", "RevenuesNetOfInterestExpense")
_URL = "https://data.sec.gov/api/xbrl/frames/us-gaap/{tag}/USD/{period}.json"
_EPS_URL = "https://data.sec.gov/api/xbrl/frames/us-gaap/{tag}/USD-per-shares/{period}.json"
_EPS_KIND = "earnings_sec_eps"        # symbol -> {"2026-09-30": [diluted EPS as filed, ...]}
EPS_TAGS = ("EarningsPerShareDiluted", "EarningsPerShareBasicAndDiluted")
EPS_CENT = 0.005                      # one filed EPS figure is the shown one to the cent
EPS_FIX = 0.05                        # a filed figure this close (and within 5%) replaces the shown one
EPS_PENNIES = 0.02                    # or this close, whatever the size (NHTC: -$0.0448 shown, -$0.05 filed)
_Q4_KIND = "earnings_sec_eps_q4"      # symbol -> {"2026-09-30": the year's diluted EPS less its three quarters'}
Q4_AGREE = (0.02, 0.03)               # the year less three quarters is the shown fourth quarter: 2c, or 3%
Q4_WRONG = (0.10, 0.25)               # further than this (10c and 25%) the shown figure is another figure


def _frame(tag: str, period: str, url: str = _URL) -> list[dict]:
    """One line item, one period, every filer; [] where nobody has filed it."""
    from api.services.fundamentals_pit import sec_client
    try:
        return sec_client.get_json(url.format(tag=tag, period=period)).get("data") or []
    except Exception as e:  # noqa: BLE001 -- a frame that cannot be read confirms nothing
        _log.debug("SEC frame %s %s: %s", tag, period, e)
        return []


def _periods(today: date, count: int) -> tuple[list[str], list[str]]:
    """(the last `count` finished calendar quarters, the years they touch), as EDGAR names them."""
    y, q = today.year, (today.month - 1) // 3 + 1
    quarters = []
    for _ in range(count):
        y, q = (y, q - 1) if q > 1 else (y - 1, 4)
        quarters.append(f"CY{y}Q{q}")
    return quarters, sorted({p[:6] for p in quarters}, reverse=True)


def _days(a: str, b: str) -> int:
    return (date.fromisoformat(b) - date.fromisoformat(a)).days


def quarters_of(rows: list[dict]) -> dict[int, dict[str, float]]:
    """{company: {quarter end: sales}} from one tag's frames. A fourth quarter is hardly ever filed
    on its own: it is the year less the three quarters inside it."""
    out: dict = {}
    years = []
    for r in rows:
        try:
            cik, start, end, v = int(r["cik"]), r["start"], r["end"], float(r["val"])
            n = _days(start, end)
        except (KeyError, TypeError, ValueError):
            continue
        if 75 <= n <= 110:
            out.setdefault(cik, {})[end] = v
        elif 340 <= n <= 380:
            years.append((cik, start, end, v))
    for cik, start, end, v in years:
        inside = {e: x for e, x in out.get(cik, {}).items() if start < e < end and _days(e, end) > 60}
        if len(inside) == 3 and not any(abs(_days(e, end)) <= _NEAR_DAYS for e in out[cik]):
            out[cik][end] = v - sum(inside.values())
    return out


def refresh(today: date | None = None, frame=_frame, tickers=None) -> dict:
    """Read the frames and keep each company's. The whole three years weekly, else the newest quarters.

    Once per New York day, not once per 20 hours: a read late one evening (a deploy restarts the pack)
    must not skip the next evening's. Measured 2026-12-13: Friday's read ran after a 22:30 ET deploy,
    Saturday's 18:00 pass came 19 hours later and was skipped, and the EPS store, new that night, stayed
    empty for every company (BAC's $1.20 stood against the $1.21 filed). A store read before the filed
    EPS were kept reads the whole three years once, so they are there for every quarter shown."""
    today = today or datetime.now(_ET).date()
    done = snap_store.get(_DONE, "*")
    if done and done[0].get("day") == today.isoformat() and done[0].get("q4"):
        return {"skipped": True}       # a read before the fourth quarters were kept reads once more (2026-12-15)
    whole = (not done or not done[0].get("eps")
             or done[0].get("whole", "") <= (today - timedelta(days=7)).isoformat())
    quarters, years = _periods(today, QUARTERS)
    if not whole:
        # The year is needed for its fourth quarter, and its other three with it.
        quarters, years = quarters[:RECENT + 2], years[:2]
    if tickers is None:
        from api.services.fundamentals_pit import sec_client
        tickers = sec_client.company_tickers()
    by_cik: dict = {}
    for tag in TAGS:
        rows = [r for p in quarters + years for r in frame(tag, p)]
        for cik, ends in quarters_of(rows).items():
            for end, v in ends.items():
                vals = by_cik.setdefault(cik, {}).setdefault(end, [])
                if v not in vals:
                    vals.append(v)
    if len(by_cik) < 1000:
        return {"companies": len(by_cik), "kept": False}      # the SEC did not answer: hold what we have
    eps = _eps_frames(quarters, frame)
    q4 = _eps_fourths(eps, years, frame)
    n = 0
    floor = (today - timedelta(days=4 * 366)).isoformat()
    for sym, cik in tickers.items():
        e_new = eps.get(int(cik))
        if e_new:
            e_held = snap_store.get(_EPS_KIND, sym)
            e_old = e_held[0] if e_held else {}
            e_merged = {e: v for e, v in {**e_old, **e_new}.items() if e >= floor}
            if e_merged != e_old or (e_held and e_held[1] > 30 * 86400):
                snap_store.put(_EPS_KIND, sym, e_merged, KEEP_DAYS * 86400)
        f_new = q4.get(int(cik))
        if f_new:
            f_held = snap_store.get(_Q4_KIND, sym)
            f_old = f_held[0] if f_held else {}
            f_merged = {e: v for e, v in {**f_old, **f_new}.items() if e >= floor}
            if f_merged != f_old or (f_held and f_held[1] > 30 * 86400):
                snap_store.put(_Q4_KIND, sym, f_merged, KEEP_DAYS * 86400)
        new = by_cik.get(int(cik))
        if not new:
            continue
        held = snap_store.get(_KIND, sym)
        old = held[0] if held else {}
        merged = {e: v for e, v in {**old, **new}.items() if e >= floor}
        if merged and (merged != old or held[1] > 30 * 86400):
            snap_store.put(_KIND, sym, merged, KEEP_DAYS * 86400)
            n += 1
    snap_store.put(_DONE, "*", {"whole": today.isoformat() if whole else done[0].get("whole", ""),
                                "day": today.isoformat(), "eps": True, "q4": True}, KEEP_DAYS * 86400)
    return {"companies": len(by_cik), "kept": True, "changed": n, "whole": whole, "eps_companies": len(eps)}


def _eps_frames(quarters: list[str], frame=_frame) -> dict[int, dict[str, list[float]]]:
    """{company: {quarter end: [diluted EPS as filed]}} for the quarters filed on their own. A fourth
    quarter is not worked out from the year: a per-share figure does not subtract (the shares move)."""
    out: dict = {}
    for tag in EPS_TAGS:
        for p in quarters:
            try:
                rows = frame(tag, p, _EPS_URL)
            except TypeError:            # a frame reader that takes no address (tests): sales only
                return {}
            for r in rows:
                try:
                    cik, n, v = int(r["cik"]), _days(r["start"], r["end"]), float(r["val"])
                except (KeyError, TypeError, ValueError):
                    continue
                if 75 <= n <= 110:
                    vals = out.setdefault(cik, {}).setdefault(r["end"], [])
                    if v not in vals:
                        vals.append(v)
    return out


def _eps_fourths(eps: dict, years: list[str], frame=_frame) -> dict[int, dict[str, float]]:
    """{company: {fourth quarter's end: the year's diluted EPS less its three filed quarters'}}.

    Not a filed figure: shares move through a year, so it is a few cents from the true one and is used
    only to check (`check_fourth`). GENC's FY2026 Q4 (2026-12-15): the year $1.20, its quarters $0.23,
    $0.26 and $0.39, so about $0.32; the feed showed -$0.65 (the year less its year-to-date figures)."""
    out: dict = {}
    for tag in EPS_TAGS:
        for p in years:
            try:
                rows = frame(tag, p, _EPS_URL)
            except TypeError:
                return {}
            for r in rows:
                try:
                    cik, start, end, v = int(r["cik"]), r["start"], r["end"], float(r["val"])
                    n = _days(start, end)
                except (KeyError, TypeError, ValueError):
                    continue
                if not 340 <= n <= 380:
                    continue
                have = eps.get(cik) or {}
                inside = {e: x for e, x in have.items() if start < e < end and _days(e, end) > 60}
                if len(inside) != 3 or any(len(set(x)) != 1 for x in inside.values()):
                    continue
                if any(abs(_days(e, end)) <= _NEAR_DAYS for e in have):
                    continue                       # the fourth quarter was filed on its own
                out.setdefault(cik, {})[end] = round(v - sum(x[0] for x in inside.values()), 4)
    return out


def check_fourth(sym: str, quarters: list) -> None:
    """A fourth quarter's GAAP EPS against the year less its three quarters, in place.

    Close (2c or 3%): `eps_filed_checked: "sec-year"`. Far (10c and 25%) where the record's three
    quarters of that year are the filed ones to the cent or two (no split, no other share between them):
    the shown figure is replaced by the year less the quarters, `eps_gaap_source: "sec-year"`, and the
    analysts' figure with it where the feed gave the same wrong figure for both (GENC: -$0.65 twice)."""
    held = snap_store.get(_Q4_KIND, sym)
    fourths = held[0] if held and isinstance(held[0], dict) else {}
    if not fourths:
        return
    e_held = snap_store.get(_EPS_KIND, sym)
    filed = e_held[0] if e_held and isinstance(e_held[0], dict) else {}
    for q in quarters:
        end = str(q.get("period_end") or "")[:10]
        if not q.get("reported") or len(end) < 10:
            continue
        approx = next((v for e, v in fourths.items() if abs(_days(e, end)) <= _NEAR_DAYS), None)
        field = "eps_gaap" if q.get("eps_gaap") is not None else (
            "eps_actual" if str(q.get("eps_basis") or "").startswith("gaap") else None)
        if approx is None or not field or q.get(field) is None:
            continue
        shown, off = q[field], abs(q[field] - approx)
        if off <= max(Q4_AGREE[0], Q4_AGREE[1] * abs(approx)):
            q["eps_filed_checked"] = q.get("eps_filed_checked") or "sec-year"
            continue
        three = _year_matches(q, quarters, filed)
        if off <= max(Q4_WRONG[0], Q4_WRONG[1] * abs(approx)) or not three or not _plainly_other(shown, approx, three):
            continue
        q[field] = round(approx, 2)
        q["eps_gaap_source" if field == "eps_gaap" else "eps_source"] = "sec-year"
        q["eps_filed_checked"] = "sec-year"
        _remargin(q, quarters, approx)
        if field == "eps_gaap" and q.get("eps_actual") is not None and abs(q["eps_actual"] - shown) < 1e-9:
            q["eps_actual"], q["eps_source"] = round(approx, 2), "sec-year"
            q.pop("eps_note", None)


def _remargin(q: dict, quarters: list, eps: float) -> None:
    """The quarter's net margin from the corrected EPS, where the feed's came from the same wrong profit
    (GENC's FY2026 Q4: -34.0% shown, about +16.7%), and the two changes against a year that move with it.
    No shares or no sales: the margin is not shown rather than shown wrong."""
    old = q.get("net_margin_pct")
    shares, rev = q.get("shares_diluted"), q.get("revenue_actual")
    new = round(eps * shares / rev * 100, 2) if shares and rev and rev > 0 else None
    q["net_margin_pct"] = new
    if q.get("net_margin_delta_pp") is not None:
        q["net_margin_delta_pp"] = None if new is None or old is None else round(q["net_margin_delta_pp"] + new - old, 2)
    end = str(q.get("period_end") or "")[:10]
    for r in quarters:
        e = str(r.get("period_end") or "")[:10]
        if len(e) == 10 and len(end) == 10 and abs(_days(end, e) - 365) <= _NEAR_DAYS and r.get("net_margin_delta_pp") is not None:
            r["net_margin_delta_pp"] = None if new is None or old is None or r.get("net_margin_pct") is None \
                else round(r["net_margin_pct"] - new, 2)


def _year_matches(q: dict, quarters: list, filed: dict) -> list:
    """The three quarters before `q` as filed, where the record shows them so (2c each); [] otherwise."""
    end = str(q.get("period_end") or "")[:10]
    before = [r for r in quarters if r.get("reported") and 30 < _days(str(r.get("period_end") or "")[:10], end) < 300]
    if len(before) != 3:
        return []
    out = []
    for r in before:
        shown = r.get("eps_gaap") if r.get("eps_gaap") is not None else (
            r.get("eps_actual") if str(r.get("eps_basis") or "").startswith("gaap") else None)
        vals = _filed(filed, str(r.get("period_end") or "")[:10])
        if shown is None or not vals:
            return []
        near = min(vals, key=lambda v: abs(v - shown))
        if abs(near - shown) > EPS_PENNIES + 1e-9:
            return []
        out.append(near)
    return out


def _plainly_other(shown: float, approx: float, three: list) -> bool:
    """The year less its quarters is trusted only where per-share figures add up: the three quarters
    and it all one sign and it the size of them (half to twice their mean); the shown figure is then
    another figure where it is the other sign, or not that size. The 2026-12-15 replay over the pack:
    without this, 256 fourth quarters moved, most where a merger or an issue moved the shares (DJT's
    2024: the year less its quarters +$1.45 for a loss)."""
    mean = sum(three) / 3
    if mean == 0 or not all(x * mean > 0 for x in three) or approx * mean <= 0:
        return False
    if not 0.5 <= approx / mean <= 2:
        return False
    return shown * mean <= 0 or not 0.5 <= shown / mean <= 2


def mark_eps(sym: str, quarters: list) -> None:
    """Each quarter's GAAP diluted EPS against the figure the company filed for it, in place.

    Equal to the cent: `eps_filed_checked: "sec"`. A cent or a few off (BAC's FY2026 Q2: $1.20 shown,
    $1.21 filed): the filed figure is shown, `eps_gaap_source: "sec"`. GAAP diluted EPS has one
    definition, so the filing settles it; but only that close (two cents, or five within 5%): further
    is another share class, an ADS, or a split since, and the quarter is left as it is, unmarked.
    Measured 2026-12-11 over the pack: 9,798 quarters agree, ~350 a few cents off, 858 left. Where the
    record's EPS is the GAAP one (no consensus basis), `eps_actual` is what is compared."""
    check_fourth(sym, quarters)
    held = snap_store.get(_EPS_KIND, sym)
    ends = held[0] if held and isinstance(held[0], dict) else {}
    if not ends:
        return
    _fill_newest_gaap(ends, quarters)
    for q in quarters:
        end = str(q.get("period_end") or "")[:10]
        field = "eps_gaap" if q.get("eps_gaap") is not None else (
            "eps_actual" if str(q.get("eps_basis") or "").startswith("gaap") else None)
        if not field or len(end) < 10 or not q.get("reported"):
            continue
        shown = q[field]
        vals = _filed(ends, end)
        if not vals:
            continue
        near = min(vals, key=lambda v: abs(v - shown))
        if abs(near - shown) <= EPS_CENT:
            q["eps_filed_checked"] = "sec"
        elif len({round(v, 2) for v in vals}) == 1 and (abs(near - shown) <= EPS_PENNIES + 1e-9 or (
                abs(near - shown) <= EPS_FIX and abs(near - shown) <= 0.05 * max(abs(near), abs(shown)))):
            q[field] = near
            q["eps_gaap_source" if field == "eps_gaap" else "eps_source"] = "sec"
            q["eps_filed_checked"] = "sec"


def _fill_newest_gaap(ends: dict, quarters: list) -> None:
    """The newest reported quarter's GAAP diluted EPS, where the feed has none yet, from the filing.

    The vendor's statements land days or weeks after the report; until then the quarter showed the
    comparable EPS alone. SKY's FY2027 Q2 (2026-12-13): adjusted $0.95 shown, the GAAP $0.97 its
    10-Q and release both state was missing. Only where the record carries a GAAP line for its other
    quarters (the company has one), the filing states one figure, and that figure is the size of the
    quarter before's: within 5x, or a dollar (another share class, BRK-A's, is thousands off)."""
    reported = [q for q in quarters if q.get("reported")]
    if not reported:
        return
    q = reported[0]
    end = str(q.get("period_end") or "")[:10]
    if q.get("eps_gaap") is not None or str(q.get("eps_basis") or "").startswith("gaap") or len(end) < 10:
        return
    before = next((r["eps_gaap"] for r in reported[1:] if r.get("eps_gaap") is not None), None)
    vals = {round(v, 2) for v in _filed(ends, end)}
    if before is None or len(vals) != 1:
        return
    v = vals.pop()
    if abs(v - before) > 1.0 and not (abs(before) * 0.2 <= abs(v) <= abs(before) * 5):
        return
    q["eps_gaap"] = v
    q["eps_gaap_source"] = "sec"
    q["eps_filed_checked"] = "sec"


def _filed(ends: dict, end: str) -> list:
    return [v for e, vals in ends.items() if abs(_days(e, end)) <= _NEAR_DAYS for v in vals if v]


def fill(sym: str, quarters: list) -> None:
    """A reported quarter showing no sales takes the figure the company filed for it, in place
    (`revenue_source: "sec"`). SKY's FY2027 Q2 (2026-12-12): the feed carried its EPS and no sales,
    while its 10-Q filed $727.0M. Only one figure: where the filed revenue lines disagree, which is
    the company's sales is not settled here. Never a quarter blanked on purpose (`revenue_note`),
    and never a figure five times off every quarter shown beside it (a unit slip)."""
    held = snap_store.get(_KIND, sym)
    ends = held[0] if held and isinstance(held[0], dict) else {}
    if not ends:
        return
    shown = [q["revenue_actual"] for q in quarters if q.get("revenue_actual")]
    for q in quarters:
        end = str(q.get("period_end") or "")[:10]
        if q.get("revenue_actual") is not None or q.get("revenue_note") or not q.get("reported") or len(end) < 10:
            continue
        vals = sorted({v for v in _filed(ends, end) if v > 0})
        if not vals or vals[-1] > vals[0] * (1 + AGREE):
            continue
        if shown and not any(0.2 <= vals[0] / s <= 5 for s in shown):
            continue
        q["revenue_actual"] = vals[0]
        q["revenue_source"] = "sec"


def newest(sym: str, quarters: list, cal, today: date | None = None) -> dict | None:
    """The quarter after the record's newest that the company has filed and the feed has not carried
    yet, as a reported row: its sales and diluted EPS as filed (`source: "sec"`, GAAP basis). SKY,
    2026-12-12: its 10-Q for the quarter to 2026-09-26 was filed, the feed's row for it had no sales and
    then dropped out, and the table ended a quarter early. Only the one quarter next after the newest
    (never a gap), filed within 200 days, placed on the company's own fiscal calendar, one figure per
    line, and never sales five times off the quarters beside it."""
    if cal is None or not quarters:
        return None
    top = str(quarters[0].get("period_end") or "")[:10]
    if len(top) < 10:
        return None
    sales = (snap_store.get(_KIND, sym) or [{}])[0] or {}
    eps = (snap_store.get(_EPS_KIND, sym) or [{}])[0] or {}
    today_iso = (today or date.today()).isoformat()
    ends = sorted({e for e in list(sales) + list(eps) if 45 < _days(top, e) <= 120 and _days(e, today_iso) <= 200})
    if not ends:
        return None
    end = ends[-1]
    rv = sorted({v for v in _filed(sales, end) if v > 0})
    rev = rv[0] if rv and rv[-1] <= rv[0] * (1 + AGREE) else None
    shown = [q["revenue_actual"] for q in quarters[:4] if q.get("revenue_actual")]
    if rev is not None and shown and not any(0.2 <= rev / s <= 5 for s in shown):
        rev = None
    ev = sorted({round(v, 4) for v in _filed(eps, end)})
    eps_v = ev[0] if len(ev) == 1 else None
    if rev is None and eps_v is None:
        return None
    placed = cal.resolve(end) or {}
    key = (placed.get("fiscal_year"), placed.get("fiscal_quarter"))
    if not all(key) or any((q.get("fiscal_year"), q.get("fiscal_quarter")) == key for q in quarters):
        return None
    return {"fiscal_year": key[0], "fiscal_quarter": key[1], "period_end": end, "reported": True,
            "report_date": None, "eps_actual": eps_v, "revenue_actual": rev, "eps_estimate": None,
            "revenue_estimate": None, "eps_basis": "gaap", "source": "sec", "revenue_source": "sec",
            "eps_source": "sec"}


def repair(sym: str, quarters: list) -> None:
    """A quarter whose sales repeat its neighbour's to the dollar takes the figure it filed, in place.

    Only where the filing says which of the two is the copy: the SEC's figure for one disagrees with
    the repeat and the other's does not (it agrees, or there is none). Either both or neither
    disagreeing leaves both as they are. The filed figure taken is the one nearest the repeat (a
    company files more than one revenue line), within half or double of it."""
    held = snap_store.get(_KIND, sym)
    ends = held[0] if held and isinstance(held[0], dict) else {}
    if not ends:
        return
    for a, b in zip(quarters, quarters[1:]):
        rev = a.get("revenue_actual")
        if not rev or abs(rev) < 1e6 or rev != b.get("revenue_actual"):
            continue
        off = []
        for q in (a, b):
            end = str(q.get("period_end") or "")[:10]
            vals = _filed(ends, end) if len(end) == 10 else []
            if vals and not any(abs(rev / v - 1) <= AGREE for v in vals):
                near = [v for v in vals if 0.5 <= v / rev <= 2.0]
                if near:
                    off.append((q, min(near, key=lambda v: abs(v / rev - 1))))
        if len(off) == 1:
            q, v = off[0]
            q["revenue_actual"] = v
            q["revenue_source"] = "sec"


SLIP = 10                            # a business does not jump tenfold for one quarter and back
_IMPOSSIBLE, _IMPOSSIBLE_FLOOR = 100, 1e9


def slips(sym: str, quarters: list, filed: bool = True) -> None:
    """A quarter whose sales jump `SLIP`-fold or more from BOTH neighbouring quarters and back is a
    unit or currency slip in the feed (MTRI's $2.06B between two $1.3M quarters), not a quarter.

    Definitions differ by percents, never tenfold, so where the company filed the quarter and every
    figure it filed is in line with the neighbours (within 3x) and none with the feed's, the filed
    figure is taken. With no filing, a jump UP of a hundredfold to a billion or more is blanked: it
    cannot be read in either direction, and a biotech's milestone quarter (BBIO $211M between $2M
    quarters) stays below both lines. A drop is never blanked: the quarters around it may be the
    slip (ENIC's pesos). Neighbours that disagree with each other leave everything as it is.
    `filed=False` (figures converted into dollars) reads no filing."""
    held = snap_store.get(_KIND, sym) if filed else None
    ends = held[0] if held and isinstance(held[0], dict) else {}
    for i in range(1, len(quarters) - 1):
        q = quarters[i]
        rev = q.get("revenue_actual")
        a, b = quarters[i - 1].get("revenue_actual"), quarters[i + 1].get("revenue_actual")
        if not rev or not a or not b or rev < 0 or a < 0 or b < 0 or max(a, b) > 3 * min(a, b):
            continue
        up = rev >= SLIP * max(a, b)
        if not up and rev * SLIP > min(a, b):
            continue
        end = str(q.get("period_end") or "")[:10]
        vals = [v for v in (_filed(ends, end) if ends and len(end) == 10 else []) if v > 0]
        if vals:
            if all(min(a, b) / 3 <= v <= 3 * max(a, b) for v in vals):
                q["revenue_actual"] = min(vals, key=lambda v: abs(v / ((a + b) / 2) - 1))
                q["revenue_source"] = "sec"
        elif rev >= _IMPOSSIBLE * max(a, b) and rev >= _IMPOSSIBLE_FLOOR:
            q["revenue_actual"] = None
            q["revenue_note"] = "feed_unit_slip"


def repeated(a: dict, b: dict) -> bool:
    """`a`'s sales repeat the quarter before's (`b`) to the dollar, which no business does. Sales rounded
    to millions can repeat (AGO: $199M twice, two real quarters), so below a billion it takes the EPS
    repeating too (MMC's $6,863M twice was one quarter placed twice)."""
    rev = a.get("revenue_actual")
    return bool(rev) and abs(rev) >= 1e6 and rev == b.get("revenue_actual") and (
        abs(rev) >= 1e9 or (a.get("eps_actual") is not None and a.get("eps_actual") == b.get("eps_actual")))


YEAR_AGREE = 0.005                  # a year's four quarters add up to its filed sales within half a percent


def _year_says(q: dict, quarters: list, annual: list | None) -> bool:
    """`q`'s sales are its year's: the four quarters of its fiscal year in the record add up to the
    year's reported sales. INTU's FY2026 Q4 ($21,448M less nine months, $17,094M) is $4,354M, the
    same to the million as its next quarter, and both are real."""
    fy = q.get("fiscal_year")
    year = [a.get("revenue") for a in annual or [] if a.get("fiscal_year") == fy and not a.get("estimate")]
    four = {x.get("fiscal_quarter"): x.get("revenue_actual") for x in quarters if x.get("fiscal_year") == fy}
    if not fy or not year or not year[0] or sorted(four) != [1, 2, 3, 4] or not all(four.values()):
        return False
    return abs(sum(four.values()) / year[0] - 1) <= YEAR_AGREE


def _confirmed(q: dict, quarters: list, annual: list | None, ends: dict) -> bool:
    """`q`'s sales are confirmed: the company filed that figure for the quarter, or its year adds up."""
    rev, end = q.get("revenue_actual"), str(q.get("period_end") or "")[:10]
    vals = _filed(ends, end) if ends and len(end) == 10 else []
    return bool(rev) and (any(abs(rev / v - 1) <= AGREE for v in vals) or _year_says(q, quarters, annual))


def both_real(sym: str, a: dict, b: dict, quarters: list, annual: list | None = None, filed: bool = True) -> bool:
    """Two neighbouring quarters with the same sales that the filings confirm one by one: a coincidence
    of rounding, not one quarter placed twice. Nothing is blanked or held out for them."""
    held = snap_store.get(_KIND, sym) if filed else None
    ends = held[0] if held and isinstance(held[0], dict) else {}
    return _confirmed(a, quarters, annual, ends) and _confirmed(b, quarters, annual, ends)


def repeats(sym: str, quarters: list, filed: bool = True, annual: list | None = None) -> None:
    """A repeat `repair` could not settle from a filing: the copy's sales are blanked
    (`revenue_note: "feed_repeat"`) rather than the company left out of the pack, which made every
    open of it wait on the server and still showed the wrong figure. The copy is the later quarter,
    unless the filing agrees with the later one (then the earlier is the copy). A pair the filings
    confirm quarter by quarter (`both_real`) is two real quarters and is left as it is."""
    held = snap_store.get(_KIND, sym) if filed else None
    ends = held[0] if held and isinstance(held[0], dict) else {}
    for a, b in zip(quarters, quarters[1:]):
        if not repeated(a, b) or both_real(sym, a, b, quarters, annual, filed):
            continue
        rev = a["revenue_actual"]
        end = str(a.get("period_end") or "")[:10]
        vals = _filed(ends, end) if ends and len(end) == 10 else []
        copy = b if any(abs(rev / v - 1) <= AGREE for v in vals) else a
        copy["revenue_actual"] = None
        copy["revenue_note"] = "feed_repeat"


def _zeros(v: float) -> int:
    """How many trailing zeros a whole figure has: 18,500,000,000 has 8."""
    n, z = int(round(abs(v))), 0
    while n and n % 10 == 0 and z < 12:
        n //= 10
        z += 1
    return z


def rounds_to(filed: float, shown: float) -> bool:
    """`shown` is `filed` rounded to the places `shown` keeps (CSCO's $18,500M is its $18,517M,
    BAC's $30,000M its $29,958M): the same figure, less of it. A shown figure of a few thousand
    dollars' precision or less is not a rounding (it is a figure), and neither is one a percent or
    more away ($30.0B is not $29.0B however many zeros it has)."""
    z = _zeros(shown)
    return (z >= 4 and bool(shown) and abs(filed / shown - 1) <= AGREE   # a rounding moves a figure by a percent at most
            and int(round(filed, -z)) == int(round(shown)))


def rounded_from_year(quarters: list, annual: list | None) -> None:
    """A quarter the feed printed rounded that no quarterly filing covers (a fourth quarter: the 10-K
    files the year), in place: its year's reported sales less the year's other three quarters, when
    the figure printed is that rounded (FDX's FY2026 Q4: $25,000M printed, $25,007M by its year)."""
    for q in quarters:
        rev = q.get("revenue_actual")
        if not rev or q.get("revenue_source") or _zeros(rev) < 6:
            continue
        fy = q.get("fiscal_year")
        year = [a.get("revenue") for a in annual or [] if a.get("fiscal_year") == fy and not a.get("estimate")]
        rest = [x.get("revenue_actual") for x in quarters
                if x.get("fiscal_year") == fy and x is not q and x.get("fiscal_quarter") in (1, 2, 3, 4)]
        if not year or not year[0] or len(rest) != 3 or not all(rest):
            continue
        whole = year[0] - sum(rest)
        if whole != rev and rounds_to(whole, rev):
            q["revenue_actual"] = whole
            q["revenue_source"] = "sec_year"


def mark(sym: str, quarters: list) -> None:
    """`sales_checked: "sec"` on every quarter whose sales are the figure the company filed. A quarter
    whose sales are the filed figure rounded (the feed's $18.5B for $18,517M) takes the filed figure.
    One the company filed that no revenue line agrees with carries `sales_filed`, the nearest filed
    figure: flagged with it, never replaced by it (PGR's $22.30B premiums beside $23.19B revenues)."""
    held = snap_store.get(_KIND, sym)
    ends = held[0] if held and isinstance(held[0], dict) else {}
    if not ends:
        return
    for q in quarters:
        rev, end = q.get("revenue_actual"), str(q.get("period_end") or "")[:10]
        if not rev or len(end) < 10:
            continue
        for e, vals in ends.items():
            if abs(_days(e, end)) <= _NEAR_DAYS and any(v and abs(rev / v - 1) <= AGREE for v in vals):
                q["sales_checked"] = "sec"
                exact = {v for v in vals if v and v != rev and rounds_to(v, rev)}
                if len(exact) == 1:          # the feed printed the filed figure rounded: show it whole
                    q["revenue_actual"] = exact.pop()
                    q["revenue_source"] = "sec"
                break
        else:
            # Filed, and no revenue line agrees: a sales definition of the feed's (an insurer's premiums,
            # a lender's net revenue) or an error. Neither is corrected here; the cell is flagged with the
            # filed figure nearest it, so a member sees both and the scorecard counts it as flagged.
            filed = [v for e, vals in ends.items() if abs(_days(e, end)) <= _NEAR_DAYS
                     for v in vals if v and 0.5 <= v / rev <= 2.0]
            if filed:
                q["sales_filed"] = min(filed, key=lambda v: abs(v / rev - 1))

"""Dark Pool big-block intraday alerts — a live Discord ping when a single dark
print is large RELATIVE TO THE NAME: its notional is >= DARKPOOL_BIGBLOCK_PCT_ADV
percent of the ticker's 50-day average daily DOLLAR-volume.

This is SIZE-RELATIVE, unlike the all-time RECORD ping in darkpool_records (a flat
$100M floor). A flat dollar floor misses off-radar mid/small-caps; a %ADV floor
catches "this block is huge for THIS name" — a $4M print on a $30M-ADV ticker
(~13% ADV) fires, while the same $4M on a mega-cap does not.

Fires off the intraday poller (~3 min) on the BIGGEST print per ticker today.
Deduped per (date, ticker): a ticker pings once, then re-pings only if a strictly
larger block lands. Posts to the same channel as the EOD card (darkpool_eod._webhook).

Dark by default: DARKPOOL_BIGBLOCK_ENABLED=1 to arm. Knobs:
  DARKPOOL_BIGBLOCK_PCT_ADV      (default 5.0)  — % of 50d avg daily $-volume
  DARKPOOL_BIGBLOCK_MIN_NOTIONAL (default 4e6)  — absolute floor (matches the
                                                  ingest's $4M off-exchange floor)
  DARKPOOL_BIGBLOCK_MAX_PCT_ADV  (default 400)  — ceiling: above this, a print is a
                                                  creation/NAV/thin-ticker artifact
  DARKPOOL_BIGBLOCK_ETF_MIN_NOTIONAL (default 100e6) — a NON-bond ETF must clear
                                                  this heavier floor to alert (big
                                                  index/broad blocks only). Bond ETFs
                                                  are ALWAYS excluded.
  DARKPOOL_BIGBLOCK_EQUITY_ONLY  (default 0)    — 1 = hard-exclude EVERY ETF
  DARKPOOL_BIGBLOCK_COALESCE_MIN (default 15)   — batch new blocks into ONE embed
                                                  per N-minute window (0 = post every
                                                  poll, the legacy behavior)
  DARKPOOL_BIGBLOCK_EXC_CAP      (default 10)   — max Exceptional rows rendered
  DARKPOOL_BIGBLOCK_HEAVY_CAP    (default 8)    — max Heavy rows rendered
  DARKPOOL_BIGBLOCK_CLOSE_PCT    (default 90)   — a ticker is tagged `close` when at
                                                  least this % of its dark notional
                                                  printed at or after 16:00 ET

Coalescing: the poller detects blocks every ~3 min but only posts a single tiered
embed once the window has elapsed since the last post — so a busy session gets ~one
embed per 15 min, not one per poll. New blocks queue in the alerts table (posted_at
IS NULL) between posts; a manual /bigblock-scan forces an immediate flush.
"""
from __future__ import annotations

import json
import logging
import os
import sqlite3
import threading
import urllib.request
from datetime import datetime, timedelta, timezone

log = logging.getLogger("darkpool_bigblock")
_UA = "UCT-Massive/1.0 (+https://uctintelligence.com)"
# Serializes the coalesced flush so two overlapping polls (HOT + WARM, or a manual
# scan racing a poll) can't double-post. The web pod is a single uvicorn process
# (see CLAUDE.md), so an in-process lock fully covers it.
_flush_lock = threading.Lock()


def _enabled() -> bool:
    return os.getenv("DARKPOOL_BIGBLOCK_ENABLED", "0") == "1"


def _pct_floor() -> float:
    try:
        return float(os.getenv("DARKPOOL_BIGBLOCK_PCT_ADV", "5"))
    except (TypeError, ValueError):
        return 5.0


def _min_notional() -> float:
    try:
        return float(os.getenv("DARKPOOL_BIGBLOCK_MIN_NOTIONAL", "4e6"))
    except (TypeError, ValueError):
        return 4e6


def _coalesce_min() -> float:
    """Minutes to batch new blocks into ONE embed. The live poller detects blocks
    every ~3 min but only posts a coalesced embed once this window has elapsed since
    the last post — so a busy session gets ~one embed per window, not one per poll.
    0 = post every poll (legacy behavior)."""
    try:
        return float(os.getenv("DARKPOOL_BIGBLOCK_COALESCE_MIN", "15"))
    except (TypeError, ValueError):
        return 15.0


def _equity_only() -> bool:
    # OFF by default now: equities always alert; NON-bond ETFs alert only when
    # HEAVY (>= _etf_min_notional) — so big broad/index blocks (VOO, GLD, SPY) show
    # but the fund/NAV noise doesn't. Bond ETFs are ALWAYS excluded regardless.
    # Set 1 to hard-exclude every ETF (equities only).
    return os.getenv("DARKPOOL_BIGBLOCK_EQUITY_ONLY", "0") == "1"


def _etf_min_notional() -> float:
    # A NON-bond ETF must clear this much heavier notional floor than an equity to
    # alert — an index/broad ETF block is only interesting when it's genuinely big.
    try:
        return float(os.getenv("DARKPOOL_BIGBLOCK_ETF_MIN_NOTIONAL", "100e6"))
    except (TypeError, ValueError):
        return 100e6


def _max_pct() -> float:
    # Sanity ceiling: a single print above this % of avg daily volume is almost
    # always a creation/NAV/thin-new-ticker artifact, not a real trade.
    try:
        return float(os.getenv("DARKPOOL_BIGBLOCK_MAX_PCT_ADV", "400"))
    except (TypeError, ValueError):
        return 400.0


# Empirical dark-pool ETF/fund universe (every ticker BBS labels ETF/Fund in the
# dark-pool tape). NETWORK-FREE — so ETF exclusion works even when FMP is down.
# Superset of the aggregator's category sets; catches the style/intl/CLO stragglers
# (EFV, SCZ, JAAA, SPYG, HGER, MBB, GOOGM…) FMP would otherwise be the only guard on.
_KNOWN_DARK_ETFS = {
    "ACLO", "AGG", "ARCP", "ARMS", "AVDV", "BAI", "BCI", "BHYB", "BIL", "BKGI",
    "BKLC", "BKLN", "BND", "BNDX", "BSV", "CGBL", "CGCB", "CGCV", "CGGO", "CGMM",
    "CORB", "CWB", "DFIS", "DIAL", "DRAM", "EEM", "EFA", "EFV", "EMB", "EUFN",
    "EVLN", "EWJ", "EWY", "EWZ", "FLJP", "FLKR", "FLUD", "FLXR", "FTSM", "FXI",
    "FXY", "GDX", "GGUS", "GLD", "GMUB", "GOOGM", "GOOGN", "GSEU", "GSID", "GSLC",
    "GSUS", "GVUS", "HEFA", "HELO", "HGER", "HYG", "IAGG", "IBDY", "IBIT", "IEF",
    "IEFA", "IEMG", "IGIB", "IGLB", "IGSB", "IHI", "IJH", "IUSB", "IVV", "IWF",
    "IWM", "IWY", "IYR", "IYW", "JAAA", "JBND", "JCPB", "JIVE", "JMST", "JMUB",
    "JPST", "KRE", "KWEB", "LQD", "MBB", "MMIT", "MUB", "MYCH", "NSCI", "PAUG",
    "PICK", "PMBS", "PSQ", "PYLD", "QID", "QLD", "QQQ", "RECS", "SCHD", "SCHF",
    "SCHI", "SCHP", "SCHR", "SCHX", "SCMB", "SCZ", "SEIE", "SGOV", "SH", "SHV",
    "SHYG", "SKHY", "SLV", "SMBS", "SMCIP", "SNXX", "SOXQ", "SPAB", "SPHY", "SPMB",
    "SPSB", "SPSM", "SPY", "SPYG", "SPYM", "SRLN", "SSO", "SUSB", "TAXS", "TLT",
    "TLTW", "TUSI", "UAE", "USHY", "USO", "UUP", "VCLT", "VCRB", "VEU", "VGIT",
    "VGSR", "VOO", "VT", "VTEB", "VTEI", "VTV", "VUG", "VXUS", "WCMI", "XBB",
    "XCCC", "XLB", "XLC", "XLE", "XLF", "XLP", "XLU", "XLY", "XME",
}


def _is_etf(ticker: str) -> bool:
    """ETF/fund detection, resilient to FMP being unavailable. Order: (1) the
    network-free static dark-pool ETF set + the aggregator's own fund categories +
    the shared override, then (2) FMP isEtf for anything new. Fail-OPEN only when
    ALL are silent (unknown → treated as equity, never suppress a real block)."""
    tk = (ticker or "").upper()
    if not tk:
        return False
    if tk in _KNOWN_DARK_ETFS:
        return True
    try:
        from api.darkpool_eod import _ETF_CATS, _ETF_OVERRIDE
        from api.darkpool_aggregator import classify_ticker
        if tk in _ETF_OVERRIDE or classify_ticker(tk, 0, 1) in _ETF_CATS:
            return True
    except Exception:
        pass
    try:
        from api.darkpool_eod import _ticker_meta
        return (_ticker_meta(tk) or {}).get("isEtf") is True
    except Exception:
        return False


# Bond/muni/income/CLO funds the aggregator's BOND_ETFS set misses (seen in the
# BBS dark tape). These are ALWAYS excluded — no size floor lets them back in.
_BOND_DARK_ETFS = {
    "JAAA", "JMUB", "GMUB", "SUSB", "IGLB", "IGSB", "IBDY", "PMBS", "MBB", "VCLT",
    "SCMB", "JBND", "JMST", "CGCB", "BKLN", "SRLN", "BAI", "JCPB", "PAUG", "TLTW",
    "CORB", "XBB", "SKHY", "VCRB", "SMBS", "SPMB", "SPHY", "CWB", "EVLN", "SEIE",
    "DIAL", "VTEI",
}


def _is_bond_etf(ticker: str) -> bool:
    """Bond/muni/income fund — ALWAYS excluded (owner: 'don't care about bond
    ETFs'), no matter how heavy. Network-free: static straggler set + the
    aggregator's Bond ETFs category + its BOND_ETFS set."""
    tk = (ticker or "").upper()
    if not tk:
        return False
    if tk in _BOND_DARK_ETFS:
        return True
    try:
        from api.darkpool_aggregator import classify_ticker, BOND_ETFS
        return tk in BOND_ETFS or classify_ticker(tk, 0, 1) == "Bond ETFs"
    except Exception:
        return False


def _conn():
    from api.darkpool_db import DB_PATH
    return sqlite3.connect(DB_PATH, timeout=15)


def _ensure_table():
    c = _conn()
    try:
        c.execute("""
            CREATE TABLE IF NOT EXISTS darkpool_bigblock_alerts (
                date       TEXT NOT NULL,
                ticker     TEXT NOT NULL,
                notional   REAL NOT NULL,
                pct_adv    REAL,
                price      REAL,
                alerted_at TEXT,
                PRIMARY KEY (date, ticker)
            )
        """)
        # Migrations for the coalescing queue: is_etf (so a flush can rebuild the
        # ETF split without re-classifying) + posted_at (NULL = detected but not
        # yet in a posted embed; timestamped once it lands in one).
        cols = {r[1] for r in c.execute(
            "PRAGMA table_info(darkpool_bigblock_alerts)").fetchall()}
        if "is_etf" not in cols:
            c.execute("ALTER TABLE darkpool_bigblock_alerts ADD COLUMN is_etf INTEGER DEFAULT 0")
        for col, decl in (("lo", "REAL"), ("hi", "REAL"), ("prints", "INTEGER"),
                          ("t0", "INTEGER"), ("t1", "INTEGER"), ("close_pct", "REAL")):
            if col not in cols:
                c.execute(f"ALTER TABLE darkpool_bigblock_alerts ADD COLUMN {col} {decl}")
        if "posted_at" not in cols:
            c.execute("ALTER TABLE darkpool_bigblock_alerts ADD COLUMN posted_at TEXT")
            # Rows that predate coalescing were ALREADY alerted (one-per-print), so
            # stamp them posted — otherwise the first flush would treat the whole
            # day's history as pending and dump it in one catch-up embed.
            c.execute("UPDATE darkpool_bigblock_alerts SET posted_at=alerted_at "
                      "WHERE posted_at IS NULL")
        c.commit()
    finally:
        c.close()


def pct_adv(notional, price, avg50_shares) -> float | None:
    """A single print's notional as a % of the 50-day avg daily $-volume:
    shares_in_print / avg_daily_shares * 100. None when inputs can't support it."""
    try:
        n = float(notional or 0)
        px = float(price or 0)
        av = float(avg50_shares or 0)
    except (TypeError, ValueError):
        return None
    if n <= 0 or px <= 0 or av <= 0:
        return None
    return (n / px) / av * 100.0


# ── where a block printed: price range, session window, at/after-close share ──
# Added 2026-12-20. The card used to show one bare last-trade price, which cannot
# tell an index-rebalance cross from genuine session accumulation. On 12/18/2026
# (December quad-witching) 164 of 207 alerted names put 90%+ of their notional
# through at or after the 16:00 close, and 69 of them crossed at a SINGLE price
# with zero spread (ODFL: 18 prints, every one at $168.94, 16:00-16:32). Without
# this context the card called that "Exceptional, 246% ADV".
_CLOSE_MIN = 16 * 60          # 16:00 ET, minutes past midnight


def _close_pct_floor() -> float:
    try:
        return float(os.getenv("DARKPOOL_BIGBLOCK_CLOSE_PCT", "90"))
    except (TypeError, ValueError):
        return 90.0


def parse_clock(ts) -> int | None:
    """Minutes past midnight from a dark print's `timestamp`.

    ⚠️ TRAP: that column is 12-HOUR TEXT ("4:00:01 PM"), so SQL MIN()/MAX() sort it
    LEXICOGRAPHICALLY and return nonsense — on real data MIN gave "10:09:36 AM" and
    MAX gave "9:30:23 AM" for the same ticker. Every first/last/window figure MUST
    parse through here and never aggregate the raw column. Same family as the
    M/D/YYYY lexicographic trap on `date` (see darkpool_db.get_stats)."""
    if not ts:
        return None
    s = str(ts).strip().upper()
    for fmt in ("%I:%M:%S %p", "%I:%M %p", "%H:%M:%S", "%H:%M"):
        try:
            t = datetime.strptime(s, fmt)
        except ValueError:
            continue
        return t.hour * 60 + t.minute
    return None


def print_context(source: str, date: str | None = None,
                  tickers=None) -> dict:
    """Per-ticker shape of a session's dark prints, keyed by UPPER ticker:
    {lo, hi, prints, t0, t1, close_pct}. `source` is a fixed internal literal
    (darkpool_today / darkpool_trades) — never user input."""
    want = {(t or "").upper() for t in (tickers or []) if t}
    c = _conn()
    try:
        if date:
            rows = c.execute(
                f"SELECT ticker, price, timestamp, notional FROM {source} WHERE date=?",
                (date,)).fetchall()
        else:
            rows = c.execute(
                f"SELECT ticker, price, timestamp, notional FROM {source}").fetchall()
    finally:
        c.close()
    out: dict = {}
    for tk, px, ts, ntl in rows:
        tk = (tk or "").upper()
        if not tk or px is None or (want and tk not in want):
            continue
        try:
            px = float(px)
        except (TypeError, ValueError):
            continue
        d = out.get(tk)
        if d is None:
            d = out[tk] = {"lo": px, "hi": px, "prints": 0, "t0": None, "t1": None,
                           "_ntl": 0.0, "_close": 0.0}
        d["lo"] = min(d["lo"], px)
        d["hi"] = max(d["hi"], px)
        d["prints"] += 1
        n = float(ntl or 0)
        d["_ntl"] += n
        m = parse_clock(ts)
        if m is not None:
            d["t0"] = m if d["t0"] is None else min(d["t0"], m)
            d["t1"] = m if d["t1"] is None else max(d["t1"], m)
            if m >= _CLOSE_MIN:
                d["_close"] += n
    for d in out.values():
        d["close_pct"] = round(100.0 * d["_close"] / d["_ntl"], 1) if d["_ntl"] else 0.0
        d.pop("_ntl")
        d.pop("_close")
    return out


def _attach_context(source: str, date: str | None, events: list) -> None:
    """Fill each event's print context and persist it on its alert row, so a later
    coalesced flush renders the same figures without re-reading the source table.
    Fail-soft: the card degrades to the bare price if this can't run."""
    if not events:
        return
    try:
        ctx = print_context(source, date, [e.get("ticker") for e in events])
    except Exception:  # noqa: BLE001
        log.warning("[darkpool-bigblock] print context unavailable", exc_info=True)
        return
    c = _conn()
    try:
        for e in events:
            d = ctx.get((e.get("ticker") or "").upper())
            if not d:
                continue
            e.update(d)
            c.execute(
                "UPDATE darkpool_bigblock_alerts SET lo=?,hi=?,prints=?,t0=?,t1=?,"
                "close_pct=? WHERE date=? AND ticker=?",
                (d["lo"], d["hi"], d["prints"], d["t0"], d["t1"], d["close_pct"],
                 e.get("date"), e.get("ticker")))
        c.commit()
    finally:
        c.close()


# ── the PNG card ──────────────────────────────────────────────────────────
# Owner call 2026-12-20, after three Discord test posts: the monospace code block
# is the wrong container. ~40 usable characters, 8 ANSI colours that cannot reach
# the product gold, and a grey box around every section. This card renders through
# darkpool_eod.render_card, so BOTH dark-pool surfaces share one design language,
# one palette and one font stack. Fewer rows on purpose: a Discord card is a
# glance, and the dashboard holds the rest.
# ⛔ SIZED FOR DISCORD, NOT FOR DISK. Discord shows an inline attachment at 550px
# wide, so the 1150-wide first cut landed as an illegible strip: a few rows deep,
# downscaled 0.48, 15pt type reading as 7pt. Narrower card + bigger type survives
# that. WINDOW is the column that paid for it; `at/after close` already carries
# the timing that matters and the dashboard holds the exact span.
_CARD_W, _CARD_FS = 820, 1.3
# An ALERT shows a handful of names; the dashboard holds the session.
_CARD_SINGLES, _CARD_ETFS, _CARD_MAX = 4, 3, 6
_CARD_COLS = [
    ("ticker", "TICKER", 62, "l"), ("notional", "NOTIONAL", 240, "r"),
    ("pctadv", "% ADV", 318, "r"), ("where", "WHERE", 516, "r"),
    ("prints", "PRINTS", 600, "r"), ("mech", "MECHANISM", 618, "l"),
]
_CARD_EXC, _CARD_HVY, _CARD_ETF = 6, 5, 3


def _card_rows(events: list[dict]) -> list[dict]:
    out = []
    for e in events:
        out.append({
            "t": e.get("ticker"), "n": e.get("notional"),
            "pctADV": e.get("pct_adv") or 0, "isRecord": bool(e.get("_star")),
            "where": _fmt_where(e), "prints": e.get("prints") or 0,
            "window": _fmt_window(e),
            "mech": "at/after close" if e.get("_close") else "",
        })
    return out


def build_card(events: list[dict], records: dict) -> tuple:
    """(png_bytes, caption) for the intraday alert.

    ⛔ NO RESTATEMENT IN THE CAPTION, owner call 2026-12-24. Discord already
    prints "UCT Intelligence · Dark Pool" above the attachment, so a caption
    headed "Unusual dark blocks — intraday" followed by "1 broad ETF/index block
    · $660M" said the same thing a THIRD time before a single number. The caption
    now carries only what a PNG cannot: the link, and the searchable ticker line.
    """
    from api.darkpool_alert_card import render_alert_card
    from api.darkpool_eod import ticker_search_line
    close_floor = _close_pct_floor()
    for e in events:
        rec = records.get((e.get("ticker") or "").upper())
        e["_star"] = bool(rec and (e.get("notional") or 0) >= rec)
        e["_close"] = (e.get("close_pct") or 0) >= close_floor

    by_pct = lambda x: x.get("pct_adv") or 0  # noqa: E731
    shown, ranked, tail = pick_for_card(events)
    entries = []
    for e in shown:
        n = e.get("prints") or 0
        entries.append({
            "ticker": e.get("ticker"), "notional": e.get("notional"),
            "pct_adv": by_pct(e), "star": e.get("_star"),
            "tier_label": "BROAD ETF" if e.get("is_etf") else None,
            "where": _fmt_where(e),
            "prints": f"{n} print{'' if n == 1 else 's'}" if n else "",
            "mech": "at/after close" if e.get("_close") else "intraday",
        })

    closed = [e for e in events if e.get("_close")]
    flat = [e for e in events
            if (e.get("prints") or 0) > 1 and e.get("lo") is not None
            and e.get("hi") is not None and abs(e["hi"] - e["lo"]) < 0.005]
    total = sum((e.get("notional") or 0) for e in events)
    n_close = sum((e.get("notional") or 0) for e in closed)

    note = ""
    if events and len(closed) * 2 >= len(events) and len(closed) >= 3:
        note = (f"{len(closed)} of {len(events)} names put \u2265{close_floor:.0f}% of "
                f"their size through at/after the close")
        if flat:
            note += f", {len(flat)} at one price"
        note += ". Index rebalance, not accumulation."

    png = render_alert_card(entries, _card_date(events), note=note,
                            split=(n_close, total),
                            footer_note="   \u00b7   ".join(tail), kind="BLOCKS")

    # ⛔ NO URL, owner call 2026-12-24. The caption is now ONLY the
    # searchable ticker line, which exists because Discord search
    # cannot read a PNG. Everything else was restatement.
    line = ticker_search_line([e.get("ticker") for e in ranked])
    caption = line if line else ""
    return png, caption


def pick_for_card(events: list[dict]) -> tuple:
    """(shown, ranked, tail_parts) — WHICH names the card draws, in what order,
    and the honest one-line disclosure of whatever did not fit. Pure: no I/O, no
    mutation of `events`, so the selection is unit-testable without a renderer.

    ⛔ A CARD IS NEVER DRAWN EMPTY, 2026-12-29. The tiers pick what the card
    SHOWS, but the ALERT fires at _pct_adv() (5% ADV) — so a poll whose blocks
    were all under 25% ADV built a card with NO ROWS: header, then
    "+1 below 25% ADV · $205M", then a blank panel. V $205M, ECHO $60.5M and
    METAM $45.6M each posted that way on 12/29, and a $205M dark print is the
    opposite of nothing to report. The footer is for a TAIL that did not fit,
    never for the whole alert, so the unused slots fill from `notable` (already
    ranked by %ADV) before anything is folded away.
    """
    by_pct = lambda x: x.get("pct_adv") or 0  # noqa: E731
    singles = sorted([e for e in events if not e.get("is_etf")], key=by_pct, reverse=True)
    etfs = sorted([e for e in events if e.get("is_etf")], key=by_pct, reverse=True)
    loud = [e for e in singles if by_pct(e) >= _HEAVY_PCT]
    notable = [e for e in singles if by_pct(e) < _HEAVY_PCT]
    ranked = loud + etfs + notable

    shown = (loud[:_CARD_SINGLES] + etfs[:_CARD_ETFS])[:_CARD_MAX]
    if len(shown) < _CARD_MAX:
        shown = shown + notable[:_CARD_MAX - len(shown)]

    # ⚠️ The footer counts WHAT WAS NOT DRAWN, never what a tier holds. The old
    # count read `len(loud) - len(loud[:4])`, which missed the `[:_CARD_MAX]`
    # truncation (4 loud + 3 ETFs = 7 names, 6 drawn, "+0 more") and filed a
    # sub-25% ETF under "at or above 25% ADV". Split the leftovers by %ADV.
    from api.darkpool_eod import _fmt_n
    drawn = {id(e) for e in shown}
    rest = [e for e in ranked if id(e) not in drawn]
    above = [e for e in rest if by_pct(e) >= _HEAVY_PCT]
    below = [e for e in rest if by_pct(e) < _HEAVY_PCT]
    tail = []
    if above:
        tail.append(f"+{len(above)} more at or above {_HEAVY_PCT:.0f}% ADV")
    if below:
        tail.append(f"+{len(below)} below {_HEAVY_PCT:.0f}% ADV "
                    f"\u00b7 {_fmt_n(sum((e.get('notional') or 0) for e in below))}")
    return shown, ranked, tail


def _card_date(events: list[dict]) -> str:
    """`December 18, 2026 · blocks through 16:32 ET` — the session and how far the
    tape runs, from the events themselves so a backfill card dates itself right."""
    # ⚠️ COMPACT ON PURPOSE. Title + subtitle + date share one line and the card
    # is 820 wide, so "December 23, 2026" ran off the edge. Mon-name + day fits.
    from datetime import datetime
    day = next((e.get("date") for e in events if e.get("date")), "")
    txt = ""
    if day:
        try:
            txt = datetime.strptime(str(day).strip(), "%m/%d/%Y").strftime("%b %-d")
        except (ValueError, TypeError):
            try:
                txt = datetime.strptime(str(day).strip(), "%m/%d/%Y").strftime("%b %d")
            except (ValueError, TypeError):
                txt = str(day)
    # ⛔ DATE ONLY, no time. Measured at 820 wide: the title band leaves ~110px
    # after "UCT Intelligence · Blocks", which is about eight characters. The
    # session's last print time goes in the CAPTION, where text is free.
    return txt


def _post_card(png: bytes, caption: str) -> bool:
    """Post the rendered card. The embed stays behind this as a FALLBACK: a card is
    the nicer surface but PIL, a font or an asset can fail, and an alert that does
    not fire is worse than an ugly one."""
    from api.darkpool_eod import _webhook, _post_discord_image
    wh = _webhook()
    if not wh:
        return False
    try:
        ok, _ = _post_discord_image(wh, png, caption, filename="dark_pool_blocks.png")
        return bool(ok)
    except Exception as e:  # noqa: BLE001
        log.warning("[darkpool-bigblock] card post failed: %s", e)
        return False


def _post_embed(embed: dict) -> bool:
    from api.darkpool_eod import _webhook
    wh = _webhook()
    if not wh:
        return False
    data = json.dumps({
        "embeds": [embed],
        "username": "UCT Intelligence · Dark Pool",
        "allowed_mentions": {"parse": []},
    }).encode("utf-8")
    req = urllib.request.Request(
        wh, data=data, method="POST",
        headers={"Content-Type": "application/json", "User-Agent": _UA})
    try:
        urllib.request.urlopen(req, timeout=15)
        return True
    except Exception as e:  # noqa: BLE001
        log.warning("[darkpool-bigblock] alert post failed: %s", e)
        return False


def _evaluate(prints: list[tuple]) -> list[dict]:
    """From (ticker, notional, price, date) rows, return the NEW big-block events
    that (a) clear the absolute floor, (b) clear the %ADV floor, and (c) beat any
    prior alert for the same (date, ticker). Dedup is checked BEFORE the avg50
    lookup so an already-alerted ticker costs no Massive call."""
    floor_pct = _pct_floor()
    floor_min = _min_notional()
    max_pct = _max_pct()
    equity_only = _equity_only()
    etf_min = _etf_min_notional()
    _ensure_table()
    from api.darkpool_eod import _daily_stats
    c = _conn()
    events: list[dict] = []
    try:
        now = datetime.utcnow().isoformat()
        for tk, notional, price, date in prints:
            if not tk or not notional or (notional or 0) < floor_min or not date:
                continue
            cur = c.execute(
                "SELECT notional FROM darkpool_bigblock_alerts WHERE date=? AND ticker=?",
                (date, tk)).fetchone()
            if cur is not None and (notional or 0) <= (cur[0] or 0):
                continue  # already pinged this ticker today at >= this size
            avg50 = (_daily_stats(tk) or {}).get("avg50") or 0.0
            pct = pct_adv(notional, price, avg50)
            if pct is None or pct < floor_pct or pct > max_pct:
                continue  # below the floor, or an absurd-%ADV data artifact
            is_etf = _is_etf(tk)
            if is_etf:
                if equity_only:
                    continue  # hard-exclude every ETF
                if _is_bond_etf(tk):
                    continue  # bond/muni/income fund — always out
                if (notional or 0) < etf_min:
                    continue  # non-bond ETF: only HEAVY index/broad blocks qualify
            # posted_at=NULL on both paths → the row joins (or re-joins, on a
            # strictly-larger block) the pending queue for the next coalesced flush.
            if cur is None:
                c.execute(
                    "INSERT INTO darkpool_bigblock_alerts "
                    "(date,ticker,notional,pct_adv,price,alerted_at,is_etf,posted_at) "
                    "VALUES (?,?,?,?,?,?,?,NULL)",
                    (date, tk, notional, pct, price, now, 1 if is_etf else 0))
            else:
                c.execute(
                    "UPDATE darkpool_bigblock_alerts SET notional=?,pct_adv=?,price=?,"
                    "alerted_at=?,is_etf=?,posted_at=NULL WHERE date=? AND ticker=?",
                    (notional, pct, price, now, 1 if is_etf else 0, date, tk))
            events.append({"ticker": tk, "notional": notional, "price": price,
                           "date": date, "pct_adv": pct, "is_etf": is_etf})
        c.commit()
    finally:
        c.close()
    return events


# ── embed builder ──────────────────────────────────────────────────────────
# One rich embed per poll (was one message per print → a 40-message wall). Events
# are ranked by %ADV and split into size-relative tiers so the genuine outlier
# reads first; broad ETF/index blocks (rebalancing, not a footprint) get their own
# folded-down section; a print at/above its all-time record is tagged ★.
_GOLD = 0xC9A84C            # product gold — matches the EOD card accent
# The stripe used to be gold on every post, so a 265%-ADV tape and a 7% single
# print looked identical while scrolling. It now carries the top tier present.
_RED = 0xED4245            # Exceptional present
_ORANGE = 0xE8912D         # Heavy top tier
_GREY = 0x80848E           # Notable only
_BLUE = 0x4E9EF0           # ETF / index only
_EXC_PCT = 100.0           # Exceptional tier floor (% of 50d $ADV)
_HEAVY_PCT = 25.0          # Heavy tier floor
_NOTABLE_CAP = 12          # legacy knob, retained for callers/tests
_ETF_CAP = 6


def _exc_cap() -> int:
    try:
        return max(1, int(os.getenv("DARKPOOL_BIGBLOCK_EXC_CAP", "10")))
    except (TypeError, ValueError):
        return 10


def _heavy_cap() -> int:
    try:
        return max(1, int(os.getenv("DARKPOOL_BIGBLOCK_HEAVY_CAP", "8")))
    except (TypeError, ValueError):
        return 8


def _dashboard_url() -> str:
    return os.getenv("DARKPOOL_ALERT_DASHBOARD_URL",
                     "https://uctintelligence.com/options-flow?view=darkpool").rstrip("/")


def _fmt_where(e: dict) -> str:
    """Where the block printed: one price, or lo-hi when the prints spread.
    `$N.NN xK` means K prints crossed at a SINGLE price — the rebalance fingerprint.
    Both ends of a zone carry the $, matching the EOD card's PRICE ZONE column."""
    lo, hi, n = e.get("lo"), e.get("hi"), e.get("prints") or 0
    if lo is None or hi is None:
        px = e.get("price")
        try:
            return f"${float(px):,.2f}"
        except (TypeError, ValueError):
            return ""
    if abs(hi - lo) < 0.005:
        return f"${lo:,.2f}" + (f" x{n}" if n > 1 else "")
    return f"${lo:,.2f}-${hi:,.2f}"


def _fmt_window(e: dict) -> str:
    """First-to-last print time, HH:MM-HH:MM. Reads alongside the `close` tag: a
    16:00-16:32 window is closing business, a run out to 18:40 is a late report."""
    t0, t1 = e.get("t0"), e.get("t1")
    if t0 is None or t1 is None:
        return ""
    return f"{t0 // 60:02d}:{t0 % 60:02d}-{t1 // 60:02d}:{t1 % 60:02d}"


# A row MUST fit one line in the Discord embed or the tail wraps onto the next,
# which is what the first PR #5638 test post did: at ~54 chars the ★ and `close`
# fell through. Budget is ~40. WINDOW was cut to buy it: `close` already carries
# the timing story and the full first-to-last window lives on the dashboard.
def _rows_block(rows: list[dict], widths: tuple) -> str:
    """A monospace code block: %ADV TICKER SIZE WHERE [close] [★], about 40 chars.
    %ADV leads because it is the sort and tier key. Code block = fixed-width
    alignment (the scannability win) at the cost of inline links, which is why the
    ticker isn't a hyperlink here. No colour is possible inside a code block, so
    the at/after-close tag is the plain word `close`."""
    tw, nw, ww = widths
    head = f"{'%ADV':>5} {'TICKER':<{tw}} {'SIZE':>{nw}} {'WHERE':<{ww}}".rstrip()
    lines = [head]
    for r in rows:
        tail = " close" if r.get("_close") else ""
        if r.get("_star"):
            tail += " ★"
        lines.append(
            (f"{(r.get('pct_adv') or 0):>4.0f}% {r['ticker']:<{tw}} "
             f"{r['_ntl']:>{nw}} {r['_where']:<{ww}}{tail}").rstrip())
    return "```\n" + "\n".join(lines) + "\n```"


def _build_embed(events: list[dict], records: dict, now_iso: str) -> dict:
    """Pure — build the Discord embed dict from this poll's new blocks. No I/O, so
    it's unit-testable against a fixed event list."""
    from api.darkpool_eod import _fmt_n
    close_floor = _close_pct_floor()
    for e in events:
        e["_ntl"] = _fmt_n(e.get("notional"))
        rec = records.get((e.get("ticker") or "").upper())
        e["_star"] = bool(rec and (e.get("notional") or 0) >= rec)
        e["_where"] = _fmt_where(e)
        e["_win"] = _fmt_window(e)
        e["_close"] = (e.get("close_pct") or 0) >= close_floor

    by_pct = lambda x: x.get("pct_adv") or 0  # noqa: E731
    singles = sorted([e for e in events if not e.get("is_etf")], key=by_pct, reverse=True)
    etfs = sorted([e for e in events if e.get("is_etf")], key=by_pct, reverse=True)

    exc = [e for e in singles if by_pct(e) >= _EXC_PCT]
    heavy = [e for e in singles if _HEAVY_PCT <= by_pct(e) < _EXC_PCT]
    notable = [e for e in singles if by_pct(e) < _HEAVY_PCT]
    exc_shown, exc_extra = exc[:_exc_cap()], max(0, len(exc) - _exc_cap())
    heavy_shown, heavy_extra = heavy[:_heavy_cap()], max(0, len(heavy) - _heavy_cap())
    etfs_shown, etf_extra = etfs[:_ETF_CAP], max(0, len(etfs) - _ETF_CAP)

    rendered = exc_shown + heavy_shown + etfs_shown
    # Floor each width at its HEADER label, or the header row shifts out of step
    # with the data rows underneath it.
    widths = (
        max([len("TICKER")] + [len(e["ticker"]) for e in rendered]),
        max([len("SIZE")] + [len(e["_ntl"]) for e in rendered]),
        max([len("WHERE")] + [len(e["_where"]) for e in rendered]),
    )

    parts: list[str] = []
    if singles:
        tot = _fmt_n(sum((e.get("notional") or 0) for e in singles))
        top = singles[0]
        parts.append(
            f"**{len(singles)} single-stock block{'s' if len(singles) != 1 else ''}"
            f" · {tot} · standout {top['ticker']} {top['_ntl']} @ "
            f"{by_pct(top):.0f}% ADV**")
    elif etfs:
        tot = _fmt_n(sum((e.get("notional") or 0) for e in etfs))
        parts.append(f"**{len(etfs)} broad ETF / index block"
                     f"{'s' if len(etfs) != 1 else ''} · {tot}**")

    # The mechanism read. When most of the tape crossed at/after the close it is
    # rebalance plumbing, not a footprint, and the card has to say so outright.
    closed = [e for e in events if e.get("_close")]
    flat = [e for e in events
            if (e.get("prints") or 0) > 1 and e.get("lo") is not None
            and e.get("hi") is not None and abs(e["hi"] - e["lo"]) < 0.005]
    if events and len(closed) * 2 >= len(events) and len(closed) >= 3:
        line = (f"⚠️ {len(closed)} of {len(events)} names put ≥{close_floor:.0f}% of their "
                f"size through at/after the 16:00 close")
        if flat:
            line += f", {len(flat)} at a single price"
        line += ". Index rebalance, not accumulation."
        parts.append(line)

    def section(header: str, rows: list[dict]) -> None:
        if rows:
            parts.append(header + "\n" + _rows_block(rows, widths))

    section(f"🔴 **Exceptional · ≥100% ADV** · {len(exc)}", exc_shown)
    if exc_extra:
        parts.append(f"+{exc_extra} more Exceptional")
    section(f"🟠 **Heavy · 25-100% ADV** · {len(heavy)}", heavy_shown)
    if heavy_extra:
        parts.append(f"+{heavy_extra} more Heavy · [open the dashboard →]({_dashboard_url()})")
    if notable:
        # 100+ sub-25% blocks are reference, not signal: one line, not a table.
        ntot = _fmt_n(sum((e.get("notional") or 0) for e in notable))
        parts.append(f"⚪ **Notable · below 25% ADV** · {len(notable)} blocks · {ntot} · "
                     f"top {notable[0]['ticker']} {by_pct(notable[0]):.0f}% · "
                     f"[open the dashboard →]({_dashboard_url()})")
    section(f"🔵 **Broad ETF / index** · {len(etfs)}", etfs_shown)
    if etf_extra:
        parts.append(f"+{etf_extra} more ETF/index block{'s' if etf_extra != 1 else ''}")

    if exc:
        color = _RED
    elif heavy:
        color = _ORANGE
    elif notable:
        color = _GREY
    elif etfs:
        color = _BLUE
    else:
        color = _GOLD

    desc = "\n\n".join(parts)
    if len(desc) > 4096:
        # Never slice mid-table in silence (the old code did a bare [:4096]).
        desc = desc[:4000].rstrip() + f"\n\n… truncated · [open the dashboard →]({_dashboard_url()})"

    return {
        "title": "Unusual dark blocks — intraday",
        "description": desc,
        "color": color,
        # The ≥5%-of-ADV / ★ legend used to reprint on EVERY post. It is a pinned
        # message now, so the footer carries attribution only.
        "footer": {"text": "UCT Intelligence · Dark Pool"},
        "timestamp": now_iso,
    }


def _flush_due(force: bool = False) -> int:
    """Post the PENDING blocks (posted_at IS NULL) as ONE coalesced embed — but only
    once the coalesce window has elapsed since the last post (unless `force`). Returns
    the number of blocks posted (0 if nothing pending or the window isn't up yet).

    The window is measured from the last successful post (MAX posted_at): after a
    quiet stretch the first new block posts promptly, then further blocks batch into
    one embed per window. Rows are marked posted ONLY after the embed lands, keyed by
    their exact (date,ticker), so a concurrent poll's fresh inserts are never dropped."""
    window_min = _coalesce_min()
    with _flush_lock:
        _ensure_table()
        c = _conn()
        try:
            pending = c.execute(
                "SELECT date, ticker, notional, pct_adv, price, is_etf, "
                "lo, hi, prints, t0, t1, close_pct "
                "FROM darkpool_bigblock_alerts WHERE posted_at IS NULL").fetchall()
            if not pending:
                return 0
            if not force and window_min > 0:
                row = c.execute(
                    "SELECT MAX(posted_at) FROM darkpool_bigblock_alerts "
                    "WHERE posted_at IS NOT NULL").fetchone()
                last = row[0] if row else None
                if last:
                    try:
                        elapsed = datetime.now(timezone.utc) - datetime.fromisoformat(last)
                        if elapsed < timedelta(minutes=window_min):
                            return 0   # still inside the window — keep accumulating
                    except (ValueError, TypeError):
                        pass           # unparseable timestamp → flush rather than wedge
            events = [{"ticker": r[1], "notional": r[2], "pct_adv": r[3],
                       "price": r[4], "is_etf": bool(r[5]), "lo": r[6], "hi": r[7],
                       "prints": r[8], "t0": r[9], "t1": r[10], "close_pct": r[11]}
                      for r in pending]
            try:
                from api.darkpool_records import record_notionals
                records = record_notionals([e["ticker"] for e in events])
            except Exception:  # noqa: BLE001
                records = {}
            png = caption = None
            try:
                png, caption = build_card(events, records)
            except Exception:  # noqa: BLE001
                log.warning("[darkpool-bigblock] card render failed, posting the "
                            "text embed instead", exc_info=True)
            posted = _post_card(png, caption) if png else _post_embed(
                _build_embed(events, records, datetime.now(timezone.utc).isoformat()))
            if not posted:
                return 0               # post failed → leave rows pending, retry next poll
            now = datetime.now(timezone.utc).isoformat()
            c.executemany(
                "UPDATE darkpool_bigblock_alerts SET posted_at=? WHERE date=? AND ticker=?",
                [(now, r[0], r[1]) for r in pending])
            c.commit()
            return len(events)
        finally:
            c.close()


def _run(source: str, date: str | None, force: bool = False) -> dict:
    if not _enabled():
        return {"ok": False, "reason": "disabled"}
    try:
        from api.darkpool_records import _max_per_ticker  # biggest print per ticker
        events = _evaluate(_max_per_ticker(source, date))   # queue new blocks
        _attach_context(source, date, events)               # price range / window / close share
        posted = _flush_due(force=force)                    # post if the window is up
        return {"ok": True, "source": source, "new_blocks": len(events),
                "alerts_sent": posted}
    except Exception as e:  # noqa: BLE001
        log.exception("[darkpool-bigblock] refresh failed")
        return {"ok": False, "reason": str(e)}


def refresh_from_today(force: bool = False) -> dict:
    """Intraday hook — scan today's biggest print per ticker in darkpool_today,
    queue the ones crossing the %ADV floor, and post a COALESCED embed once the
    window is up. Self-gated + fail-soft. The live poller calls this with the
    default (gated); a manual scan passes force=True to post immediately."""
    return _run("darkpool_today", None, force=force)


def refresh_from_trades(date_mdyyyy: str | None = None, force: bool = True) -> dict:
    """Manual/backfill hook against the authoritative darkpool_trades for a date.
    Forces an immediate post by default (a manual scan shouldn't sit in the window)."""
    return _run("darkpool_trades", date_mdyyyy, force=force)


def clear_dedup() -> int:
    """Drop all per-(date,ticker) dedup rows so a manual re-scan re-alerts. Test aid
    only — a live poll would simply re-ping already-seen blocks once."""
    _ensure_table()
    c = _conn()
    try:
        cur = c.execute("DELETE FROM darkpool_bigblock_alerts")
        c.commit()
        return cur.rowcount or 0
    finally:
        c.close()

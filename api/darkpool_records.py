"""Dark Pool records — per-ticker biggest-ever dark-pool prints (persistent, never
pruned) + new-record Discord alerts. Web-side (owns darkpool.db).

`darkpool_trades` is pruned to ~120 trading days, so an all-time record must live
in its OWN table that only ever grows. Records update from the nightly ingest
(authoritative) and the intraday poller (~3-min, real-time). A print that BEATS an
existing record AND is >= DARKPOOL_RECORDS_ALERT_FLOOR (default $100M) fires one
Discord ping to the same channel as the EOD card. A ticker's FIRST-ever print is
stored silently (nothing to beat). Alerts dedup naturally: only a strictly-bigger
notional updates the row, so re-seeing the same print never re-alerts.

Dark by default: DARKPOOL_RECORDS_ENABLED=1 to arm tracking + alerts.
"""
from __future__ import annotations

import json
import logging
import os
import sqlite3
import urllib.request
from datetime import datetime, timezone

log = logging.getLogger("darkpool_records")
_UA = "UCT-Massive/1.0 (+https://uctintelligence.com)"


def _enabled() -> bool:
    return os.getenv("DARKPOOL_RECORDS_ENABLED", "0") == "1"


def _min_multiple() -> float:
    """A record must beat its own prior by at least this factor to be worth a ping.
    ALL at 1.01x and MNST at 1.01x (12/18/2026) are rounding, not news."""
    try:
        return float(os.getenv("DARKPOOL_RECORDS_MIN_MULTIPLE", "1.15"))
    except (TypeError, ValueError):
        return 1.15


def _card_cap() -> int:
    try:
        return max(1, int(os.getenv("DARKPOOL_RECORDS_CARD_CAP", "10")))
    except (TypeError, ValueError):
        return 10


def _alert_floor() -> float:
    try:
        return float(os.getenv("DARKPOOL_RECORDS_ALERT_FLOOR", "100e6"))
    except (TypeError, ValueError):
        return 100e6


def _conn():
    from api.darkpool_db import DB_PATH
    return sqlite3.connect(DB_PATH, timeout=15)


def _ensure_table():
    c = _conn()
    try:
        c.execute("""
            CREATE TABLE IF NOT EXISTS darkpool_records (
                ticker        TEXT PRIMARY KEY,
                notional      REAL NOT NULL,
                price         REAL,
                date          TEXT,
                prev_notional REAL,
                prev_date     TEXT,
                updated_at    TEXT
            )
        """)
        c.commit()
    finally:
        c.close()


def record_notionals(tickers) -> dict:
    """Batch lookup of the stored all-time record notional per ticker (UPPER-cased).
    Returns {TICKER: record_notional}; a ticker with no stored record is absent.
    Used by the big-block embed to tag a print that is (at least tied for) the
    biggest ever for its name with a ★. Read-only, fail-soft — {} on any error."""
    tks = sorted({(t or "").upper() for t in (tickers or []) if t})
    if not tks:
        return {}
    try:
        _ensure_table()
        c = _conn()
        try:
            qs = ",".join("?" * len(tks))
            rows = c.execute(
                f"SELECT ticker, notional FROM darkpool_records WHERE ticker IN ({qs})",
                tks).fetchall()
            return {(r[0] or "").upper(): float(r[1] or 0) for r in rows}
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        return {}


def _records_count() -> int:
    _ensure_table()
    c = _conn()
    try:
        return c.execute("SELECT COUNT(*) FROM darkpool_records").fetchone()[0]
    finally:
        c.close()


def _max_per_ticker(source: str, date: str | None = None) -> list[tuple]:
    """Biggest print per ticker from a source table (darkpool_trades /
    darkpool_today), optionally one date. Returns (ticker, notional, price, date).
    `source` is a fixed internal literal — never user input."""
    c = _conn()
    try:
        if date:
            rows = c.execute(f"""
                SELECT t.ticker, t.notional, t.price, t.date FROM {source} t
                JOIN (SELECT ticker, MAX(notional) mx FROM {source}
                      WHERE notional IS NOT NULL AND date=? GROUP BY ticker) m
                  ON t.ticker=m.ticker AND t.notional=m.mx AND t.date=?
            """, (date, date)).fetchall()
        else:
            rows = c.execute(f"""
                SELECT t.ticker, t.notional, t.price, t.date FROM {source} t
                JOIN (SELECT ticker, MAX(notional) mx FROM {source}
                      WHERE notional IS NOT NULL GROUP BY ticker) m
                  ON t.ticker=m.ticker AND t.notional=m.mx
            """).fetchall()
    finally:
        c.close()
    # A ticker can tie its own max on two rows — keep one.
    seen: dict = {}
    for tk, notional, price, dt in rows:
        if tk and (tk not in seen or (notional or 0) > (seen[tk][1] or 0)):
            seen[tk] = (tk, notional, price, dt)
    return list(seen.values())


def seed_from_trades() -> int:
    """Idempotent seed: each ticker's biggest print in the retained trades history.
    Upserts the MAX so re-seeding never lowers a record. Returns rows written."""
    _ensure_table()
    prints = _max_per_ticker("darkpool_trades")
    c = _conn()
    n = 0
    try:
        now = datetime.utcnow().isoformat()
        for tk, notional, price, date in prints:
            if not tk or not notional or notional <= 0:
                continue
            cur = c.execute("SELECT notional FROM darkpool_records WHERE ticker=?", (tk,)).fetchone()
            if cur is None:
                c.execute("INSERT INTO darkpool_records (ticker,notional,price,date,updated_at) "
                          "VALUES (?,?,?,?,?)", (tk, notional, price, date, now))
                n += 1
            elif (notional or 0) > (cur[0] or 0):
                c.execute("UPDATE darkpool_records SET notional=?,price=?,date=?,updated_at=? "
                          "WHERE ticker=?", (notional, price, date, now, tk))
                n += 1
        c.commit()
    finally:
        c.close()
    return n


def _apply(prints: list[tuple]) -> list[dict]:
    """Update records from prints; return NEW-record events (only those that BEAT
    an existing record — a first-ever ticker is stored silently)."""
    _ensure_table()
    c = _conn()
    events: list[dict] = []
    try:
        now = datetime.utcnow().isoformat()
        for tk, notional, price, date in prints:
            if not tk or not notional or notional <= 0:
                continue
            cur = c.execute("SELECT notional,date FROM darkpool_records WHERE ticker=?", (tk,)).fetchone()
            if cur is None:
                c.execute("INSERT INTO darkpool_records (ticker,notional,price,date,updated_at) "
                          "VALUES (?,?,?,?,?)", (tk, notional, price, date, now))
            elif notional > (cur[0] or 0):
                c.execute("UPDATE darkpool_records SET notional=?,price=?,date=?,"
                          "prev_notional=?,prev_date=?,updated_at=? WHERE ticker=?",
                          (notional, price, date, cur[0], cur[1], now, tk))
                events.append({"ticker": tk, "notional": notional, "price": price, "date": date,
                               "prev_notional": cur[0], "prev_date": cur[1]})
        c.commit()
    finally:
        c.close()
    return events


# ── Discord alert (text ping, hand-rolled over stdlib urllib) ───────────────
def _post_card(png: bytes, caption: str) -> bool:
    """Post the rendered card. The embed stays behind this as a FALLBACK: a card is
    the nicer surface but PIL, a font or an asset can fail, and an alert that does
    not fire is worse than an ugly one."""
    from api.darkpool_eod import _webhook, _post_discord_image
    wh = _webhook()
    if not wh:
        return False
    try:
        ok, _ = _post_discord_image(wh, png, caption, filename="dark_pool_records.png")
        return bool(ok)
    except Exception as e:  # noqa: BLE001
        log.warning("[darkpool-records] card post failed: %s", e)
        return False


def _post_embed(embed: dict) -> bool:
    """One rich embed, same channel as the EOD card."""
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
        log.warning("[darkpool-records] alert post failed: %s", e)
        return False


# ── the PNG card ──────────────────────────────────────────────────────────
# Owner call 2026-12-20: the monospace embed is out. Rendered through the shared
# darkpool_eod.render_card so the records card, the intraday block card and the
# EOD card are one family.
_CARD_COLS = [
    ("mult", "BEAT PRIOR BY", 150, "r"), ("ticker", "TICKER", 190, "l"),
    ("notional", "NEW RECORD", 420, "r"), ("prior", "PREVIOUS", 540, "r"),
    ("where", "WHERE IT PRINTED", 790, "r"), ("prints", "PRINTS", 860, "r"),
    ("mech", "MECHANISM", 900, "l"),
]
_CARD_ROWS = 10


def build_card(ranked: list[dict], marginal: list[dict], resets: list[dict],
               ctx: dict, date_mdyyyy: str = "") -> tuple:
    """(png_bytes, caption) for the records card."""
    from api.darkpool_eod import render_card, _fmt_n, _TIER_EXC, _DIM as _EOD_DIM
    shown = ranked[:_CARD_ROWS]
    rows = []
    for e in shown:
        tk = (e.get("ticker") or "").upper()
        d = ctx.get(tk) or {}
        rows.append({
            "t": tk, "n": e.get("notional"), "mult": e.get("multiple"),
            "prior": e.get("prev_notional"), "isRecord": False,
            "where": _fmt_where_rec(d, e.get("price")),
            "prints": d.get("prints") or 0,
            "window": _fmt_window_rec(d),
            "mech": "at/after close" if (d.get("close_pct") or 0) >= 90 else "",
        })
    extra = len(ranked) - len(shown)
    label = f"RANKED BY MULTIPLE OVER THE TICKER'S OWN PRIOR · {len(ranked)}"
    if extra > 0:
        label += f"   (top {len(shown)}, +{extra} more on the dashboard)"

    # NOTIONAL, not a count: render_card money-formats every segment value, so a
    # count renders as "$0.00M".
    n_close = sum((e.get("notional") or 0) for e in ranked
                  if (ctx.get((e.get("ticker") or "").upper())
                      or {}).get("close_pct", 0) >= 90)
    n_total = sum((e.get("notional") or 0) for e in ranked)
    summary = {
        "total_n": sum((e.get("notional") or 0) for e in ranked),
        "n_tickers": len(ranked),
        "n_prints": sum((ctx.get((e.get("ticker") or "").upper()) or {}).get("prints", 0)
                        for e in ranked),
        "band_totals": {},
        "segments": [("at/after close", n_close, _TIER_EXC),
                     ("intraday", n_total - n_close, _EOD_DIM)],
        "total_label": f"{len(ranked)} new records",
        "hide_legend": True,
    }
    notes = []
    if marginal:
        notes.append(f"{len(marginal)} marginal (<{_min_multiple():.2f}x prior) suppressed: "
                     + ", ".join((e.get("ticker") or "") for e in marginal[:10]))
    if resets:
        notes.append(f"{len(resets)} same-session re-record"
                     f"{'s' if len(resets) != 1 else ''} suppressed: "
                     + ", ".join(sorted({(e.get("ticker") or "") for e in resets})[:10]))
    if notes:
        summary["note"] = "   ·   ".join(notes)

    from api.darkpool_eod import _date_text
    png = render_card([(label, rows)], _date_text(date_mdyyyy) if date_mdyyyy else "",
                      summary, subtitle="Dark Pool · Records", cols=_CARD_COLS)
    top = shown[0] if shown else None
    caption = f"**{len(ranked)} ticker{'s' if len(ranked) != 1 else ''} set an all-time dark-pool record.**"
    if top and top.get("multiple"):
        caption += (f" {top['ticker']} leads at {top['multiple']:.1f}x its own prior"
                    f" ({_fmt_n(top['notional'])} against {_fmt_n(top['prev_notional'])}).")
    caption += f"\n{_dashboard_url()}"
    # Keeps the card searchable now that it is an image, not text: Discord
    # search never sees inside a PNG.
    from api.darkpool_eod import ticker_search_line
    _line = ticker_search_line([e.get("ticker") for e in ranked])
    if _line:
        caption += "\n" + _line
    return png, caption


def rank_records(events: list[dict], floor: float, min_mult: float) -> tuple:
    """Pure — split record events into (ranked, marginal, resets).

    Ranked by MULTIPLE over the ticker's own prior record, not by absolute size.
    On 12/18/2026 the old notional sort led with AVGO at $6.89B (2.6x its prior)
    while LNG, which beat its prior by 12.0x, sat near the bottom of a 25-message
    wall. `resets` are same-session re-records: ROIV fired twice that day, its
    second alert beating a "prior" it had set hours earlier."""
    ranked, marginal, resets = [], [], []
    for e in events:
        if (e.get("notional") or 0) < floor:
            continue
        prev = e.get("prev_notional") or 0
        if prev and e.get("prev_date") and e.get("prev_date") == e.get("date"):
            resets.append(e)            # already pinged this ticker this session
            continue
        e["multiple"] = (e["notional"] / prev) if prev > 0 else None
        if e["multiple"] is not None and e["multiple"] < min_mult:
            marginal.append(e)
            continue
        ranked.append(e)
    # A first-ever record (no prior) sorts above the merely-large.
    ranked.sort(key=lambda x: (x["multiple"] is not None, x["multiple"] or 0,
                               x.get("notional") or 0),
                reverse=True)
    return ranked, marginal, resets


def _build_embed(ranked: list[dict], marginal: list[dict], resets: list[dict],
                 ctx: dict, now_iso: str) -> dict:
    from api.darkpool_eod import _fmt_n
    cap = _card_cap()
    shown, extra = ranked[:cap], max(0, len(ranked) - cap)
    rows = []
    for e in shown:
        tk = (e.get("ticker") or "").upper()
        d = ctx.get(tk) or {}
        e["_mult"] = f"{e['multiple']:.1f}x" if e.get("multiple") else "first"
        e["_new"] = _fmt_n(e.get("notional"))
        e["_prev"] = _fmt_n(e["prev_notional"]) if e.get("prev_notional") else "-"
        e["_where"] = _fmt_where_rec(d, e.get("price"))
        e["_win"] = _fmt_window_rec(d)
        e["_close"] = (d.get("close_pct") or 0) >= 90
        rows.append(e)

    # Floor each width at its HEADER label (see darkpool_bigblock._build_embed).
    # ~39 chars so the row never wraps (see darkpool_bigblock._rows_block).
    # PRIOR is dropped because MULT already encodes it (prior = new / mult), and
    # WINDOW because `close` carries the timing; both stay on the dashboard.
    tw = max([len("TICKER")] + [len(r["ticker"]) for r in rows])
    nw = max([len("SIZE")] + [len(r["_new"]) for r in rows])
    ww = max([len("WHERE")] + [len(r["_where"]) for r in rows])
    head = (f"{'MULT':>6} {'TICKER':<{tw}} {'SIZE':>{nw}} "
            f"{'WHERE':<{ww}}").rstrip()
    lines = [head]
    for r in rows:
        tail = " close" if r["_close"] else ""
        lines.append((f"{r['_mult']:>6} {r['ticker']:<{tw}} {r['_new']:>{nw}} "
                      f"{r['_where']:<{ww}}{tail}").rstrip())

    n = len(ranked)
    parts = [f"**{n} ticker{'s' if n != 1 else ''} set an all-time dark-pool record.** "
             f"Ranked by how far each beat its own prior, not by size.",
             "```\n" + "\n".join(lines) + "\n```"]
    if extra:
        parts.append(f"+{extra} more above {_min_multiple():.2f}x · "
                     f"[open the dashboard →]({_dashboard_url()})")
    if marginal:
        names = ", ".join((e.get("ticker") or "") for e in marginal[:12])
        parts.append(f"{len(marginal)} marginal (<{_min_multiple():.2f}x prior) "
                     f"suppressed: {names}")
    if resets:
        names = ", ".join(sorted({(e.get("ticker") or "") for e in resets})[:12])
        parts.append(f"{len(resets)} same-session re-record"
                     f"{'s' if len(resets) != 1 else ''} suppressed: {names}")
    desc = "\n\n".join(parts)
    if len(desc) > 4096:
        desc = desc[:4000].rstrip() + f"\n\n… truncated · [open the dashboard →]({_dashboard_url()})"
    return {
        "title": "🚨 New dark-pool records",
        "description": desc,
        "color": 0xED4245,
        "footer": {"text": "UCT Intelligence · Dark Pool"},
        "timestamp": now_iso,
    }


def _fmt_where_rec(d: dict, price) -> str:
    lo, hi, n = d.get("lo"), d.get("hi"), d.get("prints") or 0
    if lo is None or hi is None:
        try:
            return f"{float(price):,.2f}"
        except (TypeError, ValueError):
            return ""
    if abs(hi - lo) < 0.005:
        return f"{lo:,.2f}" + (f" x{n}" if n > 1 else "")
    return f"{lo:,.2f}-{hi:,.2f}"


def _fmt_window_rec(d: dict) -> str:
    t0, t1 = d.get("t0"), d.get("t1")
    if t0 is None or t1 is None:
        return ""
    return f"{t0 // 60:02d}:{t0 % 60:02d}-{t1 // 60:02d}:{t1 % 60:02d}"


def _dashboard_url() -> str:
    return os.getenv("DARKPOOL_ALERT_DASHBOARD_URL",
                     "https://uctintelligence.com/options-flow?view=darkpool").rstrip("/")


def _alert(events: list[dict], source: str = "darkpool_today",
           date: str | None = None) -> int:
    """ONE ranked embed per refresh (was one Discord message per record, unbatched
    and uncapped — 25 near-identical siren lines on 12/18/2026). Returns the number
    of records represented in the posted card, 0 if nothing qualified or the post
    failed."""
    ranked, marginal, resets = rank_records(events, _alert_floor(), _min_multiple())
    if not ranked:
        return 0
    try:
        from api.darkpool_bigblock import print_context
        ctx = print_context(source, date, [e.get("ticker") for e in ranked])
    except Exception:  # noqa: BLE001
        log.warning("[darkpool-records] print context unavailable", exc_info=True)
        ctx = {}
    png = caption = None
    try:
        png, caption = build_card(ranked, marginal, resets, ctx,
                                  date or next((e.get("date") for e in ranked
                                                if e.get("date")), ""))
    except Exception:  # noqa: BLE001
        log.warning("[darkpool-records] card render failed, posting the text embed "
                    "instead", exc_info=True)
    posted = _post_card(png, caption) if png else _post_embed(
        _build_embed(ranked, marginal, resets, ctx,
                     datetime.now(timezone.utc).isoformat()))
    return len(ranked) if posted else 0


# ── entry points (called from the ingest paths; fail-soft) ──────────────────
def _refresh(source: str, date: str | None) -> dict:
    if not _enabled():
        return {"ok": False, "reason": "disabled"}
    try:
        just_seeded = False
        if _records_count() == 0:
            seed_from_trades()          # first-ever: capture the baseline silently
            just_seeded = True
        events = _apply(_max_per_ticker(source, date))
        # never alert on the seed cycle
        sent = 0 if just_seeded else _alert(events, source, date)
        return {"ok": True, "source": source, "new_records": len(events),
                "alerts_sent": sent, "seeded": just_seeded}
    except Exception as e:  # noqa: BLE001
        log.exception("[darkpool-records] refresh failed")
        return {"ok": False, "reason": str(e)}


def refresh_from_trades(date_mdyyyy: str | None = None) -> dict:
    """Nightly hook — the authoritative session just landed in darkpool_trades."""
    return _refresh("darkpool_trades", date_mdyyyy)


def refresh_from_today() -> dict:
    """Intraday hook — new live prints just landed in darkpool_today (~3 min)."""
    return _refresh("darkpool_today", None)


def _attach_mktcaps(records: list[dict]) -> list[dict]:
    """Attach a `mktcap` to each record via the flow.db offline lookup (the same
    first-layer source /api/schwab/mktcap-batch uses). One SQL query per 500 names
    (SQLite's bound-variable ceiling); fail-soft to 0. Lets the panel classify the
    WHOLE book by cap band — so small-caps (which rarely rank near the top by
    notional) are reachable — without the browser batch-fetching thousands of caps."""
    try:
        try:
            from api.flow_db import FlowDB
        except ImportError:
            from flow_db import FlowDB
        db = FlowDB()
        syms = [(r.get("ticker") or "").upper() for r in records if r.get("ticker")]
        caps: dict = {}
        for i in range(0, len(syms), 500):
            try:
                caps.update(db.get_mktcap_batch(syms[i:i + 500]) or {})
            except Exception:
                pass
        for r in records:
            r["mktcap"] = int(caps.get((r.get("ticker") or "").upper()) or 0)
    except Exception:
        for r in records:
            r.setdefault("mktcap", 0)
    return records


def get_records(limit: int = 300, sort: str = "notional",
                enrich_mktcap: bool = False) -> list[dict]:
    """The records table for the /api/darkpool/records endpoint + panel. With
    enrich_mktcap, each row also carries a `mktcap` (for client-side cap banding)."""
    _ensure_table()
    order = {"notional": "notional DESC", "date": "date DESC",
             "ticker": "ticker ASC"}.get(sort, "notional DESC")
    c = _conn()
    try:
        rows = c.execute(
            f"SELECT ticker,notional,price,date,prev_notional,prev_date,updated_at "
            f"FROM darkpool_records ORDER BY {order} LIMIT ?", (int(limit),)).fetchall()
    finally:
        c.close()
    out = [{"ticker": r[0], "notional": r[1], "price": r[2], "date": r[3],
            "prevNotional": r[4], "prevDate": r[5], "updatedAt": r[6]} for r in rows]
    if enrich_mktcap:
        _attach_mktcaps(out)
    return out


def _tracked_count() -> int:
    return _records_count()


# ── Records leaderboard card (Discord highlights) ────────────────────────────
def render_records_card(records: list[dict], as_of_text: str, tracked: int = 0) -> bytes:
    """All-time biggest-print leaderboard PNG, in the Dark Pool card's brand."""
    from PIL import Image, ImageDraw, ImageFont
    from api.darkpool_eod import (_BG, _BAND, _ROWALT, _GOLD, _GOLD_DIM, _TXT,
                                  _DIM, _DIV, _ASSETS, _fmt_n, _fmt_perf,
                                  _PERF_UP, _PERF_DN)
    W, ROWH, TOP, SS = 1000, 34, 132, 2
    n = max(1, len(records))
    H = TOP + n * ROWH + 54

    def font(name, pt):
        return ImageFont.truetype(os.path.join(_ASSETS, name), int(pt * SS))

    def s(v):
        return int(v * SS)

    img = Image.new("RGB", (s(W), s(H)), _BG)
    d = ImageDraw.Draw(img)
    f_title, f_date = font("DejaVuSans-Bold.ttf", 28), font("DejaVuSans.ttf", 17)
    f_sub = font("DejaVuSans.ttf", 13)
    f_hdr = font("DejaVuSans-Bold.ttf", 12)
    f_row, f_rowb = font("DejaVuSans.ttf", 15), font("DejaVuSans-Bold.ttf", 15)
    f_foot = font("DejaVuSans.ttf", 12)

    def txt(x, y, t, fnt, fill, align="l"):
        t = str(t)
        w = d.textlength(t, font=fnt)
        d.text(((x * SS - w) if align == "r" else s(x), s(y)), t, font=fnt, fill=fill)
        return w / SS

    d.rectangle([0, 0, s(W), s(TOP - 26)], fill=_BAND)
    try:
        _logo = Image.open(os.path.join(_ASSETS, "compass-mark.png")).convert("RGBA")
        _logo.putdata([(r, g, b, 0 if (r > 242 and g > 242 and b > 242) else a)
                       for (r, g, b, a) in _logo.getdata()])
        _logo = _logo.resize((s(46), s(46)), Image.LANCZOS)
        img.paste(_logo, (s(30), s(16)), _logo)
    except Exception:
        pass
    tx = 90
    tx += txt(tx, 22, "UCT Intelligence", f_title, _GOLD) + 10
    tx += txt(tx, 22, "· Dark Pool Records", f_title, _GOLD_DIM) + 10
    txt(tx, 29, "— " + as_of_text, f_date, _DIM)
    txt(30, 66, f"All-time biggest dark-pool prints on record  ·  {tracked:,} tickers tracked"
        "  ·  PERF = move since the print", f_sub, _DIM)

    cols = [("rank", "#", 40, "l"), ("ticker", "TICKER", 92, "l"),
            ("notional", "RECORD", 430, "r"), ("price", "PRICE", 580, "r"),
            ("perf", "PERF", 720, "r"), ("date", "DATE", 900, "r")]
    for _, hdr, x, al in cols:
        txt(x, TOP - 28, hdr, f_hdr, _DIM, al)
    d.rectangle([s(30), s(TOP - 8), s(W - 30), s(TOP - 8) + 1], fill=_DIV)

    y = TOP + 4
    for i, r in enumerate(records):
        if i % 2 == 1:
            d.rectangle([0, s(y - 6), s(W), s(y - 6) + s(ROWH)], fill=_ROWALT)
        txt(40, y, str(i + 1), f_row, _DIM)
        txt(92, y, r.get("ticker") or "", f_rowb, _GOLD)
        txt(430, y, _fmt_n(r.get("notional")), f_rowb, _GOLD, "r")
        _px = r.get("price")
        txt(580, y, (f"${_px:,.2f}" if _px else "—"), f_row, _TXT, "r")
        _pf = r.get("perf")
        _pf_col = _DIM if _pf is None else (_PERF_UP if _pf >= 0 else _PERF_DN)
        txt(720, y, _fmt_perf(_pf), f_rowb, _pf_col, "r")
        txt(900, y, r.get("date") or "—", f_row, _DIM, "r")
        y += ROWH

    d.rectangle([s(30), s(H - 40), s(W - 30), s(H - 40) + 1], fill=_DIV)
    txt(30, H - 32, "UCT Intelligence", f_foot, _DIM)
    txt(W - 30, H - 32, "uctintelligence.com", f_foot, _GOLD_DIM, "r")

    out = img.resize((W, H), Image.LANCZOS)
    import io
    buf = io.BytesIO()
    out.save(buf, format="PNG")
    return buf.getvalue()


def run_records_card(*, post: bool = False, top_n: int = 25) -> dict:
    """Build (+ optionally post) the all-time records leaderboard card. Never
    raises; post=False returns the PNG under 'png' for preview."""
    try:
        from datetime import datetime as _dt
        from zoneinfo import ZoneInfo
        recs = get_records(limit=max(1, top_n), sort="notional")
        # PERF = how the stock has moved SINCE the record print (record price →
        # latest daily close). Same close reference the EOD card's PERF uses.
        try:
            from api.darkpool_eod import _daily_stats
            for r in recs:
                px = r.get("price")
                try:
                    close = (_daily_stats(r.get("ticker") or "") or {}).get("close")
                    r["perf"] = ((close - px) / px * 100.0) if (px and close) else None
                except Exception:
                    r["perf"] = None
        except Exception:
            pass
        try:
            _now = _dt.now(ZoneInfo("America/New_York"))
            as_of = f"{_now.strftime('%B')} {_now.day}, {_now.year}"
        except Exception:
            as_of = ""
        png = render_records_card(recs, as_of, tracked=_tracked_count())
        res: dict = {"ok": True, "rows": len(recs)}
        if not post:
            res["png"] = png
            return res
        from api.darkpool_eod import _post_discord_image, _webhook
        wh = _webhook()
        if not wh:
            res.update(posted=False, reason="no webhook")
            return res
        ok, detail = _post_discord_image(wh, png, "", filename="dark_pool_records.png")
        res.update(posted=ok, detail=detail)
        return res
    except Exception as e:  # noqa: BLE001
        log.exception("[darkpool-records] card failed")
        return {"ok": False, "reason": str(e)}

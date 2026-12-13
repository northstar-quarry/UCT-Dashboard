"""Dark Pool SECTOR ROTATION card — what MOVED, by sector and subsector
(2026-12-12).

⚰️ The first cut of this card ranked sectors by notional. That is a leaderboard,
not a signal: Technology is the largest dark-pool sector every single week, so
the card printed the same order every time and there was nothing to act on. It
was rebuilt around rotation.

Three ideas carry it, all computed in darkpool_db.get_sector_rotation:
  SHARE SHIFT   each sector's % of single-name flow now vs the prior window.
                Self-normalizing — a holiday week or an opex week scales every
                sector at once and cancels, which raw dollars never do. This is
                the RANKING, which is why the order changes week to week.
  PACE          the window's mean $/session ranked against that sector's OWN
                trailing distribution. "+14%" means nothing until you know
                whether +14% is ordinary for Energy. None when history is thin.
  DRIVER        the ticker carrying the move and its share of the GROSS move,
                plus breadth. Separates one $500M cross from a real bid, and
                hands you a ticker to pull up instead of a sector to admire.

A row reads as a chain: Technology ← Semiconductors ← NVDA.

⚠️ SHARE and FLOW $ can disagree, and that is information, not a bug: a sector
can lose share while its dollars rise, which means the tape got crowded, not
that the sector went quiet. Both columns are shown so that reads correctly.

⚠️ NON-DIRECTIONAL. A dark-pool print is a CROSS: it has no side. These are
notional TRADED in a sector, not money flowing in. The card says "traded" and
never "inflow" for that reason.

⚠️ FUNDS ARE NOT IN THE RANKING. The vendor hands broad-index ETFs a bogus GICS
sector (FMP reports "Financial Services" for SPY), so including them would
credit SPY-scale notional to a real sector. They are summed on their own line.

Dark by default: gated by DARKPOOL_SECTORS_ENABLED. Preview or post on demand,
gate or not, via GET /api/darkpool/sector-card (admin).

Env:
  DARKPOOL_SECTORS_ENABLED      "1" to arm the scheduled post (default off)
  DARKPOOL_SECTORS_WEBHOOK_URL  Discord webhook; falls back to the EOD card's
  DARKPOOL_SECTORS_DAYS         sessions in the window (default 21)
  DARKPOOL_SECTORS_LOOKBACK     sessions behind the PACE baseline (default 126)
  DARKPOOL_SECTORS_TOP_N        sector rows per direction (default 6)
  DARKPOOL_SECTORS_SUBS_N       subsector rows per direction (default 5)
  DARKPOOL_SECTORS_MIN_NOTIONAL floor for a row to appear (default 5e6)
  DARKPOOL_SECTORS_ETF_EXTRA    comma-separated tickers to force into Funds
"""
from __future__ import annotations

import io
import logging
import os

log = logging.getLogger("uct.darkpool.sectors")

_ASSETS = os.path.join(os.path.dirname(__file__), "services", "desk_assets")

# ── house palette (matches darkpool_eod) ───────────────────────────────────
_BG = (12, 14, 17)
_BAND = (18, 21, 25)
_ROWALT = (16, 19, 23)
_GOLD = (201, 168, 76)
_GOLD_DIM = (150, 128, 66)
_TXT = (223, 227, 231)
_DIM = (132, 139, 148)
_DIV = (36, 40, 46)
_UP = (74, 200, 120)
_DN = (232, 96, 96)
_HOT = (210, 150, 70)
_CYAN = (104, 190, 205)

# Trading SESSIONS per horizon — not calendar days. get_sector_flows resolves
# these against the dates actually in the table, so a holiday week does not
# quietly shorten a window or its comparison.
PERIODS: list[tuple[str, int]] = [("1W", 5), ("1M", 21), ("3M", 63)]
PRIMARY = "1M"   # drives the ranking and the Δ column

# A sector whose last week is running this many times its 3-month pace is
# flagged as accelerating. 1.5x is well outside ordinary week-to-week noise.
ACCEL_MULT = 1.5

_W, _ROWH, _TOP, _SECH = 1360, 36, 232, 32
_SS = 2   # supersample then downscale for crisp text

# A rotation row reads left to right as one sentence: WHAT moved, how its share
# of single-name flow changed, how unusual that pace is for THAT sector, which
# corner and which name drove it, and whether the move was broad.
_COLS = [
    ("rank",    "",          36,    "l"),
    ("sector",  "SECTOR",    64,    "l"),
    ("share",   "SHARE",     448,   "r"),
    ("shift",   "SHIFT",     534,   "r"),
    ("flow",    "FLOW $",    606,   "r"),
    ("pace",    "PACE",      668,   "r"),
    ("driver",  "DRIVEN BY", 700,   "l"),
    ("breadth", "BREADTH",   _W-36, "r"),
]

def _webhook() -> str:
    """Dedicated webhook, falling back to the EOD dark-pool channel. Does NOT
    fall back to the generic DISCORD_WEBHOOK_URL (TERM-011 step 5 — a misrouted
    card is worse than a missing one)."""
    own = os.getenv("DARKPOOL_SECTORS_WEBHOOK_URL", "").strip()
    if own:
        return own
    from api.darkpool_eod import _webhook as _eod_webhook
    return _eod_webhook()


# ── formatting ─────────────────────────────────────────────────────────────
def _fmt_n(v) -> str:
    try:
        v = float(v or 0)
    except (TypeError, ValueError):
        return "—"
    if v <= 0:
        return "—"
    if v >= 1e9:
        return f"${v / 1e9:.1f}B"
    if v >= 1e6:
        return f"${v / 1e6:.0f}M"
    if v >= 1e3:
        return f"${v / 1e3:.0f}K"
    return f"${v:.0f}"


# Anything that rounds to zero is reported as flat. Printing "+0%" or "-0%" in
# green/red dresses up a rounding artifact as a move.
_FLAT_PCT = 0.5


def _fmt_pct(v) -> str:
    if v is None:
        return "new"
    try:
        v = float(v)
    except (TypeError, ValueError):
        return "—"
    if abs(v) < _FLAT_PCT:
        return "flat"
    if abs(v) >= 1000:
        return f"{'+' if v > 0 else '-'}{abs(v) / 100:.0f}x"
    return f"{'+' if v > 0 else ''}{v:.0f}%"


def _pct_color(v):
    if v is None:
        return _CYAN          # no prior base — new flow, not a direction
    try:
        v = float(v)
    except (TypeError, ValueError):
        return _DIM
    if abs(v) < _FLAT_PCT:
        return _DIM
    return _UP if v > 0 else _DN


def _clip(s: str, n: int) -> str:
    s = (s or "").strip()
    return s if len(s) <= n else s[: n - 1] + "…"


# ── data assembly ──────────────────────────────────────────────────────────
def _extra_fund_tickers() -> frozenset:
    """Funds the feed mislabels as Equity (single-stock leveraged ETFs, chiefly).
    Seeded from the EOD card's list so both cards agree, env-extendable."""
    extra = set()
    try:
        from api.darkpool_eod import _ETF_OVERRIDE
        extra |= {t.strip().upper() for t in _ETF_OVERRIDE if t and t.strip()}
    except Exception:  # noqa: BLE001 — the override list is a nicety, not a dep
        pass
    extra |= {t.strip().upper()
              for t in os.getenv("DARKPOOL_SECTORS_ETF_EXTRA", "").split(",")
              if t.strip()}
    return frozenset(extra)


def _fmt_share(v) -> str:
    try:
        return f"{float(v):.1f}%"
    except (TypeError, ValueError):
        return "—"


def _fmt_shift(v) -> str:
    """Share shift in PERCENTAGE POINTS. 'pp' is not pedantry here: 7.2% -> 8.4%
    is +1.2pp but +17%, and a card that blurs the two is unreadable."""
    try:
        v = float(v)
    except (TypeError, ValueError):
        return "—"
    if abs(v) < 0.05:
        return "flat"
    return f"{'+' if v > 0 else ''}{v:.1f}pp"


def _ordinal(n: int) -> str:
    if 10 <= n % 100 <= 20:
        suf = "th"
    else:
        suf = {1: "st", 2: "nd", 3: "rd"}.get(n % 10, "th")
    return f"{n}{suf}"


def _fmt_pace(v) -> str:
    """Percentile of the sector's own trailing pace. '—' when the table does not
    hold enough history yet; a made-up baseline is worse than none."""
    if v is None:
        return "—"
    try:
        return _ordinal(int(round(float(v))))
    except (TypeError, ValueError):
        return "—"


def _pace_color(v):
    """Hot when the sector is running unusually busy for itself, cool when
    unusually quiet. Both ends are news; the middle is not."""
    if v is None:
        return _DIM
    if v >= 90:
        return _HOT
    if v <= 10:
        return _CYAN
    if v >= 75:
        return _TXT
    return _DIM


def _driver_text(row: dict) -> str:
    d = row.get("driver")
    if not d or not d.get("t"):
        return "—"
    delta = d.get("delta") or 0
    sign = "+" if delta > 0 else "-"
    part = f"{sign}{_fmt_n(abs(delta))}"
    pct = d.get("pctOfMove")
    ind = row.get("driverIndustry")
    head = f"{_clip(ind, 26)} · " if ind else ""
    tail = f" ({pct:.0f}% of move)" if pct is not None else ""
    return f"{head}{d['t']} {part}{tail}"


def _breadth_text(row: dict) -> str:
    b = row.get("breadth") or {}
    total = b.get("total") or 0
    if not total:
        return "—"
    word = "up" if row.get("rising") else "dn"
    return f"{b.get('moved', 0)}/{total} {word}"


def _headline(payload: dict):
    """The single most notable move — the line that justifies opening the card.
    Prefers an unusual PACE over a large share shift, because 'biggest' is what
    the old card already said and is not news."""
    pool = (payload.get("subsectorsIn") or []) + (payload.get("rotatingIn") or [])
    ranked = [r for r in pool if r.get("percentile") is not None and r["percentile"] >= 85]
    if ranked:
        r = max(ranked, key=lambda x: x["percentile"])
        name = r.get("industry") or r.get("sector")
        return (f"{name} is running at its {_fmt_pace(r['percentile'])} percentile "
                f"of the last {payload.get('baselineSessions', 0)} sessions "
                f"({_fmt_shift(r['shareShift'])} of share)")
    movers = sorted(pool, key=lambda r: abs(r.get("shareShift") or 0), reverse=True)
    if movers:
        r = movers[0]
        name = r.get("industry") or r.get("sector")
        return f"{name} took {_fmt_shift(r['shareShift'])} of single-name flow"
    return None


def sector_resolver():
    """The ticker → {"sector", "industry"} resolver the rollup injects.

    ⭐ (2026-12-13) `darkpool_trades.sector` is a DEAD COLUMN on everything
    ingested since the 7/24 Massive cutover — the ingest writes "" into sector,
    industry AND security_type — so without this the card classifies nothing
    and renders empty. Measured on production that day: $1.84T over 21 sessions,
    all 3,163 tickers in `unclassified`, equityNotional $0, zero rows.

    The universe-wide `industry_map` (Finviz-seeded, ~12.5k rows, persisted on
    the volume, prewarmed at startup) rather than a per-ticker FMP profile: one
    window carries ~3,200 distinct names, so profile-per-ticker would be
    thousands of requests per build. Returns None if the map cannot be
    imported, which leaves every row on its stored sector — the old behaviour,
    never a wrong sector.
    """
    try:
        from api.services import industry_map
    except Exception:  # noqa: BLE001
        log.warning("[darkpool-sectors] industry_map unavailable; "
                    "rows keep their stored sector")
        return None
    return industry_map.get_groups


def build_rotation(days: int = 21, top_n: int = 6, top_subsectors: int = 5,
                   min_notional: float = 5e6, lookback_days: int = 126) -> dict:
    """Pull the rotation payload and attach the headline."""
    from api.darkpool_db import get_sector_rotation

    payload = get_sector_rotation(
        days=days, extra_fund_tickers=_extra_fund_tickers(),
        lookback_days=lookback_days, min_notional=min_notional,
        top_n=top_n, top_subsectors=top_subsectors,
        resolve_groups=sector_resolver())
    payload["headline"] = _headline(payload)
    return payload


# ── render ─────────────────────────────────────────────────────────────────
def render_card(sections: list[tuple], date_text: str, summary: dict) -> bytes:
    """sections = [(label, rows, rising), ...]; rows are rotation rows."""
    from PIL import Image, ImageDraw, ImageFont

    def font(name, pt):
        return ImageFont.truetype(os.path.join(_ASSETS, name), int(pt * _SS))

    def s(v):
        return int(v * _SS)

    sections = [(lbl, rows, up) for lbl, rows, up in sections if rows]
    body_h = sum(_SECH + max(1, len(rows)) * _ROWH for _, rows, _ in sections) or _ROWH
    H = _TOP + body_h + 76

    img = Image.new("RGB", (s(_W), s(H)), _BG)
    d = ImageDraw.Draw(img)
    f_title = font("DejaVuSans-Bold.ttf", 30)
    f_date = font("DejaVuSans.ttf", 19)
    f_head = font("DejaVuSans-Bold.ttf", 19)
    f_sub = font("DejaVuSans.ttf", 14)
    f_hdr = font("DejaVuSans-Bold.ttf", 12)
    f_sec = font("DejaVuSans-Bold.ttf", 14)
    f_row = font("InstrumentSansTab-Regular.ttf", 15)
    f_rowb = font("InstrumentSansTab-SemiBold.ttf", 15)
    f_name = font("DejaVuSans.ttf", 13)
    f_arrow = font("DejaVuSans.ttf", 14)   # InstrumentSansTab has no U+2192
    f_foot = font("DejaVuSans.ttf", 12)

    def txt(x, y, t, fnt, fill, align="l"):
        t = str(t)
        w = d.textlength(t, font=fnt)
        if align == "r":
            d.text((x * _SS - w, y * _SS), t, font=fnt, fill=fill)
        else:
            d.text((s(x), s(y)), t, font=fnt, fill=fill)
        return w / _SS

    d.rectangle([0, 0, s(_W), s(_TOP - 60)], fill=_BAND)
    try:
        logo = Image.open(os.path.join(_ASSETS, "compass-mark.png")).convert("RGBA")
        logo.putdata([(r, g, b, 0 if (r > 242 and g > 242 and b > 242) else a)
                      for (r, g, b, a) in logo.getdata()])
        logo = logo.resize((s(48), s(48)), Image.LANCZOS)
        img.paste(logo, (s(32), s(18)), logo)
    except Exception:  # noqa: BLE001 — the mark is decoration
        pass
    tx = 94
    tx += txt(tx, 24, "UCT Intelligence", f_title, _GOLD) + 12
    tx += txt(tx, 24, "· Sector Rotation", f_title, _GOLD_DIM) + 12
    txt(tx, 32, "— " + date_text, f_date, _DIM)

    # The headline is the point of the card: one line you can act on.
    hl = summary.get("headline")
    if hl:
        txt(36, 74, hl, f_head, _TXT)

    equity = summary.get("equityNotional") or 0
    funds = (summary.get("funds") or {}).get("notional") or 0
    lx = 36
    lx += txt(lx, 106, f"{_fmt_n(equity)} single-name", f_sub, _GOLD_DIM) + 14
    lx += txt(lx, 106, f"Funds & Index {_fmt_n(funds)} (held out)", f_sub, _DIM) + 14
    biggest = summary.get("bySize") or []
    if biggest:
        ref = " · ".join(f"{b['sector']} {_fmt_n(b['notional'])}" for b in biggest[:4])
        txt(lx, 106, f"Largest: {ref}", f_sub, _DIM)

    txt(36, 130, f"SHARE = % of single-name flow · SHIFT = its change vs the prior "
                 f"{summary.get('days', 21)} sessions · FLOW $ = the dollar change. Losing SHARE "
                 f"while FLOW $ rises is a crowded tape, not a sector going quiet.", f_sub, _DIM)
    txt(36, 152, f"PACE ranks this window's $/session against the sector's OWN last "
                 f"{summary.get('baselineSessions', 0)} sessions — amber = unusually busy for "
                 f"itself, blue = unusually quiet.", f_sub, _DIM)
    txt(36, 174, "Notional TRADED, not inflow — a dark-pool print is a cross, with no side. "
                 "Funds are held out of the ranking.", f_sub, _DIM)

    for key, hdr, x, al in _COLS:
        if hdr:
            txt(x, _TOP - 30, hdr, f_hdr, _DIM, al)
    d.rectangle([s(36), s(_TOP - 10), s(_W - 36), s(_TOP - 10) + 1], fill=_DIV)

    y = _TOP + 4
    for label, rows, rising in sections:
        d.rectangle([0, s(y - 4), s(_W), s(y - 4) + s(_SECH - 6)], fill=_BAND)
        txt(40, y, label, f_sec, _UP if rising else _DN)
        y += _SECH
        for i, it in enumerate(rows):
            if i % 2 == 1:
                d.rectangle([0, s(y - 6), s(_W), s(y - 6) + s(_ROWH)], fill=_ROWALT)
            tone = _UP if it.get("rising") else _DN
            for key, _hdr, x, al in _COLS:
                if key == "rank":
                    txt(x, y + 1, str(i + 1), f_row, _DIM)
                elif key == "sector":
                    # The label zone ends where SHARE begins. A long industry
                    # name plus its parent ("Drug Manufacturers - General" +
                    # "Healthcare") overruns it, so the parent — the nicety —
                    # is dropped when it does not fit. The name never is.
                    limit = _COLS[2][2] - 90
                    name = it.get("industry") or it.get("sector")
                    w = txt(x, y, _clip(name, 30), f_rowb, _TXT)
                    parent = it.get("sector") if it.get("industry") else None
                    if parent:
                        ptxt = _clip(parent, 18)
                        pw = d.textlength(ptxt, font=f_name) / _SS
                        if x + w + 8 + pw <= limit:
                            txt(x + w + 8, y + 2, ptxt, f_name, _DIM)
                elif key == "share":
                    txt(x, y + 1, f"{_fmt_share(it.get('sharePrior'))} \u2192 "
                                  f"{_fmt_share(it.get('shareNow'))}", f_arrow, _TXT, "r")
                elif key == "shift":
                    txt(x, y, _fmt_shift(it.get("shareShift")), f_rowb, tone, "r")
                elif key == "flow":
                    ch = it.get("change")
                    txt(x, y, _fmt_pct(ch), f_row, _pct_color(ch), "r")
                elif key == "pace":
                    txt(x, y, _fmt_pace(it.get("percentile")), f_rowb,
                        _pace_color(it.get("percentile")), "r")
                elif key == "driver":
                    txt(x, y + 1, _driver_text(it), f_name, _CYAN)
                elif key == "breadth":
                    txt(x, y + 1, _breadth_text(it), f_name, _DIM, "r")
            y += _ROWH
        y += 6

    d.rectangle([s(36), s(H - 42), s(_W - 36), s(H - 42) + 1], fill=_DIV)
    txt(36, H - 34, f"UCT Intelligence  ·  {_fmt_n(summary.get('equityNotional'))} single-name "
                    f"·  baseline {summary.get('baselineSessions', 0)} sessions  ·  "
                    f"non-directional", f_foot, _DIM)
    txt(_W - 36, H - 34, "uctintelligence.com", f_foot, _GOLD_DIM, "r")

    out = img.resize((_W, H), Image.LANCZOS)
    buf = io.BytesIO()
    out.save(buf, format="PNG")
    return buf.getvalue()


def _date_text(summary: dict) -> str:
    dates = summary.get("dates") or []
    if not dates:
        return ""
    newest, oldest = dates[0], dates[-1]
    return f"{oldest} – {newest}" if newest != oldest else str(newest)


# ── orchestration ──────────────────────────────────────────────────────────
def run_sector_rotation(*, force: bool = False, post: bool = True) -> dict:
    """Build + optionally post the Sector Rotation card. ``force`` bypasses the
    DARKPOOL_SECTORS_ENABLED gate (manual trigger); ``post=False`` returns the
    PNG under 'png' for preview. Never raises."""
    try:
        if os.getenv("DARKPOOL_SECTORS_ENABLED", "0") != "1" and not force:
            return {"ok": False, "reason": "disabled (DARKPOOL_SECTORS_ENABLED != 1)"}

        days = int(os.getenv("DARKPOOL_SECTORS_DAYS", "21"))
        top_n = int(os.getenv("DARKPOOL_SECTORS_TOP_N", "6"))
        subs_n = int(os.getenv("DARKPOOL_SECTORS_SUBS_N", "5"))
        min_n = float(os.getenv("DARKPOOL_SECTORS_MIN_NOTIONAL", "5e6"))
        lookback = int(os.getenv("DARKPOOL_SECTORS_LOOKBACK", "126"))

        payload = build_rotation(days=days, top_n=top_n, top_subsectors=subs_n,
                                 min_notional=min_n, lookback_days=lookback)

        sections = [
            ("ROTATING IN", payload.get("rotatingIn") or [], True),
            ("ROTATING OUT", payload.get("rotatingOut") or [], False),
            ("SUBSECTORS  —  GAINING SHARE", payload.get("subsectorsIn") or [], True),
            ("SUBSECTORS  —  LOSING SHARE", payload.get("subsectorsOut") or [], False),
        ]
        png = render_card(sections, _date_text(payload), payload)

        res: dict = {"ok": True,
                     "rotatingIn": len(payload.get("rotatingIn") or []),
                     "rotatingOut": len(payload.get("rotatingOut") or []),
                     "headline": payload.get("headline")}
        if not post:
            res["png"] = png
            return res
        if not any(rows for _, rows, _ in sections):
            res.update(posted=False, reason="no classified sector flow in the window")
            return res
        wh = _webhook()
        if not wh:
            res.update(posted=False,
                       reason="no webhook (set DARKPOOL_SECTORS_WEBHOOK_URL)")
            log.error("[darkpool-sectors] NOT posted — no webhook configured.")
            return res
        from api.darkpool_eod import _post_discord_image
        ok, detail = _post_discord_image(wh, png, "", filename="dark_pool_sectors.png")
        res.update(posted=ok, detail=detail)
        log.info("[darkpool-sectors] in=%d out=%d posted=%s (%s)",
                 res["rotatingIn"], res["rotatingOut"], ok, detail)
        return res
    except Exception as e:  # noqa: BLE001
        log.exception("[darkpool-sectors] run failed")
        return {"ok": False, "reason": f"error: {e}"}

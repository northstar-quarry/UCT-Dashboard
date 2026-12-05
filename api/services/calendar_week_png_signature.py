"""UCT Signature skin for the week-ahead cards (docs/uct-signature-style.md).

A SIBLING of `calendar_week_png`, not an edit of it: the default card (and the
Discord poster that posts it) stays byte-for-byte as it was, and this module
only re-dresses the same payload. Same inputs, same selection, same layout
constants, same logo tiles -- only the chrome changes:

  graphite panel, soft #1a1b1f day cards (no outlines), sentence case, quiet
  "Before open" / "After close" labels with faint counts, and gold used ONLY as
  a touch: today's column (when today is in the week) and a small dot under the
  names the default card rings as notable.

Dumb and deterministic like its sibling: zero network calls, same inputs ->
same bytes. `today_label` (e.g. 'WED 9') is passed in, never read from a clock.
"""
from __future__ import annotations

import io

from PIL import Image, ImageDraw

from api.services.calendar_png_common import (
    SITE, compass, font, logo_tile, truncate,
)
from api.services.calendar_week_png import (
    _CELL_H, _CELL_W, _COLS, _DAY_HEAD_H, _ECON_ROW_H, _FOOTER_H, _MIN_H,
    _MORE_H, _PAD, _PANEL_W, _SESSION_H, _TILE, GRID_COLS, GRID_ROWS,
    MAX_ECON_PER_DAY, MAX_PER_SESSION, MAX_TBD, W, _panel_x, is_dmh, is_est,
    tbd_label,
)

# docs/uct-signature-style.md section 2 (dark tokens)
PANEL = (17, 18, 20)        # #111214
CARD = (26, 27, 31)         # #1a1b1f
HAIR = (38, 40, 44)         # #26282c
TEXT = (237, 237, 237)      # #ededed
BRIGHT = (248, 247, 243)    # #f8f7f3
DIM = (169, 165, 155)       # #a9a59b
FAINT = (147, 147, 154)     # #93939a
GOLD = (220, 187, 94)       # #dcbb5e -- a touch, never a fill

_GRID_TOP = 176
_RADIUS = 9

# The app's own sans (docs/uct-signature-style.md: "the app sans, --font-sans"),
# as static TTFs cut from app/public/fonts by tools/build_instrument_sans_ttf.py.
# The default card keeps DejaVu (calendar_png_common.REG/BOLD) byte-for-byte.
# TAB_* has tabular figures baked in: times, dates, counts and est/prior values
# line up column to column without PIL needing raqm for the `tnum` feature.
SANS = "InstrumentSans-Regular.ttf"
SANS_MED = "InstrumentSans-Medium.ttf"
SANS_SEMI = "InstrumentSans-SemiBold.ttf"
SANS_BOLD = "InstrumentSans-Bold.ttf"
TAB = "InstrumentSansTab-Regular.ttf"
TAB_MED = "InstrumentSansTab-Medium.ttf"
TAB_SEMI = "InstrumentSansTab-SemiBold.ttf"
SIG_FONTS = (SANS, SANS_MED, SANS_SEMI, SANS_BOLD, TAB, TAB_MED, TAB_SEMI)

NO_RELEASES = "No major releases"

# A missing logo is a quiet raised square with the initial in the app sans --
# never the default card's gold ring (the style allows no gold borders).
_MONOGRAM = {"font": SANS_SEMI, "fill": (34, 35, 39, 255), "ring": (56, 59, 65, 255),
             "ink": TEXT + (255,), "ring_w": 1}


def _header(img, dr, title: str, subtitle: str) -> None:
    mark = compass(30)
    if mark is not None:
        img.paste(mark, (44, 36), mark)
    dr.text((84, 40), "UCT Intelligence", font=font(SANS_MED, 18), fill=DIM)
    dr.text((44, 80), title, font=font(SANS_BOLD, 38), fill=BRIGHT)
    dr.text((46, 131), subtitle, font=font(SANS, 20), fill=DIM)


def _footer(dr, h: int, notable: bool = False) -> None:
    dr.text((44, h - 40), SITE, font=font(SANS, 15), fill=FAINT)
    if notable:
        # The key to the gold dot drawn under marquee names -- only on a card
        # that actually carries one, so the legend never explains nothing.
        lf = font(SANS, 15)
        t = "notable"
        tw = dr.textlength(t, font=lf)
        tx = W - 44 - tw
        dr.text((tx, h - 40), t, font=lf, fill=FAINT)
        cx, cy = tx - 10, h - 40 + 10
        dr.ellipse([cx - 2.5, cy - 2.5, cx + 2.5, cy + 2.5], fill=GOLD)


def _hidden_note(n: int) -> str:
    """What a session prints when it has reporters but draws none of them.

    `build_payloads` draws only names that clear its floor (>= $1B cap or
    watched by >= MIN_DRAW_EW); the rest stay in the session count and in the
    day's `+N more`. A bare "-" under "Before open 1" contradicted the count,
    so the card says what the missing name is instead."""
    return f"{n} smaller name" + ("" if n == 1 else "s")


def _card(dr, x: int, y: int, h: int) -> None:
    dr.rounded_rectangle([x, y, x + _PANEL_W, y + h], radius=_RADIUS, fill=CARD)


def _day_head(dr, x: int, y: int, label: str, count, today: bool) -> int:
    """`Mon 7` -- name bright, date dim, count faint, a hairline under it. The
    single gold touch on the card sits here, under today's name, if today is in
    the week."""
    parts = (label or "").split()
    day_s = parts[0].capitalize() if parts else ""
    num_s = parts[1] if len(parts) > 1 else ""
    df = font(SANS_BOLD, 20)
    dr.text((x + _PAD, y + 13), day_s, font=df, fill=BRIGHT)
    nx = x + _PAD + dr.textlength(day_s, font=df) + 7
    if num_s:
        dr.text((nx, y + 14), num_s, font=font(TAB, 19), fill=DIM)
    if count:
        cf = font(TAB, 14)
        cw = dr.textlength(str(count), font=cf)
        dr.text((x + _PANEL_W - _PAD - cw, y + 17), str(count), font=cf, fill=FAINT)
    if today:
        end = nx + (dr.textlength(num_s, font=font(TAB, 19)) if num_s else 0)
        dr.rectangle([x + _PAD, y + 38, end, y + 39], fill=GOLD)
    dr.line([(x + _PAD, y + _DAY_HEAD_H - 2), (x + _PANEL_W - _PAD, y + _DAY_HEAD_H - 2)],
            fill=HAIR, width=1)
    return y + _DAY_HEAD_H


def _session_head(dr, x: int, y: int, text: str, count: int) -> int:
    sf = font(SANS_MED, 14)
    dr.text((x + _PAD, y + 5), text, font=sf, fill=DIM)
    if count:
        tw = dr.textlength(text, font=sf)
        dr.text((x + _PAD + tw + 8, y + 5), str(count), font=sf, fill=FAINT)
    return y + _SESSION_H - 6


def _tag(dr, right: float, top: float, text: str) -> None:
    tf = font(SANS_MED, 11)
    tw = dr.textlength(text, font=tf)
    w, h = tw + 8, 14
    dr.rounded_rectangle([right - w, top, right, top + h], radius=5,
                         fill=PANEL + (240,), outline=HAIR + (255,), width=1)
    dr.text((right - w + 4, top + 1), text, font=tf, fill=FAINT)


def _logo_cell(img, dr, x: int, y: int, entry: dict) -> None:
    sym = (entry.get("sym") or "").upper()
    lx = x + (_CELL_W - _TILE) // 2
    tile = logo_tile(sym, _TILE, entry.get("logo_path"), monogram=_MONOGRAM)
    img.paste(tile, (lx, y), tile)
    r = int(_TILE * 0.24)
    dr.rounded_rectangle([lx, y, lx + _TILE - 1, y + _TILE - 1], radius=r,
                         outline=(255, 255, 255, 26), width=1)
    tf = font(SANS_SEMI, 13)
    label = truncate(dr, sym, tf, _CELL_W - 2)
    tw = dr.textlength(label, font=tf)
    dr.text((x + (_CELL_W - tw) / 2, y + _TILE + 7), label, font=tf, fill=TEXT)
    if entry.get("marquee"):
        cx, cy = x + _CELL_W / 2, y + _TILE + 28
        dr.ellipse([cx - 2.5, cy - 2.5, cx + 2.5, cy + 2.5], fill=GOLD)
    if is_dmh(entry):
        _tag(dr, lx + _TILE + 5, y - 5, "mkt")
    if is_est(entry):
        _tag(dr, lx + _TILE + 5, y + _TILE - 9, "est.")


def _more(dr, x: int, y: int, n: int) -> None:
    t = f"+{n} more"
    tf = font(SANS_MED, 14)
    tw = dr.textlength(t, font=tf)
    dr.text((x + (_PANEL_W - tw) / 2, y + 5), t, font=tf, fill=FAINT)


def _centered(dr, h: int, msg: str) -> None:
    mf = font(SANS, 24)
    mw = dr.textlength(msg, font=mf)
    dr.text(((W - mw) / 2, h / 2 - 20), msg, font=mf, fill=DIM)


def _png(img) -> bytes:
    out = io.BytesIO()
    img.save(out, format="PNG")
    return out.getvalue()


def _is_today(label: str, today_label: str | None) -> bool:
    return bool(today_label) and (label or "").upper() == today_label.upper()


def render_earnings_week_png(week_label: str, days: list[dict],
                             today_label: str | None = None) -> bytes:
    shown = days[:_COLS]

    def _rows(key: str) -> int:
        n = max((min(len(d.get(key) or []), MAX_PER_SESSION) for d in shown), default=0)
        return max((n + GRID_COLS - 1) // GRID_COLS, 1)
    r_bmo, r_amc = _rows("bmo"), _rows("amc")
    has_tbd = any(d.get("tbd") for d in shown)
    has_more = any(int(d.get("overflow") or 0) > 0 for d in shown)

    sess = _SESSION_H - 6
    panel_h = (_DAY_HEAD_H
               + sess + r_bmo * _CELL_H
               + 8 + sess + r_amc * _CELL_H
               + (8 + sess + _CELL_H if has_tbd else 0)
               + (_MORE_H if has_more else 0) + 10)
    H = max(_MIN_H, _GRID_TOP + panel_h + _FOOTER_H)

    img = Image.new("RGB", (W, H), PANEL)
    dr = ImageDraw.Draw(img, "RGBA")
    _header(img, dr, "The week ahead: earnings", week_label)

    if not any((d.get("bmo") or d.get("amc") or d.get("tbd")) for d in shown):
        _centered(dr, H, "No scheduled reporters for this week.")
        _footer(dr, H)
        return _png(img)

    # Only names actually DRAWN can carry the dot, so only they earn the legend.
    notable = any(e.get("marquee")
                  for d in shown
                  for e in ((d.get("bmo") or [])[:MAX_PER_SESSION]
                            + (d.get("amc") or [])[:MAX_PER_SESSION]
                            + ((d.get("tbd") or [])[:MAX_TBD] if has_tbd else [])))

    for i, day in enumerate(shown):
        x = _panel_x(i)
        _card(dr, x, _GRID_TOP, panel_h)
        label = day.get("label", "")
        y = _day_head(dr, x, _GRID_TOP, label, day.get("total"),
                      _is_today(label, today_label))

        for key, text, rows in (("bmo", "Before open", r_bmo),
                                ("amc", "After close", r_amc)):
            entries = (day.get(key) or [])[:MAX_PER_SESSION]
            if key == "amc":
                y += 8
            n_true = day.get(f"{key}_n")
            if n_true is None:
                n_true = len(day.get(key) or [])
            y = _session_head(dr, x, y, text, n_true)
            if not entries:
                dr.text((x + _PAD, y + 4),
                        _hidden_note(n_true) if n_true else "—",
                        font=font(SANS, 14 if n_true else 15), fill=FAINT)
            for idx, e in enumerate(entries):
                _logo_cell(img, dr, x + _PAD + (idx % GRID_COLS) * _CELL_W,
                           y + (idx // GRID_COLS) * _CELL_H, e)
            y += rows * _CELL_H

        if has_tbd:
            tbd = (day.get("tbd") or [])[:MAX_TBD]
            y += 8
            n_tbd = day.get("tbd_n")
            if n_tbd is None:
                n_tbd = len(day.get("tbd") or [])
            t_text = ("During market hours" if tbd_label(day) == "DURING MARKET"
                      else "Time to be confirmed")
            y = _session_head(dr, x, y, t_text, n_tbd)
            if not tbd:
                dr.text((x + _PAD, y + 4),
                        _hidden_note(n_tbd) if n_tbd else "—",
                        font=font(SANS, 14 if n_tbd else 15), fill=FAINT)
            for idx, e in enumerate(tbd):
                _logo_cell(img, dr, x + _PAD + idx * _CELL_W, y, e)
            y += _CELL_H

        overflow = int(day.get("overflow") or 0)
        if overflow > 0:
            _more(dr, x, y, overflow)

    _footer(dr, H, notable)
    return _png(img)


def render_econ_week_png(week_label: str, days: list[dict],
                         today_label: str | None = None) -> bytes:
    shown = days[:_COLS]
    n_ev = max((min(len(d.get("events") or []), MAX_ECON_PER_DAY) for d in shown),
               default=0)
    has_more = any(len(d.get("events") or []) > MAX_ECON_PER_DAY for d in shown)

    panel_h = (_DAY_HEAD_H + 6 + max(n_ev, 1) * _ECON_ROW_H
               + (_MORE_H if has_more else 0) + 8)
    H = max(_MIN_H, _GRID_TOP + panel_h + _FOOTER_H)

    img = Image.new("RGB", (W, H), PANEL)
    dr = ImageDraw.Draw(img, "RGBA")
    _header(img, dr, "The week ahead: economic events", week_label)

    if not any(d.get("events") for d in shown):
        _centered(dr, H, "No major economic events scheduled this week.")
        _footer(dr, H)
        return _png(img)

    for i, day in enumerate(shown):
        x = _panel_x(i)
        _card(dr, x, _GRID_TOP, panel_h)
        label = day.get("label", "")
        events = (day.get("events") or [])[:MAX_ECON_PER_DAY]
        y = _day_head(dr, x, _GRID_TOP, label, len(day.get("events") or []) or None,
                      _is_today(label, today_label))
        y += 6

        if not events:
            dr.text((x + _PAD, y + 4), NO_RELEASES, font=font(SANS, 15), fill=FAINT)
            continue

        for n, ev in enumerate(events):
            hot = bool(ev.get("is_fed")) or bool(ev.get("is_key"))
            # A neutral rail marks what moves a tape; ordinary prints stay quiet.
            dr.rounded_rectangle([x + _PAD, y + 2, x + _PAD + 2, y + _ECON_ROW_H - 20],
                                 radius=1, fill=DIM if hot else HAIR)
            tx = x + _PAD + 12
            dr.text((tx, y - 1), ev.get("time") or "", font=font(TAB_SEMI, 17),
                    fill=BRIGHT if hot else TEXT)
            nf = font(SANS_SEMI, 15) if hot else font(SANS, 15)
            dr.text((tx, y + 24),
                    truncate(dr, ev.get("event") or "", nf, _PANEL_W - _PAD - 20),
                    font=nf, fill=TEXT if hot else DIM)
            est, prior = ev.get("estimate"), ev.get("prior")
            bits = []
            if est not in (None, ""):
                bits.append(f"est {est}")
            if prior not in (None, ""):
                bits.append(f"prior {prior}")
            if bits:
                mf = font(TAB, 13)
                dr.text((tx, y + 44),
                        truncate(dr, "    ".join(bits), mf, _PANEL_W - _PAD - 20),
                        font=mf, fill=FAINT)
            y += _ECON_ROW_H
            if n < len(events) - 1:
                dr.line([(x + _PAD, y - 14), (x + _PANEL_W - _PAD, y - 14)],
                        fill=HAIR, width=1)

        extra = len(day.get("events") or []) - len(events)
        if extra > 0:
            _more(dr, x, y - 8, extra)

    _footer(dr, H)
    return _png(img)

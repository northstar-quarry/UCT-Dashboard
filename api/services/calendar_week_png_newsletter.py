"""Newsletter skin for the week-ahead cards (Sunday Scans; owner 2026-12-18: "make the
earnings calendar and economic event screenshots a lot cleaner and clearer").

A SIBLING of `calendar_week_png` / `calendar_week_png_signature`: same payload from
`build_payloads`, same selection, same Signature palette and app sans. What changes is
the GEOMETRY, for where it is read: Substack draws a post image 728px wide. The 1600px
cards shrank ~2.2x there, so their 13-15px labels landed at ~6px. This card is 1120px
wide (~1.5x), drops the 176px title block for one header line, and:

  - economic events: EVERY event is drawn (no "+N more"), names WRAP instead of being
    cut with an ellipsis, est / prior on their own line;
  - earnings: larger tiles and tickers, three to a row;
  - no footer band (the brand sits in the header line).

Dumb and deterministic: zero network calls, same inputs -> same bytes.
"""
from __future__ import annotations

import io

from PIL import Image, ImageDraw

from api.services.calendar_png_common import compass, font, logo_tile, truncate
from api.services.calendar_week_png import MAX_PER_SESSION, MAX_TBD, is_dmh, is_est, tbd_label
from api.services.calendar_week_png_signature import (
    BRIGHT, CARD, DIM, FAINT, GOLD, HAIR, PANEL, TEXT,
    SANS, SANS_BOLD, SANS_MED, SANS_SEMI, TAB, TAB_SEMI, _MONOGRAM, _hidden_note,
)

W = 1120
_MARGIN = 24
_GUTTER = 12
_COLS = 5
_PANEL_W = (W - _MARGIN * 2 - _GUTTER * (_COLS - 1)) // _COLS
_PAD = 12
_HEAD_H = 76                    # the one header line
_GRID_TOP = _HEAD_H
_BOTTOM = 24
_RADIUS = 10
_DAY_HEAD_H = 52
_EMPTY_H = 60

GRID_COLS = 3
_CELL_W = (_PANEL_W - _PAD * 2) // GRID_COLS
_TILE = 50
_CELL_H = _TILE + 34
_SESSION_H = 34

_TIME_F = (TAB_SEMI, 23)
_NAME_F = (SANS, 19)
_NAME_HOT_F = (SANS_SEMI, 19)
_NAME_LH = 24
_META_F = (TAB, 16)
_META_LH = 21
_NAME_MAX_LINES = 4


def _x(i: int) -> int:
    return _MARGIN + i * (_PANEL_W + _GUTTER)


def _wrap(dr, text: str, f, width: int, max_lines: int) -> list[str]:
    """Greedy word wrap; the last allowed line is ellipsised only if text remains."""
    words = (text or "").split()
    lines: list[str] = []
    cur = ""
    for w in words:
        cand = f"{cur} {w}".strip()
        if dr.textlength(cand, font=f) <= width or not cur:
            cur = cand
        else:
            lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    if len(lines) > max_lines:
        rest = " ".join(lines[max_lines - 1:])
        lines = lines[:max_lines - 1] + [truncate(dr, rest, f, width)]
    return [truncate(dr, ln, f, width) for ln in lines]


def _header(img, dr, title: str, week_label: str) -> None:
    tf = font(SANS_BOLD, 32)
    dr.text((_MARGIN + 2, 18), title, font=tf, fill=BRIGHT)
    tx = _MARGIN + 2 + dr.textlength(title, font=tf) + 16
    dr.text((tx, 28), week_label, font=font(SANS, 21), fill=DIM)
    bf = font(SANS_MED, 18)
    brand = "UCT Intelligence"
    bw = dr.textlength(brand, font=bf)
    bx = W - _MARGIN - bw
    dr.text((bx, 28), brand, font=bf, fill=DIM)
    mark = compass(26)
    if mark is not None:
        img.paste(mark, (int(bx - 34), 25), mark)


def _card(dr, x: int, h: int) -> None:
    dr.rounded_rectangle([x, _GRID_TOP, x + _PANEL_W, _GRID_TOP + h], radius=_RADIUS, fill=CARD)


def _day_head(dr, x: int, label: str, count, today: bool) -> int:
    y = _GRID_TOP
    parts = (label or "").split()
    day_s = parts[0].capitalize() if parts else ""
    num_s = parts[1] if len(parts) > 1 else ""
    df = font(SANS_BOLD, 25)
    dr.text((x + _PAD, y + 13), day_s, font=df, fill=BRIGHT)
    nx = x + _PAD + dr.textlength(day_s, font=df) + 8
    nf = font(TAB, 24)
    if num_s:
        dr.text((nx, y + 14), num_s, font=nf, fill=DIM)
    if count:
        cf = font(TAB, 17)
        cw = dr.textlength(str(count), font=cf)
        dr.text((x + _PANEL_W - _PAD - cw, y + 19), str(count), font=cf, fill=FAINT)
    if today:
        end = nx + (dr.textlength(num_s, font=nf) if num_s else 0)
        dr.rectangle([x + _PAD, y + 44, end, y + 45], fill=GOLD)
    dr.line([(x + _PAD, y + _DAY_HEAD_H - 2), (x + _PANEL_W - _PAD, y + _DAY_HEAD_H - 2)],
            fill=HAIR, width=1)
    return y + _DAY_HEAD_H


def _png(img) -> bytes:
    out = io.BytesIO()
    img.save(out, format="PNG")
    return out.getvalue()


def _is_today(label: str, today_label: str | None) -> bool:
    return bool(today_label) and (label or "").upper() == today_label.upper()


def _empty(dr, h: int, msg: str) -> None:
    mf = font(SANS, 24)
    mw = dr.textlength(msg, font=mf)
    dr.text(((W - mw) / 2, _GRID_TOP + (h - _GRID_TOP) / 2 - 16), msg, font=mf, fill=DIM)


# ── economic events ──────────────────────────────────────────────────────────

def _econ_layout(dr, ev: dict) -> tuple[list[str], str, int]:
    hot = bool(ev.get("is_fed")) or bool(ev.get("is_key"))
    nf = font(*(_NAME_HOT_F if hot else _NAME_F))
    inner = _PANEL_W - _PAD * 2 - 12
    lines = _wrap(dr, ev.get("event") or "", nf, inner, _NAME_MAX_LINES)
    bits = []
    est, prior = ev.get("estimate"), ev.get("prior")
    if est not in (None, ""):
        bits.append(f"est {est}")
    if prior not in (None, ""):
        bits.append(f"prior {prior}")
    mf = font(*_META_F)
    # est and prior share a line when they fit, else one each - never an ellipsis on a number.
    joined = "   ".join(bits)
    meta = ([joined] if bits and dr.textlength(joined, font=mf) <= inner
            else [truncate(dr, b, mf, inner) for b in bits])
    h = 10 + 28 + len(lines) * _NAME_LH + (len(meta) * _META_LH + 2 if meta else 0) + 12
    return lines, meta, h


def render_econ_week_png(week_label: str, days: list[dict],
                         today_label: str | None = None) -> bytes:
    shown = days[:_COLS]
    probe = ImageDraw.Draw(Image.new("RGB", (8, 8)))
    laid = [[(_econ_layout(probe, ev), ev) for ev in (d.get("events") or [])] for d in shown]
    col_h = [sum(l[2] for l, _ in col) if col else _EMPTY_H for col in laid]
    panel_h = _DAY_HEAD_H + 6 + max(col_h, default=_EMPTY_H) + 6
    H = _GRID_TOP + panel_h + _BOTTOM

    img = Image.new("RGB", (W, H), PANEL)
    dr = ImageDraw.Draw(img, "RGBA")
    _header(img, dr, "Economic calendar", week_label)

    if not any(d.get("events") for d in shown):
        H = 260
        img = Image.new("RGB", (W, H), PANEL)
        dr = ImageDraw.Draw(img, "RGBA")
        _header(img, dr, "Economic calendar", week_label)
        _empty(dr, H, "No major economic events scheduled this week.")
        return _png(img)

    for i, day in enumerate(shown):
        x = _x(i)
        _card(dr, x, panel_h)
        label = day.get("label", "")
        events = laid[i]
        y = _day_head(dr, x, label, len(events) or None, _is_today(label, today_label)) + 6
        if not events:
            dr.text((x + _PAD, y + 12), "No major releases", font=font(SANS, 18), fill=FAINT)
            continue
        for n, ((lines, meta, h), ev) in enumerate(events):
            hot = bool(ev.get("is_fed")) or bool(ev.get("is_key"))
            dr.rounded_rectangle([x + _PAD, y + 12, x + _PAD + 3, y + h - 12],
                                 radius=1, fill=GOLD if hot else HAIR)
            tx = x + _PAD + 12
            dr.text((tx, y + 8), ev.get("time") or "", font=font(*_TIME_F),
                    fill=BRIGHT if hot else TEXT)
            nf = font(*(_NAME_HOT_F if hot else _NAME_F))
            ly = y + 10 + 28
            for ln in lines:
                dr.text((tx, ly), ln, font=nf, fill=BRIGHT if hot else TEXT)
                ly += _NAME_LH
            for mi, m in enumerate(meta):
                dr.text((tx, ly + 2 + mi * _META_LH), m, font=font(*_META_F), fill=DIM)
            y += h
            if n < len(events) - 1:
                dr.line([(x + _PAD, y), (x + _PANEL_W - _PAD, y)], fill=HAIR, width=1)
    return _png(img)


# ── earnings ─────────────────────────────────────────────────────────────────

def _tag(dr, right: float, top: float, text: str) -> None:
    tf = font(SANS_MED, 12)
    tw = dr.textlength(text, font=tf)
    w, h = tw + 8, 16
    dr.rounded_rectangle([right - w, top, right, top + h], radius=5,
                         fill=PANEL + (240,), outline=HAIR + (255,), width=1)
    dr.text((right - w + 4, top + 1), text, font=tf, fill=DIM)


def _logo_cell(img, dr, x: int, y: int, entry: dict) -> None:
    sym = (entry.get("sym") or "").upper()
    lx = x + (_CELL_W - _TILE) // 2
    tile = logo_tile(sym, _TILE, entry.get("logo_path"), monogram=_MONOGRAM)
    img.paste(tile, (lx, y), tile)
    dr.rounded_rectangle([lx, y, lx + _TILE - 1, y + _TILE - 1], radius=int(_TILE * 0.24),
                         outline=(255, 255, 255, 26), width=1)
    tf = font(SANS_BOLD, 16)
    label = truncate(dr, sym, tf, _CELL_W)
    tw = dr.textlength(label, font=tf)
    dr.text((x + (_CELL_W - tw) / 2, y + _TILE + 6), label, font=tf, fill=BRIGHT)
    if entry.get("marquee"):
        cx, cy = x + _CELL_W / 2, y + _TILE + 30
        dr.ellipse([cx - 2.5, cy - 2.5, cx + 2.5, cy + 2.5], fill=GOLD)
    if is_dmh(entry):
        _tag(dr, lx + _TILE + 6, y - 6, "mkt")
    if is_est(entry):
        _tag(dr, lx + _TILE + 6, y + _TILE - 10, "est.")


def _session_head(dr, x: int, y: int, text: str, count: int) -> int:
    sf = font(SANS_MED, 17)
    dr.text((x + _PAD, y + 6), text, font=sf, fill=DIM)
    if count:
        tw = dr.textlength(text, font=sf)
        dr.text((x + _PAD + tw + 8, y + 6), str(count), font=font(TAB, 17), fill=FAINT)
    return y + _SESSION_H


def render_earnings_week_png(week_label: str, days: list[dict],
                             today_label: str | None = None) -> bytes:
    shown = days[:_COLS]

    def _rows(key: str, cap: int) -> int:
        n = max((min(len(d.get(key) or []), cap) for d in shown), default=0)
        return max((n + GRID_COLS - 1) // GRID_COLS, 1)
    r_bmo, r_amc = _rows("bmo", MAX_PER_SESSION), _rows("amc", MAX_PER_SESSION)
    has_tbd = any(d.get("tbd") for d in shown)
    r_tbd = _rows("tbd", MAX_TBD) if has_tbd else 0
    has_more = any(int(d.get("overflow") or 0) > 0 for d in shown)

    panel_h = (_DAY_HEAD_H + 6
               + _SESSION_H + r_bmo * _CELL_H
               + 6 + _SESSION_H + r_amc * _CELL_H
               + (6 + _SESSION_H + r_tbd * _CELL_H if has_tbd else 0)
               + (34 if has_more else 0) + 8)
    H = _GRID_TOP + panel_h + _BOTTOM

    img = Image.new("RGB", (W, H), PANEL)
    dr = ImageDraw.Draw(img, "RGBA")
    _header(img, dr, "Earnings calendar", week_label)

    if not any((d.get("bmo") or d.get("amc") or d.get("tbd")) for d in shown):
        H = 260
        img = Image.new("RGB", (W, H), PANEL)
        dr = ImageDraw.Draw(img, "RGBA")
        _header(img, dr, "Earnings calendar", week_label)
        _empty(dr, H, "No scheduled reporters for this week.")
        return _png(img)

    for i, day in enumerate(shown):
        x = _x(i)
        _card(dr, x, panel_h)
        label = day.get("label", "")
        y = _day_head(dr, x, label, day.get("total"), _is_today(label, today_label)) + 6
        sessions = [("bmo", "Before open", r_bmo, MAX_PER_SESSION),
                    ("amc", "After close", r_amc, MAX_PER_SESSION)]
        if has_tbd:
            sessions.append(("tbd", "During market hours" if tbd_label(day) == "DURING MARKET"
                             else "Time to be confirmed", r_tbd, MAX_TBD))
        for si, (key, text, rows, cap) in enumerate(sessions):
            if si:
                y += 6
            entries = (day.get(key) or [])[:cap]
            n_true = day.get(f"{key}_n")
            if n_true is None:
                n_true = len(day.get(key) or [])
            y = _session_head(dr, x, y, text, n_true)
            if not entries:
                dr.text((x + _PAD, y + 4), _hidden_note(n_true) if n_true else "—",
                        font=font(SANS, 16), fill=FAINT)
            for idx, e in enumerate(entries):
                _logo_cell(img, dr, x + _PAD + (idx % GRID_COLS) * _CELL_W,
                           y + 4 + (idx // GRID_COLS) * _CELL_H, e)
            y += rows * _CELL_H
        overflow = int(day.get("overflow") or 0)
        if overflow > 0:
            t = f"+{overflow} smaller name" + ("" if overflow == 1 else "s")
            tf = font(SANS_MED, 16)
            tw = dr.textlength(t, font=tf)
            dr.text((x + (_PANEL_W - tw) / 2, y + 8), t, font=tf, fill=FAINT)
    return _png(img)

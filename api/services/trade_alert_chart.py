"""The picture on a trade alert, drawn in-process with Pillow.

WHY THIS IS NOT THE /chart RENDERER. `/chart` screenshots the dashboard's real chart
page in a headless browser (discord_chart_house): right for a chart a member studies,
seconds too slow for "I just bought this". A trade alert needs a few dozen candles, one
average and the trader's price, so it is drawn directly: no browser, no second service,
no network. It takes bars exactly as /api/bars serves them and returns PNG bytes.

Pure: no env, no clock, no I/O beyond the bundled fonts. The same input always draws the
same pixels, so everything about it can be tested offline.
"""
from __future__ import annotations

import datetime as dt
import functools
import io
import math
import os
from dataclasses import dataclass, field
from zoneinfo import ZoneInfo

ET = ZoneInfo("America/New_York")
_ASSETS = os.path.join(os.path.dirname(__file__), "desk_assets")

W, H = 1600, 900
# The plot: x0..x1 is candles, x1..W is the price axis and the trader's price tag.
PLOT = (48, 176, 1352, 800)
VISIBLE = 48                 # candles drawn; `ema_period` more are read as lead-in
RIGHT_PAD_SLOTS = 2.5        # empty slots after the last candle, so the tag's arrow has room
EMA_PERIOD = 9
MIN_BARS = 3

BG_TOP, BG_BOT = (15, 18, 24), (9, 11, 15)
INK, MUTED, FAINT = (240, 243, 248), (142, 150, 163), (92, 99, 112)
GRID = (28, 33, 42)
EXT_TINT = (24, 33, 48)      # pre/post-market background
UP, DOWN = (46, 196, 134), (240, 82, 104)
EMA_INK = (222, 227, 235)
TAG_BG = (30, 42, 60)
ACCENT = (118, 169, 235)     # the entry line, tag and arrow

INTRADAY = ("5", "15", "60")
TF_WORD = {"5": "5m", "15": "15m", "60": "1h", "D": "Daily"}


@dataclass(frozen=True)
class Mark:
    """One of the trader's prices on the chart: `at` is unix seconds, or None for "now"."""
    label: str
    price: float
    at: float | None = None
    color: tuple = ACCENT


@dataclass(frozen=True)
class Spec:
    symbol: str                  # what the candles are ("ANTD")
    headline: str                # what the trade is ("Short ANT")
    bearish: bool                # which way the headline's arrow points
    subtitle: str                # "Dec 29, 2026 · Entry 5:45:00 PM ET (5m) · After hours"
    corner_label: str            # "POSITION SIZE" / "RESULT"
    corner_value: str            # "<0.1%" / "+4.2%"; "" draws no corner
    signature: str               # the trader's name
    tf: str = "5"
    marks: tuple = field(default_factory=tuple)
    corner_color: tuple = INK
    headline_color: tuple | None = None


@functools.lru_cache(maxsize=64)
def _font(weight: str, size: int, tabular: bool = False):
    from PIL import ImageFont
    family = "InstrumentSansTab" if tabular else "InstrumentSans"
    return ImageFont.truetype(os.path.join(_ASSETS, f"{family}-{weight}.ttf"), size)


@functools.lru_cache(maxsize=1)
def _background():
    """The gradient, built once per process and copied per render."""
    from PIL import Image
    strip = Image.new("RGB", (1, H))
    for y in range(H):
        t = y / (H - 1)
        strip.putpixel((0, y), tuple(round(a + (b - a) * t) for a, b in zip(BG_TOP, BG_BOT)))
    return strip.resize((W, H))


def drawable(text: str) -> str:
    """`text` with every character our font has no shape for removed, so a trader called
    "TSDR 🚀" signs the chart as "TSDR" rather than "TSDR □"."""
    font = _font("Medium", 26)
    blank = bytes(font.getmask("\uffff"))
    out = []
    for ch in str(text or ""):
        if ch.isspace():
            out.append(" ")
        elif ch.isprintable() and ord(ch) < 0x10000 and bytes(font.getmask(ch)) != blank:
            out.append(ch)
    return " ".join("".join(out).split())


def fmt_price(v: float) -> str:
    """3.74 → 3.74 · 1240.5 → 1,240.50 · 0.1234 → 0.1234. Sub-dollar names trade in
    fractions of a cent, and rounding those away would misstate the entry."""
    v = float(v)
    return f"{v:,.2f}" if abs(v) >= 1 else f"{v:.4f}"


def bar_epoch(t) -> float:
    """A bar's start as unix seconds. Intraday bars already are; a daily bar is a date
    ("2026-12-29"), read as that day's 9:30 open in New York."""
    if isinstance(t, (int, float)):
        return float(t)
    d = dt.date.fromisoformat(str(t)[:10])
    return dt.datetime(d.year, d.month, d.day, 9, 30, tzinfo=ET).timestamp()


def session_of(epoch: float) -> str:
    """'pre' | 'regular' | 'post' for a moment, by the New York wall clock."""
    t = dt.datetime.fromtimestamp(epoch, ET)
    mins = t.hour * 60 + t.minute
    if mins < 4 * 60 or mins >= 16 * 60:
        return "post"
    return "pre" if mins < 9 * 60 + 30 else "regular"


def clean_bars(bars) -> list[dict]:
    """Bars with four real prices, oldest first, one per start time."""
    out = {}
    for b in bars or []:
        try:
            o, h, l, c = (float(b[k]) for k in ("o", "h", "l", "c"))
            t = bar_epoch(b["t"])
        except (KeyError, TypeError, ValueError):
            continue
        if min(o, h, l, c) > 0 and all(map(math.isfinite, (o, h, l, c))):
            out[t] = {"t": t, "o": o, "h": max(o, h, l, c), "l": min(o, h, l, c), "c": c}
    return [out[t] for t in sorted(out)]


def ema(values: list[float], period: int) -> list[float]:
    k, out = 2 / (period + 1), []
    for v in values:
        out.append(v if not out else out[-1] + k * (v - out[-1]))
    return out


def pick_tf(opened_at: float, now: float) -> str:
    """The smallest timeframe whose window still holds the whole trade, so an exit chart
    shows both ends of it. 48 candles are 4 hours, 12 hours, 7 regular sessions (hourly
    bars are 7 a day) and about 10 weeks; each limit leaves some of that as room before the entry."""
    held_h = max(0.0, now - opened_at) / 3600
    if held_h <= 3.5:
        return "5"
    if held_h <= 10:
        return "15"
    return "60" if held_h <= 7 * 24 else "D"


def _ticks(lo: float, hi: float, want: int = 6) -> list[float]:
    span = hi - lo
    if span <= 0:
        return [lo]
    raw = span / want
    mag = 10 ** math.floor(math.log10(raw))
    step = next((m * mag for m in (1, 2, 2.5, 5, 10) if m * mag >= raw), 10 * mag)
    first = math.ceil(lo / step) * step
    return [first + i * step for i in range(int((hi - first) / step + 1e-9) + 1)]


def _time_labels(view: list[dict], tf: str) -> list[tuple[int, str]]:
    """(candle index, text): the hour on a 5-minute chart, the day or month above it."""
    out, prev = [], None
    for i, b in enumerate(view):
        t = dt.datetime.fromtimestamp(b["t"], ET)
        if tf == "5":
            key, text = (t.date(), t.hour), t.strftime("%I %p").lstrip("0")
        elif tf == "D":
            key, text = (t.year, t.month), t.strftime("%b")
        else:
            key, text = t.date(), t.strftime("%b ") + str(t.day)
        if prev is not None and key != prev:
            out.append((i, text))
        prev = key
    return out


def _arrow(draw, x: int, y: int, size: int, color, down: bool) -> None:
    """A diagonal ↗ / ↘. Drawn, because the font has no arrow glyphs."""
    a, b = (x, y), (x + size, y + size)
    if not down:
        a, b = (x, y + size), (x + size, y)
    draw.line([a, b], fill=color, width=5)
    head = size * 0.62
    draw.line([(b[0] - head, b[1]), b], fill=color, width=5)
    draw.line([b, (b[0], b[1] - head if down else b[1] + head)], fill=color, width=5)


def _fit(draw, text: str, weight: str, size: int, max_w: float, floor: int = 18):
    """The largest font from `size` down that keeps `text` inside `max_w`."""
    while size > floor and draw.textlength(text, font=_font(weight, size)) > max_w:
        size -= 2
    return _font(weight, size)


def render(spec: Spec, bars) -> bytes:
    """The alert chart as PNG bytes. ValueError when there are not enough candles to be a chart."""
    from PIL import Image, ImageDraw

    clean = clean_bars(bars)
    if len(clean) < MIN_BARS:
        raise ValueError(f"not enough bars to draw {spec.symbol}")
    averages = ema([b["c"] for b in clean], EMA_PERIOD)[-VISIBLE:]
    view = clean[-VISIBLE:]

    img = _background().copy()
    d = ImageDraw.Draw(img)
    x0, y0, x1, y1 = PLOT
    slot = (x1 - x0) / (max(len(view), 24) + RIGHT_PAD_SLOTS)
    body = max(3, int(slot * 0.66)) | 1          # odd, so the wick sits dead centre

    # Every price drawn must fit: the candles, the average, and the trader's own prices.
    # A price far off the tape (a typo, an old entry) would crush the candles flat, so it
    # may stretch the scale to at most twice the candles' own range and is pinned after that.
    lo, hi = min(b["l"] for b in view), max(b["h"] for b in view)
    lo, hi = min(lo, *averages), max(hi, *averages)
    rng = (hi - lo) or hi * 0.01
    lo_cap, hi_cap = lo - rng, hi + rng
    for m in spec.marks:
        lo, hi = min(lo, max(m.price, lo_cap)), max(hi, min(m.price, hi_cap))
    pad = ((hi - lo) or hi * 0.01) * 0.07
    lo, hi = lo - pad, hi + pad

    def px(i: float) -> float:
        return x0 + slot * (i + 0.5)

    def py(p: float) -> float:
        return y1 - (min(max(p, lo), hi) - lo) / (hi - lo) * (y1 - y0)

    # Pre/post-market shading, one block per run of extended-hours candles.
    if spec.tf in ("5", "15"):
        start = None
        for i in range(len(view) + 1):
            ext = i < len(view) and session_of(view[i]["t"]) != "regular"
            if ext and start is None:
                start = i
            elif not ext and start is not None:
                right = x1 if i == len(view) else px(i) - slot / 2
                d.rectangle([px(start) - slot / 2, y0, right, y1], fill=EXT_TINT)
                start = None

    axis = _font("Medium", 21, True)
    mark_ys = [py(m.price) for m in spec.marks]
    for t in _ticks(lo, hi):
        y = py(t)
        d.line([(x0, y), (x1, y)], fill=GRID)
        if all(abs(y - my) > 34 for my in mark_ys):     # never print an axis price under a tag
            d.text((W - 48, y), f"${fmt_price(t)}", font=axis, fill=FAINT, anchor="rm")
    last_x = -1e9
    for i, text in _time_labels(view, spec.tf):
        x = px(i)
        if x - last_x > 90 and x < x1 - 30:
            d.line([(x, y0), (x, y1)], fill=GRID)
            d.text((x, y1 + 26), text, font=axis, fill=FAINT, anchor="mm")
            last_x = x

    for i, b in enumerate(view):
        x, color = round(px(i)), UP if b["c"] >= b["o"] else DOWN
        d.line([(x, py(b["h"])), (x, py(b["l"]))], fill=color, width=2)
        top, bot = sorted((py(b["o"]), py(b["c"])))
        d.rectangle([x - body // 2, round(top), x + body // 2, max(round(bot), round(top) + 1)], fill=color)

    # The average is the one slanted line, so it alone is drawn oversized and shrunk:
    # smooth edges for the cost of one small layer instead of a whole oversized canvas.
    ss, box = 2, (x0, y0, x1, y1)
    layer = Image.new("L", ((x1 - x0) * ss, (y1 - y0) * ss), 0)
    ImageDraw.Draw(layer).line([((px(i) - x0) * ss, (py(v) - y0) * ss) for i, v in enumerate(averages)],
                               fill=235, width=3 * ss, joint="curve")
    img.paste(EMA_INK, box, layer.resize((x1 - x0, y1 - y0), Image.BILINEAR))

    _draw_marks(d, spec, view, px, py, (x0, y0, x1, y1), slot)

    # Header: what the candles are, what the trade is, when, and how big (or how it went).
    title = _font("Bold", 74)
    corner_w = 0
    if spec.corner_value:
        value = _fit(d, spec.corner_value, "Bold", 54, 420, 28)
        d.text((W - 48, 46), spec.corner_label, font=_font("SemiBold", 20), fill=MUTED, anchor="ra")
        d.text((W - 48, 74), spec.corner_value, font=value, fill=spec.corner_color, anchor="ra")
        corner_w = max(d.textlength(spec.corner_value, font=value), 180) + 60
    d.text((x0, 98), spec.symbol, font=title, fill=INK, anchor="ls")
    x = x0 + d.textlength(spec.symbol, font=title) + 26
    tone = spec.headline_color or (DOWN if spec.bearish else UP)
    _arrow(d, int(x), 66, 24, tone, spec.bearish)
    d.text((x + 42, 96), spec.headline, font=_fit(d, spec.headline, "SemiBold", 42, W - 48 - corner_w - x - 42),
           fill=tone, anchor="ls")
    d.text((x0, 140), spec.subtitle, font=_fit(d, spec.subtitle, "Medium", 25, W - 96 - corner_w), fill=MUTED,
           anchor="ls")

    d.line([(x0, 862), (x0 + 34, 862)], fill=EMA_INK, width=4)
    d.text((x0 + 46, 862), f"{EMA_PERIOD} EMA", font=_font("Medium", 23), fill=MUTED, anchor="lm")
    who = drawable(spec.signature)
    if who:
        d.text((W - 48, 862), who, font=_fit(d, who, "SemiBold", 26, 700), fill=INK, anchor="rm")

    buf = io.BytesIO()
    img.save(buf, "PNG", compress_level=3)
    return buf.getvalue()


def _draw_marks(d, spec: Spec, view, px, py, plot, slot) -> None:
    """The trader's prices: a dotted level, a tag on the axis, an arrow to the candle."""
    x0, y0, x1, y1 = plot
    tags = []
    for m in spec.marks:
        when = m.at if m.at is not None else view[-1]["t"]
        # The candle the fill happened in: the last one that had started by then. A trade
        # older than the window has no candle here, so it gets its level and no dot.
        started = [i for i, b in enumerate(view) if b["t"] <= when]
        tags.append([m, py(m.price), started[-1] if started else None])
    # Two tags closer than a tag's height would print over each other: spread them.
    tags.sort(key=lambda t: t[1])
    ys = [t[1] for t in tags]
    for i in range(1, len(ys)):
        ys[i] = max(ys[i], ys[i - 1] + 50)
    if ys and ys[-1] > y1 - 22:
        ys[-1] = y1 - 22
        for i in range(len(ys) - 2, -1, -1):
            ys[i] = min(ys[i], ys[i + 1] - 50)

    label_f, price_f = _font("Medium", 23), _font("Bold", 27, True)
    for (m, y, idx), ty in zip(tags, ys):
        for x in range(x0, x1, 10):
            d.line([(x, y), (x + 4, y)], fill=m.color)
        price = f"${fmt_price(m.price)}"
        tag_w = d.textlength(m.label, font=label_f) + d.textlength(price, font=price_f) + 42
        left = W - 48 - tag_w
        if idx is not None:
            if idx == len(view) - 1:            # just now: point at the candle being made
                tip = px(idx) + slot * 0.75
                if tip < left - 30:
                    d.line([(tip, y), (left - 16, y), (left, ty)], fill=m.color, width=2)
                    d.polygon([(tip, y), (tip + 13, y - 7), (tip + 13, y + 7)], fill=m.color)
            else:                               # earlier: a dot, so no arrow crosses the candles
                cx = px(idx)
                d.ellipse([cx - 9, y - 9, cx + 9, y + 9], fill=INK)
                d.ellipse([cx - 6, y - 6, cx + 6, y + 6], fill=m.color)
        d.rounded_rectangle([left, ty - 22, W - 48, ty + 22], radius=7, fill=TAG_BG, outline=m.color, width=2)
        d.text((left + 14, ty), m.label, font=label_f, fill=m.color, anchor="lm")
        d.text((W - 62, ty), price, font=price_f, fill=INK, anchor="rm")

"""The picture on a trade alert, drawn in-process with Pillow.

WHY THIS IS NOT THE /chart RENDERER. `/chart` screenshots the dashboard's real chart
page in a headless browser (discord_chart_house): right for a chart a member studies,
seconds too slow for "I just bought this". A trade alert needs a few dozen candles, two
averages and the trader's prices, so it is drawn directly: no browser, no second service,
no network. It takes bars exactly as /api/bars serves them and returns PNG bytes.

THE LOOK is the UCT Signature style on white (owner, 2026-12-30, from a design by one of the traders): quiet
type, a lot of air, colour only where it means something: the result, the side, the candles, the stop, and one
dot of gold where the trade began.

THE LAYOUT, the same for every card, top to bottom: the company's logo, the stock and what was done, with the
trader and their Discord picture across from it; the one number that matters, with the brand across from it; the
chart, with the prices on it; one line of the rest. What was not given is left out, except a stop: that there is
none is worth knowing. With nothing to say there, the chart takes the line's place. No time is on it (owner,
2026-12-30): the message it is in has one. Discord shows a card's picture in a 400 x 300 box, so the card keeps that
shape and nothing on it is drawn smaller than about 30 px on the 1500 px canvas.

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

W, H = 1500, 1120
M = 56                       # the outer margin
NAME_Y, NUMBER_Y = 114, 216  # the baselines of the two lines at the top
LINE_Y, FACTS_Y = 992, 1066  # the hairline under the chart, and the baseline of the line of facts
FACE, LOGO = 64, 72          # the trader's picture and the company's logo, circles this wide
# The plot: candles from the left, then the prices; its last pixel is the foot of the volume.
PLOT = (M, 262, W - M, 964)
VOLUME = 0.13                # the part of the plot's height that is volume
VISIBLE = 44                 # candles drawn; the averages are led in by all the older ones given
MIN_BARS = 3
TAG_H = 60                   # a price tag on the chart

BG, TAG, RULE = (255, 255, 255), (229, 230, 232), (232, 233, 235)
INK, MUTED = (13, 14, 16), (89, 96, 105)
UP, DOWN, GOLD = (22, 129, 83), (194, 60, 55), (178, 138, 42)
AVERAGES = ((9, (88, 184, 144)), (20, (214, 134, 171)))
BRAND, MEMBER = "Uncharted Territory", "Member trade"
NOT_SET = "not set"

TF_WORD = {"5": "5 min", "15": "15 min", "30": "30 min", "60": "1 hour", "D": "Daily"}


@dataclass(frozen=True)
class Mark:
    """One of the trader's prices on the chart. `at` is unix seconds: the candle that gets a dot, in gold
    for the entry. `line=False` is a dot and a tag only."""
    label: str
    price: float
    at: float | None = None
    color: tuple = INK
    line: bool = True


@dataclass(frozen=True)
class Fact:
    """One thing on the line under the chart: "Size 5% of account". An empty value is drawn as "not set"."""
    label: str
    value: str
    hint: str = ""


@dataclass(frozen=True)
class Spec:
    symbol: str                  # what the candles are ("ANTD")
    headline: str                # what was done ("Long", "Trim 1/3 long", "$145 call · Jan 15")
    signature: str               # the trader's name
    facts: tuple = ()            # the Facts, left to right
    tone: tuple = MUTED          # the headline's colour
    number: str = ""             # the one number that matters: the entry's price, the exit's result
    number_tone: tuple = INK
    beside: str = ""             # a small word after the number ("+5.3R")
    joined: bool = False         # the second mark came of the first: a dotted line leads from one to the other
    tf: str = "5"
    face: bytes = b""            # the trader's Discord picture; without one, their initial
    logo: bytes = b""            # the company's logo; without one, the ticker stands alone
    member: bool = False         # a member's own trade: it says so where a UCT trader's card has the brand
    marks: tuple = field(default_factory=tuple)


@functools.lru_cache(maxsize=64)
def _font(weight: str, size: int, tabular: bool = False):
    from PIL import ImageFont
    family = "InstrumentSansTab" if tabular else "InstrumentSans"
    return ImageFont.truetype(os.path.join(_ASSETS, f"{family}-{weight}.ttf"), size)


@functools.lru_cache(maxsize=2)
def _compass(size: int):
    """The brand's compass, from the same coordinates as app/src/components/brand/UTMark.jsx (a 100 x 100
    box), drawn four times too large and shrunk so its edges are smooth."""
    from PIL import Image, ImageDraw
    k = size * 4 / 100
    green, red = (103, 219, 68, 255), (226, 62, 35, 255)
    img = Image.new("RGBA", (size * 4, size * 4), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    def shape(points, color):
        d.polygon([(x * k, y * k) for x, y in points], fill=color)

    def ring(a, b, color):                      # a piece of the ring, clockwise from a to b
        start, end = (math.atan2(y - 50, x - 50) for x, y in (a, b))
        end += 2 * math.pi if end < start else 0
        angles = [start + (end - start) * i / 40 for i in range(41)]
        shape([(50 + 33 * math.cos(t), 50 + 33 * math.sin(t)) for t in angles]
              + [(50 + 22 * math.cos(t), 50 + 22 * math.sin(t)) for t in reversed(angles)], color)

    def bend(p, q, r):                          # a quadratic curve
        return [tuple((1 - t) ** 2 * a + 2 * (1 - t) * t * b + t * t * c for a, b, c in zip(p, q, r))
                for t in (i / 16 for i in range(17))]
    ring((77.43, 48.08), (57.12, 76.56), red)
    ring((52.4, 77.4), (23.57, 57.58), green)
    ring((22.7, 53.35), (42.88, 23.44), red)
    ring((48.08, 22.57), (76.68, 43.35), green)
    point = bend((50, 1.75), (51.8, 22), (53.6, 28)) + bend((46.4, 28), (48.2, 22), (50, 1.75))
    for (cos, sin), color in zip(((1, 0), (0, 1), (-1, 0), (0, -1)), (green, red, green, red)):
        shape([(50 + (x - 50) * cos - (y - 50) * sin, 50 + (x - 50) * sin + (y - 50) * cos) for x, y in point], color)
    shape([(48.75, 30), (51.25, 30), (51.25, 50.6), (48.75, 50.6)], green)
    shape([(48.75, 50.6), (51.25, 50.6), (51.25, 71), (48.75, 71)], red)
    shape([(42.9, 33.5), (57.1, 33.5), (42.9, 67.7)], green)
    shape([(57.1, 33.5), (57.1, 67.7), (42.9, 67.7)], red)
    return img.resize((size, size), Image.LANCZOS)


@functools.lru_cache(maxsize=32)
def _face(data: bytes, initial: str):
    """The trader's picture cut to a circle. Their initial when there is no picture or it cannot be read."""
    from PIL import Image, ImageDraw
    big = FACE * 4
    img = Image.new("RGB", (big, big), RULE)
    try:
        with Image.open(io.BytesIO(data), formats=("PNG",)) as picture:
            if max(picture.size) > 1024:
                raise ValueError("too large")
            picture = picture.convert("RGBA").resize((big, big), Image.LANCZOS)
        img.paste(picture, (0, 0), picture)
    except Exception:  # noqa: BLE001 — bytes from outside; the card is worth more than the picture on it
        ImageDraw.Draw(img).text((big / 2, big / 2), initial, font=_font("Bold", big // 2), fill=INK, anchor="mm")
    round_ = Image.new("L", (big, big), 0)
    ImageDraw.Draw(round_).ellipse([0, 0, big - 1, big - 1], fill=255)
    img.putalpha(round_)
    return img.resize((FACE, FACE), Image.LANCZOS)


@functools.lru_cache(maxsize=64)
def _logo(data: bytes):
    """The company's logo cut to a circle; None when there is none, or nothing on it could be seen."""
    from PIL import Image, ImageChops, ImageDraw

    from api.services.calendar_png_common import _is_effectively_blank
    big = LOGO * 4
    try:
        with Image.open(io.BytesIO(data), formats=("PNG",)) as picture:
            if max(picture.size) > 1024:
                raise ValueError("too large")
            picture = picture.convert("RGBA")
        if _is_effectively_blank(picture):
            return None
    except Exception:  # noqa: BLE001 — bytes from outside; the card is worth more than the logo on it
        return None
    # It fills the circle, or as much of it as keeps the whole mark inside: a word in the corners would be cut.
    flat = Image.new("RGB", picture.size, BG)
    flat.paste(picture, (0, 0), picture)
    (w, h), scale = flat.size, big / min(flat.size)
    corners = [flat.getpixel(at) for at in ((0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1))]
    if all(abs(a - b) < 12 for c in corners for a, b in zip(c, corners[0])):         # a plain ground: it can go on past the edge
        apart = ImageChops.difference(flat, Image.new("RGB", flat.size, corners[0])).convert("L")
        if ink := apart.point(lambda v: 255 * (v > 24)).getbbox():
            reach = math.hypot(max(w / 2 - ink[0], ink[2] - w / 2), max(h / 2 - ink[1], ink[3] - h / 2))
            scale = min(scale, big * 0.46 / reach)
    flat = flat.resize((max(1, round(w * scale)), max(1, round(h * scale))), Image.LANCZOS)
    img = Image.new("RGB", (big, big), corners[0])
    img.paste(flat, ((big - flat.width) // 2, (big - flat.height) // 2))
    ImageDraw.Draw(img).ellipse([0, 0, big - 1, big - 1], outline=RULE, width=8)
    round_ = Image.new("L", (big, big), 0)
    ImageDraw.Draw(round_).ellipse([0, 0, big - 1, big - 1], fill=255)
    img.putalpha(round_)
    return img.resize((LOGO, LOGO), Image.LANCZOS)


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
            v = b.get("v")
            out[t] = {"t": t, "o": o, "h": max(o, h, l, c), "l": min(o, h, l, c), "c": c,
                      "v": float(v) if isinstance(v, (int, float)) and 0 < v < math.inf else 0.0}
    return [out[t] for t in sorted(out)]


def ema(values: list[float], period: int) -> list[float]:
    k, out = 2 / (period + 1), []
    for v in values:
        out.append(v if not out else out[-1] + k * (v - out[-1]))
    return out


#: How long a trade each timeframe's window still holds, in hours. 44 candles are 3.7 hours, 11 hours, 3.4 and 6
#: regular sessions (13 and 7 bars a day) and about 9 weeks; each limit leaves some of that as room before the entry.
_HOLDS_H = {"5": 3, "15": 9, "30": 3 * 24, "60": 7 * 24, "D": float("inf")}


def pick_tf(opened_at: float, now: float, chosen: str) -> str:
    """The trader's timeframe, or the next one up that still shows both ends of a trade held this long."""
    held_h, order = max(0.0, now - opened_at) / 3600, list(_HOLDS_H)
    return next(tf for tf in order[order.index(chosen):] if held_h <= _HOLDS_H[tf])


def _fit(d, text: str, weight: str, size: int, max_w: float, floor: int) -> tuple:
    """`text` and its font, no wider than `max_w`: smaller first, down to `floor`, then cut short with "…"."""
    while size > floor and d.textlength(text, font=_font(weight, size)) > max_w:
        size -= 2
    font = _font(weight, size)
    if d.textlength(text, font=font) > max_w:
        while text and d.textlength(text + "…", font=font) > max_w:
            text = text[:-1].rstrip()
        text += "…"
    return text, font


def _write(d, xy, text: str, weight: str, size: int, max_w: float, floor: int, fill, anchor: str) -> float:
    """Draw `text` no wider than `max_w`. Returns the width it took."""
    text = text.replace(" · ", "  ·  ")      # the font closes the spaces up around a dot
    text, font = _fit(d, text, weight, size, max_w, floor)
    d.text(xy, text, font=font, fill=fill, anchor=anchor)
    return d.textlength(text, font=font)


def _blend(back: tuple, front: tuple, share: float) -> tuple:
    return tuple(round(a + (b - a) * share) for a, b in zip(back, front))


def _tint(color: tuple) -> tuple:
    """The ground of a tag whose words are `color`."""
    return _blend(BG, color, 0.14)


def _scale(lo: float, hi: float) -> list[float]:
    """Round prices to label between two prices, about five of them."""
    unit = 10.0 ** math.floor(math.log10((hi - lo) / 5))
    step = next(unit * k for k in (1, 2, 2.5, 5, 10) if unit * k * 6 >= hi - lo)
    first = math.ceil(lo / step)
    return [k * step for k in range(first, math.floor(hi / step) + 1)]


def render(spec: Spec, bars) -> bytes:
    """The alert card as PNG bytes. ValueError when there are not enough candles to be a chart."""
    from PIL import Image, ImageDraw

    clean = clean_bars(bars)
    if len(clean) < MIN_BARS:
        raise ValueError(f"not enough bars to draw {spec.symbol}")
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)

    # The trader, from the right; then the company's logo, the stock and what was done, up to them.
    right, mid = W - M, NAME_Y - 22
    who = drawable(spec.signature)
    if who or spec.face:
        face = _face(spec.face, who[:1].upper())
        img.paste(face, (right - FACE, mid - FACE // 2), face)
        right -= FACE + 20
        right -= _write(d, (right, NAME_Y - 6), who, "Medium", 40, 560, 28, INK, "rs") + 40
    x = M
    if logo := _logo(spec.logo) if spec.logo else None:
        img.paste(logo, (x, mid - LOGO // 2), logo)
        x += LOGO + 20
    x += _write(d, (x, NAME_Y), spec.symbol, "Bold", 62, 400, 40, INK, "ls") + 24
    _write(d, (x, NAME_Y), spec.headline, "Medium" if spec.tone == MUTED else "SemiBold", 42, right - x, 26, spec.tone, "ls")

    # The brand, from the right; then the number, up to them.
    right = W - M
    right -= _write(d, (right, NUMBER_Y), MEMBER if spec.member else BRAND, "Medium", 36, 780, 30, MUTED, "rs") + 14
    if not spec.member:
        mark = _compass(48)
        img.paste(mark, (int(right) - 48, NUMBER_Y - 37), mark)
        right -= 48
    beside = d.textlength(spec.beside, font=_font("Medium", 40)) + 20 if spec.beside else 0
    x = M + _write(d, (M - 2, NUMBER_Y), spec.number, "SemiBold", 76, right - M - 40 - beside, 40, spec.number_tone, "ls")
    if spec.beside:
        d.text((x + 18, NUMBER_Y), spec.beside, font=_font("Medium", 40), fill=MUTED, anchor="ls")

    _draw_chart(img, d, spec, clean)
    if spec.facts:
        _draw_facts(d, spec)

    buf = io.BytesIO()
    img.save(buf, "PNG", compress_level=3)
    return buf.getvalue()


def _draw_facts(d, spec: Spec) -> None:
    """The line under the chart, from edge to edge. When it is too long the small words go first, from the right,
    then it gets smaller, and only then is the longest of them cut short."""
    d.line([(M, LINE_Y), (W - M, LINE_Y)], fill=RULE, width=2)
    facts, size, room = [(f.label, drawable(f.value), f.hint) for f in spec.facts], 40, W - 2 * M - 40 * (len(spec.facts) - 1)

    def parts(f: tuple) -> list:
        label, value, hint = f
        out = [(label, _font("Medium", size), MUTED), (value or NOT_SET, _font("Bold" if value else "Medium", size), INK if value else MUTED)]
        return out + ([(hint, _font("Medium", size), MUTED)] if value and hint else [])

    def wide(f: tuple) -> float:
        return sum(d.textlength(t, font=font) for t, font, _ in parts(f)) + size * 0.28 * (len(parts(f)) - 1)
    for i in reversed(range(len(facts))):
        if sum(map(wide, facts)) > room:
            facts[i] = (*facts[i][:2], "")
    while sum(map(wide, facts)) > room and size > 30:
        size -= 2
    while (over := sum(map(wide, facts)) - room) > 0:
        i = max(range(len(facts)), key=lambda i: len(facts[i][1]))
        value = facts[i][1].rstrip("…")
        facts[i] = (facts[i][0], value[:-max(1, int(over / size))].rstrip() + "…", "")
    gap = (W - 2 * M - sum(map(wide, facts))) / max(1, len(facts) - 1)
    x = float(M)
    for f in facts:
        for text, font, color in parts(f):
            d.text((x, FACTS_Y), text, font=font, fill=color, anchor="ls")
            x += d.textlength(text, font=font) + size * 0.28
        x += gap - size * 0.28


def _dots(d, a: tuple, b: tuple, color: tuple) -> None:
    """A dotted line, straight across or straight up."""
    steps = int(max(abs(b[0] - a[0]), abs(b[1] - a[1])) // 10)
    for i in range(steps + 1):
        x, y = (a[k] + (b[k] - a[k]) * i / (steps or 1) for k in (0, 1))
        d.ellipse([x - 1.5, y - 1.5, x + 1.5, y + 1.5], fill=color)


def _draw_chart(img, d, spec: Spec, clean: list[dict]) -> None:
    from PIL import Image, ImageDraw
    shown = VISIBLE
    if spec.joined and len(spec.marks) > 1 and spec.marks[0].at is not None:      # a short trade fills its chart instead of a corner of it
        shown = min(VISIBLE, max(26, 2 * sum(b["t"] > spec.marks[0].at for b in clean) + 6))
    closes, view = [b["c"] for b in clean], clean[-shown:]
    averages = [(ema(closes, period)[-len(view):], color) for period, color in AVERAGES]
    word_f, price_f, scale_f = _font("Medium", 36), _font("SemiBold", 38, True), _font("Medium", 34, True)

    # The candles and the trader's prices must fit. A price far off the tape (a typo, an old entry)
    # would crush the candles flat, so it may stretch the scale to at most twice the candles' own
    # range and is pinned to the edge after that. An average that far away simply runs off the top.
    lo, hi = min(b["l"] for b in view), max(b["h"] for b in view)
    rng = (hi - lo) or hi * 0.01
    lo_cap, hi_cap = lo - rng, hi + rng
    for m in spec.marks:
        lo, hi = min(lo, max(m.price, lo_cap)), max(hi, min(m.price, hi_cap))
    pad = ((hi - lo) or hi * 0.01) * 0.06
    lo, hi = max(lo - pad, hi * 1e-6), hi + pad

    def tag_w(m: Mark) -> float:
        return d.textlength(m.label, font=word_f) + 20 + d.textlength(fmt_price(m.price), font=price_f) + 32
    levels = [(p, f"{p:,.0f}" if hi >= 1000 and hi - lo > 20 else fmt_price(p)) for p in _scale(lo, hi)]
    x0, y0, right, bottom = PLOT if spec.facts else (*PLOT[:3], H - M)
    tag = max(map(tag_w, spec.marks), default=0)           # every tag as wide as the widest
    x1 = right - max([tag] + [d.textlength(text, font=scale_f) + 32 for _, text in levels]) - 14
    y1 = bottom - round((bottom - y0) * VOLUME)            # prices above, volume below
    slot = (x1 - x0) / (max(len(view), 24) + 1)
    body = max(3, int(slot * 0.66)) | 1          # odd, so the wick sits dead centre

    def px(i: float) -> float:
        return x0 + slot * (i + 0.5)

    def py(p: float) -> float:
        return y1 - (min(max(p, lo), hi) - lo) / (hi - lo) * (y1 - y0)

    # Two tags closer than their own height would print over each other: spread them.
    ordered = sorted(spec.marks, key=lambda m: py(m.price))
    ys = [max(py(m.price), y0 + TAG_H / 2) for m in ordered]
    for i in range(1, len(ys)):
        ys[i] = max(ys[i], ys[i - 1] + TAG_H + 6)
    for i in range(len(ys) - 1, -1, -1):
        ys[i] = min(ys[i], (ys[i + 1] - TAG_H - 6) if i + 1 < len(ys) else y1 - 4)
    for p, text in levels:
        if all(abs(py(p) - y) > TAG_H / 2 + 22 for y in ys):
            d.text((right - 16, py(p)), text, font=scale_f, fill=MUTED, anchor="rm")

    # The candle each fill happened in: the last one that had started by then. A trade older than
    # the window has no candle here, so its level runs the whole width and it gets no dot.
    placed = []
    for m in spec.marks:
        at = m.at
        if at is not None and spec.tf == "D":           # before the open is that day's candle too
            at = max(at, bar_epoch(dt.datetime.fromtimestamp(at, ET).date()))
        started = [i for i, b in enumerate(view) if at is not None and b["t"] <= at]
        placed.append((m, started[-1] if started else None))
    # The averages are the only slanted lines, so they alone are drawn oversized and shrunk: smooth
    # edges for the cost of a small layer instead of a whole oversized canvas.
    ss, size = 2, (int(x1) - x0, y1 - y0)
    for values, color in averages:
        layer = Image.new("L", (size[0] * ss, size[1] * ss), 0)
        points = [((px(i) - x0) * ss, (hi - v) / (hi - lo) * size[1] * ss) for i, v in enumerate(values)]
        ImageDraw.Draw(layer).line(points, fill=225, width=3 * ss, joint="curve")
        img.paste(color, (x0, y0, x0 + size[0], y1), layer.resize(size, Image.BILINEAR))
    if spec.joined and len(placed) > 1:          # along the price paid, then up or down to the price now
        (a, i), (b, j) = placed[:2]
        end = x1 if j is None else px(j)
        _dots(d, (x0 if i is None else px(i), py(a.price)), (end, py(a.price)), MUTED)
        _dots(d, (end, py(a.price)), (end, py(b.price)), MUTED)
    for m, i in placed[2 if spec.joined else 0:]:
        if m.line:
            _dots(d, (x0 if i is None else px(i), py(m.price)), (x1, py(m.price)), _blend(BG, m.color, 0.7))

    busiest = max(b["v"] for b in view)
    before = clean[-len(view) - 1]["c"] if len(clean) > len(view) else view[0]["o"]
    for i, b in enumerate(view):                 # house rule: green closed above the candle before it
        x, color = round(px(i)), UP if b["c"] >= before else DOWN
        before = b["c"]
        if b["v"]:
            tall = (bottom - y1 - 14) * b["v"] / busiest
            d.rounded_rectangle([x - body // 2, bottom - tall, x + body // 2, bottom], radius=3, fill=_blend(BG, color, 0.33))
        d.line([(x, py(b["h"])), (x, py(b["l"]))], fill=color, width=3)
        top, bot = sorted((py(b["o"]), py(b["c"])))
        d.rounded_rectangle([x - body // 2, round(top), x + body // 2, max(round(bot), round(top) + 3)], radius=2, fill=color)

    for m, i in placed:
        if i is not None:
            x, y = px(i), py(m.price)
            d.ellipse([x - 13, y - 13, x + 13, y + 13], fill=BG)
            d.ellipse([x - 9, y - 9, x + 9, y + 9], fill=GOLD if m.color == INK else m.color)
    for m, y in zip(ordered, ys):
        ground = TAG if m.color in (INK, MUTED) else _tint(m.color)
        d.rounded_rectangle([right - tag, y - TAG_H / 2, right, y + TAG_H / 2], radius=10, fill=ground)
        d.text((right - tag + 16, y), m.label, font=word_f, fill=INK, anchor="lm")
        d.text((right - 16, y), fmt_price(m.price), font=price_f, fill=INK, anchor="rm")
    d.text((right - 16, bottom), TF_WORD[spec.tf], font=_font("Medium", 34), fill=MUTED, anchor="rs")

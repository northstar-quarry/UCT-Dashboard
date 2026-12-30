"""The picture on a trade alert, drawn in-process with Pillow.

WHY THIS IS NOT THE /chart RENDERER. `/chart` screenshots the dashboard's real chart
page in a headless browser (discord_chart_house): right for a chart a member studies,
seconds too slow for "I just bought this". A trade alert needs a few dozen candles, two
averages and the trader's prices, so it is drawn directly: no browser, no second service,
no network. It takes bars exactly as /api/bars serves them and returns PNG bytes.

THE LAYOUT (owner, 2026-12-29: simple, not flashy, "a clear spot for the chart, for the brand,
for the stock, size, stop, risk", and one for the setup; then "the chart on top and the labels on
bottom", with the trader's Discord picture by their name). Every card has the same places, top to
bottom: the brand and the trader; the stock, the side and the setup; the chart; four labelled
facts. A fact nobody gave says "Not set" and keeps its place. Discord shows a card's picture about
400 px wide, so nothing here is drawn smaller than about 30 px on the 1500 px canvas. Colours are
the house chart's.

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
M = 40                       # the outer margin
BAR_H = 112                  # the brand and trader strip
NAME_Y = 232                 # the baseline of the stock, the side and the setup
FACTS_Y, FACTS_H = 936, 184  # the strip along the bottom
FACE = 80                    # the trader's picture, a circle this wide
# The plot: x0..x1 is candles and the trader's price labels, y1 the last pixel above the times.
PLOT = (M, 280, W - M, 850)
VISIBLE = 44                 # candles drawn; the averages are led in by all the older ones given
MIN_BARS = 3

BG, BAR_BG, RULE = (15, 15, 15), (24, 25, 28), (48, 49, 55)
INK, MUTED, FAINT = (248, 247, 243), (169, 165, 155), (112, 112, 118)
UP, DOWN = (24, 214, 44), (214, 40, 50)
RED_INK = (240, 72, 82)      # DOWN as text: the candle red is too dark to read on black
AVERAGES = ((9, (74, 222, 128)), (20, (244, 114, 182)))
BRAND = "Uncharted Territory"
NOT_SET = "Not set"

TF_WORD = {"5": "5 min", "15": "15 min", "60": "1 hour", "D": "Daily"}


@dataclass(frozen=True)
class Mark:
    """One of the trader's prices on the chart. `at` is unix seconds: the level starts with a dot at
    that candle. Without it the level runs the whole width. `line=False` is a dot and a label only."""
    label: str
    price: float
    at: float | None = None
    color: tuple = INK
    line: bool = True


@dataclass(frozen=True)
class Fact:
    """One of the four labelled places. An empty value is drawn as "Not set"."""
    label: str
    value: str
    hint: str = ""
    color: tuple = INK


@dataclass(frozen=True)
class Spec:
    symbol: str                  # what the candles are ("ANTD")
    headline: str                # what the trade is ("Short ANT", "$145 call · Jan 15")
    signature: str               # the trader's name
    facts: tuple = ()            # four Facts
    tone: tuple = INK            # the headline's colour
    setup: str = ""              # "Launchpad"; "" leaves its place empty
    tf: str = "5"
    zone: tuple | None = None    # a faint box from the first mark to the second: the trade, on an exit
    face: bytes = b""            # the trader's Discord picture; without one, their initial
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
            out[t] = {"t": t, "o": o, "h": max(o, h, l, c), "l": min(o, h, l, c), "c": c}
    return [out[t] for t in sorted(out)]


def ema(values: list[float], period: int) -> list[float]:
    k, out = 2 / (period + 1), []
    for v in values:
        out.append(v if not out else out[-1] + k * (v - out[-1]))
    return out


def pick_tf(opened_at: float, now: float) -> str:
    """The smallest timeframe whose window still holds the whole trade, so an exit chart
    shows both ends of it. 44 candles are 3.7 hours, 11 hours, 6 regular sessions (hourly
    bars are 7 a day) and about 9 weeks; each limit leaves some of that as room before the entry."""
    held_h = max(0.0, now - opened_at) / 3600
    if held_h <= 3:
        return "5"
    if held_h <= 9:
        return "15"
    return "60" if held_h <= 7 * 24 else "D"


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


def _fit(draw, text: str, weight: str, size: int, max_w: float, floor: int = 18):
    """The largest font from `size` down that keeps `text` inside `max_w`."""
    while size > floor and draw.textlength(text, font=_font(weight, size)) > max_w:
        size -= 2
    return _font(weight, size)


def render(spec: Spec, bars) -> bytes:
    """The alert card as PNG bytes. ValueError when there are not enough candles to be a chart."""
    from PIL import Image, ImageDraw

    clean = clean_bars(bars)
    if len(clean) < MIN_BARS:
        raise ValueError(f"not enough bars to draw {spec.symbol}")
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)

    # The brand's place, and the trader's.
    d.rectangle([0, 0, W, BAR_H], fill=BAR_BG)
    mark, mid = _compass(72), BAR_H // 2
    img.paste(mark, (M - 4, mid - 36), mark)
    d.text((M + 80, mid), BRAND, font=_font("SemiBold", 44), fill=INK, anchor="lm")
    who = drawable(spec.signature)
    if who or spec.face:
        face = _face(spec.face, who[:1].upper())
        img.paste(face, (W - M - FACE, mid - FACE // 2), face)
        d.text((W - M - FACE - 20, mid), who, font=_fit(d, who, "SemiBold", 44, 720), fill=INK, anchor="rm")

    # The stock, which way, and the setup.
    title, right, setup = _font("Bold", 104), W - M, drawable(spec.setup)
    if setup:
        font = _fit(d, setup, "SemiBold", 54, 420, 28)
        d.text((right, NAME_Y - 64), "SETUP", font=_font("SemiBold", 32), fill=MUTED, anchor="rs")
        d.text((right, NAME_Y), setup, font=font, fill=INK, anchor="rs")
        right -= max(d.textlength(setup, font=font), 110) + 30
    d.text((M, NAME_Y), spec.symbol, font=title, fill=INK, anchor="ls")
    x = M + d.textlength(spec.symbol, font=title) + 30
    d.text((x, NAME_Y), spec.headline, font=_fit(d, spec.headline, "SemiBold", 66, right - x, 26), fill=spec.tone,
           anchor="ls")

    _draw_chart(img, d, spec, clean)
    _draw_facts(d, spec.facts)

    buf = io.BytesIO()
    img.save(buf, "PNG", compress_level=3)
    return buf.getvalue()


def _draw_facts(d, facts) -> None:
    """The strip along the bottom, in the same shade as the one on top: four equal places."""
    d.rectangle([0, FACTS_Y, W, H], fill=BAR_BG)
    w, name = W // 4, _font("SemiBold", 32)
    for i, f in enumerate(facts):
        x, end = i * w + (M if i == 0 else 30), (i + 1) * w - (M if i == 3 else 24)
        if i:
            d.line([(i * w, FACTS_Y + 36), (i * w, H - 36)], fill=RULE, width=2)
        d.text((x, FACTS_Y + 66), f.label, font=name, fill=MUTED, anchor="ls")
        if not f.value:
            d.text((x, FACTS_Y + 138), NOT_SET, font=_font("Medium", 46), fill=FAINT, anchor="ls")
            continue
        if f.hint:
            room = end - x - 16 - d.textlength(f.label, font=name)
            d.text((end, FACTS_Y + 66), f.hint, font=_fit(d, f.hint, "Medium", 30, room), fill=MUTED, anchor="rs")
        value = drawable(f.value)
        d.text((x, FACTS_Y + 140), value, font=_fit(d, value, "Bold", 68, end - x, 26), fill=f.color, anchor="ls")


def _draw_chart(img, d, spec: Spec, clean: list[dict]) -> None:
    from PIL import Image, ImageDraw
    closes, view = [b["c"] for b in clean], clean[-VISIBLE:]
    averages = [(ema(closes, period)[-len(view):], color) for period, color in AVERAGES]
    label_f, price_f = _font("Medium", 36), _font("Bold", 42, True)

    def label_w(m: Mark) -> float:
        return d.textlength(m.label, font=label_f) + 14 + d.textlength(fmt_price(m.price), font=price_f)
    x0, y0, right, y1 = PLOT
    x1 = right - (max(map(label_w, spec.marks)) + 26 if spec.marks else 0)
    slot = (x1 - x0) / (max(len(view), 24) + 1)
    body = max(3, int(slot * 0.66)) | 1          # odd, so the wick sits dead centre

    # The candles and the trader's prices must fit. A price far off the tape (a typo, an old entry)
    # would crush the candles flat, so it may stretch the scale to at most twice the candles' own
    # range and is pinned to the edge after that. An average that far away simply runs off the top.
    lo, hi = min(b["l"] for b in view), max(b["h"] for b in view)
    rng = (hi - lo) or hi * 0.01
    lo_cap, hi_cap = lo - rng, hi + rng
    for m in spec.marks:
        lo, hi = min(lo, max(m.price, lo_cap)), max(hi, min(m.price, hi_cap))
    pad = ((hi - lo) or hi * 0.01) * 0.06
    lo, hi = lo - pad, hi + pad

    def px(i: float) -> float:
        return x0 + slot * (i + 0.5)

    def py(p: float) -> float:
        return y1 - (min(max(p, lo), hi) - lo) / (hi - lo) * (y1 - y0)

    # The candle each fill happened in: the last one that had started by then. A trade older than
    # the window has no candle here, so its level runs the whole width and it gets no dot.
    placed = []
    for m in spec.marks:
        started = [i for i, b in enumerate(view) if m.at is not None and b["t"] <= m.at]
        placed.append((m, started[-1] if started else None))
    if spec.zone and len(placed) > 1:
        (a, i), (b, j) = placed[:2]
        box = [x0 if i is None else px(i), *sorted((py(a.price), py(b.price))), x1 if j is None else px(j)]
        tint = tuple(round(back + (front - back) * 0.13) for back, front in zip(BG, spec.zone))
        d.rectangle([box[0], box[1], max(box[3], box[0]), box[2]], fill=tint)

    # The averages are the only slanted lines, so they alone are drawn oversized and shrunk: smooth
    # edges for the cost of a small layer instead of a whole oversized canvas.
    ss, size = 2, (int(x1) - x0, y1 - y0)
    for values, color in averages:
        layer = Image.new("L", (size[0] * ss, size[1] * ss), 0)
        points = [((px(i) - x0) * ss, (hi - v) / (hi - lo) * size[1] * ss) for i, v in enumerate(values)]
        ImageDraw.Draw(layer).line(points, fill=210, width=3 * ss, joint="curve")
        img.paste(color, (x0, y0, x0 + size[0], y1), layer.resize(size, Image.BILINEAR))

    for m, i in placed:
        if m.line:
            d.line([(x0 if i is None else px(i), py(m.price)), (x1, py(m.price))], fill=m.color, width=3)

    before = clean[-len(view) - 1]["c"] if len(clean) > len(view) else view[0]["o"]
    for i, b in enumerate(view):                 # house rule: green closed above the candle before it
        x, color = round(px(i)), UP if b["c"] >= before else DOWN
        before = b["c"]
        d.line([(x, py(b["h"])), (x, py(b["l"]))], fill=color, width=3)
        top, bot = sorted((py(b["o"]), py(b["c"])))
        d.rectangle([x - body // 2, round(top), x + body // 2, max(round(bot), round(top) + 2)], fill=color)

    for m, i in placed:
        if i is not None:
            x, y = px(i), py(m.price)
            d.ellipse([x - 13, y - 13, x + 13, y + 13], fill=BG)
            d.ellipse([x - 9, y - 9, x + 9, y + 9], fill=m.color)
    # Two labels closer than their own height would print over each other: spread them.
    ordered = sorted(spec.marks, key=lambda m: py(m.price))
    ys = [py(m.price) for m in ordered]
    for i in range(1, len(ys)):
        ys[i] = max(ys[i], ys[i - 1] + 52)
    if ys and ys[-1] > y1 - 20:
        ys[-1] = y1 - 20
        for i in range(len(ys) - 2, -1, -1):
            ys[i] = min(ys[i], ys[i + 1] - 52)
    for m, y in zip(ordered, ys):
        d.text((x1 + 16, y), m.label, font=label_f, fill=MUTED, anchor="lm")
        d.text((x1 + 30 + d.textlength(m.label, font=label_f), y), fmt_price(m.price), font=price_f,
               fill=RED_INK if m.color == DOWN else m.color, anchor="lm")

    axis, last_x = _font("Medium", 30), -1e9
    for i, text in _time_labels(view, spec.tf):
        x = px(i)
        if x - last_x > 200 and x0 + 40 < x < x1 - 40:
            d.text((x, y1 + 36), text, font=axis, fill=FAINT, anchor="mm")
            last_x = x
    d.text((right, y1 + 36), TF_WORD[spec.tf], font=axis, fill=FAINT, anchor="rm")

"""WHAT THE PIXELS OF A CHART PICTURE SAY, EXACTLY (`chart_from_picture.py`'s free half).

A picture's colors are facts in its pixels, so they are measured and never estimated: the palette the model picks from,
the background (solid or a top-to-bottom gradient), the grid lines, the size of each watermark line, and whether the
candles drawn in a third color are the inside candles. No network, no model, no storage.
"""
from __future__ import annotations

import colorsys
import re
from typing import Any, Iterable, Optional

import numpy as np

_HEX = re.compile(r"^#?([0-9a-fA-F]{6})$")
#: Two colors closer than this (largest channel) are one color: JPEG noise, the steps of a gradient.
_SAME = 10
PALETTE_MAX = 60

#: Share of a font's size that its letters fill: capitals and ascenders, and with a letter that hangs below the line.
_CAPS, _CAPS_AND_TAILS = 0.70, 0.91


def to_hex(rgb: Iterable[int]) -> str:
    return "#" + "".join(f"{int(max(0, min(255, round(float(c))))):02x}" for c in rgb)


def from_hex(value: Any) -> Optional[np.ndarray]:
    m = _HEX.match(value.strip()) if isinstance(value, str) else None
    return np.array([int(m.group(1)[i:i + 2], 16) for i in (0, 2, 4)], dtype=np.int16) if m else None


def _mode(px: np.ndarray) -> tuple[np.ndarray, float]:
    """The commonest color of an (n, 3) run and the share of the run it fills."""
    packed = (px[:, 0].astype(np.int32) << 16) | (px[:, 1].astype(np.int32) << 8) | px[:, 2]
    vals, counts = np.unique(packed, return_counts=True)
    i = int(counts.argmax())
    v = int(vals[i])
    return np.array([v >> 16, (v >> 8) & 255, v & 255], dtype=np.int16), counts[i] / len(px)


def _runs(mask: np.ndarray, gap: int = 0) -> list[tuple[int, int]]:
    """[start, end] (inclusive) of each run of True, runs up to `gap` apart joined."""
    idx = np.flatnonzero(mask)
    out: list[list[int]] = []
    for i in idx:
        if out and i - out[-1][1] <= gap + 1:
            out[-1][1] = int(i)
        else:
            out.append([int(i), int(i)])
    return [(a, b) for a, b in out]


def _hue_gap(a: np.ndarray, b: np.ndarray) -> float:
    """Degrees between two colors' hues; 180 when either is a gray."""
    if min(int(a.max()) - int(a.min()), int(b.max()) - int(b.min())) < 24:
        return 180.0
    h = [colorsys.rgb_to_hsv(*(float(v) / 255 for v in c))[0] * 360 for c in (a, b)]
    gap = abs(h[0] - h[1])
    return min(gap, 360 - gap)


class Picture:
    def __init__(self, im) -> None:
        self.px = np.asarray(im, dtype=np.uint8)
        self.h, self.w = self.px.shape[:2]
        self._palette: list[dict] = []
        self._ground = np.zeros(3, dtype=np.int16)
        self._tags: dict[int, list[dict]] = {}
        self._named: list[str] = []

    # ── the palette ──
    def palette(self) -> list[dict]:
        """The picture's distinct colors, commonest first: `{hex, share, where}`.

        Counted by SHADE, not by exact value: in a compressed picture one line is hundreds of near-equal values, each too
        rare to list. The color given for a shade is its commonest exact value, so a clean picture stays exact."""
        p = self.px
        packed = ((p[..., 0].astype(np.int32) << 16) | (p[..., 1].astype(np.int32) << 8) | p[..., 2]).ravel()
        vals, counts = np.unique(packed, return_counts=True)
        self._ground = np.array([int(vals[counts.argmax()]) >> s & 255 for s in (16, 8, 0)], dtype=np.int16)
        kept = self._distinct(vals, counts, max(6, packed.size // 150_000), _SAME, PALETTE_MAX)
        self._palette = [{"hex": to_hex(rgb), "share": float(n / packed.size), "where": self._where(v, packed)} for v, rgb, n in kept]
        return self._palette

    @staticmethod
    def _distinct(vals, counts, least: int, same: int, most: int) -> list[tuple[int, np.ndarray, int]]:
        rgb = np.stack([vals >> 16, (vals >> 8) & 255, vals & 255], axis=1).astype(np.int16)
        shade = ((rgb[:, 0] >> 3).astype(np.int32) << 10) | ((rgb[:, 1] >> 3).astype(np.int32) << 5) | (rgb[:, 2] >> 3)
        total = np.bincount(shade, weights=counts, minlength=1 << 15)
        by_count = np.argsort(counts, kind="stable")
        commonest = np.full(1 << 15, -1, dtype=np.int64)
        commonest[shade[by_count]] = by_count                      # the last one written is the commonest
        out: list[tuple[int, np.ndarray, int]] = []
        kept = np.empty((0, 3), dtype=np.int16)
        for b in np.argsort(-total):
            if len(out) >= most or total[b] < least:
                break
            i = int(commonest[b])
            if len(kept) and int(np.abs(kept - rgb[i]).max(axis=1).min()) <= same:
                continue
            kept = np.vstack([kept, rgb[i][None]])
            out.append((int(vals[i]), rgb[i], int(total[b])))
        return out

    # ── the colors of thin things ──
    def line_colors(self) -> list[str]:
        """The colors at the middle of the drawn lines. A thin line's edges are blends with the background, and in the
        palette the blends outnumber it; its middle is where the color stands out most from what is above and below."""
        if not self._palette:
            self.palette()
        p = self.px.astype(np.int16)
        chroma = p.max(axis=2) - p.min(axis=2)
        out = np.abs(p - self._ground).max(axis=2) + chroma
        mid = np.zeros(chroma.shape, dtype=bool)
        mid[3:-3] = chroma[3:-3] >= 36
        for d in (1, 2, 3):
            mid[3:-3] &= (out[3:-3] >= out[3 - d:-3 - d]) & (out[3:-3] >= out[3 + d:self.h - 3 + d])
        px = self.px[mid].astype(np.int32)
        if not len(px):
            return []
        vals, counts = np.unique((px[:, 0] << 16) | (px[:, 1] << 8) | px[:, 2], return_counts=True)
        return [to_hex(rgb) for _v, rgb, _n in self._distinct(vals, counts, max(8, self.w // 60), 26, 28)]

    def tags(self, right_of: Optional[int] = None) -> list[dict]:
        """The filled boxes on the price scale, top to bottom: `{hex, y}`. The one place a thin line's color is printed solid."""
        x0 = int(self.w * 0.6) if right_of is None else max(0, min(self.w - 30, right_of))
        if x0 in self._tags:
            return self._tags[x0]
        if not self._palette:
            self.palette()
        strip = self.px[:, x0:].astype(np.int16)
        flat = np.zeros((strip.shape[1], self.h + 1), dtype=np.int8)
        flat[:, 1:-1] = ((np.abs(np.diff(strip, axis=0)).max(axis=2) <= 20) & (np.abs(strip[1:] - self._ground).max(axis=2) >= 24)).T
        step = np.diff(flat, axis=1)
        cols, starts = np.nonzero(step == 1)
        _, ends = np.nonzero(step == -1)
        tall = ends - starts + 1
        ok = (tall >= 9) & (tall <= max(40, self.h // 25))
        found: dict[int, list[tuple[int, int]]] = {}
        for c, a, b in zip(cols[ok], starts[ok], ends[ok]):
            # a box, not a candle or a letter: above or below its number it goes on to the right in the same color
            ends_ = strip[[a + 1, a + 2, a + 3, b - 3, b - 2, b - 1], c:c + 24]
            if ends_.shape[1] >= 20 and np.abs(ends_ - ends_[:, :1]).max(axis=2).mean(axis=1).min() <= 14:
                found.setdefault(int(c), []).append((int(a), int(b)))
        best = max(found.items(), key=lambda kv: (len(kv[1]), kv[0]), default=None)
        self._tags[x0] = [{"hex": to_hex(np.median(strip[a + 2:b - 1, best[0]:best[0] + 3].reshape(-1, 3), axis=0)), "y": (a + b) // 2}
                      for a, b in best[1]] if best else []
        return self._tags[x0]

    def _where(self, value: int, packed: np.ndarray) -> str:
        at = np.flatnonzero(packed == value)
        ys, xs = at // self.w, at % self.w
        y0, y1, x0, x1 = (np.percentile(ys, 5), np.percentile(ys, 95), np.percentile(xs, 5), np.percentile(xs, 95))
        return f"x {int(x0)}-{int(x1)}, y {int(y0)}-{int(y1)}"

    def snap(self, value: Any) -> str:
        """The measured color a named one means; "" for no color."""
        c = from_hex(value)
        if c is None:
            return ""
        if not self._palette:
            self.palette()
        if not self._named:
            self._named = [p["hex"] for p in self._palette] + self.line_colors() + [t["hex"] for t in self.tags()]
        best = min(self._named, key=lambda h: int(np.abs(from_hex(h) - c).sum()), default=None)
        return best if best and int(np.abs(from_hex(best) - c).sum()) <= 60 else to_hex(c)

    def line_color(self, value: str, not_these: Iterable[str], pane: tuple[int, int, int, int]) -> str:
        """The exact color of a drawn line from the color it LOOKS: its own price tag's, else its own strongest pixels'.

        A thin line in a compressed picture never reaches its true color: every pixel of it is a blend with the ground. The
        blends all lie on one ray from the ground, so the strongest of them give the ray, and the look says how far along."""
        c = from_hex(value)
        if c is None:
            return value
        x0, y0, x1, y1 = pane
        skip = [k for k in (from_hex(h) for h in not_these) if k is not None]
        near = [t for t in (from_hex(t["hex"]) for t in self.tags(x1 - max(8, self.w // 100)) if y0 <= t["y"] <= y1)
                if _hue_gap(t, c) <= 16 and not any(np.abs(t - k).max() <= 16 for k in skip)
                # the last price's tag is a candle's color, a little off in a compressed picture
                and not any(np.abs(t - k).max() <= 28 and _hue_gap(t, k) <= 4 and np.abs(t - k).sum() < np.abs(t - c).sum() for k in skip)]
        if near:
            return to_hex(min(near, key=lambda t: int(np.abs(t - c).sum())))
        look = int(c.max()) - int(c.min())
        if look < 30:
            return value.lower()                                   # white, black and gray lines have no hue to follow
        area = self.px[y0:y1, x0:x1].reshape(-1, 3).astype(np.int16)
        ground, _ = _mode(self.px[y0:y1, x0:x1].reshape(-1, 3))
        ground = np.asarray(ground, dtype=np.float64)
        want = c - ground
        reach = float(np.sqrt((want ** 2).sum()))
        if reach < 24:
            return value.lower()
        d = area - ground
        size = np.sqrt((d ** 2).sum(axis=1))
        along = (d @ want) / (np.maximum(size, 1) * reach)
        mine = (size >= reach * 0.45) & (size <= reach * 1.35) & (along >= 0.965)
        for k in skip:
            if np.abs(k - c).max() > 24:
                mine &= np.abs(area - k).max(axis=1) > 20
                of_k = k - ground                                  # nor the soft edge of a candle, which fades along ITS ray
                mine &= along >= (d @ of_k) / (np.maximum(size, 1) * max(1.0, float(np.sqrt((of_k ** 2).sum()))))
        if mine.sum() < max(12, (x1 - x0) // 25):
            return value.lower()
        size, d = size[mine], d[mine]
        ray = np.median(d[size >= np.percentile(size, 85)], axis=0)
        far = float((ray @ want) / max(1.0, float(ray @ ray)))
        found = np.clip(ground + ray * min(1.6, max(1.0, far)), 0, 255)
        # Compression smears a thin line's hue into its neighbors'. Pixels that agree to the value are a clean picture and
        # win; pixels that don't, and sit in another hue than the one seen or are far more vivid, are the smear.
        if (_hue_gap(found, c) > 14 or found.max() - found.min() > look * 1.35) and (np.abs(area[mine] - found).max(axis=1) <= 2).mean() < 0.1:
            return value.lower()
        return to_hex(found)

    def line_thickness(self, value: str, not_these: Iterable[str], pane: tuple[int, int, int, int]) -> Optional[float]:
        """How thick a drawn line is, in the picture's pixels: per column, the share of the line's color summed over its
        height (a softened edge counts for the part it holds). A steep stretch reads thick, so the thinner columns answer."""
        c = from_hex(value)
        if c is None:
            return None
        x0, y0, x1, y1 = pane
        area = self.px[y0:y1, x0:x1].astype(np.float32)
        ray = c - np.asarray(_mode(self.px[y0:y1, x0:x1].reshape(-1, 3))[0], dtype=np.float32)
        ground = c - ray
        reach = float(np.sqrt((ray ** 2).sum()))
        if reach < 40:
            return None
        d = area - ground
        size = np.sqrt((d ** 2).sum(axis=2))
        part = np.clip((d @ ray) / (reach * reach), 0, 1) * ((d @ ray) >= 0.94 * size * reach) * (size >= reach * 0.12)
        for k in (from_hex(h) for h in not_these):
            if k is not None and np.abs(k - c).max() > 24:
                part *= np.abs(area - k).max(axis=2) > 20
        most = max(6, int(self.h * 0.012))
        flat = np.zeros((part.shape[1], part.shape[0] + 2), dtype=np.float32)
        flat[:, 1:-1] = part.T
        step = np.diff((flat > 0).astype(np.int8), axis=1)
        cols, a = np.nonzero(step == 1)
        _, b = np.nonzero(step == -1)
        if not len(cols):
            return None
        total = np.cumsum(flat, axis=1)
        thick = total[cols, b] - total[cols, a]
        ok = (b - a <= most) & (thick >= 0.5)
        if ok.sum() < max(20, (x1 - x0) // 12):
            return None                                            # too little of it is in the clear to say
        return round(float(np.percentile(thick[ok], 35)), 2)

    def whole_color(self, value: str, body: str, pane: tuple[int, int, int, int]) -> str:
        """A wick's color: the body's own when the one read is only the body's faded into the ground."""
        c, b = from_hex(value), from_hex(body)
        if c is None or b is None:
            return value
        ground = np.asarray(_mode(self.px[pane[1]:pane[3], pane[0]:pane[2]].reshape(-1, 3))[0], dtype=np.float64)
        want = b - ground
        t = float(((c - ground) @ want) / max(1.0, float(want @ want)))
        return body.lower() if 0.15 <= t < 1 and np.abs(ground + want * t - c).max() <= 26 else value

    # ── everything that needs to know where things are ──
    def box(self, raw: Any, scale: float = 1.0) -> Optional[tuple[int, int, int, int]]:
        if not isinstance(raw, list) or len(raw) != 4:
            return None
        try:
            x0, y0, x1, y1 = (int(round(float(v) * scale)) for v in raw)
        except (TypeError, ValueError):
            return None
        x0, x1 = max(0, min(x0, x1)), min(self.w, max(x0, x1))
        y0, y1 = max(0, min(y0, y1)), min(self.h, max(y0, y1))
        return (x0, y0, x1, y1) if x1 - x0 >= 4 and y1 - y0 >= 4 else None

    def measure(self, read: dict, scale: float = 1.0) -> dict:
        """The exact half of the answer. Also rewrites every color in `read` to the measured one."""
        self._snap_all({k: v for k, v in read.items() if k != "indicators"})
        self._true_lines(read, scale)
        pane = self.box(read.get("price_pane"), scale)
        if pane is None or pane[2] - pane[0] < 60 or pane[3] - pane[1] < 60:
            return {}
        lower = [b for b in (self.box((p or {}).get("box"), scale) for p in read.get("lower_panes") or []) if b]
        rows = self._row_grounds(pane)
        out: dict[str, Any] = {
            "price_pane": list(pane), "lower_panes": [list(b) for b in lower],
            "background": self._background(pane, lower, rows), "grid": self._grid(pane, rows),
        }
        candles = read.get("candles") or {}
        if candles.get("special"):
            out["special_candles"] = self._special(pane, candles)
        mark = read.get("watermark") or {}
        if mark.get("visible"):
            out["watermark"] = self._watermark(mark, scale)
        return out

    def _snap_all(self, node: Any) -> None:
        for k, v in (node.items() if isinstance(node, dict) else enumerate(node) if isinstance(node, list) else ()):
            if isinstance(v, (dict, list)):
                self._snap_all(v)
            elif isinstance(v, str) and _HEX.match(v.strip()):
                node[k] = self.snap(v)

    def _true_lines(self, read: dict, scale: float) -> None:
        """Every line's and wick's color put right where it is drawn."""
        pane = self.box(read.get("price_pane"), scale)
        if not pane:
            return
        candles = read.get("candles") or {}
        for wick, body in (("up_wick", "up_border"), ("down_wick", "down_border")):
            whole = candles.get(body) or candles.get(body[:-7])
            if isinstance(candles.get(wick), str) and isinstance(whole, str) and candles[wick] and whole:
                candles[wick] = self.whole_color(candles[wick], whole, pane)
        mine = [candles.get(k) for k in ("up", "down", "up_border", "down_border")]
        lower = [self.box((p or {}).get("box"), scale) for p in read.get("lower_panes") or []]
        for ind in read.get("indicators") or []:
            if not isinstance(ind, dict):
                continue
            n = ind.get("pane_number")
            where = (lower[n - 1] if isinstance(n, int) and 1 <= n <= len(lower) else None) or pane
            ind["colors"] = [self.line_color(c, mine if where is pane else (), where) if isinstance(c, str) else c
                             for c in ind.get("colors") or []]
            first = next((c for c in ind["colors"] if isinstance(c, str) and c), None)
            ind["thickness"] = self.line_thickness(first, mine if where is pane else (), where) if first else None
            ind["bar_colors"] = [self.snap(c) for c in ind.get("bar_colors") or []]
            ind["level_color"] = self.snap(ind.get("level_color"))

    def _row_grounds(self, pane) -> tuple[np.ndarray, np.ndarray]:
        x0, y0, x1, y1 = pane
        got = [_mode(self.px[y, x0:x1]) for y in range(y0, y1)]
        return np.array([g[0] for g in got]), np.array([g[1] for g in got])

    def _background(self, pane, lower, rows) -> dict:
        x0, y0, x1, y1 = pane
        colors, _ = rows
        n = max(3, len(colors) // 40)
        top = np.median(colors[:n], axis=0)
        end = np.median(colors[-n:], axis=0)
        mid = np.median(colors[len(colors) // 2 - n:len(colors) // 2 + n], axis=0)
        solid, _share = _mode(self.px[y0:y1, x0:x1].reshape(-1, 3))
        steps = np.abs(top - end).max()
        if steps < 6 or np.abs(mid - (top + end) / 2).max() > max(10, steps * 0.35):
            return {"mode": "solid", "color": to_hex(solid)}
        # the gradient runs down to the bottom of the lowest pane: read it there when that pane shows it
        if lower:
            b = max(lower, key=lambda r: r[3])
            last = np.median([_mode(self.px[y, b[0]:b[2]])[0] for y in range(max(b[1], b[3] - 2 * n), b[3])], axis=0)
            if np.abs(last - end).max() <= 60:
                end = last
        return {"mode": "gradient", "top": to_hex(top), "bottom": to_hex(end)}

    def _grid(self, pane, rows) -> dict:
        """Thin lines that cross the pane again and again in one color. Drawn boxes and trend lines are neither: a box is
        thick, and a member's own line comes once. A faint dashed grid in a compressed picture differs from the background
        by 5 of 255, so each line is judged along its whole length and never pixel by pixel."""
        x0, y0, x1, y1 = pane
        colors, _ = rows
        area = self.px[y0:y1, x0:x1].astype(np.int16)
        ground = np.array([np.median(colors[max(0, i - 40):i + 41], axis=0) for i in range(len(colors))]).astype(np.int16)
        solid, _share = _mode(self.px[y0:y1, x0:x1].reshape(-1, 3))
        if np.abs(ground - solid).max(axis=1).mean() > 3 and np.abs(ground[0] - ground[-1]).max() < 6:
            ground[:] = solid                                      # wide drawn boxes, not a gradient
        off = area - ground[:, None, :]
        far = np.abs(off).max(axis=2)
        across, h_dash = self._thin_lines(area, far)
        along, v_dash = self._thin_lines(area.transpose(1, 0, 2), far.T)
        groups: list[list[tuple[int, np.ndarray]]] = []
        for kind, lines in ((0, across), (1, along)):
            for color in lines:
                home = next((g for g in groups if np.abs(np.median([c for _, c in g], axis=0) - color).max() <= 14), None)
                (home if home is not None else groups.append([]) or groups[-1]).append((kind, color))
        best = max(groups, key=len, default=[])
        n = [sum(k == kind for k, _ in best) for kind in (0, 1)]
        out: dict[str, Any] = {"horizontal": n[0] >= 2, "vertical": n[1] >= 2, "color": "", "style": "solid"}
        used = [c for k, c in best if n[k] >= 2]
        if used:
            out["color"] = to_hex(np.median(np.array(used), axis=0))
            out["style"] = "dashed" if (h_dash if n[0] >= n[1] else v_dash) else "solid"
        return out

    @staticmethod
    def _thin_lines(area: np.ndarray, far: np.ndarray) -> tuple[list[np.ndarray], bool]:
        """The color of each thin line along axis 1, and whether they are mostly dashed."""
        n, length = far.shape
        if n < 12:
            return [], False
        gap = 4
        thin = np.zeros(far.shape, dtype=bool)
        thin[gap:-gap] = (far[gap:-gap] >= 3) & (far[:-2 * gap] <= 2) & (far[2 * gap:] <= 2)
        clear = np.zeros(far.shape, dtype=bool)                    # where a line could be seen at all
        clear[gap:-gap] = (far[:-2 * gap] <= 2) & (far[2 * gap:] <= 2)
        parts = 16
        edges = np.linspace(0, length, parts + 1).astype(int)
        hit = np.stack([thin[:, a:b].sum(axis=1) for a, b in zip(edges, edges[1:])], axis=1)
        seen = np.stack([clear[:, a:b].sum(axis=1) for a, b in zip(edges, edges[1:])], axis=1)
        usable = seen >= max(3, length // parts // 4)
        good = usable & (hit >= seen * 0.3)
        rows = (usable.sum(axis=1) >= 5) & (good.sum(axis=1) >= usable.sum(axis=1) * 0.75)
        colors, dashes = [], []
        for a, b in _runs(rows, gap=1):
            if b - a > 3:
                continue
            i = max(range(a, b + 1), key=lambda r: int(far[r][thin[r]].sum()))
            on = far[i][thin[i]]
            strong = area[i][thin[i]][on >= np.percentile(on, 50)]
            colors.append(np.median(strong, axis=0))
            # between two dashes the line fades out; a solid one, however faint or compressed, keeps its strength
            low, high = np.percentile(far[i][clear[i]], (20, 80))
            dashes.append(low < high * 0.55)
        return colors, bool(dashes) and sum(dashes) * 2 > len(dashes)

    def _special(self, pane, candles: dict) -> dict:
        """Are the candles in the third color the inside ones? Each candle's color and its high and low, in pixels."""
        x0, y0, x1, y1 = pane
        area = self.px[y0:y1, x0:x1].astype(np.int16)
        names = [candles.get(k) for k in ("up", "down", "up_border", "down_border")]
        kinds = [(from_hex(c), False) for c in dict.fromkeys(n for n in names if n and n != candles["special"])]
        kinds.append((from_hex(candles["special"]), True))
        masks = [(np.abs(area - c).max(axis=2) <= 8, sp) for c, sp in kinds if c is not None]
        any_ = np.logical_or.reduce([m for m, _ in masks])
        found = []
        for a, b in _runs(any_.any(axis=0)):
            ys = np.flatnonzero(any_[:, a:b + 1].any(axis=1))
            tally = [(int(m[:, a:b + 1].sum()), sp) for m, sp in masks]
            count, special = max(tally)
            if len(ys) >= 3 and count >= 4:
                found.append((int(ys[0]), int(ys[-1]), b - a + 1, special))
        if found:
            wide = np.median([f[2] for f in found])
            found = [f for f in found if f[2] <= wide * 2.2]
        sp_n = sp_in = ot_n = ot_in = 0
        for prev, cur in zip(found, found[1:]):
            inside = cur[0] >= prev[0] - 1 and cur[1] <= prev[1] + 1
            if cur[3]:
                sp_n, sp_in = sp_n + 1, sp_in + inside
            else:
                ot_n, ot_in = ot_n + 1, ot_in + inside
        is_inside = sp_n >= 3 and sp_in / sp_n >= 0.7 and (ot_n == 0 or ot_in / ot_n <= 0.25)
        return {"candles": len(found), "special": sp_n, "special_inside": sp_in, "others_inside": ot_in, "is_inside_bar": bool(is_inside)}

    def _watermark(self, mark: dict, scale: float) -> dict:
        color = from_hex(mark.get("color"))
        boxes = [(ln, self.box(ln.get("box"), scale)) for ln in mark.get("lines") or [] if isinstance(ln, dict)]
        boxes = [(ln, b) for ln, b in boxes if b]
        lines = []
        for i, (ln, (x0, y0, x1, y1)) in enumerate(boxes):
            tall = y1 - y0
            up = max(0, y0 - tall // 3, (boxes[i - 1][1][3] + y0) // 2 if i else 0)
            down = min(self.h, y1 + tall // 3, (boxes[i + 1][1][1] + y1) // 2 if i + 1 < len(boxes) else self.h)
            top, bottom = y0, y1
            fill = _CAPS_AND_TAILS if re.search(r"[gjpqy]", ln.get("text") or "") else _CAPS
            if color is not None and down - up >= 4:
                hit = np.abs(self.px[up:down, x0:x1].astype(np.int16) - color).max(axis=2) <= 12
                per_row = hit.sum(axis=1)
                runs = _runs(per_row >= max(2, per_row.max() * 0.08), gap=2)
                if runs:
                    a, b = max(runs, key=lambda r: int(per_row[r[0]:r[1] + 1].sum()))
                    if 0.5 * tall <= b - a + 1 <= 1.6 * tall:
                        top, bottom = up + a, up + b + 1
                        # letters that hang below the line leave a few thin rows; when those rows were too faint to
                        # count, the run ends at the baseline and is the height of the capitals alone
                        if per_row[b - (b - a) // 5:b + 1].mean() > per_row.max() * 0.3:
                            fill = _CAPS
            lines.append({"field": ln.get("field"), "text": ln.get("text"), "top": int(top), "bottom": int(bottom),
                          "left": int(x0), "right": int(x1),
                          "font_px": round((bottom - top) / fill, 1)})
        return {"lines": lines}

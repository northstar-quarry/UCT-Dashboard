"""WHAT THE PIXELS OF A CHART PICTURE SAY, EXACTLY (`chart_from_picture.py`'s free half).

A picture's colors are facts in its pixels, so they are measured and never estimated: the palette the model picks from,
the background (solid or a top-to-bottom gradient), the grid lines, the size of each watermark line, and whether the
candles drawn in a third color are the inside candles. No network, no model, no storage.
"""
from __future__ import annotations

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


class Picture:
    def __init__(self, im) -> None:
        self.px = np.asarray(im, dtype=np.uint8)
        self.h, self.w = self.px.shape[:2]
        self._palette: list[dict] = []

    # ── the palette ──
    def palette(self) -> list[dict]:
        """The picture's distinct colors, commonest first: `{hex, share, where}`."""
        p = self.px
        packed = ((p[..., 0].astype(np.int32) << 16) | (p[..., 1].astype(np.int32) << 8) | p[..., 2]).ravel()
        vals, first, counts = np.unique(packed, return_index=True, return_counts=True)
        least = max(6, packed.size // 150_000)
        order = [i for i in np.argsort(-counts) if counts[i] >= least][:6000]
        rgb = np.stack([vals >> 16, (vals >> 8) & 255, vals & 255], axis=1).astype(np.int16)
        kept: list[int] = []
        kept_rgb = np.empty((0, 3), dtype=np.int16)
        for i in order:
            if len(kept) >= PALETTE_MAX:
                break
            if len(kept) and int(np.abs(kept_rgb - rgb[i]).max(axis=1).min()) <= _SAME:
                continue
            kept.append(int(i))
            kept_rgb = np.vstack([kept_rgb, rgb[i][None]])
        self._palette = [{"hex": to_hex(rgb[i]), "share": float(counts[i] / packed.size), "where": self._where(int(vals[i]), packed)}
                         for i in kept]
        return self._palette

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
        best = min(self._palette, key=lambda p: int(np.abs(from_hex(p["hex"]) - c).sum()), default=None)
        return best["hex"] if best and int(np.abs(from_hex(best["hex"]) - c).sum()) <= 60 else to_hex(c)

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
        self._snap_all(read)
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
        x0, y0, x1, y1 = pane
        colors, share = rows
        smooth = np.array([np.median(colors[max(0, i - 6):i + 7], axis=0) for i in range(len(colors))])
        across = [i for a, b in _runs((np.abs(colors - smooth).max(axis=1) >= 3) & (share >= 0.45)) if b - a <= 2 for i in (a,)]
        off = np.abs(self.px[y0:y1, x0:x1].astype(np.int16) - smooth[:, None, :]).max(axis=2) >= 3
        filled = off.mean(axis=0)
        down = []
        for a, b in _runs(filled >= 0.6):
            if b - a <= 2:
                col = self.px[y0:y1, x0 + a][off[:, a]]
                color, same = _mode(col)
                if same >= 0.4 or np.abs(col.astype(np.int16) - color).max(axis=1).mean() <= 12:
                    down.append((a, color))
        out: dict[str, Any] = {"horizontal": len(across) >= 2, "vertical": len(down) >= 2, "color": ""}
        found = [colors[i] for i in across] if out["horizontal"] else [c for _, c in down] if out["vertical"] else []
        if found:
            out["color"] = to_hex(np.median(np.array(found), axis=0))
        return out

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

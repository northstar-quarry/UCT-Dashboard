"""⭐⭐ (2026-12-10, picture round 5) A BUILD DRAWN AS A PICTURE, SERVER-SIDE, so it can be put next to the member's.

`render_png(bars, meta, columns, drawings)` draws one JavaScript build's run on the chart's own bars (the sandbox's
`script_server_lane.run(..., raw_drawings=True)` answer): candles, then its outputs (lines, histograms, steps, areas,
fills between two edges with their per-bar colours, backgrounds, markers, guide levels) on price or in a pane of its
own, then its drawings (boxes, lines, labels, tables with their cell colours). A picture for a model to compare, not a
chart a member sees: no axes text beyond the scale, the newest `WINDOW` bars, and when the indicator draws nothing in
them, the window ends just after its last drawing (where a reader would scroll). PNG bytes in memory, never stored.
Never raises: None when it cannot draw."""
from __future__ import annotations

import io
import logging
import math
from typing import Any, Dict, List, Mapping, Optional, Sequence

logger = logging.getLogger(__name__)

WINDOW = 160
WIDTH_IN, HEIGHT_IN, DPI = 11.0, 6.0, 72
_BG = "#131722"
_UP, _DOWN = "#26a69a", "#ef5350"


def _hex(c: Any, default: Optional[str] = "#2962ff") -> Any:
    """A colour as matplotlib reads it: '#RRGGBB' / '#RRGGBBAA' strings, or the sandbox's packed int
    (transparency << 24 | b << 16 | g << 8 | r)."""
    if isinstance(c, (int, float)) and not isinstance(c, bool) and math.isfinite(c):
        n = int(c)
        r, g, b, t = n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >> 24) & 255
        return (r / 255, g / 255, b / 255, max(0.0, min(1.0, (255 - t) / 255)))
    if isinstance(c, str) and c.startswith("#") and len(c) in (7, 9):
        try:
            int(c[1:], 16)
            return c if len(c) == 7 else (int(c[1:3], 16) / 255, int(c[3:5], 16) / 255, int(c[5:7], 16) / 255,
                                          int(c[7:9], 16) / 255)
        except ValueError:
            return default
    return default


def _num(v: Any) -> Optional[float]:
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None


def _window(n: int, columns: Mapping[str, Any], meta: Mapping[str, Any], drawings: Sequence[Mapping[str, Any]]) -> tuple:
    xs: List[int] = []
    for key, spec in (meta.get("outputs") or {}).items():
        if isinstance(spec, Mapping) and spec.get("type") in ("marker", "background"):
            xs += [i for i, v in enumerate(columns.get(key) or []) if v]
    for d in drawings:
        p = d.get("props") or {}
        for f in ("right", "x2", "x"):
            if isinstance(p.get(f), (int, float)):
                xs.append(int(p[f]))
                break
    end = n
    if xs and max(xs) < n - WINDOW:
        end = min(n, max(xs) + 20)
    return max(0, end - WINDOW), end


def render_png(bars: Sequence[Mapping[str, Any]], meta: Mapping[str, Any], columns: Mapping[str, Any],
               drawings: Any) -> Optional[bytes]:
    try:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
        from matplotlib.patches import Rectangle
        n = len(bars)
        if n < 2:
            return None
        drawings = [d for d in (drawings or []) if isinstance(d, Mapping)]
        s0, end = _window(n, columns, meta, drawings)
        B = list(bars[s0:end])
        xs = list(range(len(B)))
        outs = {k: v for k, v in (meta.get("outputs") or {}).items() if isinstance(v, Mapping)}
        own = meta.get("pane") == "own"
        fig, axes = plt.subplots(2 if own else 1, 1, figsize=(WIDTH_IN, HEIGHT_IN), sharex=True, facecolor=_BG,
                                 gridspec_kw={"height_ratios": [3, 2]} if own else None)
        axes = list(axes) if own else [axes]
        for a in axes:
            a.set_facecolor(_BG)
            a.tick_params(colors="#888", labelsize=7)
            a.grid(color="#222a38", lw=0.5)
        price, pane = axes[0], axes[-1]
        ind0 = ind = pane if own else price

        def col(key: str) -> List[Optional[float]]:
            return [_num(v) for v in (columns.get(key) or [])[s0:end]] + [None] * max(0, len(B) - len((columns.get(key) or [])[s0:end]))

        def ccol(key: str) -> List[Any]:
            c = (columns.get(key + "__color") or [])[s0:end]
            return list(c) + [None] * max(0, len(B) - len(c))

        def edge(name: str) -> List[Optional[float]]:
            if name in outs or name in columns:
                return col(name)
            f = {"open": "o", "high": "h", "low": "l", "close": "c"}.get(name)
            if f:
                return [_num(b.get(f)) for b in B]
            if name == "hl2":
                return [(b["h"] + b["l"]) / 2 for b in B]
            if name in ("hlc3", "ohlc4"):
                return [(b["h"] + b["l"] + b["c"]) / 3 for b in B]
            return [None] * len(B)

        bar_paint: Dict[int, Any] = {}
        for key, spec in outs.items():
            if spec.get("barColor") is True or spec.get("type") == "candles":
                for i, c in enumerate(ccol(key)):
                    if c is not None:
                        bar_paint[i] = _hex(c)
        for key, spec in outs.items():        # backgrounds behind everything
            # ⭐⭐ (round 7) an output of a part drawn on price (`_pane`, a formula build with a script beside it) stays there
            ind = price if spec.get("_pane") == "price" else ind0
            if spec.get("type") == "background" and not spec.get("hidden"):
                vals, cs = columns.get(key) or [], ccol(key)
                for i in xs:
                    v = vals[s0 + i] if s0 + i < len(vals) else None
                    if v:
                        ind.axvspan(i - 0.5, i + 0.5, color=_hex(cs[i] if cs[i] is not None else spec.get("color")),
                                    alpha=0.25, lw=0)
        for i, b in enumerate(B):
            up = b["c"] >= b["o"]
            c = bar_paint.get(i, _UP if up else _DOWN)
            price.plot([i, i], [b["l"], b["h"]], color=c, lw=0.7)
            price.add_patch(Rectangle((i - 0.3, min(b["o"], b["c"])), 0.6, max(abs(b["c"] - b["o"]), 1e-9), color=c))
        for key, spec in outs.items():
            t = spec.get("type", "line")
            ind = price if spec.get("_pane") == "price" else ind0
            if spec.get("hidden") or t in ("value", "background", "candles"):
                continue
            c0 = _hex(spec.get("color"))
            if t == "fill":
                a_, b_ = (list(spec.get("between") or []) + [None, None])[:2]
                if not a_ or not b_:
                    continue
                A, Bv, cs = edge(str(a_)), edge(str(b_)), ccol(key)
                for i in range(1, len(B)):
                    if None in (A[i - 1], A[i], Bv[i - 1], Bv[i]):
                        continue
                    c = _hex(cs[i]) if cs[i] is not None else c0
                    if c is None:
                        continue
                    (price if str(a_) in ("open", "high", "low", "close", "hl2", "hlc3", "ohlc4") else ind).fill_between(
                        [i - 1, i], A[i - 1:i + 1], Bv[i - 1:i + 1], color=c, lw=0,
                        alpha=None if isinstance(c, tuple) else 0.25)
                continue
            if t == "marker":
                pos = str(spec.get("position") or "above")
                shape = str(spec.get("shape") or "")
                mk = "^" if "Up" in shape or "up" in shape else ("v" if "Down" in shape or "down" in shape
                                                                  else ("o" if "circle" in shape else "D"))
                vals = columns.get(key) or []
                for i in xs:
                    v = vals[s0 + i] if s0 + i < len(vals) else None
                    if not v:
                        continue
                    at = columns.get(key + "__at") or []
                    if pos == "value":                   # (2026-12-13, M3) a marker at its own price
                        y = _num(at[s0 + i]) if s0 + i < len(at) else None
                        if y is None:
                            continue
                    elif own:
                        y = 0.0
                    else:
                        y = B[i]["l"] * 0.995 if "below" in pos else B[i]["h"] * 1.005
                    ind.scatter([i], [y], marker=mk, color=c0, s=26, zorder=5)
                continue
            if t == "hline":
                v = next((x for x in col(key) if x is not None), None)
                v = v if v is not None else _num(spec.get("price"))       # a level held in its declaration
                if v is not None:
                    ind.axhline(v, color=c0, ls="--", lw=0.8)
                continue
            v, cs = col(key), ccol(key)
            off = spec.get("offset")
            if isinstance(off, int) and not isinstance(off, bool) and off < 0:
                # (2026-12-13, M3) drawn |offset| bars back (a lagging span), as the chart's `displace` draws it
                full, fc = columns.get(key) or [], columns.get(key + "__color") or []
                v = [_num(full[s0 + i - off]) if s0 + i - off < len(full) else None for i in xs]
                cs = [fc[s0 + i - off] if s0 + i - off < len(fc) else None for i in xs]
            if t == "histogram":
                ind.bar(xs, [x or 0 for x in v], color=[_hex(cs[i]) if cs[i] is not None else c0 for i in xs], width=0.7)
                continue
            if any(c is not None for c in cs):
                for i in range(1, len(v)):
                    if v[i] is not None and v[i - 1] is not None:
                        ind.plot([i - 1, i], [v[i - 1], v[i]], color=_hex(cs[i]) if cs[i] is not None else c0, lw=1.5)
            else:
                ind.plot(xs, [x if x is not None else float("nan") for x in v], color=c0, lw=1.5,
                         drawstyle="steps-post" if t == "step" else "default")
            if t == "area":
                ind.fill_between(xs, [x if x is not None else float("nan") for x in v], 0, color=c0, alpha=0.2, lw=0)
        for d in drawings:
            ind = price if d.get("_pane") == "price" else ind0
            k, p = d.get("kind"), d.get("props") or {}
            try:
                if k == "box":
                    l, r = p["left"] - s0, p["right"] - s0
                    if p.get("extend") in ("right", "both"):
                        r = len(B)
                    if r < 0 or l > len(B):
                        continue
                    ind.add_patch(Rectangle((max(l, -0.5), p["bottom"]), max(r - max(l, -0.5), 0.6),
                                            p["top"] - p["bottom"], facecolor=_hex(p.get("bgcolor"), "#2962ff55"),
                                            edgecolor=_hex(p.get("border_color"), None) or "none", lw=0.6))
                    if p.get("text"):
                        ind.text((max(l, 0) + min(r, len(B))) / 2, (p["top"] + p["bottom"]) / 2, str(p["text"])[:20],
                                 color=_hex(p.get("text_color"), "#dddddd"), fontsize=6, ha="center", va="center")
                elif k == "line":
                    x1, x2 = p["x1"] - s0, p["x2"] - s0
                    if p.get("extend") in ("right", "both"):
                        x2 = len(B)
                    if x2 < 0:
                        continue
                    ind.plot([x1, x2], [p["y1"], p["y2"]], color=_hex(p.get("color"), "#aaaaaa"), lw=p.get("width") or 1,
                             ls={"dotted": ":", "dashed": "--"}.get(str(p.get("style", "")).replace("style_", ""), "-"))
                elif k == "label":
                    x = p["x"] - s0
                    if x < 0 or x > len(B):
                        continue
                    ind.annotate(str(p.get("text") or "")[:16], (x, p["y"]), color=_hex(p.get("textcolor") or
                                 p.get("text_color"), "#ffffff"), fontsize=6, ha="center",
                                 bbox=dict(facecolor=_hex(p.get("color"), "#444444"), edgecolor="none", pad=1))
                elif k == "table":
                    cells = d.get("cells") or []
                    grid = {(c["row"], c["col"]): c.get("props") or {} for c in cells
                            if isinstance(c, Mapping) and "row" in c and "col" in c}
                    if not grid:
                        continue
                    R = max(r_ for r_, _ in grid) + 1
                    C = max(c_ for _, c_ in grid) + 1
                    pos = str(p.get("position") or "top_right")
                    vy, hx = (pos.split("_") + ["right"])[:2]
                    W, H = min(0.12 * C, 0.6), min(0.075 * R, 0.8)
                    X0 = {"left": 0.01, "center": 0.5 - W / 2}.get(hx, 0.99 - W)
                    Y0 = {"middle": 0.5 - H / 2, "bottom": 0.03}.get(vy, 0.98 - H)
                    for (r_, c_), cp in grid.items():
                        x, y = X0 + W * c_ / C, Y0 + H * (R - 1 - r_) / R
                        ind.add_patch(Rectangle((x, y), W / C, H / R, transform=ind.transAxes, zorder=10, lw=0.4,
                                                facecolor=_hex(cp.get("bgcolor"), None) or _hex(p.get("bgcolor"), "#1e222d"),
                                                edgecolor="#555555"))
                        if cp.get("text"):
                            ind.text(x + W / C / 2, y + H / R / 2, str(cp["text"])[:14], transform=ind.transAxes,
                                     ha="center", va="center", fontsize=5.5, zorder=11,
                                     color=_hex(cp.get("text_color"), "#ffffff"))
            except (KeyError, TypeError, ValueError):
                continue
        lo = min(b["l"] for b in B)
        hi = max(b["h"] for b in B)
        pad = (hi - lo) * 0.08 or 1.0
        price.set_ylim(lo - pad, hi + pad)
        price.set_xlim(-1, len(B) + 1)
        fig.tight_layout()
        buf = io.BytesIO()
        fig.savefig(buf, format="png", dpi=DPI, facecolor=fig.get_facecolor())
        plt.close(fig)
        return buf.getvalue()
    except Exception:                                  # noqa: BLE001 -- no picture: nothing compared
        logger.exception("[picture-render] the render failed")
        return None

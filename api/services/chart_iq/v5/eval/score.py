"""Score an engine's read of one chart against the owner's label for it, and against a random control.

Pure functions, no I/O. Dates are ISO strings ("YYYY-MM-DD") that index into the chart's own bar list, so distances are
in BARS, never calendar days. A label document has the shape the lab's label page saves (label_v1):

    {"bases":  [{"start": d, "end": d, "pivot": {"d": d, "p": price}, "type": str}],
     "levels": [{"kind": "level", "p": price} | {"kind": "gap", "lo": price, "hi": price}],
     "cycle":  str | None,
     "setups": [{"d": d, "name": str}]}

An engine read uses the same shape, so the two are compared field for field.

Matching rules (design doc, "Measurement"):
  base   span IoU >= 0.5 AND pivot price within 1 ATR  (type is reported, not required: a correct box with the wrong
         name is a naming error, scored separately as type agreement)
  level  the two objects, read as price intervals (a level is zero-width, a gap zone is lo..hi), are at most 0.5 ATR
         apart (0 when they overlap)
  cycle  exact state
  setup  same name, within +/-2 bars
Every match is one-to-one (greedy on the best score), so one engine object cannot satisfy two labels.
"""
from __future__ import annotations

import random
from dataclasses import dataclass, field

BASE_IOU = 0.5
PIVOT_ATR = 1.0
LEVEL_ATR = 0.5
SETUP_BARS = 2


@dataclass
class Counts:
    """Recall = hit / labelled; precision = hit / emitted. None when the denominator is zero (not 0, not 1)."""
    labelled: int = 0
    emitted: int = 0
    hit: int = 0

    def add(self, other: "Counts") -> "Counts":
        return Counts(self.labelled + other.labelled, self.emitted + other.emitted, self.hit + other.hit)

    @property
    def recall(self):
        return self.hit / self.labelled if self.labelled else None

    @property
    def precision(self):
        return self.hit / self.emitted if self.emitted else None


@dataclass
class ChartScore:
    bases: Counts = field(default_factory=Counts)
    base_type_agree: int = 0            # matched bases whose type also agrees
    levels: Counts = field(default_factory=Counts)
    cycle: tuple | None = None          # (label, engine) when the owner gave a cycle state
    setups: Counts = field(default_factory=Counts)


def atr14(bars) -> float:
    """Wilder-free simple ATR over the last 14 bars of [{"h","l","c"}]; 0 when there are fewer than 2 bars."""
    if len(bars) < 2:
        return 0.0
    trs = []
    for k in range(1, len(bars)):
        h, l, pc = bars[k]["h"], bars[k]["l"], bars[k - 1]["c"]
        trs.append(max(h - l, abs(h - pc), abs(l - pc)))
    tail = trs[-14:]
    return sum(tail) / len(tail)


def _greedy(pairs):
    """pairs: [(score, i, j)] with higher = better. One-to-one greedy assignment; returns the number of matches."""
    used_i, used_j, n = set(), set(), 0
    for _, i, j in sorted(pairs, key=lambda x: -x[0]):
        if i not in used_i and j not in used_j:
            used_i.add(i); used_j.add(j); n += 1
    return n


def _greedy_pairs(pairs):
    used_i, used_j, out = set(), set(), []
    for s, i, j in sorted(pairs, key=lambda x: -x[0]):
        if i not in used_i and j not in used_j:
            used_i.add(i); used_j.add(j); out.append((i, j))
    return out


def span_iou(a, b) -> float:
    """a, b: (start_index, end_index) inclusive."""
    lo, hi = max(a[0], b[0]), min(a[1], b[1])
    inter = max(0, hi - lo + 1)
    union = (a[1] - a[0] + 1) + (b[1] - b[0] + 1) - inter
    return inter / union if union > 0 else 0.0


def _span(base, idx):
    """(first, last) bar index of a base; the label page lets the owner tap the two ends in either order."""
    a, b = idx[base["start"]], idx[base["end"]]
    return (a, b) if a <= b else (b, a)


def score_bases(label, engine, idx, atr):
    pairs = []
    for i, lb in enumerate(label):
        for j, eb in enumerate(engine):
            iou = span_iou(_span(lb, idx), _span(eb, idx))
            if iou >= BASE_IOU and abs(lb["pivot"]["p"] - eb["pivot"]["p"]) <= PIVOT_ATR * atr:
                pairs.append((iou, i, j))
    matched = _greedy_pairs(pairs)
    agree = sum(1 for i, j in matched if (label[i].get("type") or "") == (engine[j].get("type") or ""))
    return Counts(len(label), len(engine), len(matched)), agree


def _interval(o):
    return (o["lo"], o["hi"]) if o.get("kind") == "gap" else (o["p"], o["p"])


def interval_gap(a, b) -> float:
    """Price distance between two objects as intervals (a level is a zero-width interval); 0 when they overlap."""
    (alo, ahi), (blo, bhi) = _interval(a), _interval(b)
    return max(0.0, max(alo, blo) - min(ahi, bhi))


def score_levels(label, engine, atr):
    tol = LEVEL_ATR * atr
    pairs = [(-interval_gap(a, b), i, j) for i, a in enumerate(label) for j, b in enumerate(engine) if interval_gap(a, b) <= tol]
    return Counts(len(label), len(engine), _greedy(pairs))


def score_setups(label, engine, idx):
    pairs = []
    for i, a in enumerate(label):
        for j, b in enumerate(engine):
            if a["name"] == b["name"] and a["d"] in idx and b["d"] in idx:
                d = abs(idx[a["d"]] - idx[b["d"]])
                if d <= SETUP_BARS:
                    pairs.append((-d, i, j))
    return Counts(len(label), len(engine), _greedy(pairs))


def score_chart(label: dict, engine: dict, bars: list) -> ChartScore:
    """bars: the chart's daily bars [{"t","o","h","l","c"}] up to its as-of date. ATR is measured at the as-of bar."""
    idx = {b["t"]: k for k, b in enumerate(bars)}
    atr = atr14(bars)
    s = ChartScore()
    s.bases, s.base_type_agree = score_bases(label.get("bases") or [], engine.get("bases") or [], idx, atr)
    s.levels = score_levels(label.get("levels") or [], engine.get("levels") or [], atr)
    s.setups = score_setups(label.get("setups") or [], engine.get("setups") or [], idx)
    if label.get("cycle") and label["cycle"] != "Unclear":
        s.cycle = (label["cycle"], engine.get("cycle"))
    return s


def random_engine(label: dict, bars: list, rng: random.Random, window: int = 260) -> dict:
    """The control: as many bases / levels / setups as the LABEL has, placed at random in the visible window, plus a
    random cycle state from the states the label page offers. An engine that cannot beat this has learned nothing."""
    from .labels import CYCLE_STATES

    vis = bars[-window:]
    n = len(vis)
    lo = min(b["l"] for b in vis)
    hi = max(b["h"] for b in vis)
    out = {"bases": [], "levels": [], "setups": [], "cycle": rng.choice(CYCLE_STATES)}
    idx = {b["t"]: k for k, b in enumerate(bars)}
    for lb in label.get("bases") or []:
        s0, e0 = _span(lb, idx)
        length = max(1, e0 - s0)
        s = rng.randrange(0, max(1, n - length))
        e = min(n - 1, s + length)
        out["bases"].append({"start": vis[s]["t"], "end": vis[e]["t"], "pivot": {"d": vis[e]["t"], "p": rng.uniform(lo, hi)}, "type": lb.get("type")})
    for lv in label.get("levels") or []:
        if lv.get("kind") == "gap":
            w = lv["hi"] - lv["lo"]
            a = rng.uniform(lo, max(lo, hi - w))
            out["levels"].append({"kind": "gap", "lo": a, "hi": a + w})
        else:
            out["levels"].append({"kind": "level", "p": rng.uniform(lo, hi)})
    for st in label.get("setups") or []:
        out["setups"].append({"d": vis[rng.randrange(n)]["t"], "name": st["name"]})
    return out


def summarize(scores) -> dict:
    """Pool chart scores into one report row. Recall/precision are pooled over objects (micro), not averaged per chart."""
    b, l, st = Counts(), Counts(), Counts()
    agree = cyc_n = cyc_hit = 0
    for s in scores:
        b, l, st = b.add(s.bases), l.add(s.levels), st.add(s.setups)
        agree += s.base_type_agree
        if s.cycle:
            cyc_n += 1
            cyc_hit += s.cycle[0] == s.cycle[1]
    return {
        "charts": len(scores),
        "base_recall": b.recall, "base_precision": b.precision, "base_type_agree": agree / b.hit if b.hit else None,
        "level_recall": l.recall, "level_precision": l.precision,
        "cycle_agree": cyc_hit / cyc_n if cyc_n else None,
        "setup_recall": st.recall, "setup_precision": st.precision,
        "n": {"bases": b.labelled, "levels": l.labelled, "cycle": cyc_n, "setups": st.labelled},
    }

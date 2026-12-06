"""The `similar` operator (design §2.3 "similar (analogs)", increment S7): the past sessions most like a reference
session, over up to sixteen measures, with what followed each one.

  {"op": "similar", "in": {"a": <seriesRef ≤4 fields>, …, "fwd": <one-field seriesRef>?},
   "args": {"ref": "today" | <date token>, "top_n": 1-10, "min_gap": "NS", "lookback": sessions, "weights": {…}?,
            "horizons": [...]?, "kind": "return" | "change", "entry": "event_close" | "next_close"}}
  {"op": "similar", "in": {"fwd": …?}, "args": {"preset": "analogs.breadth", "top_n": 1-10, "horizons": …?}}

THE ENGINE'S DEFINITION (DR-6), FROM A DRIFT-TESTED COPY (AUDIT S7, option c). Distance is `_normalized_distance` and
the z-score statistics are `_compute_stats` of `breadth_analogues`, copied verbatim into `similar_math.py` (with the blob
sha they came from; a parity test against the live engine turns Agent CI red on any drift): population variance over
the window, a 0.01 floor on the deviation, mean 0 / deviation 1 for a measure with fewer than two values. Here each
feature occupies one of the engine's sixteen positions (its `ANALOGUE_METRICS` order), and a weight is carried by scaling that position's deviation by
sqrt(engine weight / weight) and the result by sqrt(Σ engine weight / Σ weight) over the measures both sessions have,
which is algebraically the weighted z-scored Euclidean distance sqrt(Σ w·z² / Σ w). With the engine's own weights in
its own order both factors are exactly 1, so the preset's arithmetic is the engine's, bit for bit (parity-tested).
Missing values follow the engine (`_extract_vector`): a session missing more than 40% of the measures is skipped (and
counted); otherwise a measure either session lacks is left out of that pair's sum and of its weight total.

SELECTION follows `find_analogues`: candidates sorted by distance (ties: the earlier session first, its stable sort),
then taken greedily while each is at least `min_gap` sessions from every one already taken. A candidate is at least
`min_gap` sessions before the reference: the reference and anything closer to it are never candidates (the engine skips
only the newest five; this op uses the gap itself, stated in the answer). Candidates are the `lookback` sessions
ending at the reference, which are also the sessions the statistics are computed over (the engine's window: the reference is its newest row), so no later session
shapes the comparison.

FORWARD COLUMNS (optional `fwd` input + `horizons`): S2b's `forward` over the analog dates, its definitions unchanged
(exit / entry - 1; a window ending after the last STORED value is INCOMPLETE, "too recent to measure"; a missing value
MISSING; both excluded and counted, never filled). KNOWABILITY (2026-12-05, #3933's rule): every dataset this op
reads is published after the close, so on a fwd series known AT the close (price) the entry is the NEXT session's
close (series_ops.entry_rule); an explicit event_close is refused there; a fwd series published after the close too
keeps the session's own close.

SESSIONS, NOT STORED ROWS (AUDIT S7): `min_gap` and `lookback` count NYSE sessions, the engine counts stored rows; the
two differ only where the store lacks sessions, and then the dates line says "N sessions missing from the store in
this window".

PRESET `analogs.breadth`: the Breadth Monitor's sixteen weighted measures (`ANALOGUE_METRICS`), for `ref: today` served
HELD-ONLY from `breadth_analogues_held` (never a search, never a store read); its own lookback and gap only. It inherits
`kind:market.analogs` (off, O-8) and its licensing row (study/datasets/analogs.py).

Pure and deterministic over the tables the executor loaded; no model, network or vendor call; nothing is substituted.
D3: the output carries the union of every input's sources and `distance` the most restrictive feature source.
"""
from __future__ import annotations

import math
import re
from typing import Optional

from api.services.uct_agent.study import today as T
from api.services.uct_agent.study import bounds as B
from api.services.uct_agent.study.ops import not_taken, said
from api.services.uct_agent.study.ops import SERIES_REF, OpRefused, OpSpec, Result, Table, register_op
from api.services.uct_agent.study.ops import series_ops as SO

MAX_FEATURES = 16
MAX_TOP_N = 10
DEFAULT_TOP_N = 5
DEFAULT_MIN_GAP = "10S"
MAX_MIN_GAP = 60
MIN_LOOKBACK = 20
#: design §2.3: ≤500 ms over about 4,700 sessions (a deeper common history is cut to its latest MAX_LOOKBACK)
MAX_LOOKBACK = 4700
MAX_WEIGHT = 10.0
#: `breadth_analogues._extract_vector`: a session missing MORE than this share of the measures is not compared
MAX_MISSING_SHARE = 0.4
FWD = "fwd"
PRESETS = ("analogs.breadth",)
GAP_RE = re.compile(r"^(\d{1,3})S$")
SERIES_IN = (SERIES_REF, "series")
FWD_ARGS = ("horizons", "kind", "entry", "baseline")


def _engine():
    """The analogue math: the study layer's verbatim copy of the engine's (similar_math.py, drift-tested)."""
    from api.services.uct_agent.study.ops import similar_math as ba
    return ba


# ── args ───────────────────────────────────────────────────────────────────────────────────────────────────────

def _gap(a: dict) -> int:
    return int(a.get("min_gap", DEFAULT_MIN_GAP)[:-1])


def _num(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _args(a: dict) -> Optional[str]:
    allowed = {"ref", "top_n", "min_gap", "lookback", "weights", "preset", "profile", *FWD_ARGS}
    if not set(a) <= allowed:
        return not_taken(a, allowed, "similar takes ref, top_n, min_gap, lookback, weights, preset, profile, horizons, kind, entry and baseline")
    if not isinstance(a.get("profile", False), bool):
        return "profile is true or false"
    ref = a.get("ref", "today")
    if ref != "today" and T.check_token(ref):
        return f"ref is today (each dataset's latest final session) or a date token (not {said(ref)})"
    n = a.get("top_n", DEFAULT_TOP_N)
    if not isinstance(n, int) or isinstance(n, bool) or not 1 <= n <= MAX_TOP_N:
        return f"top_n is 1 to {MAX_TOP_N}"
    g = a.get("min_gap", DEFAULT_MIN_GAP)
    if not isinstance(g, str) or not GAP_RE.match(g) or not 1 <= int(g[:-1]) <= MAX_MIN_GAP:
        return f"min_gap is NS, 1 to {MAX_MIN_GAP} sessions"
    lb = a.get("lookback")
    if lb is not None and (not isinstance(lb, int) or isinstance(lb, bool) or not MIN_LOOKBACK <= lb <= MAX_LOOKBACK):
        return f"lookback is {MIN_LOOKBACK} to {MAX_LOOKBACK} sessions"
    w = a.get("weights")
    if w is not None:
        if not isinstance(w, dict) or not 1 <= len(w) <= MAX_FEATURES or not all(
                isinstance(k, str) and 0 < len(k) <= 60 and _num(v) and 0 < v <= MAX_WEIGHT for k, v in w.items()):
            return f"weights maps feature names to numbers above 0 and at most {MAX_WEIGHT:g}"
    if "horizons" in a:
        why = SO._forward_args({k: a[k] for k in FWD_ARGS if k in a})
        if why:
            return why
    elif "kind" in a or "entry" in a or "baseline" in a:
        return "kind, entry and baseline go with horizons"
    p = a.get("preset")
    if p is not None:
        if p not in PRESETS:
            return f"preset is {', '.join(PRESETS)}"
        if ref != "today":
            return "the breadth analogues preset is held for today only; for another date, compare breadth series"
        if any(k in a for k in ("min_gap", "lookback", "weights")):
            return "the breadth analogues preset uses its own lookback, gap and weights"
        if a.get("profile"):
            return "the breadth analogues preset holds dates only, so it has no readings to show"
        from api.services.uct_agent.study.datasets import analogs
        why = analogs.check_available()
        if why:
            return why
    return None


def _node(n: dict) -> Optional[str]:
    """Pure, over the whole node: the `fwd` input pairs with horizons; features are ≤16 fields of datasets that accept
    `similar`; a preset takes no features; weights name features (checked here when every input is inline)."""
    from api.services.uct_agent.study import catalog
    from api.services.uct_agent.study import series as S
    ins, a = n.get("in") or {}, n.get("args") or {}
    if (FWD in ins) != ("horizons" in a):
        return ("horizons need a fwd input: add in.fwd, the one series whose forward change is measured "
                "({ds, key, field}, e.g. a price close)" if FWD not in ins else
                "a fwd input needs horizons: add args.horizons, e.g. [{\"sessions\": 5}]")
    fwd = ins.get(FWD)
    if isinstance(fwd, dict) and len(S.fields_of(fwd)) != 1:
        return "fwd names one field"
    feats = {k: v for k, v in ins.items() if k != FWD}
    if a.get("preset"):
        return "the preset takes no feature inputs" if feats else None
    if not feats:
        return "name one to sixteen measures to compare"
    if not all(isinstance(v, dict) for v in feats.values()):
        return None                                   # an earlier step's series: counted and checked when it runs
    n_feat = 0
    for ref in feats.values():
        spec = catalog.resolve(ref.get("ds"))
        if spec is None or "similar" not in spec.ops:
            return f"{ref.get('ds')} can't be compared with similar"
        n_feat += len(S.fields_of(ref))
    if n_feat > MAX_FEATURES:
        return f"at most {MAX_FEATURES} measures"
    if a.get("weights"):
        names = _feature_names([(k, f) for k, ref in sorted(feats.items()) for f in S.fields_of(ref)])
        unknown = sorted(set(a["weights"]) - set(names))
        if unknown:
            return f"weights names {unknown[0]!r}, which is not one of the measures"
    return None


def _loads(n: dict) -> frozenset:
    p = (n.get("args") or {}).get("preset")
    return frozenset({(p,)}) if p else frozenset()


# ── the computation (pure) ─────────────────────────────────────────────────────────────────────────────────────

def _feature_names(pairs: list) -> list:
    """(input, field) -> its name: the field, or `input.field` when two inputs share a field (find's rule)."""
    seen: dict = {}
    for _k, f in pairs:
        seen[f] = seen.get(f, 0) + 1
    return [f if seen[f] == 1 else f"{k}.{f}" for k, f in pairs]


def search(sessions: list, values: list, ref_idx: int, *, top_n: int, min_gap: int, weights: list) -> dict:
    """The analog search over one window. `sessions` ascending; `values[i]` the feature vector of session i (None =
    unknown); `ref_idx` the reference's index (the window's newest is the reference). Returns
    {"selected": [(idx, distance)], "skipped": n, "ref_vector": bool, "candidates": n}.

    Distance is the engine's `_normalized_distance` over its `_compute_stats` (see the module docstring)."""
    ba = _engine()
    slots = [k for k, _w in ba.ANALOGUE_METRICS]
    eng_w = [w for _k, w in ba.ANALOGUE_METRICS]
    nf = len(weights)
    if not 1 <= nf <= len(slots):
        raise OpRefused("too_many_features", f"at most {len(slots)} measures", "refused", "rail")
    rows = [{slots[j]: v[j] for j in range(nf) if v[j] is not None} for v in values]
    means, stds = ba._compute_stats(rows)
    stds = {**stds, **{slots[j]: stds[slots[j]] * math.sqrt(eng_w[j] / weights[j]) for j in range(nf)}}

    def vector(v: list) -> Optional[list]:
        missing = sum(1 for x in v if x is None)
        if missing > nf * MAX_MISSING_SHARE:
            return None
        return [float(x) if x is not None else None for x in v] + [None] * (len(slots) - nf)

    def distance(va: list, vb: list) -> float:
        d = ba._normalized_distance(va, vb, means, stds)
        both = [j for j in range(nf) if va[j] is not None and vb[j] is not None]
        if not both or not math.isfinite(d):
            return math.inf
        return d * math.sqrt(math.fsum(eng_w[j] for j in both) / math.fsum(weights[j] for j in both))

    ref_vec = vector(values[ref_idx])
    if ref_vec is None:
        return {"selected": [], "skipped": 0, "ref_vector": False, "candidates": 0}
    cands, skipped = [], 0
    for i in range(0, ref_idx - min_gap + 1):           # at least min_gap before the reference (never itself)
        vec = vector(values[i])
        if vec is None:
            skipped += 1
            continue
        d = distance(ref_vec, vec)
        if math.isfinite(d):
            cands.append((d, i))
    cands.sort(key=lambda x: (x[0], x[1]))              # find_analogues' stable sort: ties keep the earlier session
    selected: list = []
    for d, i in cands:
        if len(selected) >= top_n:
            break
        if any(abs(i - j) < min_gap for j, _d in selected):
            continue
        selected.append((i, d))
    return {"selected": selected, "skipped": skipped, "ref_vector": True, "candidates": len(cands)}


# ── run ────────────────────────────────────────────────────────────────────────────────────────────────────────

def _with_forward(table: Table, fwd: Optional[Table], a: dict, counts: dict, notes: list) -> Table:
    """S2b's forward over the analog dates; its columns are appended, its counts copied under `fwd_`."""
    if fwd is None:
        return table
    fields = SO._field(fwd)
    if len(fields) != 1:
        raise OpRefused("one_outcome", "fwd names one series", "refused", "rail")
    fa = {k: a[k] for k in FWD_ARGS if k in a}
    mode, rule = SO.entry_rule(fa, fwd, table)          # KNOWABILITY: a session is "similar" only once its data is out
    # R3 2026-12-05: a return after the analogs is shown against ALL sessions (forward's baseline, the same rule as
    # forward's own default for events); a change has none. #3985 review: `baseline: false` opts out, as on forward
    res = SO._forward({"s": fwd, "at": table},
                      {**fa, "entry": mode, "baseline": fa.get("baseline", fa.get("kind", "return") == "return")}, {})
    src = next((c.get("source") for c in fwd.columns if c["key"] == fields[0]), None)
    by_date = {r["date"]: r for r in res.table.rows}
    extra = [dict(c, **({"source": src} if src else {})) for c in res.table.columns if c["key"] != "date"]
    rows = [{**r, **{c["key"]: by_date.get(r["date"], {}).get(c["key"]) for c in extra}} for r in table.rows]
    for k in ("n", "positive", "negative", "horizon", "median", "incomplete_note", "missing_note", "small_sample_note"):
        if k in res.counts:
            counts[f"fwd_{k}"] = res.counts[k]
    for k in ("incomplete_note", "missing_note"):
        if k in res.counts:
            notes.append(f"{res.counts[k]} (after the similar sessions)" if k == "incomplete_note" else res.counts[k])
    meta = SO._merge_meta(table, fwd)
    meta.update({k: v for k, v in table.meta.items() if k not in meta})
    for k in ("baseline_values", "baseline_span"):           # EVENTS vs ALL SESSIONS: present.research shows it
        if res.table.meta.get(k):
            meta[k] = res.table.meta[k]
    if isinstance(res.table.meta.get("coverage"), dict):     # #3819's coverage, from forward's own counting
        meta["coverage"] = dict(res.table.meta["coverage"])
    if rule:                                                 # the answer states it (present: the session line)
        meta["entry_rule"] = rule
        counts["entry_after_close"] = rule["after_close"]
    return Table(type="table", columns=list(table.columns) + extra, rows=rows, ordered=True,
                 sources=table.sources | fwd.sources, meta=meta)


def _generic(inputs: dict, a: dict, bound: Optional[dict] = None) -> Result:
    feats = [(k, inputs[k]) for k in sorted(inputs) if k != FWD]
    pairs, cols_src = [], []
    for k, t in feats:
        ds = t.meta.get("ds")
        if ds:
            from api.services.uct_agent.study import catalog
            spec = catalog.resolve(ds)
            if spec is None or "similar" not in spec.ops:
                raise OpRefused("not_comparable", f"{ds} can't be compared with similar", "refused", "rail")
        for f in SO._field(t):
            pairs.append((k, f))
            cols_src.append(next((c.get("source") for c in t.columns if c["key"] == f), None))
    if not 1 <= len(pairs) <= MAX_FEATURES:
        raise OpRefused("too_many_features", f"name one to {MAX_FEATURES} measures", "refused", "rail")
    names = _feature_names(pairs)
    wmap = a.get("weights") or {}
    unknown = sorted(set(wmap) - set(names))
    if unknown:
        raise OpRefused("unknown_weight", f"weights names {unknown[0]!r}, which is not one of the measures", "refused", "rail")
    weights = [float(wmap.get(n, 1.0)) for n in names]
    tabs = [t for _k, t in feats]
    cal = SO._span(tabs)
    if not cal:
        raise OpRefused("no_overlap", "the measures have no sessions in common", "unsupported", "data-unavailable")
    ref = T.resolve(a.get("ref", "today"), cal[-1], cal)
    if ref is None or ref < cal[0]:
        raise OpRefused("bad_ref", "the reference date is outside the measures' common history", "refused", "rail")
    ri = cal.index(ref)
    lookback = a.get("lookback") or MAX_LOOKBACK
    lo = max(0, ri - lookback + 1)
    if bound and bound.get("from"):         # the plan's dates: no candidate (or statistic) before them
        while lo < ri and cal[lo] < bound["from"]:
            lo += 1
    window = cal[lo: ri + 1]
    # aligned over the whole common calendar first (an as_of value published before the window still holds in it)
    aligned = [SO._aligned(inputs[k], f, cal)[0] for k, f in pairs]
    values = [[aligned[j].get(d) for j in range(len(pairs))] for d in window]
    gap = _gap(a)
    got = search(window, values, len(window) - 1, top_n=a.get("top_n", DEFAULT_TOP_N), min_gap=gap, weights=weights)
    if not got["ref_vector"]:
        raise OpRefused("ref_incomplete", f"{ref} has too few of these measures to compare", "unsupported",
                        "data-unavailable")
    from api.services.uct_agent.study import policy
    srcs = sorted({tuple(s) for s in cols_src if s})
    dist_src = min(srcs, key=lambda x: policy.LEVELS.index(policy.level_of(x))) if srcs else None
    cols = [{"key": "date", "type": "date"},
            {"key": "distance", "type": "number", **({"source": dist_src} if dist_src else {})}]
    rows = [{"date": window[i], "distance": round(d, 3)} for i, d in got["selected"]]
    missing_cells = sum(1 for v in values for x in v if x is None)
    # AUDIT S7: min_gap and lookback count NYSE sessions; the engine counts stored rows. A session no measure has a
    # stored row for is a gap in the store, and the dates line says how many the window holds.
    stored = set()
    for k, f in pairs:
        stored.update(r["date"] for r in inputs[k].rows if r.get(f) is not None)
    store_gaps = sum(1 for d in window if d not in stored)
    counts = {"ref": ref, "returned": len(rows), "measures": len(pairs), "sessions": len(window),
              "window_from": window[0], "window_to": window[-1], "min_gap": gap, "skipped": got["skipped"],
              "missing_values": missing_cells}
    if rows:
        counts["dates"] = ", ".join(r["date"] for r in rows)
    notes = [f"each similar session is at least {gap} sessions before {ref} and at least {gap} sessions from the others"]
    if store_gaps:
        counts["store_gaps"] = store_gaps
        counts["store_gap_note"] = f"{store_gaps} sessions missing from the store in this window"
        if rows:
            counts["dates"] += f" ({counts['store_gap_note']})"
        notes.append(counts["store_gap_note"] + "; the gaps and lookback count market sessions, not stored rows")
    if got["skipped"]:
        counts["skipped_note"] = (f"{got['skipped']} session(s) lack too many of these measures to compare and were "
                                  "left out")
        notes.append(counts["skipped_note"])
    if missing_cells:
        counts["missing_note"] = (f"{missing_cells} measure value(s) are missing in the window; each comparison uses "
                                  "only the measures both sessions have")
        notes.append(counts["missing_note"])
    if lo > 0 and not a.get("lookback"):
        notes.append(f"the comparison covers the latest {len(window)} sessions up to {ref}")
    if len(rows) < a.get("top_n", DEFAULT_TOP_N):
        counts["fewer_note"] = f"only {len(rows)} similar session(s) are far enough apart in this window"
        notes.append(counts["fewer_note"])
    # THE SIMILARITY CRITERIA (trader-grade analogs, 2026-12-04): what was compared, how, over which sessions; the
    # member's answer states them (display.criteria_lines). Labels are the catalog's; a field two inputs share names
    # its series.
    labels = []
    for (k, f), name in zip(pairs, names):
        c = inputs[k].column(f) or {}
        lab = c.get("label") or f
        labels.append(lab if name == f else f"{lab} ({inputs[k].meta.get('key_label') or k})")
    criteria = {"ref": ref, "preset": False, "returned": len(rows), "sessions": len(window),
                "window_from": window[0], "window_to": window[-1], "min_gap": gap,
                "measures": [{"key": n, "label": lab, "weight": w} for n, lab, w in zip(names, labels, weights)]}
    if a.get("profile", True):
        # PROFILE (the DEFAULT, owner 2026-12-04: showing why a session matched is the point; `profile: false` turns it
        # off; the held preset never comes here): each similar session's own readings, and the reference session's
        from api.services.uct_agent.study import display as D
        ref_vals = []
        for j, ((k, f), name) in enumerate(zip(pairs, names)):
            c = dict(inputs[k].column(f) or {"key": f})
            cols.append({**c, "key": name, "label": labels[j]})
            for r in rows:
                r[name] = aligned[j].get(r["date"])
            ref_vals.append({"label": labels[j], "value": D.fmt(aligned[j].get(ref), D.fmt_kind(c))})
        criteria["reference"] = ref_vals
    meta = SO._merge_meta(*tabs)
    meta.update(selected=ref, ref=ref, analogs=criteria, window_used={"from": window[0], "to": window[-1]})
    t = Table(type="table", columns=cols, rows=rows, ordered=True,
              sources=frozenset().union(*(x.sources for x in tabs)), meta=meta)
    return Result(t, counts=counts, notes=notes)


def _preset_criteria(table: Table) -> dict:
    """The held preset's criteria: the Breadth Monitor's own measures and weights (the engine's ANALOGUE_METRICS)."""
    from api.services.uct_agent.study.datasets import analogs
    labels = {f.key: f.label for f in analogs._fields()}
    return {"ref": table.meta.get("ref"), "preset": True, "returned": len(table.rows),
            "measures": [{"key": k, "label": labels.get(k, k), "weight": w} for k, w in _engine().ANALOGUE_METRICS]}


def _similar(inputs: dict, a: dict, ctx: dict) -> Result:
    if a.get("preset"):
        from api.services.uct_agent.study.datasets import analogs
        res = analogs.held_table(a.get("top_n", DEFAULT_TOP_N))
        res.table.meta["analogs"] = _preset_criteria(res.table)
    else:
        res = _generic(inputs, a, ctx.get("bound"))
    table = _with_forward(res.table, inputs.get(FWD), a, res.counts, res.notes)
    b = ctx.get("bound")
    kept = [r for r in table.rows if B.inside(r.get("date"), b)]
    if len(kept) != len(table.rows):        # the plan's dates: an analog outside them is never reported
        import dataclasses
        res.counts["outside_dates"] = len(table.rows) - len(kept)
        table = dataclasses.replace(table, rows=kept, meta={**table.meta, "analogs": {**table.meta["analogs"],
                                                                                    "returned": len(kept)}})
        res.counts["returned"] = len(kept)
        if kept:
            res.counts["dates"] = ", ".join(r["date"] for r in kept)
        else:
            res.counts.pop("dates", None)
    return Result(table, counts=res.counts, notes=res.notes)


def _reads(a: dict) -> tuple:
    """The preset names its dataset (analogs.breadth); feature inputs are inline refs or earlier steps."""
    p = a.get("preset") if isinstance(a, dict) else None
    return (p,) if isinstance(p, str) else ()


register_op(OpSpec("similar", {"*": SERIES_IN}, "table", _similar, _args, loads=_loads, n_inputs=(0, 5),
                   check_node=_node, reads=_reads))

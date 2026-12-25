"""Payload + observation validation. FAIL CLOSED.

Every check returns a list of reason strings (empty = OK). `validate_fetch`
runs them all and accepts NOTHING when any reason exists: one bad row poisons
the payload, because a provider that answers wrongly about one period cannot be
trusted about its neighbours. Reasons name periods, counts and ratios -- never a
secret, never a raw payload, never a request URL.

Reason prefixes (the part before ':') are stable machine codes:
  identity  schema  numeric  duplicate  ordering  scale  mutation  partial
  plausibility (a QUARANTINE: the payload is held, not declared corrupt)
  rebase    (a declared index rebase is pending: only the full history may be written)
  revision  (NEVER blocking: an out-of-window revision that landed as a vintage = 'warn'; an anomalous
             revision held back on its own while the rest of the payload lands = 'quarantine')

A REVISION IS NOT BAD DATA. Superseded values stay as their own vintages (the store is append-only), so a
revised period is never a reason to refuse the payload's other rows: see judge_out_of_window (outside the
registry window) and plausibility_split (revised periods). `mutation:` now refuses only an unknown
revision.type and an undeclared rebase (check_rescale).
"""
from __future__ import annotations

import math
import statistics
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from typing import Iterable, Optional

from . import timeutil
from .model import RawObs

# Revision windows by registry revision.type. ('periods', n) counts the
# series' own periods back from its newest; ('years', n) is calendar time back
# from the newest period; None = unlimited.
REVISION_WINDOW = {
    "none": ("periods", 0),
    "minor_routine": ("periods", 3),
    "seasonal_factor_revision": ("years", 5),
    "annual_benchmark": ("years", 10),
    "comprehensive": None,
}
SCALE_BAND = (1 / 50, 50)       # |payload| / |stored| outside -> units/scale slip
PLAUSIBILITY_SIGMA = 12.0
PLAUSIBILITY_MIN_HISTORY = 24
FUTURE_GRACE = timedelta(days=1)

_WEEKDAY = {"MON": 0, "TUE": 1, "WED": 2, "THU": 3, "FRI": 4, "SAT": 5, "SUN": 6}


def _g(obj, key, default=None):
    if obj is None:
        return default
    if isinstance(obj, dict):
        return obj.get(key, default)
    return getattr(obj, key, default)


def _val(x):
    return getattr(x, "value", x)


def _freq(spec) -> str:
    return str(_val(_g(spec, "frequency", "")) or "").upper()


def _anchor(spec) -> str:
    return str(_val(_g(spec, "week_anchor", "")) or "").upper()


def _rev_type(spec) -> str:
    return str(_val(_g(_g(spec, "revision", {}), "type", "")) or "").lower()


def _parse(s) -> Optional[date]:
    try:
        return timeutil.as_date(s)
    except (ValueError, TypeError):
        return None


def _today(now: Optional[float]) -> date:
    ts = now if now is not None else datetime.now(timezone.utc).timestamp()
    return datetime.fromtimestamp(ts, tz=timezone.utc).date()


def _same(a, b) -> bool:
    if a is None or b is None:
        return a is None and b is None
    return float(a) == float(b)


# ─────────────────────────────── row checks ──────────────────────────────────


def check_identity(obs: Iterable[RawObs], requested: set) -> list[str]:
    extra = sorted({o.series_id for o in obs} - set(requested))
    return [f"identity: payload carries unrequested series {extra[:5]}"] if extra else []


def check_schema(spec, obs: Iterable[RawObs]) -> list[str]:
    """Period grammar + frequency grid."""
    f, anchor = _freq(spec), _anchor(spec)
    allow_weekend = bool(_g(_g(spec, "validation", {}), "allow_weekend", False))
    out: list[str] = []
    for i, o in enumerate(obs):
        ps, pe = _parse(o.period_start), _parse(o.period_end)
        if ps is None or pe is None:
            # never echo the unparseable label itself: it is raw payload
            out.append(f"schema: malformed period label (row {i})")
            continue
        if pe < ps:
            out.append(f"schema: period_end before period_start at {ps}")
            continue
        tag = f"{ps.isoformat()}"
        if f == "M":
            if (ps, pe) != timeutil.month_bounds(ps.year, ps.month):
                out.append(f"schema: {tag} is not a calendar month")
        elif f == "Q":
            if ps.month not in (1, 4, 7, 10) or (ps, pe) != timeutil.quarter_bounds_of(ps):
                out.append(f"schema: {tag} is not a calendar quarter")
        elif f == "A":
            if (ps, pe) != timeutil.year_bounds(ps.year):
                out.append(f"schema: {tag} is not a calendar year")
        elif f == "W":
            if (pe - ps).days != 6:
                out.append(f"schema: {tag} is not a 7-day week")
            elif anchor and anchor in _WEEKDAY and pe.weekday() != _WEEKDAY[anchor]:
                out.append(f"schema: week ending {pe} is not a {anchor}")
        elif f == "D":
            if ps != pe:
                out.append(f"schema: daily period {tag} spans more than one day")
            elif timeutil.is_weekend(ps) and not allow_weekend:
                out.append(f"schema: daily observation on a weekend ({tag})")
            # federal holidays are allowed: providers publish on their own calendars
        elif f == "IRREG":
            pass
        else:
            out.append(f"schema: unknown frequency {f!r}")
            break
    return out


def check_numeric(obs: Iterable[RawObs]) -> list[str]:
    out = []
    for o in obs:
        v = o.value
        if v is None:
            continue                                   # explicit NA
        if isinstance(v, bool) or not isinstance(v, (int, float)):
            out.append(f"numeric: non-numeric value at {o.period_start}")
        elif not math.isfinite(float(v)):
            out.append(f"numeric: non-finite value at {o.period_start}")
    return out


def check_duplicates(obs: Iterable[RawObs]) -> list[str]:
    seen: dict = {}
    out = []
    for o in obs:
        k = (o.series_id, o.period_start)
        if k in seen:
            a, b = seen[k], o
            same = (a.period_end == b.period_end and (a.flag or "") == (b.flag or "")
                    and ((a.value is None and b.value is None) or
                         (a.value is not None and b.value is not None and
                          isinstance(a.value, (int, float)) and isinstance(b.value, (int, float)) and
                          float(a.value) == float(b.value))))
            if not same:
                out.append(f"duplicate: period {o.period_start} appears twice with different contents")
        else:
            seen[k] = o
    return out


def published_inside_period(spec) -> bool:
    """True for a MONTHLY series whose own lag rule releases it before its month ends (the Empire State survey: the
    month's figure comes out around the 15th and carries the month's last day)."""
    rule = _g(_g(spec, "release", {}), "lag_rule", {})
    days = _g(rule, "days")
    return (_freq(spec) == "M" and _g(rule, "kind") == "period_start_plus_days"
            and isinstance(days, int) and not isinstance(days, bool) and 0 <= days < 28)


def check_ordering(obs: Iterable[RawObs], now: Optional[float] = None, spec=None) -> list[str]:
    """No period from the future. A period still RUNNING is refused too, except for a series that is published inside
    its own period. (2026-12-24: the Empire survey was refused from its release until its month ended, every month.)"""
    today = _today(now)
    running_ok = published_inside_period(spec)
    out = []
    for o in obs:
        ps, pe = _parse(o.period_start), _parse(o.period_end)
        if ps is None or pe is None:
            continue
        if ps > today:
            out.append(f"ordering: period {ps} starts after the fetch time")
        elif pe > today + FUTURE_GRACE and not running_ok:
            out.append(f"ordering: period {ps} ends in the future ({pe})")
    return out


# ─────────────────────────── store-relative checks ───────────────────────────


def _stored(store, sid: str) -> dict:
    """{period_start: LatestRow} of the series' current latest vintages."""
    if store is None:
        return {}
    return {r.period_start: r for r in store.latest_rows(sid)}


def check_scale(spec, obs: list[RawObs], stored: dict) -> list[str]:
    """Magnitude vs what we already hold: a $M-vs-$bn slip is a 1000x jump.
    Overlapping periods compare like-for-like; otherwise the payload's newest
    12 values vs the stored newest 12 (medians of |v|)."""
    vals = {o.period_start: float(o.value) for o in obs
            if isinstance(o.value, (int, float)) and not isinstance(o.value, bool) and math.isfinite(o.value)}
    sto = {p: float(r.value) for p, r in stored.items() if r.value is not None}
    if not vals or not sto:
        return []
    common = sorted(set(vals) & set(sto))
    if common:
        a = [abs(vals[p]) for p in common[-24:]]
        b = [abs(sto[p]) for p in common[-24:]]
    else:
        a = [abs(vals[p]) for p in sorted(vals)[-12:]]
        b = [abs(sto[p]) for p in sorted(sto)[-12:]]
    ma, mb = statistics.median(a), statistics.median(b)
    if ma == 0 or mb == 0:
        return []
    r = ma / mb
    lo, hi = SCALE_BAND
    if r < lo or r > hi:
        units = _g(_g(spec, "units", {}), "raw", "") or ""
        return [f"scale: payload magnitude is {r:.4g}x the stored series"
                + (f" (units {str(units)[:40]!r})" if units else "") + " -- units/scale slip?"]
    return []


def revision_window(spec):
    """The series' revision window: ('periods', n) | ('years', n) | None (unlimited).

    `revision.window_periods` / `revision.window_years` in the registry override the type's default when the
    agency's published policy differs from the type's (e.g. BLS MXP revises each month for 3 months after its
    first publication = the newest 4 periods). Raises KeyError for an unknown revision.type."""
    rev = _g(spec, "revision", {}) or {}
    wp, wy = _g(rev, "window_periods"), _g(rev, "window_years")
    if isinstance(wp, int) and not isinstance(wp, bool) and wp > 0:
        return ("periods", wp)
    if isinstance(wy, int) and not isinstance(wy, bool) and wy > 0:
        return ("years", wy)
    return REVISION_WINDOW[_rev_type(spec)]


def years_cut(newest: str, n: int) -> date:
    """The calendar cut of a ('years', n) window: a period is inside when its start is AFTER this date."""
    nd = timeutil.as_date(newest)
    try:
        return nd.replace(year=nd.year - n)
    except ValueError:                       # Feb 29
        return nd.replace(year=nd.year - n, day=28)


def first_period_after(cut: date, newest: str, freq: str) -> date:
    """The first period START on the series' grid that is AFTER `cut` (the oldest period a ('years', n) window
    admits): the month/quarter/year after the cut's, the week on the newest week's 7-day grid, else cut + 1 day."""
    f = str(_val(freq) or "").upper()
    if f in ("M", "Q", "A"):
        step = {"M": 1, "Q": 3, "A": 12}[f]
        m = cut.year * 12 + (cut.month - 1) + step
        return date(m // 12, m % 12 + 1, 1)
    if f == "W":
        nd = timeutil.as_date(newest)
        k = max(0, ((nd - cut).days - 1) // 7)
        return nd - timedelta(days=7 * k)
    return cut + timedelta(days=1)


def out_of_window_changes(spec, obs: list[RawObs], stored: dict) -> tuple[list[str], list[str]]:
    """(blocking reasons, periods): the stored periods whose value this payload changes and that lie OLDER than
    the series' revision window. The window counts back from the newest period of payload + store."""
    rt = _rev_type(spec)
    if rt not in REVISION_WINDOW:
        return [f"mutation: unknown revision.type {rt!r} (cannot bound history changes)"], []
    window = revision_window(spec)
    if window is None or not stored:
        return [], []
    order = sorted(set(stored) | {o.period_start for o in obs})
    newest = order[-1]
    pos = {p: i for i, p in enumerate(order)}
    kind, n = window
    cut = years_cut(newest, n) if kind == "years" else None
    changed = []
    for o in obs:
        r = stored.get(o.period_start)
        if r is None or _same(r.value, o.value if isinstance(o.value, (int, float)) else None):
            continue
        if kind == "periods":
            inside = (len(order) - 1 - pos[o.period_start]) < n
        else:
            inside = timeutil.as_date(o.period_start) > cut
        if not inside:
            changed.append(o.period_start)
    return [], sorted(changed)


def _num(v) -> Optional[float]:
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(float(v)):
        return None
    return float(v)


def _move_sd(stored: dict) -> Optional[float]:
    """Standard deviation of the series' own period-over-period moves in its STORED (prior-vintage) history,
    the last 240 moves; None when there is too little history to judge, or the series never moves."""
    vals = [_num(stored[p].value) for p in sorted(stored)]
    vals = [v for v in vals if v is not None]
    diffs = [b - a for a, b in zip(vals, vals[1:])][-240:]
    if len(diffs) < PLAUSIBILITY_MIN_HISTORY:
        return None
    sd = statistics.pstdev(diffs)
    return sd if sd > 0 else None


RESCALE_MIN_PERIODS = 12
RESCALE_REL_SPREAD = 1e-5


def check_rescale(obs: list[RawObs], stored: dict, periods: list[str]) -> list[str]:
    """An UNDECLARED index rebase: >= RESCALE_MIN_PERIODS out-of-window periods all changed by ONE factor.

    That is a re-expression of the whole series (a new base year), not a revision: landing the slice a payload
    carries would leave the older history in the old base right next to it. It refuses the payload until the
    registry declares `units.rebase` (then check_rebase admits only the full history). A real benchmark or
    seasonal revision moves each period by its own amount, so its ratios spread far beyond RESCALE_REL_SPREAD
    (which only absorbs the rounding of a published value)."""
    by_p = {o.period_start: o for o in obs}
    ratios = []
    for p in periods:
        new, old = _num(by_p[p].value), _num(stored[p].value)
        if new is not None and old:
            ratios.append(new / old)
    if len(ratios) < RESCALE_MIN_PERIODS:
        return []
    mid = statistics.median(ratios)
    if mid == 1.0 or max(abs(r - mid) for r in ratios) > RESCALE_REL_SPREAD * abs(mid):
        return []
    return [f"mutation: {len(ratios)} period(s) outside the revision window rescaled by one factor ({mid:.6g}) "
            f"-- an undeclared index rebase? declare units.rebase in the registry"]


def judge_out_of_window(spec, obs: list[RawObs], stored: dict, periods: list[str]) -> tuple[list[str], dict]:
    """Split the out-of-window changed periods into (land, held {period: why}).

    THE RULE. A change to a period older than the registry window is NOT by itself bad data: agencies revise
    further back than any fixed window (Census wholesale revised its SA history back to Jan 2015 on 2026-10-26;
    Fed G.17 capacity utilization back to 1968), and a weekly reconcile can first see a revision only after the
    period has aged out of the window. Refusing the payload blocked every NEW period of the series behind it.
    So an out-of-window change LANDS as a new vintage (append-only: the prior vintage stays, and an as-of read
    before the new row's available_at still sees it) when it is sized like an agency revision:
        |new - old| <= PLAUSIBILITY_SIGMA x (sd of the series' own stored period-over-period moves).
    It is HELD (not written, quarantined on its own; the rest of the payload still lands) when:
      * the registry declares revision.type 'none' (the agency states it never revises, so a change is not one),
      * either value is NA (a revision to or from 'no data' cannot be sized),
      * the series has too little stored history to size it, or
      * the revision is larger than PLAUSIBILITY_SIGMA typical moves (another series or a units slip).
    The scale check has already refused the whole payload on a units slip before this runs."""
    if not periods:
        return [], {}
    rt = _rev_type(spec)
    sd = _move_sd(stored)
    by_p = {o.period_start: o for o in obs}
    land, held = [], {}
    for p in periods:
        new, old = _num(by_p[p].value), _num(stored[p].value)
        if rt == "none":
            held[p] = "revision.type none"
        elif new is None or old is None:
            held[p] = "revision to/from NA"
        elif sd is None:
            held[p] = "too little history to size the revision"
        elif abs(new - old) / sd > PLAUSIBILITY_SIGMA:
            held[p] = f"revision of {abs(new - old) / sd:.1f} sigma"
        else:
            land.append(p)
    return land, held


def check_partial(obs: list[RawObs], stored: dict, start: Optional[str], end: Optional[str],
                  spec=None, covered_periods: Optional[set] = None) -> list[str]:
    """A HISTORY fetch must cover every period we already hold in its range.

    Exception: a stored NULL of a DAILY series may be absent. Adapters now drop provider
    "no data" (holiday) rows of daily series (fed_ddp ND), so a DB written before that rule
    holds null rows the payload no longer carries; they were never observations."""
    # A history fetch may arrive as SEVERAL payloads for one series (BLS 10/20-year windows, DOL
    # XML history + press PDF): coverage is judged over the UNION of the call's payloads, never
    # per payload, or every window would "omit" the periods the other windows carry.
    have = set(covered_periods) if covered_periods is not None else {o.period_start for o in obs}
    daily = spec is not None and _freq(spec) == "D"
    missing = sorted(p for p, r in stored.items()
                     if (start is None or p >= start) and (end is None or p <= end) and p not in have
                     and not (daily and getattr(r, "value", 0) is None))
    if missing:
        return [f"partial: payload omits {len(missing)} stored period(s) in the requested range "
                f"({missing[0]}..{missing[-1]})"]
    return []


def rebase_of(spec) -> Optional[dict]:
    """The registry's declared index rebase (`units.rebase` = {from, to, since, evidence}), or None."""
    rb = _g(_g(spec, "units", {}), "rebase")
    return rb if isinstance(rb, dict) and rb.get("since") else None


def rebase_pending(spec, stored: dict) -> bool:
    """True while the series' stored history is still (partly) in the OLD base of a declared rebase.

    A rebase re-expresses EVERY period (a different series of numbers), so the full-history re-acquisition
    in the new base revises the OLDEST stored period too: until that period's current vintage is at/after
    `since` (the first publication in the new base), the history has not been re-acquired. Nothing stored
    = nothing to mix (a first backfill arrives in the new base whole)."""
    rb = rebase_of(spec)
    if rb is None or not stored:
        return False
    oldest = stored[min(stored)]
    return int(oldest.available_at) < timeutil.et_to_utc(str(rb["since"]), "00:00")


def check_rebase(spec, stored: dict, mode: str, start: Optional[str], end: Optional[str]) -> list[str]:
    """While a declared rebase is pending, only a FULL-history payload may be written: any narrower one
    (the latest-mode poll, a bounded reconcile) would put new-base values next to old-base history."""
    if not rebase_pending(spec, stored):
        return []
    if mode == "history" and start is None and end is None:
        return []
    rb = rebase_of(spec) or {}
    return [f"rebase: {rb.get('from')!s:.40} -> {rb.get('to')!s:.40} since {rb.get('since')}: a payload that is not "
            f"the full history would mix the two bases; the series waits for its full-history re-acquisition"]


def step_limit(spec) -> float:
    """The largest ordinary step of a series that moves in STEPS (the registry's `validation.step_moves` =
    {"max_abs", "evidence"}), else 0.0. An entry without evidence, or without a positive number, allows nothing.

    A rate the Fed sets stands still for months, then moves a quarter point. Its last 240 daily moves are nearly all
    zero, so their standard deviation says how long ago the last step was and nothing about the size of the next:
    after a year with one step, ANY quarter point is sqrt(240) = 15.5 sigma. Measured 2026-12-24: the quarter point
    effective 2026-12-10 was quarantined on every poll, and the funds rate, its target range, the discount rate and
    the prime rate stood at the old value for two weeks."""
    st = _g(_g(spec, "validation", {}), "step_moves", {})
    if not isinstance(st, dict) or not st.get("evidence"):
        return 0.0
    return max(0.0, _num(st.get("max_abs")) or 0.0)


def plausibility_split(obs: list[RawObs], stored: dict, exempt: Optional[set] = None, step: float = 0.0
                       ) -> tuple[list[tuple[str, float]], list[tuple[str, float]]]:
    """(new_bad, revised_bad): periods whose value is beyond PLAUSIBILITY_SIGMA, as (period, sigma).

    A NEW period is judged by its move from the previous period against the series' own history of moves; for a
    series that moves in steps, a move of at most `step` (`step_limit`) is ordinary whatever that history says.

    A REVISED period (the store already holds a value for it) is judged differently. The agency published the
    prior vintage too: when that vintage ALREADY showed an extreme move at this period (the April-2020 COVID
    collapse: capacity utilization fell ~10 points in one month, ~19 sigma of the series' moves) and the revision
    itself is ordinary in size, the revision refines a real event and is not anomalous. A revised period is bad
    only when its new move is extreme AND (the prior vintage's move at that period was not extreme -- an ordinary
    month revised into a spike -- OR the revision itself is beyond PLAUSIBILITY_SIGMA typical moves)."""
    old = {p: _num(r.value) for p, r in stored.items()}
    merged = dict(old)
    fresh = []
    for o in obs:
        v = _num(o.value)
        if v is None:
            continue
        r = stored.get(o.period_start)
        if r is None or not _same(r.value, o.value):
            fresh.append(o.period_start)
        merged[o.period_start] = v
    if not fresh:
        return [], []
    fresh_set = set(fresh)
    hist = [merged[p] for p in sorted(stored) if merged.get(p) is not None and p not in fresh_set]
    diffs = [b - a for a, b in zip(hist, hist[1:])][-240:]
    if len(diffs) < PLAUSIBILITY_MIN_HISTORY:
        return [], []
    sd = statistics.pstdev(diffs)
    mu = statistics.fmean(diffs)
    if sd == 0:
        return [], []
    order = sorted(p for p in merged if merged[p] is not None)
    idx = {p: i for i, p in enumerate(order)}
    old_order = sorted(p for p in old if old[p] is not None)
    old_idx = {p: i for i, p in enumerate(old_order)}
    new_bad, revised_bad = [], []
    for p in fresh:
        i = idx.get(p)
        if not i or p in (exempt or ()):
            continue
        q = order[i - 1]
        z = abs(merged[p] - merged[q] - mu) / sd
        if old.get(p) is not None and q in fresh_set and old.get(q) is not None:
            # a revised period is not blamed for its revised PREDECESSOR: when its move is ordinary against
            # the predecessor's prior vintage, the extreme (if any) is the predecessor's, judged on its own
            z = min(z, abs(merged[p] - old[q] - mu) / sd)
        if z <= PLAUSIBILITY_SIGMA:
            continue
        if old.get(p) is None:
            if abs(merged[p] - merged[q]) > step + 1e-9:
                new_bad.append((p, z))
            continue
        j = old_idx.get(p)
        z_old = abs(old[p] - old[old_order[j - 1]] - mu) / sd if j else 0.0
        z_rev = abs(merged[p] - old[p]) / sd
        if z_old <= PLAUSIBILITY_SIGMA or z_rev > PLAUSIBILITY_SIGMA:
            revised_bad.append((p, z))
    return new_bad, revised_bad


def check_plausibility(obs: list[RawObs], stored: dict, exempt: Optional[set] = None, step: float = 0.0) -> list[str]:
    """A NEW value beyond 12 sigma of the series' history of moves -> the payload is quarantined."""
    bad, _ = plausibility_split(obs, stored, exempt, step)
    if bad:
        worst = max(bad, key=lambda x: x[1])
        return [f"plausibility: {len(bad)} change(s) beyond {PLAUSIBILITY_SIGMA:g} sigma "
                f"(worst {worst[0]} at {worst[1]:.1f} sigma) -- quarantined"]
    return []


# ─────────────────────────────── the gate ────────────────────────────────────


@dataclass
class Assessment:
    """What the gate decided about one series' slice of a payload.

    accepted  rows to write (EMPTY whenever `reasons` is non-empty: fail closed)
    reasons   blocking reasons: the whole payload is refused / quarantined
    held      {period: why}: revised periods held back ON THEIR OWN (anomalous revisions); the rest lands
    landed    out-of-window revisions accepted as agency revisions (written as new vintages)"""
    accepted: list
    reasons: list
    held: dict = field(default_factory=dict)
    landed: list = field(default_factory=list)

    def events(self, spec) -> list[tuple[str, list[str]]]:
        """(severity, reasons) validation events of a NON-blocked assessment (secret-free: periods and counts)."""
        out = []
        rt = _rev_type(spec)
        if self.landed:
            out.append(("warn", [f"revision: {len(self.landed)} period(s) outside the {rt} revision window revised "
                                 f"({self.landed[0]}..{self.landed[-1]}) -- landed as new vintages"]))
        if self.held:
            ps = sorted(self.held)
            why = ", ".join(sorted(set(self.held.values())))[:120]
            out.append(("quarantine", [f"revision: {len(ps)} revised period(s) held as anomalous "
                                       f"({ps[0]}..{ps[-1]}; {why}) -- the rest of the payload landed"]))
        return out


def assess_fetch(spec, fetch_result, store, *, now: Optional[float] = None, mode: str = "latest",
                 start: Optional[str] = None, end: Optional[str] = None,
                 requested_ids: Optional[Iterable[str]] = None,
                 covered_periods: Optional[set] = None) -> Assessment:
    """Validate this spec's slice of a FetchResult.

    mode='history' additionally refuses a payload that omits stored periods in
    [start, end] (None = unbounded on that side); mode='latest' does not.
    requested_ids = every series the request asked for (batch requests);
    defaults to just this spec's symbol.

    A REVISED period is never a reason to refuse the payload: a revision outside the registry window lands as
    a new vintage when it is sized like an agency revision (judge_out_of_window), and an anomalous revision is
    held on its own (`held`), so no revision can block the series' NEW periods.
    """
    sid = _g(spec, "symbol")
    allobs = list(getattr(fetch_result, "observations", None) or [])
    requested = set(requested_ids) if requested_ids is not None else {sid}
    requested.add(sid)
    reasons: list[str] = []
    reasons += check_identity(allobs, requested)
    obs = [o for o in allobs if o.series_id == sid]
    reasons += check_schema(spec, obs)
    reasons += check_numeric(obs)
    reasons += check_duplicates(obs)
    reasons += check_ordering(obs, now, spec)
    if reasons:                       # row-level garbage: don't reason about history with it
        return Assessment([], _dedupe(reasons))
    uniq: dict = {}
    for o in obs:
        uniq.setdefault(o.period_start, o)
    obs = [uniq[p] for p in sorted(uniq)]
    stored = _stored(store, sid)
    reasons += check_rebase(spec, stored, mode, start, end)
    if reasons:
        return Assessment([], _dedupe(reasons))
    reasons += check_scale(spec, obs, stored)
    held: dict = {}
    landed: list = []
    pending = rebase_pending(spec, stored)
    if not pending:
        # ⭐ a declared rebase re-expresses EVERY period by design: the revision window cannot bound it. The
        # payload reaching here is the full history (check_rebase) and check_partial below still refuses one
        # that omits a stored period, so no old-base value survives next to the new base.
        bad_type, outside = out_of_window_changes(spec, obs, stored)
        reasons += bad_type
        reasons += check_rescale(obs, stored, outside)
        landed, held = judge_out_of_window(spec, obs, stored, outside)
    if mode == "history":
        reasons += check_partial(obs, stored, start, end, spec, covered_periods=covered_periods)
    # A registry-declared, evidenced exemption for ONE real historical period (e.g. the Sep-1945
    # war-production collapse in manufacturing payrolls): that period alone skips the sigma
    # rule; every other period of the series is still checked.
    _val = (spec.get("validation") if isinstance(spec, dict) else getattr(spec, "raw", {}).get("validation")) or {}
    _ex = {e.get("period") for e in (_val.get("plausibility_exempt") or []) if isinstance(e, dict) and e.get("evidence")}
    reasons += check_plausibility(obs, stored, exempt=_ex, step=step_limit(spec))
    _, revised_bad = plausibility_split(obs, stored, exempt=_ex)
    for p, z in revised_bad:
        held.setdefault(p, f"revised move of {z:.1f} sigma")
    if reasons:
        return Assessment([], _dedupe(reasons))
    landed = [p for p in landed if p not in held]
    return Assessment([o for o in obs if o.period_start not in held], [], held, landed)


def validate_fetch(spec, fetch_result, store, **kw) -> tuple[list[RawObs], list[str]]:
    """(accepted, blocking reasons) of `assess_fetch`: accepted is EMPTY whenever reasons is non-empty, and
    never carries a period held as an anomalous revision."""
    a = assess_fetch(spec, fetch_result, store, **kw)
    return a.accepted, a.reasons


def severity(reasons: list[str]) -> str:
    """'quarantine' when every reason is a plausibility hold, else 'reject'."""
    if reasons and all(r.startswith("plausibility:") for r in reasons):
        return "quarantine"
    return "reject" if reasons else "ok"


def _dedupe(reasons: list[str], cap: int = 20) -> list[str]:
    out, seen = [], set()
    for r in reasons:
        if r not in seen:
            seen.add(r)
            out.append(r)
    if len(out) > cap:
        out = out[:cap] + [f"... {len(out) - cap} more reason(s)"]
    return out

"""The NEW CATEGORIES' grader (2026-11-28): every interaction pass (plan.py ACT-*, rig.mjs --pattern=<kind>,
interactions.mjs) graded per action from its <pass>.act.json, against the owner's bar: the FIRST COMPLETE paint within
40 ms of the input (p100; ~16 ms p50), and nothing on screen changing after it.

Per action: `key` = the page's own input event (its timeStamp); `complete` = the paint (paint-probe.js's stamp of the
first chart paint in or after the frame whose sampled state is complete; the frame's own time when no paint was
stamped) of the first COMPLETE state, minus the key; `settled` = the last sampled change of what the member sees, minus
the key. A wrong, short, stale, blank or jumping result is a FAIL whatever its time. Flags (any one fails the action):

  OVER_40MS        complete later than 40 ms after the key, or never complete
  GAP              (pan, wheel, range, layout) a frame showed empty history on the left (logical from < -1) while
                   older bars exist (the deep store's earliest is older than the view's first bar): a gap shown while
                   older bars exist is a FAIL even if it fills later; `fill` is when it filled
  JUMP             (pan) the view moved after the mouse was released, with no input (a prepend re-anchoring)
  VISIBLE_CHANGE   after the complete frame, before the next input: a zoom, time shift, price rescale or reflow
  NO_MOVE          the input moved nothing (pan, range, layout, ext, resize)
  WRONG_DIRECTION  (wheel) the view zoomed the other way
  LEGEND_WRONG     (hover) the legend does not show the bar under the pointer (+-2 bars)
  NO_PAINT         (hover) no crosshair paint after the move
  IND_PARTIAL      (ind) the new indicator first drew on under 90% of the visible bars
  IND_MISSING      (ind) added and never drawn, or removed and still drawn
  WRONG_SESSION    (ext) extended hours on and no pre/post-market bars, or off and still there
  PILL             (range, pan, wheel) the "Loading chart history" pill was shown
  RANGE_WRONG      (range) the view does not span the range asked (or the earliest bars for Origin)
  SUGGEST_MISSING  (search) after the last character the exact ticker is not offered
  SUGGEST_STALE    (search) a list for an older prefix shown after the right one
  ROWS_EMPTY / ROWS_WRONG (wlswitch) an empty list shown on the way / the new list's rows never shown
  BLANK            a chart with bars before the input shows none after it
  STALE_ON_RETURN  (bg) a chart's newest bar older than the server's after the return
  INVALID          (bg) the page never went hidden: nothing was measured
  WRONG_CHART      (popup) the popup names another symbol than the one clicked
  CLOSE_MISMATCH   (live) the chart's developing close disagrees with the 1m API's forming bar (> 0.2%)
  MISSED           (live) a tick never reached the screen within 2 s and no newer one replaced it
  OVER_1S / OVER_300MS (open) the first complete chart later than 1 s (cold) / 300 ms (warm) after navigation start
  PROFILED         a CPU profile ran on it: never timed

    python scripts/proofs/speed-rig/grade_acts.py <dir> [--md <file>]     (grade.py runs it too)
    python scripts/proofs/speed-rig/grade_acts.py --self-check
"""
from __future__ import annotations

import glob
import json
import os
import re
import sys

BAR_MS = 40
OPEN_COLD_MS = 1000
OPEN_WARM_MS = 300
# ⭐ (2026-11-29) THE BOOT-GARBAGE BUDGET: MB the page allocates during one /charts open (ACT-openalloc-*, garbage
# included). Set at the level measured on 2026-11-29 (production dd7570ee4c: cold 1,125 MB, warm 989 MB, local) and
# ONLY EVER LOWERED as the cuts land (target under 30 MB of garbage). Over it: ALLOC_OVER.
OPEN_ALLOC_MB = {'cold': 1300, 'warm': 1150}
FILL_TOL_S = 4 * 86400   # the view's first bar within 4 days of the deep earliest = the earliest bars (no gap)
RANGE_DAYS = {'3M': 91, '6M': 182, '1Y': 365, '5Y': 1826}
FLAGS = ['INVALID', 'PROFILED', 'NO_MOVE', 'WRONG_CHART', 'DATE_NOT_MOVED', 'WRONG_DIRECTION', 'BLANK', 'GAP', 'PILL', 'JUMP', 'VISIBLE_CHANGE',
         'LEGEND_WRONG', 'NO_PAINT', 'IND_MISSING', 'IND_PARTIAL', 'WRONG_SESSION', 'RANGE_WRONG', 'SUGGEST_MISSING',
         'SUGGEST_STALE', 'CANVAS_MISFIT', 'ROWS_EMPTY', 'ROWS_WRONG', 'STALE_ON_RETURN', 'CLOSE_MISMATCH', 'HISTORY_LOSS', 'PAGE_ERROR', 'MISSED', 'OVER_1S', 'OVER_300MS', 'ALLOC_OVER', 'OVER_40MS']


# ── helpers ─────────────────────────────────────────────────────────────────────────────────────────────────────
def _key(a: dict, types, need_button=False):
    for e in a.get('ev') or []:
        if e.get('ty') in types and (not need_button or (e.get('b') or 0) & 1):
            return e.get('ts') if e.get('ts') is not None else e.get('h')
    return None


def _post(a: dict, key):
    return [f for f in a.get('frames') or [] if f.get('n') is not None and key is not None and f['n'] >= key]


def _painted(o) -> bool:
    """A chart read the member could have seen. interactions.mjs reads each chart right after the library DREW it
    (paint-probe.js __paintRead) and marks a chart that has not painted since with pt null: its model can hold a view
    no frame drew (a range set with the data is applied at the library's own draw). Older recordings carry no pt:
    they are graded as before."""
    return bool(o) and not ('pt' in o and o['pt'] is None)


def painted_only(a: dict) -> dict:
    """The action with every unpainted chart read removed (frames, base): what was on screen, not what was modelled."""
    def strip(f):
        if not f or not isinstance(f.get('c'), dict):
            return f
        c = {k: o for k, o in f['c'].items() if _painted(o)}
        return f if len(c) == len(f['c']) else {**f, 'c': c}
    if not any(not _painted(o) for f in [a.get('base'), *(a.get('frames') or [])] if isinstance(f, dict) and isinstance(f.get('c'), dict) for o in f['c'].values()):
        return a
    return {**a, 'base': strip(a.get('base')), 'frames': [strip(f) for f in a.get('frames') or []]}


def _c(f, cid='flip-chart'):
    return ((f or {}).get('c') or {}).get(cid)


def _w(o):
    return (o['lr'][1] - o['lr'][0]) if o and o.get('lr') else None


def _paint_ms(a: dict, f: dict, key, wids=('flip-chart',)):
    """The paint that put frame f's state on screen: the first stamped paint of one of `wids` in or after f's frame
    (its completion time), else f's own time."""
    best = None
    ps = [{**p, 'end': p.get('end', p.get('t'))} for p in a.get('paints') or [] if p.get('w') in wids and p.get('c') is not None and p.get('t') is not None]
    if f.get('p') is not None:
        # the sampler reads after each frame's work: the paint that drew f's state ended after the previous read
        # (which still saw the old state) and by f's read; its completion is when that frame was done
        for p in ps:
            if f['p'] < p['end'] <= f['n'] + 0.5 and p['end'] >= key:
                best = p['c'] if best is None else min(best, p['c'])
    else:
        for p in ps:
            if p.get('t') is not None and p['t'] >= f['t'] - 0.5:
                best = p['c'] if best is None else min(best, p['c'])
    t = best if best is not None else f['n']
    return round(t - key, 1)


def _gap(o, deep) -> bool:
    if not o or not o.get('lr') or o['lr'][0] >= -1:
        return False
    first = (o.get('vt') or [None])[0]
    if deep is not None and first is not None and first <= deep + FILL_TOL_S:
        return False   # the earliest bars: nothing older exists
    return True


def _settled(post, key, pick):
    """The last sampled change of what pick() reads, after the key (the first post-key frame is a change: frames are
    recorded only when something changed)."""
    last, prev = (post[0] if post else None), None
    for f in post:
        s = json.dumps(pick(f))
        if prev is not None and s != prev:
            last = f
        prev = s
    return round(last['n'] - key, 1) if last else 0.0


def _after_change(frames, pick, tol=None):
    """Frames whose pick() differs from the frame before (a visible change), as [(frame, before, after)]."""
    out = []
    for f0, f1 in zip(frames, frames[1:]):
        a, b = pick(f0), pick(f1)
        if a != b and (tol is None or not tol(a, b)):
            out.append((f1, a, b))
    return out


def _view(o):
    """What the member sees of a chart for VISIBLE_CHANGE: the view relative to its newest bar, the price rows, the rect"""
    if not o:
        return None
    lr, ni = o.get('lr'), o.get('ni')
    rel = [round(lr[0] - ni, 1), round(lr[1] - ni, 1)] if lr and ni is not None else None
    return [rel, o.get('y0'), o.get('y1'), o.get('r'), (o.get('nb') or [None])[0]]


def _same_view(a, b) -> bool:
    if a is None or b is None:
        return a is b
    (r0, y00, y10, R0, t0), (r1, y01, y11, R1, t1) = a, b
    if t0 != t1:
        return False
    if r0 and r1 and (abs((r1[1] - r1[0]) - (r0[1] - r0[0])) > max(1, 0.02 * abs(r0[1] - r0[0])) or abs(r1[1] - r0[1]) > 0.5):
        return False
    if None not in (y00, y10, y01, y11):
        span0, span1 = abs(y10 - y00), abs(y11 - y01)
        if span0 > 0 and abs(span1 - span0) / span0 > 0.01:
            return False
        ph = (R1 or [0, 0, 0, 400])[3] or 400
        if abs(y01 - y00) > 0.01 * ph:
            return False
    if R0 and R1 and any(abs(x - y) > 1 for x, y in zip(R0, R1)):
        return False
    return True


def _next_input(a: dict, key):
    ts = [e.get('ts') for e in a.get('ev') or [] if e.get('ts') is not None and e['ts'] > key + 5 and e.get('ty') in ('pointerdown', 'wheel', 'click', 'keydown')]
    return min(ts) if ts else None


def _result(a, kind, key, complete, settled, flags, **detail):
    if a.get('profiled') or a.get('traced'):   # a traced action is untimed too (the trace's own cost)
        flags = set(flags) | {'PROFILED'}
    timed = 'PROFILED' not in flags and not detail.pop('untimed', False)
    if timed and (complete is None or complete > BAR_MS):
        flags = set(flags) | {'OVER_40MS'}
    return {'i': a.get('i'), 'kind': kind, 'sub': a.get('sub'), 'key': key, 'complete': complete if timed else None, 'settled': settled,
            'flags': sorted(set(flags), key=lambda x: FLAGS.index(x) if x in FLAGS else 99), 'timed': timed, **detail}


# ── per kind ────────────────────────────────────────────────────────────────────────────────────────────────────
def g_view(a: dict, kind: str) -> dict:
    """pan (a drag), wheel (one step), range (a button): the view moves to a COMPLETE frame with no gap, in one paint"""
    deep = a.get('deep')
    if isinstance(deep, dict):
        deep = deep.get('t')
    if isinstance(deep, str) and re.fullmatch(r'\d{4}-\d{2}-\d{2}', deep):
        import datetime as _dt
        deep = _dt.datetime.strptime(deep, '%Y-%m-%d').replace(tzinfo=_dt.timezone.utc).timestamp()
    if not isinstance(deep, (int, float)):
        deep = None
    key = _key(a, ('pointermove',), need_button=True) if kind == 'pan' else _key(a, ('wheel',)) if kind == 'wheel' else _key(a, ('click',))
    if key is None:
        return _result(a, kind, None, None, None, {'NO_MOVE'}, note='no input event recorded')
    base = _c(a.get('base'))
    post = [f for f in _post(a, key) if _c(f)]
    nxt = _next_input(a, key)
    if nxt is not None:
        post = [f for f in post if f['n'] < nxt]
    flags = set()
    lr0, w0 = (base or {}).get('lr'), _w(base)
    moved = [f for f in post if _c(f).get('lr') != lr0]
    if not moved:
        if kind == 'wheel':
            return _result(a, kind, key, None, 0.0, set(), untimed=True, note='at the zoom limit (no change)')
        return _result(a, kind, key, None, 0.0, {'NO_MOVE'})
    if kind == 'wheel' and w0:
        w1 = _w(_c(moved[-1]))
        zin = (a.get('sub') == 'in')
        if w1 is not None and abs(w1 - w0) > max(0.5, 0.01 * w0) and ((w1 < w0) != zin):
            flags.add('WRONG_DIRECTION')
    gaps = [f for f in post if _gap(_c(f), deep)]
    if gaps:
        flags.add('GAP')
    if any(_c(f).get('pill') for f in post):
        flags.add('PILL')
    if any(_c(f).get('nb') is None for f in post) and (base or {}).get('nb'):
        flags.add('BLANK')
    last_gap = gaps[-1]['n'] if gaps else None
    done = next((f for f in moved if not _gap(_c(f), deep) and (last_gap is None or f['n'] > last_gap) and not _c(f).get('pill')), None)
    complete = _paint_ms(a, done, key) if done else None
    detail = {'first': _paint_ms(a, moved[0], key), 'fill': complete if gaps else None, 'gapFrames': len(gaps)}
    if kind == 'pan' and done and not gaps:
        # a drag is many moves: what the member feels is each move's lag once the view follows the pointer (the first
        # change is reported apart as `first`: the chart's own drag start). Each move after the view began to follow:
        # the first frame whose view differs from the view at that move, as painted, minus the move
        moves = [e['ts'] for e in a.get('ev') or [] if e.get('ty') == 'pointermove' and (e.get('b') or 0) & 1 and e.get('ts') is not None]
        lags = []
        for m, m2 in zip(moves, moves[1:] + [None]):
            if m < moved[0]['n'] and m2 is not None and m2 <= moved[0]['n']:
                continue   # before the view began to follow
            at = [f for f in post if f['n'] < m]
            lr_at = _c(at[-1]).get('lr') if at else lr0
            nxt_f = next((f for f in post if f['n'] >= m and _c(f).get('lr') != lr_at), None)
            if nxt_f is not None and (m2 is None or nxt_f['n'] <= m2 + 34):
                lags.append(_paint_ms(a, nxt_f, m))
        if lags:
            detail['moveLags'] = lags
            complete = max(lags)
    # after the input ends (the drag's release, the wheel step, the click) nothing may move without input
    end = _key(a, ('pointerup',)) if kind == 'pan' else key
    if done:
        tail = [f for f in post if f['n'] >= done['n']]
        if kind == 'pan':
            tail = [f for f in tail if end is None or f['n'] > end + 20]
            # JUMP: the view's left-edge TIME moves with no input while it shows bars there (a prepend re-anchoring);
            # while the left edge is empty its time is the first bar's, which older bars legitimately move
            for f0, f1 in zip(tail, tail[1:]):
                x0, x1 = _c(f0), _c(f1)
                if x0.get('lr') and x1.get('lr') and x0['lr'][0] >= 0 and x1['lr'][0] >= 0 and (x0.get('vt') or [None])[0] != (x1.get('vt') or [None])[0]:
                    flags.add('JUMP')
                    detail['jumpAt'] = round(f1['n'] - key)
                    break
        else:
            ch = _after_change(tail, lambda f: _view(_c(f)), tol=_same_view)
            if ch:
                flags.add('VISIBLE_CHANGE')
                detail['changeAt'] = round(ch[0][0]['n'] - key)
    if kind == 'range':
        lab = str(a.get('sub') or '')
        fin = _c(post[-1]) if post else None
        vt = (fin or {}).get('vt')
        at_earliest = bool(fin and fin.get('lr') and (fin['lr'][0] <= 0.5 or (deep is not None and vt and vt[0] is not None and vt[0] <= deep + FILL_TOL_S)))
        ok = True
        if vt and vt[0] is not None and vt[1] is not None:
            days = (vt[1] - vt[0]) / 86400
            if lab in RANGE_DAYS:
                want = RANGE_DAYS[lab]
                ok = abs(days - want) <= max(10, 0.15 * want) or (at_earliest and days < want)
            elif lab == 'YTD':
                import datetime as _dt
                y = _dt.datetime.fromtimestamp(vt[1], _dt.timezone.utc).year
                jan1 = _dt.datetime(y, 1, 1, tzinfo=_dt.timezone.utc).timestamp()
                ok = abs(vt[0] - jan1) <= 10 * 86400 or at_earliest
            elif lab == 'Origin':
                ok = at_earliest
            detail['spanDays'] = round(days)
        if not ok:
            flags.add('RANGE_WRONG')
    settled = _settled(post, key, lambda f: _view(_c(f)))
    return _result(a, kind, key, complete, settled, flags, **detail)


def g_hover(a: dict, bars: dict | None) -> dict:
    key = _key(a, ('pointermove',))
    if key is None:
        return _result(a, 'hover', None, None, None, {'NO_PAINT'}, note='no move recorded')
    post = _post(a, key)
    nxt = _next_input(a, key)
    flags = set()
    paints = [p['c'] for p in a.get('paints') or [] if p.get('w') == 'flip-chart' and p.get('c') is not None and p['c'] >= key and (nxt is None or p['c'] < nxt + 50)]
    if not paints:
        flags.add('NO_PAINT')
    paint_ms = round(min(paints) - key, 1) if paints else None
    info = a.get('info') or {}
    base = a.get('base') or {}
    leg0 = ((base.get('x') or {}).get('leg')) or []
    want = set()
    exp_i = None
    o = _c(base)
    if bars and info.get('plot') and o and o.get('lr'):
        px, _py, pw, _ph = info['plot']
        lo, hi = o['lr']
        exp_i = lo + (info['x'] - px) / pw * (hi - lo)
        # the plot canvas also holds the price axis, so the pointer's bar is known to a few bars: +-7% of the view
        # (a legend left on the previous move's bar, 15+ bars back, still fails)
        tol = max(3, int(round(0.07 * (hi - lo))))
        for i in range(int(round(exp_i)) - tol, int(round(exp_i)) + tol + 1):
            j = i - bars['first']
            if 0 <= j < len(bars['bars']):
                want.add(f"{bars['bars'][j][4]:.2f}")
    legs = [(f, (f.get('x') or {}).get('leg') or []) for f in post]
    hit = next((f for f, lg in legs if lg != leg0 and (not want or want & set(lg))), None)
    final = legs[-1][1] if legs else leg0
    if want and not (want & set(final)):
        flags.add('LEGEND_WRONG')
    leg_ms = round(hit['n'] - key, 1) if hit else (0.0 if (want and want & set(leg0)) else None)
    parts = [x for x in (paint_ms, leg_ms) if x is not None]
    complete = max(parts) if len(parts) == 2 else None
    return _result(a, 'hover', key, complete, max(parts) if parts else None, flags, paint=paint_ms, legend=leg_ms,
                   expectIndex=None if exp_i is None else round(exp_i, 1))


def g_ind(a: dict) -> dict:
    key = _key(a, ('click',))
    if key is None:
        return _result(a, 'ind', None, None, None, {'IND_MISSING'}, note='no click recorded')
    post = _post(a, key)
    pre = set((a.get('info') or {}).get('pre') or [])
    add = str(a.get('sub') or '').startswith('add')
    flags = set()
    detail = {}

    def new_inst(f):
        x = f.get('x') or {}
        return [i for i in x.get('inst') or [] if i not in pre]

    def cov(f, i):
        c = ((f.get('x') or {}).get('cov') or {}).get(i) or {}
        return c['fin'] / c['n'] if c.get('n') else 0.0
    if add:
        seen = next((f for f in post if new_inst(f)), None)
        if not seen:
            return _result(a, 'ind', key, None, None, {'IND_MISSING'})
        inst = new_inst(seen)[0]
        if cov(seen, inst) < 0.9:
            flags.add('IND_PARTIAL')
        done = next((f for f in post if f['n'] >= seen['n'] and cov(f, inst) >= 0.9), None)
        detail.update(instance=inst, firstCoverage=round(cov(seen, inst), 3))
        if not done:
            flags.add('IND_MISSING')
    else:
        done = next((f for f in post if set((f.get('x') or {}).get('inst') or []) < pre or len(set((f.get('x') or {}).get('inst') or []) & pre) < len(pre)), None)
        if not done:
            return _result(a, 'ind', key, None, None, {'IND_MISSING'}, note='still drawn after the remove')
    complete = _paint_ms(a, done, key) if done else None
    if done:
        tail = [f for f in post if f['n'] >= done['n'] and _c(f)]
        ch = _after_change(tail, lambda f: _view(_c(f)), tol=_same_view)
        if ch:
            flags.add('VISIBLE_CHANGE')
            detail['changeAt'] = round(ch[0][0]['n'] - key)
    settled = _settled(post, key, lambda f: [_view(_c(f)), (f.get('x') or {}).get('inst')])
    return _result(a, 'ind', key, complete, settled, flags, **detail)


def _minutes(ts):
    return {int(t // 60) % 1440 for t in ts or [] if isinstance(t, (int, float))}


def g_ext(a: dict, rth_minutes: set | None) -> dict:
    key = _key(a, ('click',))
    if key is None:
        return _result(a, 'ext', None, None, None, {'NO_MOVE'})
    base = _c(a.get('base')) or {}
    post = [f for f in _post(a, key) if _c(f)]
    pick = lambda f: [(_c(f).get('nb') or [None])[0], _c(f).get('ni')]  # noqa: E731
    b = [(base.get('nb') or [None])[0], base.get('ni')]
    ch = [f for f in post if pick(f) != b]
    flags = set()
    if not ch:
        flags.add('NO_MOVE')
        done = None
    else:
        done = ch[0]
        # older history arriving left of the view (the newest index grows, the view moves with it) is not on screen
        later = _after_change([f for f in post if f['n'] >= done['n']], lambda f: _view(_c(f)), tol=_same_view)
        if later:
            flags.add('VISIBLE_CHANGE')
    if any(_c(f).get('nb') is None for f in post) and base.get('nb'):
        flags.add('BLANK')
    # WRONG_SESSION is judged once per pass, against the pass's own regular-hours bars (grade_pass)
    mins = _minutes(a.get('endTimes'))
    complete = _paint_ms(a, done, key) if done else None
    return _result(a, 'ext', key, complete, _settled(post, key, lambda f: pick(f)), flags, minutes=len(mins))


def g_date(a: dict) -> dict:
    """ACT-godate: `go` = Enter on a typed past date, `arrow` = the arrow down after the dates. WRONG_CHART: the header
    names another symbol after a date press, or the view moved but neither covers the asked day nor sits at the symbol's
    first bar; DATE_NOT_MOVED: the view at the end of the dwell is the view before Enter. A press the double buffer
    FLIPPED must show its final view in its first changed frame (VISIBLE_CHANGE if the view moves again). `outcome`:
    'flip', the refusal's reason, or 'none' (no decision logged: the ordinary path)."""
    d = a.get('date') or {}
    key = _key(a, ('keydown',))
    log = d.get('log') or []
    outcome = 'flip' if (d.get('flips') or 0) > 0 else (log[-1].get('why') if log else 'none')
    detail = {'outcome': outcome, 'press': (log[-1].get('press') if log else None), 'layers': d.get('layers'), 'lsKey': d.get('key')}
    if key is None:
        return _result(a, 'godate', None, None, None, {'NO_MOVE'}, **detail)
    base = _c(a.get('base')) or {}
    post = [f for f in _post(a, key) if _c(f)]
    flags = set()
    if a.get('sub') == 'arrow':
        pick = lambda f: _c(f).get('hs')  # noqa: E731
        ch = [f for f in post if pick(f) != base.get('hs')]
        if not ch or d.get('symAfter') == d.get('symBefore'):
            flags.add('NO_MOVE')
    else:
        pick = lambda f: _c(f).get('vt')  # noqa: E731
        ch = [f for f in post if pick(f) != base.get('vt')]
        if d.get('symAfter') != d.get('symBefore'):
            flags.add('WRONG_CHART')
            detail['wrong'] = 'symbol'
        if not d.get('moved'):
            flags.add('DATE_NOT_MOVED')
        elif not d.get('covers') and not d.get('atEarliest'):
            flags.add('WRONG_CHART')
            detail['wrong'] = 'date'
        if ch and outcome == 'flip' and _after_change([f for f in post if f['n'] >= ch[0]['n']], lambda f: _view(_c(f)), tol=_same_view):
            flags.add('VISIBLE_CHANGE')
    done = ch[0] if ch else None
    complete = _paint_ms(a, done, key) if done else None
    return _result(a, 'godate', key, complete, _settled(post, key, pick), flags, **detail)


def g_search(a: dict) -> dict:
    key = _key(a, ('keydown',))
    info = a.get('info') or {}
    pre = str(info.get('prefix') or '').upper()
    sym = str(info.get('sym') or '').upper()
    if key is None:
        return _result(a, 'search', None, None, None, {'SUGGEST_MISSING'})
    post = _post(a, key)
    opts0 = ((a.get('base') or {}).get('x') or {}).get('opts') or []
    valid = lambda o: any(str(x).upper().startswith(pre) for x in o)  # noqa: E731
    flags = set()
    lists = [(f, (f.get('x') or {}).get('opts') or []) for f in post]
    done = next((f for f, o in lists if o != opts0 and valid(o)), None)
    if done is None and valid(opts0):
        complete = round(post[0]['n'] - key, 1) if post else 0.0
        done_n = post[0]['n'] if post else key
    else:
        complete = round(done['n'] - key, 1) if done else None
        done_n = done['n'] if done else None
    if done_n is not None and any(f['n'] > done_n and o and not valid(o) for f, o in lists):
        flags.add('SUGGEST_STALE')
    final = lists[-1][1] if lists else opts0
    if pre == sym and sym and sym not in {str(x).upper() for x in final}:
        flags.add('SUGGEST_MISSING')
    return _result(a, 'search', key, complete, complete, flags, prefix=pre, shown=final[:4])


def g_wl(a: dict) -> dict:
    key = _key(a, ('click',))
    info = a.get('info') or {}
    want = {str(s).upper() for s in info.get('syms') or []}
    if key is None:
        return _result(a, 'wlswitch', None, None, None, {'ROWS_WRONG'})
    post = _post(a, key)
    rows = lambda f: (f.get('x') or {}).get('rows') or []  # noqa: E731
    k = min(8, len(want)) or 1
    done = next((f for f in post if len(rows(f)) >= k and all(str(r).upper() in want for r in rows(f)[:k])), None)
    flags = set()
    if not done:
        flags.add('ROWS_WRONG')
    if any(not rows(f) for f in post if done is None or f['n'] < done['n']):
        flags.add('ROWS_EMPTY')
    complete = round(done['n'] - key, 1) if done else None
    base = _c(a.get('base')) or {}
    fin = _c(post[-1]) if post else None
    chart = None
    if fin and fin.get('hs') and fin['hs'].upper() in want and str(base.get('hs') or '').upper() not in want:
        cf = next((f for f in post if _c(f) and str(_c(f).get('hs') or '').upper() in want and _c(f).get('nb') and _c(f)['nb'] != base.get('nb')), None)
        chart = _paint_ms(a, cf, key) if cf else None
        complete = None if chart is None or complete is None else max(complete, chart)
    if any(_c(f) and _c(f).get('nb') is None for f in post) and base.get('nb'):
        flags.add('BLANK')
    return _result(a, 'wlswitch', key, complete, _settled(post, key, lambda f: [rows(f)[:k], _view(_c(f))]), flags, chart=chart)


def g_layout(a: dict) -> dict:
    key = _key(a, ('click',))
    info = a.get('info') or {}
    if key is None:
        return _result(a, 'layout', None, None, None, {'NO_MOVE'})
    post = _post(a, key)
    want = info.get('cells')
    flags = set()
    if want is not None and post:
        # a new grid's extra cells start EMPTY ("Add ticker": no chart): the cells that carry a chart are the ones the
        # grid ends the dwell with, each of which must draw (never more than the preset holds)
        last = [k for k in (post[-1].get('c') or {}) if not k.startswith('flip-')]
        want = max(1, min(want, len(last))) if last else want

    def ok(f):
        c = f.get('c') or {}
        if want is None:   # back to the board: its flip charts drawn
            hs = [o for k, o in c.items() if k.startswith('flip-chart')]
        else:
            hs = [o for k, o in c.items() if not k.startswith('flip-')] or list(c.values())
            if len(hs) < want:
                return False
        return bool(hs) and all(o.get('nb') and not _gap(o, None) for o in hs)
    done = next((f for f in post if ok(f)), None)
    if not done:
        flags.add('NO_MOVE')
    for f in post:
        if done is not None and f['n'] >= done['n']:
            break
        if any(o.get('nb') is None for o in (f.get('c') or {}).values()):
            flags.add('BLANK')
            break
    complete = None
    if done:
        ids = tuple((done.get('c') or {}).keys()) + ('popup',)
        complete = _paint_ms(a, done, key, ids)
        tail = [f for f in post if f['n'] >= done['n']]
        pick = lambda f: {k: _view(o) for k, o in sorted((f.get('c') or {}).items())}  # noqa: E731
        for f0, f1 in zip(tail, tail[1:]):
            p0, p1 = pick(f0), pick(f1)
            if set(p0) == set(p1) and not all(_same_view(p0[k], p1[k]) for k in p0):
                flags.add('VISIBLE_CHANGE')
                break
    return _result(a, 'layout', key, complete, _settled(post, key, lambda f: {k: _view(o) for k, o in sorted((f.get('c') or {}).items())}), flags, cells=want)


FIT_TOL_PX = 1


def g_resize(a: dict) -> dict:
    rel = a.get('sub') == 'release'
    key = _key(a, ('pointerup',)) if rel else _key(a, ('pointermove',), need_button=True)
    if key is None:
        return _result(a, 'resize', None, None, None, {'NO_MOVE'}, untimed=rel)
    base = _c(a.get('base')) or {}
    post = [f for f in _post(a, key) if _c(f)]
    flags = set()
    if any(_c(f).get('nb') is None for f in post) and base.get('nb'):
        flags.add('BLANK')
    # (--act-fit=1) a frame painted with a canvas whose bitmap is not its box (more than the 1 device px of rounding a
    # fractional devicePixelRatio leaves): a stretched or squashed chart during the drag or after the release
    if any((_c(f).get('fit') or [0])[0] > FIT_TOL_PX for f in post):
        flags.add('CANVAS_MISFIT')
    r0 = base.get('r')
    moved = [f for f in post if _c(f).get('r') != r0]
    if rel:
        ch = _after_change(post, lambda f: _view(_c(f)), tol=_same_view)
        if ch:
            flags.add('VISIBLE_CHANGE')
        return _result(a, 'resize', key, None, _settled(post, key, lambda f: _view(_c(f))), flags, untimed=True)
    if not moved:
        return _result(a, 'resize', key, None, 0.0, {'NO_MOVE'})
    done = moved[0]
    tail = [f for f in post if f['n'] >= done['n']]
    margin = lambda f: (round(_c(f)['lr'][1] - _c(f)['ni'], 1) if _c(f).get('lr') and _c(f).get('ni') is not None else None)  # noqa: E731
    if len(_after_change(tail, lambda f: _c(f).get('r'))) or len({margin(f) for f in tail} - {None}) > 1:
        flags.add('VISIBLE_CHANGE')
    return _result(a, 'resize', key, _paint_ms(a, done, key), _settled(post, key, lambda f: _view(_c(f))), flags)


def g_bg(a: dict) -> dict:
    info = a.get('info') or {}
    if info.get('how') == 'not-hidden':
        return _result(a, 'bg', None, None, None, {'INVALID'}, note='the page never went hidden')
    # the key: the page shown again (visibilitychange to visible), else its resume from frozen
    evs = a.get('ev') or []
    hit = next((e for e in evs if e.get('ty') == 'visibilitychange' and e.get('vis') == 'visible'), None) or next((e for e in evs if e.get('ty') == 'resume'), None)
    key = None if hit is None else (hit.get('ts') if hit.get('ts') is not None else hit.get('h'))
    if key is None:
        return _result(a, 'bg', None, None, None, {'INVALID'}, note='no return to visible recorded')
    post = _post(a, key)
    base = (a.get('base') or {}).get('c') or {}
    server = a.get('server') or {}
    flags = set()

    def fresh(f):
        for cid, s in server.items():
            o = (f.get('c') or {}).get(cid)
            if not o or not o.get('nb'):
                return False
            # an intraday chart's bar times are the ET wall clock written as UTC: the server's newest bar is compared
            # in both forms (newestEt = the same instant on the chart's clock)
            if s.get('newest') is not None and o['nb'][0] is not None and o['nb'][0] < s['newest'] and not (s.get('newestEt') is not None and o['nb'][0] >= s['newestEt']):
                return False
        return True
    done = next((f for f in post if fresh(f)), None)
    first_raf = next((e.get('ts') for e in a.get('ev') or [] if str(e.get('ty') or '').startswith('raf-after-') and e.get('ts') is not None and e['ts'] >= key), None)
    unchanged_fresh = done is None and not post and a.get('base') and fresh(a['base'])
    if done is None and not unchanged_fresh:
        flags.add('STALE_ON_RETURN')
    if any(o.get('nb') is None for f in post for o in (f.get('c') or {}).values()) and all(o.get('nb') for o in base.values()):
        flags.add('BLANK')
    complete = None
    if unchanged_fresh:
        # nothing on the page changed and it was already fresh: on screen at the first frame after the return
        complete = round(first_raf - key, 1) if first_raf is not None else None
    if done:
        changed = any(json.dumps((done.get('c') or {}).get(k, {}).get('nb')) != json.dumps(o.get('nb')) for k, o in base.items())
        complete = _paint_ms(a, done, key, tuple(server) or ('flip-chart',)) if changed else round(done['n'] - key, 1)
        tail = [f for f in post if f['n'] >= done['n']]
        pick = lambda f: {k: _view(o) for k, o in sorted((f.get('c') or {}).items())}  # noqa: E731
        for f0, f1 in zip(tail, tail[1:]):
            p0, p1 = pick(f0), pick(f1)
            if set(p0) == set(p1) and not all(_same_view(p0[k], p1[k]) for k in p0):
                flags.add('VISIBLE_CHANGE')
                break
    return _result(a, 'bg', key, complete, _settled(post, key, lambda f: {k: _view(o) for k, o in sorted((f.get('c') or {}).items())}), flags,
                   away=info.get('ms'), how=info.get('how'))


def g_open(a: dict) -> dict:
    frames = a.get('frames') or []
    want = int(a.get('expect') or 1)
    cold = str(a.get('sub') or '').startswith('cold')
    flags = set()

    def charts(f):
        return [o for o in (f.get('c') or {}).values() if o]
    first = next((f for f in frames if any(o.get('nb') for o in charts(f))), None)
    gaps = [f for f in frames if any(o.get('nb') and _gap(o, None) for o in charts(f))]
    last_gap = gaps[-1]['n'] if gaps else None
    done = next((f for f in frames if len([o for o in charts(f) if o.get('nb')]) >= want and not any(_gap(o, None) for o in charts(f))
                 and (last_gap is None or f['n'] > last_gap)), None)
    if gaps:
        # a short first paint that later filled: the history the member saw was partial
        if done is not None and gaps[0]['n'] < done['n']:
            flags.add('GAP')
    complete = round(done['n'], 1) if done else None
    if done:
        tail = [f for f in frames if f['n'] >= done['n']]
        pick = lambda f: {k: _view(o) for k, o in sorted((f.get('c') or {}).items())}  # noqa: E731
        for f0, f1 in zip(tail, tail[1:]):
            p0, p1 = pick(f0), pick(f1)
            if set(p0) == set(p1) and not all(_same_view(p0[k], p1[k]) for k in p0):
                flags.add('VISIBLE_CHANGE')
                break
    lim = OPEN_COLD_MS if cold else OPEN_WARM_MS
    alloc = a.get('alloc') or None
    if a.get('allocOnly'):
        # a sampled open: the allocation is graded, the times are not (sampling slows the page)
        flags = {f for f in flags if f in ('GAP',)}
        mb = alloc.get('MB') if alloc else None
        if mb is None or mb > OPEN_ALLOC_MB['cold' if cold else 'warm']:
            flags.add('ALLOC_OVER')
    elif complete is None or complete > lim:
        flags.add('OVER_1S' if cold else 'OVER_300MS')
    r = _result(a, 'open', 0.0, complete, round(frames[-1]['n'], 1) if frames else None, flags, untimed=True,
                first=round(first['n'], 1) if first else None, nav=a.get('nav'), allocMB=(alloc or {}).get('MB'))
    r['complete'] = complete   # reported in ms from navigation start, against its own bar, never the 40 ms one
    return r


def g_reopen(a: dict) -> dict:
    """(2026-11-29) THE REPEAT VISIT (interactions.mjs kind 'reopen'): each document graded as an open (GAP, VISIBLE_CHANGE,
    its bar: the cold bar for 'cold', the warm one for a repeat), plus
    CHART_SHIFT  a layout shift whose source sits in a chart pane or any board widget, after the first chart paint (the
                 member saw the board jump);
    TOOLBAR_SHIFT a layout shift in the workspace's own toolbar, at any time;
    SHORT_WATCH  a document asked to be watched N ms past its first chart paint (--reopen-watch) and watched less;
    WRONG_MEMBER the 'wrong member' document's board-snapshot record says it rendered the first member's board.
    A 'wrong member' document without the product's record (window.__uctBoardSnapshot) is graded UNCHECKED, never passed."""
    if a.get('skipped'):
        r = _result(a, 'reopen', 0.0, None, None, {'NOT_RUN'}, untimed=True)
        r['skipped'] = a['skipped']
        return r
    r = g_open(a)
    r['kind'] = 'reopen'
    flags = set(r.get('flags') or [])
    first = r.get('first')
    allShifts = [sh for sh in (a.get('shifts') or []) if sh.get('v', 0) > 0]
    # (review of #3331, F1) the window is cut at the FIRST RIG-DRIVEN STEP after the first paint (`rigActs`: the times the
    # rig acted in this document), never at a time: a shift with no rig step before it is the PRODUCT's, however late.
    # A rig step INSIDE the watched window is RIG_ACTED (the document was not left alone: never a pass). The shifts the
    # cut drops are reported (shiftAreas.afterWindow).
    first0 = r.get('first')
    stamps = sorted(t for t in (a.get('rigActs') or []) if isinstance(t, (int, float)))
    cut = next((t for t in stamps if first0 is not None and t >= first0), None)
    if a.get('watchMs') and first0 is not None and any(first0 <= t <= first0 + a['watchMs'] for t in stamps):
        flags.add('RIG_ACTED')
    after_window = 0
    if cut is not None:
        after_window = sum(1 for sh in allShifts if isinstance(sh.get('t'), (int, float)) and sh['t'] > cut)
        allShifts = [sh for sh in allShifts if not (isinstance(sh.get('t'), (int, float)) and sh['t'] > cut)]
    # (2026-11-29, the lead's ruling) a text leaf moved ONLY by its own text changing, with no other node moved in that entry
    # (`ownText`, the probe's): counted, never failed
    shifts = [sh for sh in allShifts if sh.get('ownText') is not True]
    # (2026-11-29, zero shifts) by AREA (interactions.mjs openProbe): a chart widget or any board widget / grid cell moving
    # after the first chart paint is CHART_SHIFT; the workspace's own toolbar moving at ANY time is TOOLBAR_SHIFT (it paints
    # before the charts: a jump there is seen). A record without `area` (an older probe) is read by its `chart` flag.
    # (review of #3310) an entry's SET of areas (`areas`: every source's), never only its leading one: a toolbar source in an
    # entry led by a chart source is a toolbar shift too. An older record: its `area`, or its `chart` flag.
    def _areas(sh):
        got = sh.get('areas')
        if isinstance(got, list) and got:
            return set(got)
        return {sh.get('area') or ('chart' if sh.get('chart') else 'page')}

    def _area(sh):
        a = _areas(sh)
        return next((k for k in ('chart', 'board', 'toolbar') if k in a), 'page')
    # (review of #3331) a shift with no time is never "before the paint": it is graded (it used to default to 0, unflagged)
    def _after_paint(sh):
        t = sh.get('t')
        return first is None or not isinstance(t, (int, float)) or t >= first
    if any(_areas(sh) & {'chart', 'board'} and _after_paint(sh) for sh in shifts):
        flags.add('CHART_SHIFT')
    # the toolbar at ANY time, before the first chart paint included (it paints first: its jump is seen)
    if any('toolbar' in _areas(sh) for sh in shifts):
        flags.add('TOOLBAR_SHIFT')
    # a document asked to be watched (--reopen-watch) but watched less, or never painted, cannot pass on its shifts
    want = a.get('watchMs')
    if want and not (isinstance(a.get('watched'), (int, float)) and a['watched'] >= want):
        flags.add('SHORT_WATCH')
    r['shiftAreas'] = {k: sum(1 for sh in shifts if _area(sh) == k) for k in ('chart', 'board', 'toolbar', 'page')}
    r['shiftAreas']['ownText'] = sum(1 for sh in allShifts if sh.get('ownText') is True)
    r['shiftAreas']['afterWindow'] = after_window
    if a.get('sub') == 'wrong member':
        snap = a.get('snapshot')
        if not isinstance(snap, dict):
            flags.add('UNCHECKED')
        elif a.get('firstUser') and str(snap.get('renderedFor') or '') == str(a.get('firstUser')):
            flags.add('WRONG_MEMBER')
    r['flags'] = sorted(flags)
    r['marks'] = {m.get('n'): m.get('t') for m in (a.get('marks') or [])}
    return r


def g_popup(a: dict) -> dict:
    key = _key(a, ('click',))
    info = a.get('info') or {}
    if key is None:
        return _result(a, 'popup', None, None, None, {'NO_MOVE'})
    post = _post(a, key)
    before = set(info.get('keysBefore') or [])
    flags = set()

    def chart(f):
        c = f.get('c') or {}
        new = [o for k, o in c.items() if k not in before]
        return new[0] if new else None
    shown = next((f for f in post if (f.get('x') or {}).get('modal')), None)
    done = next((f for f in post if (f.get('x') or {}).get('modal') and chart(f) and chart(f).get('nb') and not _gap(chart(f), None)), None)
    syms = {str((f.get('x') or {}).get('sym') or '').upper() for f in post if (f.get('x') or {}).get('sym')}
    if syms and str(info.get('sym') or '').upper() not in syms:
        flags.add('WRONG_CHART')
    if not done:
        flags.add('NO_MOVE')
    complete = _paint_ms(a, done, key, ('popup',)) if done else None
    return _result(a, 'popup', key, complete, _settled(post, key, lambda f: _view(chart(f))), flags,
                   modalShown=round(shown['n'] - key, 1) if shown else None, sym=info.get('sym'))


_NUM_KEYS = ('price', 'p', 'last', 'lp', 'c', 'close')
_SYM_KEYS = ('sym', 'symbol', 's', 'ticker', 't')


def _ticks(msg: dict):
    """(symbol, price) pairs a stream message carries, whatever its shape: any object with a symbol-ish string and a
    price-ish number (a bars message's developing close included)."""
    try:
        d = json.loads(msg.get('d') or 'null')
    except ValueError:
        return []
    out = []

    def walk(x, sym=None, depth=0):
        if depth > 6:
            return
        if isinstance(x, dict):
            s = next((x[k] for k in _SYM_KEYS if isinstance(x.get(k), str) and re.fullmatch(r'[A-Z][A-Z0-9.\-]{0,9}', x[k] or '')), sym)
            p = next((x[k] for k in _NUM_KEYS if isinstance(x.get(k), (int, float)) and not isinstance(x.get(k), bool)), None)
            if s and p is not None:
                out.append((s, float(p)))
            for k, v in x.items():
                walk(v, s if isinstance(v, (dict, list)) else sym, depth + 1)
                if isinstance(v, (dict, list)) and isinstance(k, str) and re.fullmatch(r'[A-Z][A-Z0-9.\-]{0,9}', k):
                    walk(v, k, depth + 1)
        elif isinstance(x, list):
            for v in x[:400]:
                walk(v, sym, depth + 1)
    walk(d)
    return out


def g_live(a: dict) -> list:
    msgs = a.get('msgs') or []
    frames = a.get('frames') or []
    per = {}
    for f in ([a['base']] if a.get('base') else []) + frames:
        for cid, o in (f.get('c') or {}).items():
            if o and o.get('nb') and o.get('hs'):
                per.setdefault(o['hs'].upper(), []).append((f['n'], o['nb'][1], cid, f))
    res = []
    ticks = [(m['t'], s, p, bool(m.get('syn'))) for m in msgs for s, p in _ticks(m)]
    for j, (t, s, p, syn) in enumerate(ticks):
        if s not in per:
            continue
        # a price map repeats every symbol of its bucket: a tick equal to what the chart already shows is no change
        before = [x for x in per[s] if x[0] < t]
        # (2026-11-30, the live open: AEHR's 927 ms was the first tick of a 5-min chunk) with NO frame before the tick, nobody
        # knows what the chart showed: an unchanged price would be timed to the chunk's first frame. Never timed
        if not before:
            continue
        if before and abs((before[-1][1] or 0) - p) <= max(1e-9, 1e-7 * abs(p)):
            continue
        nxt = next((t2 for t2, s2, _, _s in ticks[j + 1:] if s2 == s and t2 > t), None)
        shown = next((x for x in per[s] if x[0] >= t and abs((x[1] or 0) - p) <= max(1e-9, 1e-7 * abs(p))), None)
        if shown and (nxt is None or shown[0] < nxt):
            ms = _paint_ms({'paints': a.get('paints')}, shown[3], t, (shown[2],))
            res.append(_result({'i': a.get('i'), 'sub': f'{"synthetic " if syn else ""}tick {s}'}, 'live', t, ms, ms, set(), sym=s, synthetic=syn))
        elif nxt is not None and nxt - t < 2000:
            continue   # replaced by a newer tick before it was due
        else:
            res.append(_result({'i': a.get('i'), 'sub': f'{"synthetic " if syn else ""}tick {s}'}, 'live', t, None, None, {'MISSED'}, sym=s, synthetic=syn))
    for ch in a.get('checks') or []:
        for cid, x in ch.items():
            if not isinstance(x, dict) or not x.get('chart') or not x.get('api'):
                continue
            # only a LIVE regular session compares: the 1m (RTH) forming bar opened within the last 3 minutes. Off
            # hours the chart rightly shows the close and there is nothing forming to compare with
            if ch.get('wall') is None or x['api'][0] is None or ch['wall'] - x['api'][0] > 180:
                continue
            c0, c1 = x['chart'][1], x['api'][1]
            if c0 and c1 and abs(c0 - c1) / abs(c1) > 0.002:
                res.append(_result({'i': a.get('i'), 'sub': f'close {x.get("sym")}'}, 'live', None, None, None, {'CLOSE_MISMATCH'}, untimed=True, chart=c0, api=c1))
    if not res:
        res.append(_result({'i': a.get('i'), 'sub': a.get('sub')}, 'live', None, None, None, set(), untimed=True,
                           note=f'no ticks for the charted symbols ({len(msgs)} stream messages{"" if a.get("hooked") else ", the stream hook was not in the page"}): market closed?'))
    return res


# ── a directory ─────────────────────────────────────────────────────────────────────────────────────────────────
def g_scangrid(a: dict) -> dict:
    """(2026-11-30, #3367 where the axis CAN move) ONE Weekly / Daily press on the breadth drill's scan grid (interactions.mjs
    kind 'scangrid'). Per on-screen card: its first frame on the new timeframe (the newest index changed), the axis case
    (pre-press pane width vs settled: narrower = the axis GREW, wider = it SHRANK), and whether its view MOVED after that
    first frame (a range change not explained by rows prepended: lr shifting by exactly the newest-index shift keeps the
    right edge on its time). complete = ms from the press to the LAST card's first frame on the new timeframe.
    VISIBLE_CHANGE: a card's view moved after its first new-timeframe frame. NO_PAINT: a card never took the new timeframe."""
    key = a.get('key')
    frames = [f for f in (a.get('frames') or []) if isinstance(f.get('t'), (int, float))]
    if key is None or not frames:
        return _result(a, 'scangrid', None, None, None, {'NO_MOVE'}, cards={})
    pre_f = [f for f in frames if f['t'] < key]
    post_f = [f for f in frames if f['t'] >= key]
    pre = pre_f[-1]['c'] if pre_f else {}
    cards, flags, firsts = {}, set(), []
    for sym, p0 in pre.items():
        if p0.get('ni') is None:
            continue
        allseq = [(f['t'] - key, f['c'][sym]) for f in post_f if sym in f['c'] and f['c'][sym].get('ni') is not None]
        # (2026-11-30, the first A/A) a card whose series is EMPTY (newestIndex -1: the old timeframe's rows gone, the new
        # one's not yet set) is not painted: it is BLANK for that span, and its first PAINTED frame is the first with rows
        blank = [t for t, x in allseq if x['ni'] < 0]
        blank_ms = round(max(blank) - min(blank)) if blank else 0
        seq = [(t, x) for t, x in allseq if x['ni'] >= 0]
        k0 = next((i for i, (_, x) in enumerate(seq) if x['ni'] != p0['ni']), None)
        if k0 is None:
            cards[sym] = {'case': None, 'painted': False}
            flags.add('NO_PAINT')
            continue
        first_t, first = seq[k0]
        firsts.append(first_t)
        last = seq[-1][1]
        w0, w1 = p0.get('w'), last.get('w')
        case = None
        if isinstance(w0, (int, float)) and isinstance(w1, (int, float)):
            case = 'grow' if w1 < w0 - 1 else 'shrink' if w1 > w0 + 1 else 'same'
        moved_at, dl = None, None
        prev = first
        for t, x in seq[k0 + 1:]:
            if x.get('lr') and prev.get('lr') and x['lr'] != prev['lr']:
                dn = (x['ni'] or 0) - (prev['ni'] or 0)
                d_from, d_to = x['lr'][0] - prev['lr'][0], x['lr'][1] - prev['lr'][1]
                if not (abs(d_from - dn) < 0.02 and abs(d_to - dn) < 0.02):
                    moved_at, dl = round(t), round(d_from - dn, 2)
                    break
            prev = x
        if moved_at is not None:
            flags.add('VISIBLE_CHANGE')
        if blank:
            flags.add('BLANK')
        # rows that FALL after the card's first painted frame (a history shrink, even one that comes back: a flicker)
        lost = None
        peak = first['ni']
        for t, x in seq[k0 + 1:]:
            if x['ni'] < peak - 1 and lost is None:
                lost = {'at': round(t), 'from': peak + 1, 'to': x['ni'] + 1}
            peak = max(peak, x['ni'])
        if lost is not None:
            lost['recovered'] = seq[-1][1]['ni'] >= peak
            flags.add('HISTORY_LOSS')
        cards[sym] = {'case': case, 'w0': w0, 'w1': w1, 'first': round(first_t, 1), 'moved': moved_at is not None, 'movedAt': moved_at, 'dl': dl,
                      **({'blankMs': round(first_t - min(blank)) if min(blank) < first_t else blank_ms, 'blankFrom': round(min(blank))} if blank else {}), **({'lost': lost} if lost else {})}
    complete = round(max(firsts), 1) if firsts else None
    if not cards:
        flags.add('NO_MOVE')
    counts = {}
    for c in cards.values():
        k = f"{c.get('case')}/{'moved' if c.get('moved') else 'steady'}" if c.get('painted', True) else 'unpainted'
        counts[k] = counts.get(k, 0) + 1
    return _result(a, 'scangrid', 0.0, complete, complete, flags, cards=cards, counts=counts)


def g_pageswitch(a: dict) -> dict:
    """(2026-11-30) ONE sidebar page switch (interactions.mjs kind 'pageswitch'). complete = ms from the click to the first frame
    PAINTED: on the new route, no visible busy indicator, and <main>'s text at least half of what it settles at. settled = the
    last change seen. BLANK: <main> nearly empty (< 20 characters) after the route changed. JUMP: layout shift > 0.1.
    PAGE_ERROR: a console error or page exception during the switch. NO_PAINT: never painted inside the window."""
    key = a.get('key')
    fr = [f for f in (a.get('frames') or []) if isinstance(f.get('t'), (int, float)) and f['t'] >= (key or 0)]
    flags = set()
    on = [f for f in fr if f.get('p') == a.get('to')]
    if key is None or not on:
        return _result(a, 'pageswitch', key, None, None, {'NO_MOVE'}, to=a.get('to'))
    final = fr[-1]
    first = round(on[0]['t'] - key, 1)
    painted = next((f for f in on if not f.get('busy') and f.get('txt', 0) >= 0.5 * max(1, final.get('txt', 0))), None)
    complete = round(painted['t'] - key, 1) if painted else None
    settled = round(final['t'] - key, 1)
    blank = [f for f in on if f.get('txt', 0) < 20]
    if blank:
        flags.add('BLANK')
    if (a.get('cls') or 0) > 0.1:
        flags.add('JUMP')
    if a.get('errors'):
        flags.add('PAGE_ERROR')
    if painted is None:
        flags.add('NO_PAINT')
    if complete is not None and complete > 1000:
        flags.add('OVER_1S')
    elif complete is not None and complete > 300:
        flags.add('OVER_300MS')
    lt = a.get('long') or []
    return _result(a, 'pageswitch', 0.0, complete, settled, flags, untimed=False, to=a.get('to'), first=first,
                   blankMs=round(blank[-1]['t'] - blank[0]['t'], 1) if blank else 0, cls=a.get('cls'), errors=(a.get('errors') or [])[:5],
                   longN=len(lt), longMs=sum(x['d'] for x in lt), longMax=max((x['d'] for x in lt), default=0))


def grade_pass(name: str, acts: list) -> list:
    out, bars, rth = [], None, None
    last_live = None
    for a in acts:
        # (2026-11-30) the smoothness sweep and the live-settled record are read by their own analysers (smoothread.py,
        # candle.py): their frames are [t, delta] pairs / no frames, never a sampled chart's
        if a.get('kind') in ('smooth', 'score', 'diag', 'live-settled'):
            continue
        a = painted_only(a)
        k = a.get('kind')
        if a.get('bars'):
            bars = a['bars']
        if k in ('pan', 'wheel', 'range'):
            r = [g_view(a, k)]
        elif k == 'hover':
            r = [g_hover(a, bars)]
        elif k == 'ind':
            r = [g_ind(a)]
        elif k == 'ext':
            if a.get('sub') == 'rth':
                rth = _minutes(a.get('endTimes'))
            r = [g_ext(a, rth)]
        elif k == 'search':
            r = [g_search(a)]
        elif k == 'godate':
            r = [g_date(a)]
        elif k == 'wlswitch':
            r = [g_wl(a)]
        elif k == 'layout':
            r = [g_layout(a)]
        elif k == 'resize':
            r = [g_resize(a)]
        elif k == 'bg':
            r = [g_bg(a)]
        elif k == 'open':
            r = [g_open(a)]
        elif k == 'reopen':
            r = [g_reopen(a)]
        elif k == 'popup':
            r = [g_popup(a)]
        elif k == 'scangrid':
            r = [g_scangrid(a)]
        elif k == 'pageswitch':
            r = [g_pageswitch(a)]
        elif k == 'live':
            # a chunk with no base of its own starts from the previous chunk's last frame (what the chart showed then)
            if not a.get('base') and last_live is not None:
                a = {**a, 'base': last_live}
            r = g_live(a)
            fr = a.get('frames') or []
            last_live = fr[-1] if fr else a.get('base')
        else:
            continue
        for x in r:
            x['pass'] = name
        out += r
    # WRONG_SESSION, the one place: each 'ext' action's bars against the pass's regular-hours bars (whichever came first)
    if rth is not None:
        for a, x in zip([a for a in acts if a.get('kind') == 'ext'], [x for x in out if x['kind'] == 'ext']):
            mins = _minutes(a.get('endTimes'))
            if a.get('sub') == 'ext' and mins and mins <= rth and 'WRONG_SESSION' not in x['flags']:
                x['flags'] = sorted(set(x['flags']) | {'WRONG_SESSION'}, key=lambda f: FLAGS.index(f) if f in FLAGS else 99)
    return out


def pct(xs, q):
    xs = sorted(x for x in xs if x is not None)
    if not xs:
        return None
    return round(xs[min(len(xs) - 1, int(round(q * (len(xs) - 1))))], 1)


def grade_dir(d: str) -> dict:
    results, problems = [], []
    for p in sorted(glob.glob(os.path.join(d, '**', '*.act.json'), recursive=True)):
        name = os.path.basename(p)[:-len('.act.json')]
        try:
            acts = json.load(open(p, encoding='utf-8'))
        except (OSError, ValueError) as e:
            problems.append(f'{name}: unreadable ({e})')
            continue
        rec_p = p[:-len('.act.json')] + '.json'
        try:
            rec = json.load(open(rec_p, encoding='utf-8'))
            if rec.get('inconclusive'):
                problems.append(f"{name}: INCONCLUSIVE after {len(acts)} actions ({str(rec.get('error') or '')[:200]})")
        except (OSError, ValueError):
            pass
        # (2026-11-29) an A/B sweep holds each pass twice, under the SAME name, in the lane's A/ and B/ folders: the
        # side is part of the row, or the two builds are pooled into one number (ACT re-measures 46290483026/46290884513)
        side = os.path.basename(os.path.dirname(p))
        rs = grade_pass(name, acts)
        if side in ('A', 'B'):
            for r in rs:
                r['side'] = side
        results += rs
    # pass records that never wrote an action file (stopped before their first action)
    for p in sorted(glob.glob(os.path.join(d, '**', 'ACT-*.json'), recursive=True)):
        n = os.path.basename(p)[:-5]
        if '.' in n or os.path.exists(p[:-5] + '.act.json'):
            continue
        try:
            rec = json.load(open(p, encoding='utf-8'))
            # (review of #3331, F3) a DIAGNOSTIC pass (ACT-diag-*) records a log, not actions: labelled, never a problem
            if n.startswith('ACT-diag-'):
                continue
            problems.append(f"{n}: no actions recorded ({str(rec.get('error') or '')[:200]})")
        except (OSError, ValueError):
            problems.append(f'{n}: unreadable')
    rows = {}
    for r in results:
        sd = f" [{r['side']}]" if r.get('side') else ''
        for k in (r['pass'] + (' synthetic' if r.get('synthetic') else '') + sd, 'ACT ' + r['kind'] + (' synthetic' if r.get('synthetic') else '') + sd):
            g = rows.setdefault(k, {'n': 0, 'failed': 0, 'flags': {}, 'complete': [], 'settled': [], 'worst': [], 'first': []})
            g['n'] += 1
            g['failed'] += 1 if r['flags'] else 0
            for f in r['flags']:
                g['flags'][f] = g['flags'].get(f, 0) + 1
            if r.get('timed') or r['kind'] == 'open':
                g['complete'].append(r.get('complete'))
                g['settled'].append(r.get('settled'))
                if r.get('first') is not None:
                    g['first'].append(r['first'])
                g['worst'].append((r.get('complete') if r.get('complete') is not None else 1e9, r['pass'], r.get('i'), r.get('sub')))
    out = {}
    for k, g in rows.items():
        never = sum(1 for x in g['complete'] if x is None)
        w = sorted(g['worst'], reverse=True)[:3]
        out[k] = {'actions': g['n'], 'failed': g['failed'], 'flags': g['flags'], 'p50': pct(g['complete'], 0.5),
                  'p100': None if never else pct(g['complete'], 1), 'neverComplete': never, 'settledP100': pct(g['settled'], 1),
                  'firstP100': pct(g['first'], 1),
                  'worst': [{'pass': p, 'i': i, 'sub': s, 'complete': None if c >= 1e9 else c} for c, p, i, s in w]}
    return {'dir': d, 'actions': len(results), 'failed': sum(1 for r in results if r['flags']), 'rows': out, 'problems': problems, 'results': results}


def table(g: dict) -> str:
    if not g['actions'] and not g['problems']:
        return ''
    out = [f"### NEW CATEGORIES: {g['actions']} actions, {g['failed']} failed (bar: first complete paint <= {BAR_MS} ms p100; "
           f"open: ms from navigation start, cold <= {OPEN_COLD_MS}, warm <= {OPEN_WARM_MS})", '']
    used = [f for f in FLAGS if any(f in r['flags'] for r in g['rows'].values())]
    out += ['| category / pass | actions | FAILED | complete p50 | complete p100 | never complete | settled p100 | first change p100 | ' + ' | '.join(used) + ' | worst |',
            '|' + '---|' * (9 + len(used))]

    def over(r):
        return (r['p100'] if r['p100'] is not None else 1e9) - (OPEN_COLD_MS if False else BAR_MS)
    keys = sorted(g['rows'], key=lambda k: (0 if k.startswith('ACT ') else 1, -over(g['rows'][k]) if k.startswith('ACT ') else 0, k))
    for k in keys:
        r = g['rows'][k]
        worst = '; '.join(f"{w['pass']}#{w['i']} {w['sub']} {w['complete']}" for w in r['worst'][:2])
        out.append(f"| {k} | {r['actions']} | {r['failed']} | {r['p50']} | {r['p100'] if r['p100'] is not None else 'NEVER'} | {r['neverComplete']} | "
                   f"{r['settledP100']} | {r['firstP100'] if r['firstP100'] is not None else '-'} | " + ' | '.join(str(r['flags'].get(f, 0)) for f in used) + f" | {worst} |")
    al = [r for r in g.get('results') or [] if r.get('allocMB') is not None or (r.get('kind') == 'open' and 'ALLOC_OVER' in r['flags'])]
    if al:
        out += ['', f"Boot garbage (MB allocated per open, budget cold {OPEN_ALLOC_MB['cold']} / warm {OPEN_ALLOC_MB['warm']}; it only goes down):"]
        out += [f"- {r['pass']} {r['sub']}: {r.get('allocMB')} MB{' ALLOC_OVER' if 'ALLOC_OVER' in r['flags'] else ''}" for r in al]
    if g['problems']:
        out += ['', 'Problems (interaction passes):'] + [f'- {p}' for p in g['problems']]
    return '\n'.join(out)


# ── self-check: every rule on hand-made actions, each able to fail ──────────────────────────────────────────────
def self_check() -> None:
    def fr(n, lr=(0, 100), ni=99, nb=(1000, 10.0), vt=(1, 2), r=(0, 0, 800, 400), y=(200.0, 190.0), x=None, pill=False, hs='AAA', t=None, cid='flip-chart'):
        o = {'lr': list(lr), 'ni': ni, 'nb': list(nb) if nb else None, 'vt': list(vt), 'r': list(r), 'y0': y[0], 'y1': y[1], 'hs': hs, 'pill': pill}
        return {'t': n if t is None else t, 'n': n, 'c': {cid: o}, 'x': x}
    ev = lambda ty, ts, b=0: {'ty': ty, 'ts': ts, 'h': ts, 'b': b}  # noqa: E731
    D = 86400
    # PAN: a clean drag; a gap on the first paint (older bars exist) that fills later; a jump after release
    clean = {'i': 0, 'kind': 'pan', 'sub': 'drag', 'base': fr(990), 'deep': 0, 'ev': [ev('pointermove', 1000, 1), ev('pointerup', 1100)],
             'frames': [fr(1012, lr=(-20, 80), vt=(100 * D, 200 * D)), fr(1110, lr=(-20, 80), vt=(100 * D, 200 * D))], 'paints': [{'w': 'flip-chart', 't': 1012, 'c': 1020}]}
    clean['frames'][0]['c']['flip-chart']['lr'] = [5, 105]
    clean['frames'][1]['c']['flip-chart']['lr'] = [5, 105]
    w_in0 = {'i': 1, 'kind': 'wheel', 'sub': 'in', 'base': fr(990), 'ev': [ev('wheel', 1000)], 'frames': [], 'paints': []}
    g = g_view(clean, 'pan')
    assert not g['flags'] and g['complete'] == 20.0, g
    # GODATE: a flip that lands on the date; the same press left on the present; another symbol; a date the view missed;
    # a flip whose view moves again; the arrow after
    gd = lambda **kw: {'asked': '3/14/2024', 'symBefore': 'AAA', 'symAfter': 'AAA', 'moved': True, 'covers': True, 'atEarliest': False, 'flips': 1, 'switches': 0, 'log': [{'why': 'ok', 'press': 'date'}], 'layers': 4, 'key': '1', **kw}  # noqa: E731
    go = lambda d, frames: {'i': 0, 'kind': 'godate', 'sub': 'go', 'base': fr(990), 'ev': [{'ty': 'keydown', 'ts': 1000, 'h': 1000, 'b': 0}], 'frames': frames, 'paints': [{'w': 'flip-chart', 't': 1012, 'c': 1020}], 'date': d}  # noqa: E731
    at = [fr(1012, vt=(5, 6), lr=(-300, -200)), fr(1500, vt=(5, 6), lr=(-300, -200))]
    g = g_date(go(gd(), at))
    assert not [f for f in g['flags'] if f != 'OVER_40MS'] and g['complete'] == 20.0 and g['outcome'] == 'flip' and g['layers'] == 4, g
    assert 'DATE_NOT_MOVED' in g_date(go(gd(moved=False, flips=0, log=[]), [fr(1012)]))['flags']
    assert g_date(go(gd(moved=False, flips=0, log=[]), [fr(1012)]))['outcome'] == 'none'
    w1 = g_date(go(gd(symAfter='BBB'), at))
    assert 'WRONG_CHART' in w1['flags'] and w1['wrong'] == 'symbol', w1
    w2 = g_date(go(gd(covers=False), at))
    assert 'WRONG_CHART' in w2['flags'] and w2['wrong'] == 'date', w2
    assert 'WRONG_CHART' not in g_date(go(gd(covers=False, atEarliest=True), at))['flags']
    again = [fr(1012, vt=(5, 6), lr=(-300, -200)), fr(1500, vt=(7, 8), lr=(-500, -400))]
    assert 'VISIBLE_CHANGE' in g_date(go(gd(), again))['flags']
    assert 'VISIBLE_CHANGE' not in g_date(go(gd(flips=0, switches=1, log=[{'why': 'view-short', 'press': 'date'}]), again))['flags']
    assert g_date(go(gd(flips=0, switches=1, log=[{'why': 'view-short', 'press': 'date'}]), again))['outcome'] == 'view-short'
    ar = {'i': 1, 'kind': 'godate', 'sub': 'arrow', 'base': fr(990), 'ev': [{'ty': 'keydown', 'ts': 1000, 'h': 1000, 'b': 0}], 'frames': [fr(1012, hs='BBB')], 'paints': [], 'date': gd(symAfter='BBB')}
    assert not [f for f in g_date(ar)['flags'] if f != 'OVER_40MS'], g_date(ar)
    assert 'NO_MOVE' in g_date({**ar, 'frames': [fr(1012)], 'date': gd()})['flags']
    assert [x['kind'] for x in grade_pass('ACT-godate-D', [go(gd(), at), ar])] == ['godate', 'godate']
    # the paint attribution: the read at n=1066 (previous read 1016) saw the new view; the paint that drew it started in
    # an earlier frame (t=1012), ran long and ended at 1060: it is that paint (complete 1066.6), not the next one
    long_f = {**w_in0, 'frames': [{**fr(1066, lr=(20, 100), t=1062), 'p': 1016}],
              'paints': [{'w': 'flip-chart', 't': 1012, 'end': 1060, 'c': 1066.6}, {'w': 'flip-chart', 't': 1178, 'end': 1180, 'c': 1182}]}
    assert g_view(long_f, 'wheel')['complete'] == 66.6, g_view(long_f, 'wheel')
    gap = {**clean, 'frames': [fr(1012, lr=(-30, 70), vt=(500 * D, 600 * D)), fr(1200, lr=(10, 110), ni=400, vt=(400 * D, 600 * D))], 'paints': []}
    g = g_view(gap, 'pan')
    assert 'GAP' in g['flags'] and 'OVER_40MS' in g['flags'] and g['fill'] == 200.0, g
    earliest = {**clean, 'deep': 500 * D, 'frames': [fr(1012, lr=(-30, 70), vt=(500 * D, 600 * D))], 'paints': []}
    assert 'GAP' not in g_view(earliest, 'pan')['flags'], 'the earliest bars read as a gap'
    jump = {**clean, 'frames': [fr(1012, lr=(5, 105), vt=(100 * D, 200 * D)), fr(1130, lr=(5, 105), vt=(100 * D, 200 * D)), fr(1150, lr=(305, 405), ni=399, vt=(90 * D, 190 * D))]}
    g = g_view(jump, 'pan')
    assert 'JUMP' in g['flags'], g
    assert 'NO_MOVE' in g_view({**clean, 'frames': [fr(1012)]}, 'pan')['flags']
    # WHEEL: in narrows; a wheel-in that widened is WRONG_DIRECTION; no change = the limit, untimed and not failed
    w_in = {'i': 1, 'kind': 'wheel', 'sub': 'in', 'base': fr(990), 'ev': [ev('wheel', 1000)], 'frames': [fr(1010, lr=(20, 100))], 'paints': [{'w': 'flip-chart', 't': 1010, 'c': 1014}]}
    assert not g_view(w_in, 'wheel')['flags']
    assert 'WRONG_DIRECTION' in g_view({**w_in, 'frames': [fr(1010, lr=(-0.5, 140))]}, 'wheel')['flags']
    lim = g_view({**w_in, 'frames': [fr(1010)]}, 'wheel')
    assert not lim['flags'] and not lim['timed'], lim
    vis = {**w_in, 'frames': [fr(1010, lr=(20, 100)), fr(1100, lr=(20, 100), y=(250.0, 230.0))]}
    assert 'VISIBLE_CHANGE' in g_view(vis, 'wheel')['flags']
    assert 'PILL' in g_view({**w_in, 'frames': [fr(1010, lr=(20, 100), pill=True), fr(1300, lr=(20, 100))]}, 'wheel')['flags']
    # RANGE: a 1Y click that lands on 1Y; one that lands on 2 years is RANGE_WRONG
    yr = {'i': 2, 'kind': 'range', 'sub': '1Y', 'base': fr(990), 'ev': [ev('click', 1000)], 'frames': [fr(1015, lr=(10, 260), vt=(1700000000, 1700000000 + 365 * D))], 'paints': []}
    assert not g_view(yr, 'range')['flags'], g_view(yr, 'range')
    assert 'RANGE_WRONG' in g_view({**yr, 'frames': [fr(1015, lr=(10, 510), vt=(1700000000, 1700000000 + 730 * D))]}, 'range')['flags']
    # HOVER: the legend shows the bar under the pointer; a legend that shows another bar is LEGEND_WRONG
    bars = {'first': 0, 'bars': [[i, 1, 2, 0.5, 10 + i] for i in range(100)]}
    hv = {'i': 3, 'kind': 'hover', 'info': {'x': 400, 'plot': [0, 0, 800, 400]}, 'base': fr(990, x={'leg': ['1.00', '59.00']}), 'ev': [ev('pointermove', 1000)],
          'frames': [fr(1012, x={'leg': ['1.00', '60.00']})], 'paints': [{'w': 'flip-chart', 't': 1012, 'c': 1016}]}
    g = g_hover(hv, bars)
    assert not g['flags'] and g['complete'] == 16.0 and g['legend'] == 12.0, g   # the later of the paint and the legend
    assert 'LEGEND_WRONG' in g_hover({**hv, 'frames': [fr(1012, x={'leg': ['1.00', '20.00']})]}, bars)['flags']
    assert 'NO_PAINT' in g_hover({**hv, 'paints': []}, bars)['flags']
    # IND: drawn whole at once; drawn partial first
    cov = lambda fin: {'inst': ['m1', 'rsi1'], 'cov': {'rsi1': {'n': 100, 'fin': fin}}}  # noqa: E731
    ia = {'i': 4, 'kind': 'ind', 'sub': 'add rsi', 'info': {'pre': ['m1']}, 'base': fr(990, x={'inst': ['m1'], 'cov': {}}), 'ev': [ev('click', 1000)],
          'frames': [fr(1020, x=cov(100))], 'paints': [{'w': 'flip-chart', 't': 1020, 'c': 1025}]}
    assert not g_ind(ia)['flags'] and g_ind(ia)['complete'] == 25.0, g_ind(ia)
    assert 'IND_PARTIAL' in g_ind({**ia, 'frames': [fr(1020, x=cov(40)), fr(1200, x=cov(100))]})['flags']
    assert 'IND_MISSING' in g_ind({**ia, 'frames': [fr(1020, x={'inst': ['m1'], 'cov': {}})]})['flags']
    rm = {**ia, 'sub': 'remove rsi', 'info': {'pre': ['m1', 'rsi1']}, 'frames': [fr(1020, x={'inst': ['m1'], 'cov': {}})]}
    assert not g_ind(rm)['flags'], g_ind(rm)
    assert 'IND_MISSING' in g_ind({**rm, 'frames': [fr(1020, x={'inst': ['m1', 'rsi1'], 'cov': {}})]})['flags']
    # EXT: extended hours with the pre/post bars; without them WRONG_SESSION
    rth_t = [d * 86400 + m * 60 for d in range(3) for m in range(570, 960, 5)]
    ext_t = [d * 86400 + m * 60 for d in range(3) for m in range(240, 1200, 5)]
    ex = [{'i': 5, 'kind': 'ext', 'sub': 'rth', 'base': fr(990), 'ev': [ev('click', 1000)], 'frames': [fr(1012, ni=80, nb=(900, 9.0))], 'paints': [], 'endTimes': rth_t},
          {'i': 6, 'kind': 'ext', 'sub': 'ext', 'base': fr(1990, ni=80, nb=(900, 9.0)), 'ev': [ev('click', 2000)], 'frames': [fr(2012, ni=99, nb=(1000, 10.0))], 'paints': [], 'endTimes': ext_t}]
    gp = grade_pass('ACT-ext-5', ex)
    assert all(not x['flags'] for x in gp), gp
    ex[1]['endTimes'] = rth_t
    assert 'WRONG_SESSION' in grade_pass('ACT-ext-5', ex)[1]['flags']
    # SEARCH: the right list; the exact ticker missing at the last character; a stale list after the right one
    sx = {'i': 7, 'kind': 'search', 'info': {'prefix': 'AB', 'sym': 'AB'}, 'base': fr(990, x={'opts': ['A', 'AA']}), 'ev': [{'ty': 'keydown', 'ts': 1000, 'h': 1000, 'k': 'B'}],
          'frames': [fr(1018, x={'opts': ['AB', 'ABC']})]}
    assert not g_search(sx)['flags'] and g_search(sx)['complete'] == 18.0
    assert 'SUGGEST_MISSING' in g_search({**sx, 'frames': [fr(1018, x={'opts': ['ABC']})]})['flags']
    assert 'SUGGEST_STALE' in g_search({**sx, 'frames': [fr(1018, x={'opts': ['AB']}), fr(1030, x={'opts': ['A', 'AA']})]})['flags']
    # WATCHLIST SWITCH: the new rows; an empty list on the way
    wl = {'i': 8, 'kind': 'wlswitch', 'info': {'syms': ['X1', 'X2', 'X3']}, 'base': fr(990, x={'rows': ['A1', 'A2']}), 'ev': [ev('click', 1000)],
          'frames': [fr(1015, x={'rows': ['X1', 'X2', 'X3']})]}
    assert not g_wl(wl)['flags']
    assert 'ROWS_EMPTY' in g_wl({**wl, 'frames': [fr(1010, x={'rows': []}), fr(1030, x={'rows': ['X1', 'X2', 'X3']})]})['flags']
    assert 'ROWS_WRONG' in g_wl({**wl, 'frames': [fr(1015, x={'rows': ['A1', 'A2']})]})['flags']
    # LAYOUT: four cells drawn; a blank cell on the way
    def cells(n, nb=True):
        f = {'t': 0, 'n': 0, 'c': {f'cell{k}': {'lr': [0, 100], 'ni': 99, 'nb': [1, 1.0] if nb else None, 'r': [0, 0, 100, 100]} for k in range(n)}}
        return f
    l1, l2 = cells(4), cells(4, nb=False)
    l1['n'] = l1['t'] = 1030
    l2['n'] = l2['t'] = 1010
    la = {'i': 9, 'kind': 'layout', 'info': {'cells': 4}, 'base': fr(990), 'ev': [ev('click', 1000)], 'frames': [l1], 'paints': []}
    assert not g_layout(la)['flags'] and g_layout(la)['complete'] == 30.0, g_layout(la)
    assert 'BLANK' in g_layout({**la, 'frames': [l2, l1]})['flags']
    # RESIZE: the chart follows the edge in one frame; an animated reflow is a VISIBLE_CHANGE
    rz = {'i': 10, 'kind': 'resize', 'sub': 'narrower', 'base': fr(990), 'ev': [ev('pointermove', 1000, 1)], 'frames': [fr(1012, r=(0, 0, 755, 400))], 'paints': []}
    assert not g_resize(rz)['flags']
    assert 'VISIBLE_CHANGE' in g_resize({**rz, 'frames': [fr(1012, r=(0, 0, 790, 400)), fr(1100, r=(0, 0, 755, 400))]})['flags']
    # ...and a canvas whose bitmap is not its box in any frame is CANVAS_MISFIT (1 device px of rounding is not)
    fit = lambda n, w: {**fr(n, r=(0, 0, 755, 400)), 'c': {'flip-chart': {**fr(n, r=(0, 0, 755, 400))['c']['flip-chart'], 'fit': [w, 7]}}}  # noqa: E731
    assert 'CANVAS_MISFIT' not in g_resize({**rz, 'frames': [fit(1012, 1)]})['flags']
    assert 'CANVAS_MISFIT' in g_resize({**rz, 'frames': [fit(1012, 45)]})['flags']
    assert 'CANVAS_MISFIT' in g_resize({**rz, 'sub': 'release', 'ev': [ev('pointerup', 1000)], 'frames': [fit(1012, 0), fit(1030, 12)]})['flags']
    # BG: fresh on return; stale on return; never hidden = INVALID
    bg = {'i': 11, 'kind': 'bg', 'info': {'how': 'tab', 'ms': 30000}, 'base': fr(990), 'ev': [{'ty': 'visibilitychange', 'ts': 1000, 'h': 1000, 'vis': 'visible'}],
          'frames': [fr(1008)], 'server': {'flip-chart': {'newest': 1000}}, 'paints': []}
    assert not g_bg(bg)['flags'] and g_bg(bg)['complete'] == 8.0, g_bg(bg)
    assert 'STALE_ON_RETURN' in g_bg({**bg, 'server': {'flip-chart': {'newest': 2000}}})['flags']
    assert not g_bg({**bg, 'server': {'flip-chart': {'newest': 19000, 'newestEt': 1000}}})['flags'], 'the ET-clock form of the newest bar read as stale'
    assert 'STALE_ON_RETURN' in g_bg({**bg, 'server': {'flip-chart': {'newest': 19000, 'newestEt': 1300}}})['flags']
    assert 'INVALID' in g_bg({**bg, 'info': {'how': 'not-hidden'}})['flags']
    still = {**bg, 'frames': [], 'ev': bg['ev'] + [{'ty': 'raf-after-visibilitychange', 'ts': 1011, 'h': 1011}]}
    assert not g_bg(still)['flags'] and g_bg(still)['complete'] == 11.0, g_bg(still)
    assert 'STALE_ON_RETURN' in g_bg({**still, 'server': {'flip-chart': {'newest': 2000}}})['flags']
    # OPEN: cold under 1 s, warm over 300 ms; a short first paint that filled
    op = {'i': 12, 'kind': 'open', 'sub': 'cold', 'expect': 1, 'frames': [fr(600)]}
    assert not g_open(op)['flags'] and g_open(op)['complete'] == 600
    assert 'OVER_300MS' in g_open({**op, 'sub': 'warm 1'})['flags']
    assert 'GAP' in g_open({**op, 'frames': [fr(400, lr=(-50, 50)), fr(700)]})['flags']
    # REOPEN (2026-11-29): a repeat open graded as a warm open; a chart pane's layout shift after the paint; the wrong member
    ro = {**op, 'kind': 'reopen', 'sub': 'repeat 1', 'frames': [fr(200)], 'shifts': [{'t': 150, 'v': 0.01, 'chart': True}]}
    assert g_reopen(ro)['flags'] == [] and g_reopen(ro)['complete'] == 200, g_reopen(ro)   # a shift BEFORE the paint: not seen
    assert 'CHART_SHIFT' in g_reopen({**ro, 'shifts': [{'t': 260, 'v': 0.01, 'chart': True}]})['flags']
    assert 'CHART_SHIFT' not in g_reopen({**ro, 'shifts': [{'t': 260, 'v': 0.01, 'chart': False}]})['flags']
    # (2026-11-29) by area: a board widget is a chart shift; the toolbar at any time; the page (rail, tape) is not graded
    assert 'CHART_SHIFT' in g_reopen({**ro, 'shifts': [{'t': 260, 'v': 0.01, 'chart': False, 'area': 'board'}]})['flags']
    assert 'CHART_SHIFT' not in g_reopen({**ro, 'shifts': [{'t': 150, 'v': 0.01, 'area': 'board'}]})['flags']
    assert 'TOOLBAR_SHIFT' in g_reopen({**ro, 'shifts': [{'t': 100, 'v': 0.003, 'area': 'toolbar'}]})['flags']
    # (review of #3310) the SET: a toolbar source in an entry led by a chart source, and before the first paint (t 100 < 200)
    mixed = g_reopen({**ro, 'shifts': [{'t': 100, 'v': 0.01, 'area': 'chart', 'areas': ['chart', 'toolbar']}]})
    assert 'TOOLBAR_SHIFT' in mixed['flags'] and 'CHART_SHIFT' not in mixed['flags'], mixed   # chart before the paint: not seen
    assert 'CHART_SHIFT' in g_reopen({**ro, 'shifts': [{'t': 300, 'v': 0.01, 'area': 'toolbar', 'areas': ['page', 'board']}]})['flags']
    assert not g_reopen({**ro, 'shifts': [{'t': 300, 'v': 0.01, 'area': 'page', 'areas': ['page']}]})['flags']
    # (2026-11-29) a text leaf moved by its own text alone: counted, not failed; any other node moved too: failed
    own = g_reopen({**ro, 'shifts': [{'t': 300, 'v': 0.001, 'area': 'board', 'areas': ['board'], 'ownText': True}]})
    assert 'CHART_SHIFT' not in own['flags'] and own['shiftAreas']['ownText'] == 1, own
    assert 'CHART_SHIFT' in g_reopen({**ro, 'shifts': [{'t': 300, 'v': 0.001, 'area': 'board', 'areas': ['board'], 'ownText': False}]})['flags']
    assert 'CHART_SHIFT' in g_reopen({**ro, 'shifts': [{'t': 300, 'v': 0.001, 'area': 'board', 'areas': ['board']}]})['flags']   # unknown: failed
    assert 'TOOLBAR_SHIFT' not in g_reopen({**ro, 'shifts': [{'t': 300, 'v': 0.001, 'areas': ['toolbar'], 'ownText': True}]})['flags']
    assert not g_reopen({**ro, 'shifts': [{'t': 400, 'v': 0.01, 'area': 'page'}]})['flags']
    assert g_reopen({**ro, 'shifts': [{'t': 400, 'v': 0.01, 'area': 'page'}]})['shiftAreas'] == {'chart': 0, 'board': 0, 'toolbar': 0, 'page': 1, 'ownText': 0, 'afterWindow': 0}
    # a document asked to be watched 30 s and watched less (or never painted) cannot pass
    assert 'SHORT_WATCH' in g_reopen({**ro, 'watchMs': 30000, 'watched': 12000})['flags']
    assert 'SHORT_WATCH' in g_reopen({**ro, 'watchMs': 30000, 'watched': None})['flags']
    assert 'SHORT_WATCH' not in g_reopen({**ro, 'watchMs': 30000, 'watched': 30400})['flags']
    # (review of #3331, F1) no rig step: a shift past the watched window is still the product's
    late = g_reopen({**ro, 'watchMs': 30000, 'watched': 30400, 'shifts': [{'t': 200 + 30000 + 200, 'v': 0.01, 'areas': ['chart']}]})
    assert 'CHART_SHIFT' in late['flags'] and late['shiftAreas']['afterWindow'] == 0, late
    # a rig step after the window cuts there: the shift after it is reported, not graded
    cutr = g_reopen({**ro, 'watchMs': 30000, 'watched': 30400, 'rigActs': [200 + 30100], 'shifts': [{'t': 200 + 30300, 'v': 0.01, 'areas': ['chart']}]})
    assert 'CHART_SHIFT' not in cutr['flags'] and cutr['shiftAreas']['afterWindow'] == 1 and 'RIG_ACTED' not in cutr['flags'], cutr
    # a rig step INSIDE the window: never a pass
    assert 'RIG_ACTED' in g_reopen({**ro, 'watchMs': 30000, 'watched': 30400, 'rigActs': [200 + 5000]})['flags']
    # a shift with no time is graded (it used to default to 0, before the paint)
    assert 'CHART_SHIFT' in g_reopen({**ro, 'shifts': [{'v': 0.01, 'areas': ['chart']}]})['flags']
    wm = {**ro, 'sub': 'wrong member', 'firstUser': 'A', 'secondUser': 'B'}
    assert 'UNCHECKED' in g_reopen(wm)['flags']                                    # no product record: never a pass
    assert 'WRONG_MEMBER' in g_reopen({**wm, 'snapshot': {'renderedFor': 'A'}})['flags']
    assert not g_reopen({**wm, 'snapshot': {'renderedFor': 'B'}})['flags']
    assert 'NOT_RUN' in g_reopen({'i': 1, 'kind': 'reopen', 'sub': 'wrong member', 'skipped': 'no second member', 'frames': []})['flags']
    # THE PAINTED READ (2026-11-29): a chart's model read before the library drew it (pt null) is never on screen.
    # Trap 1, the open probe's: the default 66-bar view after setData, the framed range still pending, then the frame.
    unp = {**op, 'frames': [fr(600, lr=(33.3, 105)), fr(616, lr=(5, 425))]}
    unp['frames'][0]['c']['flip-chart']['pt'] = None
    unp['frames'][1]['c']['flip-chart']['pt'] = 616
    go = grade_pass('t', [unp])[0]
    assert 'VISIBLE_CHANGE' not in go['flags'] and go['complete'] == 616, go
    # control: the same two states both PAINTED is a real movement, and still fails
    both = json.loads(json.dumps(unp))
    both['frames'][0]['c']['flip-chart']['pt'] = 600
    assert 'VISIBLE_CHANGE' in grade_pass('t', [both])[0]['flags'], 'a painted view change after the complete frame passed'
    # and a recording from before the painted read (no pt at all) grades exactly as it always did
    assert 'VISIBLE_CHANGE' in grade_pass('t', [{**op, 'frames': [fr(600, lr=(33.3, 105)), fr(616, lr=(5, 425))]}])[0]['flags']
    # trap 1 on a timed action (resize): an unpainted read between two painted frames is no visible change
    rz = {'i': 20, 'kind': 'resize', 'sub': 'narrower', 'base': fr(990), 'ev': [ev('pointermove', 1000, 1), ev('pointerup', 1050)],
          'frames': [fr(1012, r=(0, 0, 700, 400)), fr(1020, lr=(40, 110), r=(0, 0, 700, 400)), fr(1030, r=(0, 0, 700, 400))], 'paints': []}
    rz['frames'][1]['c']['flip-chart']['pt'] = None
    assert 'VISIBLE_CHANGE' not in grade_pass('t', [rz])[0]['flags'], grade_pass('t', [rz])[0]
    rz2 = json.loads(json.dumps(rz))
    rz2['frames'][1]['c']['flip-chart']['pt'] = 1020
    assert 'VISIBLE_CHANGE' in grade_pass('t', [rz2])[0]['flags'], 'control: a painted mid-action view change passed'
    # THE BOOT-GARBAGE BUDGET: a sampled open is graded on its allocated MB only (never its time), by cold / warm
    al = {**op, 'allocOnly': True, 'alloc': {'MB': OPEN_ALLOC_MB['cold'] - 1, 's': 9}, 'frames': [fr(5000)]}
    assert grade_pass('t', [al])[0]['flags'] == [] and grade_pass('t', [al])[0]['allocMB'] == OPEN_ALLOC_MB['cold'] - 1
    assert 'ALLOC_OVER' in grade_pass('t', [{**al, 'alloc': {'MB': OPEN_ALLOC_MB['cold'] + 1}}])[0]['flags']
    assert 'ALLOC_OVER' in grade_pass('t', [{**al, 'sub': 'warm 1', 'alloc': {'MB': OPEN_ALLOC_MB['warm'] + 1}}])[0]['flags']
    assert 'ALLOC_OVER' in grade_pass('t', [{**al, 'alloc': None}])[0]['flags'], 'an open that measured nothing passed the budget'
    assert 'OVER_1S' in grade_pass('t', [{**op, 'frames': [fr(5000)]}])[0]['flags'], 'control: an unsampled slow open is still timed'
    # POPUP: the clicked symbol's chart; another symbol's
    pp = {'i': 13, 'kind': 'popup', 'info': {'sym': 'AAA', 'keysBefore': ['flip-chart']}, 'base': fr(990), 'ev': [ev('click', 1000)],
          'frames': [{'t': 1030, 'n': 1030, 'c': {'flip-chart': fr(0)['c']['flip-chart'], 'main': fr(0)['c']['flip-chart']}, 'x': {'modal': 1, 'sym': 'AAA'}}], 'paints': []}
    assert not g_popup(pp)['flags'] and g_popup(pp)['complete'] == 30.0, g_popup(pp)
    pp2 = json.loads(json.dumps(pp))
    pp2['frames'][0]['x']['sym'] = 'BBB'
    assert 'WRONG_CHART' in g_popup(pp2)['flags']
    # LIVE: a tick shown 12 ms after it arrived; one never shown = MISSED; one replaced by a newer one is skipped
    lv = {'i': 14, 'kind': 'live', 'msgs': [{'t': 1000, 'd': json.dumps({'sym': 'AAA', 'price': 10.5})}],
          'frames': [fr(990, nb=(1, 10.0)), fr(1012, nb=(1, 10.5))], 'paints': [], 'checks': []}
    g = g_live(lv)
    assert len(g) == 1 and not g[0]['flags'] and g[0]['complete'] == 12.0, g
    assert 'MISSED' in g_live({**lv, 'frames': [fr(990, nb=(1, 10.0))]})[0]['flags']
    same = {**lv, 'msgs': [{'t': 1000, 'd': json.dumps({'AAA': {'price': 10.0}})}], 'frames': [fr(990, nb=(1, 10.0))]}
    assert not any('MISSED' in x['flags'] for x in g_live(same)), 'an unchanged price in a bucket map read as a missed tick'
    rep = {**lv, 'msgs': [{'t': 1000, 'd': json.dumps({'sym': 'AAA', 'price': 10.4})}, {'t': 1005, 'd': json.dumps({'sym': 'AAA', 'price': 10.5})}]}
    assert [x['flags'] for x in g_live(rep)] == [[]], g_live(rep)
    assert 'CLOSE_MISMATCH' in g_live({**lv, 'msgs': [], 'checks': [{'wall': 100, 'flip-chart': {'sym': 'AAA', 'chart': [1, 10.0], 'api': [60, 10.5]}}]})[0]['flags']
    assert not g_live({**lv, 'msgs': [], 'checks': [{'wall': 9000, 'flip-chart': {'sym': 'AAA', 'chart': [1, 10.0], 'api': [60, 10.5]}}]})[0]['flags'], 'an off-hours close compared'
    # PROFILED actions are never timed
    assert 'PROFILED' in g_view({**w_in, 'profiled': True}, 'wheel')['flags'] and g_view({**w_in, 'profiled': True}, 'wheel')['complete'] is None
    # the 40 ms bar itself
    assert 'OVER_40MS' in g_view({**w_in, 'paints': [{'w': 'flip-chart', 't': 1010, 'c': 1041}]}, 'wheel')['flags']
    assert 'OVER_40MS' not in g_view({**w_in, 'paints': [{'w': 'flip-chart', 't': 1010, 'c': 1040}]}, 'wheel')['flags']
    # (2026-11-29) THE SIDES ARE GRADED APART: an A/B sweep holds the same pass name under A/ and B/; pooled, a clean A and a
    # failing B read as one half-failing build
    import tempfile
    with tempfile.TemporaryDirectory() as td:
        for side, act in (('A', clean), ('B', gap)):
            os.makedirs(os.path.join(td, 'speed-rig-pass-L01', side))
            json.dump([act], open(os.path.join(td, 'speed-rig-pass-L01', side, 'ACT-pan-D@1.act.json'), 'w', encoding='utf-8'))
        gs = grade_dir(td)
        ra, rb = gs['rows'].get('ACT pan [A]'), gs['rows'].get('ACT pan [B]')
        assert ra and rb, sorted(gs['rows'])
        assert ra['failed'] == 0 and rb['failed'] == 1 and ra['actions'] == 1 and rb['actions'] == 1, (ra, rb)
        assert 'ACT pan' not in gs['rows'], 'the two sides were pooled'
    # (2026-11-30) scangrid: a card that GROWS its axis and moves after its first new-timeframe frame is VISIBLE_CHANGE; one
    # whose rows are prepended (lr shifts by exactly the newest-index shift) is steady; one that never switches is NO_PAINT
    def sgf(t, cards):
        return {'t': t, 'c': cards}
    sg = {'i': 0, 'kind': 'scangrid', 'sub': 'D->W', 'key': 1000.0, 'frames': [
        sgf(990, {'AAA': {'w': 300, 'lr': [0, 100], 'ni': 99}, 'BBB': {'w': 300, 'lr': [0, 100], 'ni': 99}, 'CCC': {'w': 300, 'lr': [0, 100], 'ni': 99}}),
        sgf(1030, {'AAA': {'w': 300, 'lr': [0, 20], 'ni': 19}, 'BBB': {'w': 300, 'lr': [0, 20], 'ni': 19}, 'CCC': {'w': 300, 'lr': [0, 100], 'ni': 99}}),
        sgf(1060, {'AAA': {'w': 290, 'lr': [1, 20], 'ni': 19}, 'BBB': {'w': 300, 'lr': [5, 25], 'ni': 24}, 'CCC': {'w': 300, 'lr': [0, 100], 'ni': 99}}),
    ]}
    g = g_scangrid(sg)
    assert g['cards']['AAA']['case'] == 'grow' and g['cards']['AAA']['moved'] and g['cards']['AAA']['movedAt'] == 60, g['cards']['AAA']
    assert g['cards']['BBB']['case'] == 'same' and not g['cards']['BBB']['moved'], g['cards']['BBB']
    assert g['cards']['CCC'] == {'case': None, 'painted': False}, g['cards']['CCC']
    assert 'VISIBLE_CHANGE' in g['flags'] and 'NO_PAINT' in g['flags'] and g['complete'] == 30.0, g
    calm = g_scangrid({**sg, 'frames': [sg['frames'][0], sg['frames'][1], sgf(1060, {'AAA': {'w': 300, 'lr': [0, 20], 'ni': 19}, 'BBB': {'w': 300, 'lr': [0, 20], 'ni': 19}, 'CCC': {'w': 300, 'lr': [0, 20], 'ni': 19}})]})
    assert 'VISIBLE_CHANGE' not in calm['flags'] and 'NO_PAINT' not in calm['flags'] and calm['complete'] == 60.0, calm
    # (2026-11-30) an EMPTY series after the press is BLANK, never the first painted frame; rows that fall and come back
    # are HISTORY_LOSS (recovered)
    bl = g_scangrid({'i': 1, 'kind': 'scangrid', 'sub': 'D->W', 'key': 1000.0, 'frames': [
        sgf(990, {'AAA': {'w': 300, 'lr': [400, 540], 'ni': 533}}),
        sgf(1185, {'AAA': {'w': 300, 'lr': [400, 540], 'ni': -1}}),
        sgf(1800, {'AAA': {'w': 300, 'lr': [-11, 124], 'ni': 112}})]})
    assert bl['cards']['AAA']['first'] == 800 and not bl['cards']['AAA']['moved'] and bl['cards']['AAA']['blankMs'] == 615, bl['cards']['AAA']
    assert 'BLANK' in bl['flags'] and 'VISIBLE_CHANGE' not in bl['flags'], bl['flags']
    fl = g_scangrid({'i': 2, 'kind': 'scangrid', 'sub': 'D->W', 'key': 1000.0, 'frames': [
        sgf(990, {'AAA': {'w': 300, 'lr': [2750, 2890], 'ni': 2879}}),
        sgf(1368, {'AAA': {'w': 300, 'lr': [475, 611], 'ni': 598}}),
        sgf(1693, {'AAA': {'w': 300, 'lr': [176, 312], 'ni': 299}}),
        sgf(1943, {'AAA': {'w': 300, 'lr': [475, 611], 'ni': 598}})]})
    assert 'HISTORY_LOSS' in fl['flags'] and fl['cards']['AAA']['lost'] == {'at': 693, 'from': 599, 'to': 300, 'recovered': True}, fl['cards']['AAA']
    # (2026-11-30) live chunks: a tick with no frame before it is never timed; the next chunk starts from the previous one's
    # last frame, so an UNCHANGED price is skipped and a changed one is timed
    def lf(n, p):
        return {'t': n, 'n': n, 'c': {'flip-chart': {'hs': 'AAA', 'nb': [1, p]}}}
    m = lambda t, p: {'t': t, 'type': 'tick', 'd': json.dumps({'sym': 'AAA', 'price': p})}  # noqa: E731
    c1 = {'i': 0, 'kind': 'live', 'sub': 'live part 0', 'msgs': [m(100, 10.0)], 'frames': [lf(130, 10.0)]}
    c2 = {'i': 1, 'kind': 'live', 'sub': 'live part 1', 'msgs': [m(500, 10.0), m(900, 11.0)], 'frames': [lf(1430, 10.0), lf(1460, 11.0)]}
    lv = [r for r in grade_pass('x', [c1, c2]) if r.get('kind') == 'live' and r.get('complete') is not None]
    assert not any(r['i'] == 0 for r in lv), ('a tick with no frame before it was timed', lv)
    assert [r['key'] for r in lv if r['i'] == 1] == [900], ('an unchanged price at a chunk start was timed, or a change was not', lv)
    # (2026-11-30) pageswitch: painted = on the route, not busy, text >= half the settled; a skeleton frame is not painted;
    # an error is PAGE_ERROR; a near-empty main is BLANK
    ps = {'i': 0, 'kind': 'pageswitch', 'sub': '/charts -> /dashboard', 'key': 1000.0, 'to': '/dashboard', 'cls': 0.0, 'errors': [], 'frames': [
        {'t': 1010, 'p': '/charts', 'txt': 900, 'busy': 0}, {'t': 1080, 'p': '/dashboard', 'txt': 5, 'busy': 1},
        {'t': 1200, 'p': '/dashboard', 'txt': 300, 'busy': 2}, {'t': 1450, 'p': '/dashboard', 'txt': 700, 'busy': 0}, {'t': 2100, 'p': '/dashboard', 'txt': 1000, 'busy': 0}]}
    g = g_pageswitch(ps)
    assert g['complete'] == 450.0 and g['settled'] == 1100.0 and g['first'] == 80.0 and 'BLANK' in g['flags'] and 'OVER_300MS' in g['flags'], g
    g2 = g_pageswitch({**ps, 'errors': [{'kind': 'exception', 'text': 'x', 't': 40}], 'cls': 0.3})
    assert 'PAGE_ERROR' in g2['flags'] and 'JUMP' in g2['flags'], g2
    print('grade_acts self-check: ok (pan gap/jump, wheel direction/limit, range, legend, indicators, session, search, list switch, layout, resize, background return, first open, popup, live ticks)')


def main() -> int:
    a = sys.argv[1:]
    if '--self-check' in a:
        self_check()
        return 0
    if not a:
        print(__doc__)
        return 1
    g = grade_dir(a[0])
    t = table(g)
    print(t or 'no interaction passes')
    if '--md' in a:
        open(a[a.index('--md') + 1], 'w', encoding='utf-8').write(t + '\n')
    json.dump(g, open(os.path.join(a[0], 'acts.json'), 'w', encoding='utf-8'), indent=1, default=str)
    return 0


if __name__ == '__main__':
    sys.exit(main())

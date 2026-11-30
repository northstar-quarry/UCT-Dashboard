"""The speed rig's GRADER: every switch of a sweep against the owner's objective (2026-11-27: every chart, every
switch, the full correct chart in ONE paint, close to 30 ms always).

Ported from the owner-PC grader (C:/uct-runs/rth-20261130/bin/jump_grade.py, 2026-11-27): the per-switch rules are
that file's, unchanged, so a cloud sweep and a PC sweep grade alike. Per switch, from the rig's per-frame samples
(<pass>.jump.json) and its pass record (<pass>.json):
  WRONG_CHART     the header names the new symbol while the chart paints another (either direction), or a chart of the
                  board still paints the previous symbol after its partner shows the new one
  SHORT_PAINT     a frame leaves the visible span part-empty (logical 'from' < -2) while more history arrives later
  VISIBLE_CHANGE  any change after the first paint: time shift, zoom, price rescale/shift (> 1%), bars replaced, reflow
  LONE_CHART      the board's charts show the new symbol more than 2 frames (34 ms) apart, or one never does
  STALE           the final newest bar is older than expected (below)
  OVER_30MS       the full frame (the last visible change, else the first paint) later than 30 ms after the key
What changed from the PC copy, and why:
  * STALE's expectation. The PC copy pins the 2026-11-27 half day. Here it is --expect-day / --expect-intraday when
    given, else DERIVED from the sweep: the freshest daily bar any D chart of the sweep showed, and per intraday
    timeframe the freshest bar of that timeframe minus two bars (labelled "derived" in the summary).
  * REUSED TICKERS (2026-11-28): the plan hands out never-used tickers first, then names past the ledger's reuse window
    (plan.REUSE_AFTER_DAYS); the rig records them (freshTickers.reused). Their switches are graded in their own row,
    'TICKERS reused', beside 'TICKERS never-used', at the top of the table: a reused name's browser is cold, its server
    side may be warm, so only the never-used row is the fully cold number. Only a pass's FIRST switch to one of its
    planned tickers counts there; every other switch naming a symbol (the board's fixed symbol, a tab revisit, the
    second timeframe press on one ticker, a record with no plan) is 'TICKERS revisit/fixed'.
  * The summary: per pass, then per BOARD (zoom x board, arrows and typed together), p50 / p100 of the full frame,
    with every label the rig recorded (runner, CPU, Chrome, Cloudflare colo, production commit, isolation).
  * --compare <dir>: grade another sweep (the owner-PC run) with the SAME rules and print both side by side.
  * THE INSTRUMENT'S OWN ERRORS (2026-11-28): per pass, the API answers 429 (production's rate limiter, keyed on the
    bench MEMBER: api/rate_limit_policy.py) and 503 (the bars route's warming / fetch failure), from the rig's resource
    record (allRes[].rs, the HTTP status). A pass with a 429 is listed under Problems: its failures may be the
    instrument (too many browsers on one account), never read them as the product's.
  * A/B (2026-11-28, the workflow's base_ref / build_ref): a sweep whose files sit in <dir>/A and <dir>/B (lane.py
    --side) is graded per side with ONE expectation (derived from both sides' bars, so a side is never judged
    against a fresher day than the other), and printed as one side-by-side table (A, B, B minus A) above each
    side's own table. Each side names its front end (labels.build: production, or the candidate's ref@commit).

    python scripts/proofs/speed-rig/grade.py <dir> [--compare <pc dir>] [--expect-day=YYYY-MM-DD] [--md <file>]
    python scripts/proofs/speed-rig/grade.py --self-check
Writes <dir>/grade.json and <dir>/summary.json (and --md). Standard library only.
"""
from __future__ import annotations

import glob
import json
import os
import re
import sys
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import grade_acts  # noqa: E402  (the interaction passes' grader)

#: the chrome boxes the probe reads after each frame and the edge each one is laid out from (rb = the range bar, lg = the
#: volume legend: both grow to the right from a fixed left edge). A right-anchored box is judged by its right edge.
CHROME_ANCHOR = {'rb': 'left', 'lg': 'left'}


def chrome_moved(first: dict, settled: dict, anchors: dict = None) -> bool:
    """True when a chrome box's ANCHOR (x/y, or the right edge and y for a right-anchored box) differs by more than 1 px
    between the first frame and the settled one. A width change alone is the box's text re-laying out, not a jump."""
    for bk, side in (anchors or CHROME_ANCHOR).items():
        a, b = first.get(bk), settled.get(bk)
        if not a or not b:
            continue
        ax, bx = (a[0] + a[2], b[0] + b[2]) if side == 'right' else (a[0], b[0])
        if abs(ax - bx) > 1 or abs(a[1] - b[1]) > 1:
            return True
    return False


ORDER = ['INVALID', 'DATE_NOT_MOVED', 'EARLIEST_BARS', 'NO_DATA', 'PROFILED', 'NO_MOVE', 'WRONG_CHART', 'BLANK', 'SHORT_PAINT', 'VISIBLE_CHANGE', 'CHROME_JUMP', 'HISTORY_LOSS', 'LONE_CHART', 'STALE', 'CLOSE_MISMATCH', 'OVER_30MS']
#: (2026-11-28) NO_MOVE: an arrow press whose selected row is the previous press's: the board never moved (A/B 46185601354:
#: a click on a hidden board's list left 12 presses on one symbol, graded fast). A failure: nothing was switched.
ARROW_DIRS = ('ArrowDown', 'ArrowUp')
#: (2026-11-28) CLOSE_MISMATCH: the board's charts that end on the switch's symbol disagree on its developing close by more
#: than this fraction. Every developing bar (D, W, M, intraday) closes at the symbol's last price, so they must agree; on the
#: 11-28 sweep the W+M board's M closed two weeks behind its W on every press (NTRS 169.35 vs 177.67) and nothing flagged it.
CLOSE_TOL = 0.005
INTRA_MIN = {'1': 1, '5': 5, '15': 15, '30': 30, '45': 45, '60': 60, '120': 120, '240': 240}


def tf_secs(tf):
    """The bar interval of timeframe `tf` in seconds (M: 28 days, its shortest), or None."""
    if tf is None:
        return None
    t = str(tf).upper()
    if t in INTRA_MIN:
        return INTRA_MIN[t] * 60
    return {'D': 86400, '1D': 86400, 'W': 7 * 86400, '1W': 7 * 86400, 'M': 28 * 86400, '1M': 28 * 86400}.get(t)


_TF_ALIAS = {'1D': 'D', '1W': 'W', '1M': 'M', '1H': '60', '2H': '120', '4H': '240'}


def tf_code(tf):
    """A timeframe code as the product's own series identity spells it ('1h' / '60' -> '60', '1D' -> 'D')."""
    if tf is None:
        return None
    t = str(tf).strip().upper()
    return _TF_ALIAS.get(t, t)


def frame_paints(tf, c, from_tf=None, pre=None, sym=None):
    """Does the chart frame `c` (one rig.mjs sample of a chart) show timeframe `tf`?
    ⭐ (2026-11-28, review of #3115) BY THE SERIES' OWN IDENTITY: `dt` is the timeframe of the series the chart's last pass
    drew (StockChart's debug handle `drawnSeries`, what its paint log records). Bar gaps cannot say it: a thin ticker's
    15m bars 2700 s apart are exactly 45m bars. Only a frame without `dt` (an older build) falls back to the gaps.
    (review of #3115) and by its SYMBOL when the frame names it (`ds`): the pressed timeframe of another symbol fails."""
    if sym and c.get('ds') and str(c['ds']).strip().upper() != str(sym).strip().upper():
        return False
    if c.get('dt') is not None and tf is not None:
        return tf_code(c['dt']) == tf_code(tf)
    return tf_paints(tf, c.get('sp'), from_tf, pre, c.get('ni'))


def tf_paints(tf, sp, from_tf=None, pre=None, ni=None):
    """(F6) Does a frame whose smallest gap between its newest bars is `sp` seconds (rig.mjs --pattern=tf samples it per
    frame) show timeframe `tf`? None: not sampled / unknown, so the frame cannot be told apart. The FALLBACK for a frame
    without the series' identity (`frame_paints`).
    (2026-11-28, run 46189223283: ACGLN 1m drawn at sp 180) A THIN TICKER'S LAST BARS ARE NOT ADJACENT, so its smallest gap
    is a MULTIPLE of the interval. Such a gap passes only when no other timeframe can have drawn it: it is no whole multiple
    of any LARGER intraday interval (2700 s is 45m's, 1800 s 30m's: ambiguous, so it fails), and the old series cannot
    have drawn it: the gap is below the old timeframe's interval (`from_tf`), or the series was swapped (`pre`, the last
    frame before the key: its gap was no multiple of `tf`, and the row count `ni` moved by more than a live bar or two)."""
    if sp is None or tf is None:
        return None
    t = str(tf).upper()
    if t in INTRA_MIN:
        iv = INTRA_MIN[t] * 60
        if abs(sp - iv) < 1:
            return True
        if sp < iv or abs(sp / iv - round(sp / iv)) > 1e-9:
            return False
        if any(v * 60 > iv and abs(sp / (v * 60) - round(sp / (v * 60))) < 1e-9 for v in INTRA_MIN.values()):
            return False
        fs = tf_secs(from_tf)
        if fs and sp < fs - 1:
            return True
        if pre and pre.get('sp') is not None and ni is not None and pre.get('ni') is not None:
            psp = pre['sp']
            if abs(psp / iv - round(psp / iv)) > 1e-9 and abs(ni - pre['ni']) > 2:
                return True
        return False
    if t in ('D', '1D'):
        return abs(sp - 86400) < 1
    if t in ('W', '1W'):
        return abs(sp - 7 * 86400) < 1
    if t in ('M', '1M'):
        return 28 * 86400 - 1 <= sp <= 31 * 86400 + 1
    return None


def day(t):
    if t is None:
        return None
    if isinstance(t, str):
        return t[:10]
    if isinstance(t, dict) and 'year' in t:
        return f"{t['year']}-{t['month']:02d}-{t['day']:02d}"
    return None


def load_pass(d: str, name: str):
    rec = json.load(open(os.path.join(d, name + '.json'), encoding='utf-8'))
    raw = json.load(open(os.path.join(d, name + '.jump.json'), encoding='utf-8'))
    return rec, raw


def chart_tfs(rec: dict, root: str) -> dict:
    tfs = {}
    bf = (rec.get('board') or {}).get('file')
    cands = [bf] if bf else []
    if bf:
        cands += [os.path.join(root, bf), os.path.join(root, 'scripts/proofs/speed-rig/boards', os.path.basename(bf))]
    hit = next((c for c in cands if c and os.path.exists(c)), None)
    if hit:
        bj = json.load(open(hit, encoding='utf-8'))
        charts = [w for w in bj.get('widgets', []) if w.get('type') == 'chart']
        for k, w in enumerate(charts[:2]):
            tfs['flip-chart' if k == 0 else 'flip-chart-2'] = str((w.get('opts') or {}).get('tf') or 'D')
    else:
        tfs = {'flip-chart': str(rec.get('tf') or 'D'), 'flip-chart-2': rec.get('tf2') or None}
    return tfs


def expectations(passes: list, opts: dict) -> dict:
    """What STALE compares against: given, else derived from the freshest bars the sweep itself saw."""
    best_d, best_i, best_s = None, {}, {}
    for _name, rec, raw, tfs in passes:
        for p in raw:
            if not p['frames']:
                continue
            last = p['frames'][-1]['c']
            for cid, x in last.items():
                nb = (x or {}).get('nb')
                if not nb:
                    continue
                # (F7) a timeframe press's chart is at the timeframe pressed, not the board's
                tf = str((p.get('tf') if p.get('dir') == 'tf' and cid == 'flip-chart' and p.get('tf') else tfs.get(cid)) or 'D').upper()
                t = nb[0]
                if isinstance(t, (int, float)) and tf in INTRA_MIN:
                    best_i[tf] = max(best_i.get(tf, t), t)
                    # (2026-11-28) and per SYMBOL: a thin name's own newest bar (EVGN 1m 12:53 on a 13:00 half day)
                    sym = _first_word(x.get('ds') or x.get('hs'))
                    if sym:
                        k = f'{sym}|{tf}'
                        best_s[k] = max(best_s.get(k, t), t)
                elif tf in ('D', '1D') and day(t):
                    best_d = max(best_d or day(t), day(t))
    exp_day = opts.get('expect-day') or best_d or datetime.now(timezone.utc).strftime('%Y-%m-%d')
    exp_d = datetime.strptime(exp_day, '%Y-%m-%d')
    out = {'day': exp_day, 'week': (exp_d - timedelta(days=exp_d.weekday())).strftime('%Y-%m-%d'), 'month': exp_d.strftime('%Y-%m-01'),
           'dayHow': 'given' if opts.get('expect-day') else ('derived' if best_d else 'today'),
           'intraday': {tf: t - 2 * INTRA_MIN[tf] * 60 for tf, t in best_i.items()}, 'intradayHow': 'derived', 'intradayBySym': best_s}
    if opts.get('expect-intraday'):
        v = float(opts['expect-intraday'])
        out['intraday'] = {tf: v for tf in INTRA_MIN}
        out['intradayHow'] = 'given'
    return out


#: (2026-11-30, cloud A/B 46343994399: STALE on 63 tf-zo presses, both sides, graded at 03:00 UTC Monday) NYSE early closes
#: (13:00 ET). Chart times are ET wall-clock seconds labelled UTC (the app's adjustTime), so a session's close is that day
#: at 13:00 or 16:00 "UTC".
HALF_DAYS = {'2025-07-03', '2025-11-28', '2025-12-24', '2026-11-27', '2026-12-24', '2027-11-26', '2027-12-23'}


def rth_close_ts(day_s: str) -> int:
    d = datetime.strptime(day_s, '%Y-%m-%d').replace(tzinfo=timezone.utc)
    return int((d + timedelta(hours=13 if day_s in HALF_DAYS else 16)).timestamp())


def press_chart_time(wall_ms):
    """A press's wall clock (UTC epoch ms) on the charts' clock: ET wall-clock seconds labelled UTC. US Eastern by its own rule
    (DST from the second Sunday of March 2:00 to the first Sunday of November 2:00, local), no tz database needed."""
    if not isinstance(wall_ms, (int, float)):
        return None
    import datetime as _dt
    u = _dt.datetime.fromtimestamp(wall_ms / 1000, _dt.timezone.utc).replace(tzinfo=None)

    def nth_sunday(y, m, n):
        d = _dt.datetime(y, m, 1)
        d += _dt.timedelta(days=(6 - d.weekday()) % 7)
        return d + _dt.timedelta(weeks=n - 1)
    start = nth_sunday(u.year, 3, 2) + _dt.timedelta(hours=2 + 5)    # 2:00 EST = 07:00 UTC
    end = nth_sunday(u.year, 11, 1) + _dt.timedelta(hours=2 + 4)     # 2:00 EDT = 06:00 UTC
    off = 4 if start <= u < end else 5
    return int((u - _dt.timedelta(hours=off)).replace(tzinfo=_dt.timezone.utc).timestamp())


def stale(nb_time, tf, exp, sym=None, press_wall=None) -> bool:
    """(2026-11-28, cloud A/B 46211526393: STALE on every EVGN press, both sides) An intraday chart is stale when its newest
    bar is older than the market's frontier... unless that is the SYMBOL's own newest bar anywhere in the sweep (a thin
    name's last print is often before the close): then older than that."""
    if nb_time is None:
        return True
    tf = str(tf or 'D').upper()
    if isinstance(nb_time, (int, float)):
        want = exp['intraday'].get(tf)
        own = (exp.get('intradayBySym') or {}).get(f'{str(sym or "").upper()}|{tf}') if sym else None
        if want is not None and own is not None and own < want:
            want = own
        # ⭐ (2026-11-30, the in-session run: STALE on a chart showing its own current minute) IN A LIVE SESSION THE FRONTIER
        # MOVES: the sweep's freshest bar is the minute the SWEEP ENDED, and a press ten minutes earlier could not show it. A
        # press is judged against the bars that existed AT the press: its own minute, less the derived frontier's 2 bars
        pc = press_chart_time(press_wall)
        if want is not None and pc is not None and tf in INTRA_MIN:
            want = min(want, pc - 2 * INTRA_MIN[tf] * 60)
        # ⭐ (2026-11-30) A REGULAR-HOURS CHART ENDS AT THE CLOSE: the frontier is the freshest bar the sweep saw, which
        # after hours is an EXTENDED-session chart's post-market bar (16:57 on the 11/27 half day). A chart whose newest bar
        # is the expected day's last regular-hours bar (12:59 on a half day, 15:59 otherwise, per timeframe) is current.
        if want is not None and nb_time < want and exp.get('day') and tf in INTRA_MIN:
            if nb_time >= rth_close_ts(exp['day']) - INTRA_MIN[tf] * 60:
                return False
        return want is not None and nb_time < want
    d = day(nb_time)
    if tf in ('W', '1W'):
        return d < exp['week']
    if tf in ('M', '1M'):
        return d < exp['month']
    return d < exp['day']


def _first_word(h) -> str:
    """The symbol a sampled header names: its first word, exactly (a prefix pair, old AAPL / target AA, is two symbols)."""
    w = str(h or '').upper().split()
    return w[0] if w else ''


def _names_other(h, sym) -> bool:
    """A sampled header naming a symbol, not `sym`."""
    return bool(_first_word(h)) and bool(sym) and _first_word(h) != str(sym).upper()


def _skip_old_ticks(post: list, cid: str, k0, base: dict | None, p: dict):
    """The first post-key frame that is not the previous symbol's own price tick (see grade_switch), or None."""
    if k0 is None or not base or not base.get('hs') or not base.get('nb'):
        return k0
    tgt = str(p.get('sym') or '').upper()
    names = lambda h, sym: bool(sym) and _first_word(h) == sym  # noqa: E731
    if names(base['hs'], tgt):
        return k0
    hdr = next((f['c'][cid] for f in post if names(f['c'][cid].get('hs'), tgt) and f['c'][cid].get('nb')), None)
    for k in range(k0, len(post)):
        x = post[k]['c'][cid]
        if not x.get('nb') or json.dumps(x['nb']) == json.dumps(base['nb']):
            continue
        tick = (x.get('hs') == base['hs'] and json.dumps(x['nb'][0]) == json.dumps(base['nb'][0]) and x.get('ni') == base.get('ni')
                and x.get('lr') == base.get('lr') and not (hdr and x['nb'][1] == hdr['nb'][1]))
        if not tick:
            return k
    return None


def _bar_session(t) -> str:
    """'ext' when a chart's newest bar is an intraday bar outside the regular session, else 'rth'. The chart's time axis is
    the ET WALL CLOCK written as UTC (measured: the 11-27 half day's last 1m bar is 12:59 'UTC'), so the hour is read as
    given. A D / W / M bar (a date) is the regular session's."""
    if not isinstance(t, (int, float)):
        return 'rth'
    m = int(t // 60) % 1440
    return 'rth' if 9 * 60 + 30 <= m < 16 * 60 else 'ext'


def close_check(p: dict, frames: list, ids: list, tol: float) -> tuple[bool, dict]:
    """(mismatch, {chart: its final developing close}) for the charts that END on the switch's symbol (the last frame's
    header names it, first word exactly: a chart on another symbol has nothing to agree with). Needs two such charts.
    Skipped (no mismatch, reason recorded) when they end in different sessions: after hours, an intraday chart with
    extended hours ends on the post-market price while a D chart keeps the regular close, and both are right.
    A timeframe press (dir == 'tf') changes one chart's timeframe, never its symbol, so the same rule holds: only the
    charts at the pressed symbol are compared."""
    tgt = str(p.get('sym') or '').upper()
    ends, sess = {}, {}
    for cid in ids:
        last = next((f['c'][cid] for f in reversed(frames) if f['c'].get(cid) and f['c'][cid].get('nb')), None)
        if last and tgt and _first_word(last.get('hs')) == tgt and isinstance(last['nb'][1], (int, float)):
            ends[cid] = float(last['nb'][1])
            sess[cid] = _bar_session(last['nb'][0])
    info = {'closes': ends}
    if len(ends) < 2:
        return False, info
    if len(set(sess.values())) > 1:
        info['skipped'] = f"sessions differ ({', '.join(f'{c} {v}' for c, v in sorted(sess.items()))})"
        return False, info
    hi, lo = max(ends.values()), min(ends.values())
    return bool(hi > 0 and (hi - lo) / hi > tol), info


def grade_switch(p: dict, rec: dict, tfs: dict, exp: dict) -> dict:
    """One switch, by the PC grader's rules (verbatim but for STALE's expectation)."""
    key = p['key']
    frames = p['frames']
    ids = [cid for cid in ('flip-chart', 'flip-chart-2') if any(cid in f['c'] for f in frames)]
    flags, detail, shown = set(), {}, {}
    for cid in ids:
        pre = [f['c'][cid] for f in frames if f['t'] < key and f['c'].get(cid) and f['c'][cid].get('nb')]
        post = [f for f in frames if f['t'] >= key and f['c'].get(cid)]
        # (2026-11-28) BLANK: the chart had bars before the key and a frame after it shows none (a blank chart was
        # never flagged: frames with no newest bar were skipped). Any such frame fails the switch.
        had = any(x.get('nb') for x in pre)
        blank = [f for f in post if f['c'].get(cid) is not None and not f['c'][cid].get('nb')] if had else []
        if blank:
            flags.add('BLANK')
            blank_at = (round(blank[0]['t'] - key), round(blank[-1]['t'] - key))
        else:
            blank_at = None
        # (2026-11-28, COV-zo-wm-typed presses 0 and 3, COV-zo-m1-typed 0, COV-date-D-typed 1) NO FRAME BEFORE THE KEY: the
        # sampler's first frame (+8-17 ms) still showed the PREVIOUS symbol (OSIS, BOKF, FSLY, NOW), and with no base it was
        # read as the new chart's first paint: "a short paint at 17 ms" (OSIS's 349 months) that was the old chart, "a stale
        # 1m paint" that was FSLY's. A first frame whose sampled header names another symbol than the target is the base.
        if not pre and post and post[0]['c'][cid].get('nb') and _names_other(post[0]['c'][cid].get('hs'), p.get('sym')):
            pre = [post[0]['c'][cid]]
        base = json.dumps(pre[-1]['nb']) if pre else None
        k0 = next((k for k, f in enumerate(post) if f['c'][cid].get('nb') and json.dumps(f['c'][cid]['nb']) != base), None)
        # (2026-11-28, COV-def-wm-typed press 3) A TICK ON THE OLD CHART IS NOT THE NEW PAINT. `nb` is [time, close], so the
        # previous symbol's live price moving its developing bar (HELE's month 34.57 -> 37.71 at 199 ms, header still HELE,
        # the same 601 rows and view) read as the new chart shown, then as "old header over new candles" and LONE_CHART,
        # while both charts switched together at 4035 ms. A frame is that tick when the header still names the old symbol
        # and the newest bar's time, the row count and the view are the pre-key frame's, and its close is not the close the
        # chart shows once the header names the target (that would be the new bars under a late header: WRONG_CHART stands).
        tfpress = p.get('dir') == 'tf' and cid == 'flip-chart' and p.get('tf')
        sampled = tfpress and any(f['c'][cid].get('sp') is not None or f['c'][cid].get('dt') is not None for f in post)
        if sampled:
            # (F6/F8) a timeframe press keeps its header: the new chart is the first frame AT THE TIMEFRAME PRESSED (a tick on
            # the old timeframe's chart, or the old chart itself still on screen, is not it); _skip_old_ticks reads headers
            pre_tf = pre[-1] if pre else None
            paints = lambda c: frame_paints(p['tf'], c, p.get('fromTf'), pre_tf, p.get('sym'))  # noqa: E731
            k0 = next((k for k, f in enumerate(post) if f['c'][cid].get('nb') and paints(f['c'][cid])), None)
            if k0 is None:
                flags.add('WRONG_CHART')   # the pressed timeframe never painted within the probe
        else:
            k0 = _skip_old_ticks(post, cid, k0, pre[-1] if pre else None, p)
        if k0 is None:
            detail[cid] = {'shown': None, 'blank': blank_at}
            continue
        s = post[k0]['c'][cid]
        shown[cid] = post[k0]['t'] - key
        fin = post[-1]['c'][cid]
        bars_first = (s.get('ni') or 0) + 1
        bars_final = (fin.get('ni') or 0) + 1
        for f in post[k0:]:
            x = f['c'][cid]
            if x.get('lr') and x['lr'][0] < -2 and bars_final > 1.2 * ((x.get('ni') or 0) + 1):
                flags.add('SHORT_PAINT')
                break
        changes = []
        last = s
        for f in post[k0 + 1:]:
            x = f['c'][cid]
            dt = round(f['t'] - post[k0]['t'])
            if x.get('lr') and last.get('lr') and x.get('ni') is not None and last.get('ni') is not None:
                r1 = (x['lr'][0] - x['ni'], x['lr'][1] - x['ni'])
                r0 = (last['lr'][0] - last['ni'], last['lr'][1] - last['ni'])
                w0, w1 = r0[1] - r0[0], r1[1] - r1[0]
                if abs(w1 - w0) > max(1, 0.02 * w0):
                    changes.append(('zoom', dt, round(w1 - w0, 1)))
                elif abs(r1[1] - r0[1]) > 0.5:
                    changes.append(('time-shift', dt, round(r1[1] - r0[1], 1)))
            if x.get('nb') and last.get('nb') and json.dumps(x['nb'][0]) != json.dumps(last['nb'][0]):
                changes.append(('bars-replaced', dt, None))
            if x.get('ni') is not None and last.get('ni') is not None and x['ni'] != last['ni']:
                changes.append(('history-changed', dt, x['ni'] - last['ni']))
            if (x.get('y0') is not None and last.get('y0') is not None and x.get('y1') is not None and last.get('y1') is not None
                    and x.get('nb') and last.get('nb') and x['nb'][1] == last['nb'][1]):
                sp0, sp1 = abs(last['y1'] - last['y0']), abs(x['y1'] - x['y0'])
                ph = (x.get('r') or [0, 0, 0, 400])[3] or 400
                if sp0 > 0 and abs(sp1 - sp0) / sp0 > 0.01:
                    changes.append(('price-rescale', dt, round(100 * (sp1 - sp0) / sp0, 1)))
                elif abs(x['y0'] - last['y0']) > 0.01 * ph:
                    changes.append(('price-shift', dt, round(x['y0'] - last['y0'])))
            if x.get('r') and last.get('r') and any(abs(a - b) > 1 for a, b in zip(x['r'], last['r'])):
                changes.append(('pane-reflow', dt, None))
            last = x
        if any(c[0] != 'history-changed' for c in changes):
            flags.add('VISIBLE_CHANGE')
        # (2026-11-29, #3339: a flipped chart is placed while hidden) THE CHROME IS PLACED IN THE FIRST FRAME: the range bar
        # (`rb`) and the volume legend (`lg`) boxes the probe reads after each frame must already be where they settle
        # (the box 3 frames later, or the last one), within 1 px. A first frame showing them elsewhere is CHROME_JUMP.
        # (2026-11-30, the lead: ZKH's volume legend 74 -> 87 px wide at a fixed x/y read as a jump) a box is judged by its
        # ANCHOR, never its width: x/y for a left-anchored box, the right edge and y for a right-anchored one. A width change
        # that pushes a SIBLING still fails, because the sibling's own anchor moves.
        if chrome_moved({bk: post[k0]['c'][cid].get(bk) for bk in CHROME_ANCHOR},
                        {bk: f['c'][cid].get(bk) for f in post[k0 + 3:k0 + 4] or post[-1:] for bk in CHROME_ANCHOR}):
            flags.add('CHROME_JUMP')
        # ⛔ (2026-11-28, cloud A/B 46211526393: EVGN D -> 1m rep 1, rows 14,743 -> 267 -> 4,309 -> 14,743 inside 280 ms) A
        # SHRINKING HISTORY IS A FAIL, not a note: the member saw their history vanish and come back
        # ⭐ (2026-11-29, run 46252538603) JUDGED ON THE HISTORY ITSELF when the probe sampled it: `hx` = {oldest, count}, the
        # rows the chart holds (the debug handle's `history()`, read whenever `ni` moves). History is lost when the oldest
        # bar moves LATER or the count drops by more than one row after the first paint; a moved `ni` with the same oldest
        # bar and count (an index renumbered by a render-window re-cut) is not a loss. Frames without `hx` (older
        # artifacts) keep the `ni` rule.
        hist = _history_extents(post, cid, k0)
        if hist is not None:
            h0, h1 = hist
            if _history_shrank(h0, h1):
                flags.add('HISTORY_LOSS')
        elif any(c[0] == 'history-changed' and c[2] is not None and c[2] < -1 for c in changes):
            flags.add('HISTORY_LOSS')
        hs_pre = next((f['c'][cid].get('hs') for f in reversed([f for f in frames if f['t'] < key and f['c'].get(cid)]) if f['c'][cid].get('hs')), None)
        tgt = str(p.get('sym') or '').upper()
        same = lambda h, sym: bool(sym) and _first_word(h) == str(sym).upper()  # noqa: E731  (exact: AA is not AAPL)
        wrong = []
        # (F6) the symbol-header rules do not read a timeframe press (one symbol before and after); its own rule is below
        if any(f['c'][cid].get('hs') for f in post) and not tfpress:
            for j2, f in enumerate(post[:k0]):
                if same(f['c'][cid].get('hs'), tgt) and not (hs_pre and same(hs_pre, tgt)):
                    wrong.append({'kind': 'new-header-over-old-candles', 'frame': j2, 'dt': round(f['t'] - key)})
            for j2, f in enumerate(post[k0:]):
                h = f['c'][cid].get('hs')
                if h and not same(h, tgt) and hs_pre and same(h, str(hs_pre).upper().split()[0]):
                    wrong.append({'kind': 'old-header-over-new-candles', 'frame': k0 + j2, 'dt': round(f['t'] - key)})
        if wrong:
            flags.add('WRONG_CHART')
        if sampled:
            for j2, f in enumerate(post[k0 + 1:]):
                if paints(f['c'][cid]) is False:
                    wrong.append({'kind': 'other-tf-after-the-press-painted', 'frame': k0 + 1 + j2, 'dt': round(f['t'] - key), 'sp': f['c'][cid].get('sp')})
                    flags.add('WRONG_CHART')
                    break
        ctf = p.get('tf') if (p.get('dir') == 'tf' and cid == 'flip-chart' and p.get('tf')) else tfs.get(cid)   # a timeframe press (--pattern=tf): its own tf
        if stale(fin.get('nb', [None])[0] if fin.get('nb') else None, ctf, exp, _first_word(fin.get('ds') or fin.get('hs')) or p.get('sym'), p.get('keyWall')):
            flags.add('STALE')
        vis = [c for c in changes if c[0] != 'history-changed']
        full = (vis[-1][1] + shown[cid]) if vis else shown[cid]
        detail[cid] = {'wrong': wrong[:6], 'headerBefore': hs_pre, 'shown': round(shown[cid]), 'full': round(full), 'barsFirst': bars_first,
                       'barsFinal': bars_final, 'lrFromFirst': s.get('lr', [None])[0] if s.get('lr') else None, 'changes': changes[:8],
                       'tf': tfs.get(cid), 'newest': fin.get('nb', [None])[0] if fin.get('nb') else None}
    fulls = [c.get('full') for c in detail.values() if c.get('full') is not None]
    never = [cid for cid, c in detail.items() if c.get('shown') is None]
    sw_full = max(fulls) if fulls else None
    if p.get('dir') == 'tab':
        fl_rec = next((f for f in rec.get('flips', []) if f.get('i') == p['i'] and f.get('dir') == 'tab'), None)
        ck = (fl_rec or {}).get('click') or {}
        sw_full = ck.get('paint', sw_full)
        detail = {'board': {'click->next frame': ck.get('frame'), 'click->after paint': ck.get('paint'), 'charts drawn': ck.get('cv'), 'task': ck.get('task')}}
        ids = []
    if sw_full is None or (never and p.get('dir') != 'tab') or (sw_full is not None and sw_full > 30):
        flags.add('OVER_30MS')
    # the developing closes the board ends on (close_check: the charts at the symbol, one session)
    mism, cinfo = close_check(p, frames, ids, float(exp.get('closeTol', CLOSE_TOL)))
    if mism:
        flags.add('CLOSE_MISMATCH')
    for cid, c in cinfo['closes'].items():
        if cid in detail:
            detail[cid]['endClose'] = c
    if cinfo.get('skipped') and detail:
        next(iter(detail.values()))['closeCheck'] = 'skipped: ' + cinfo['skipped']
    if len(ids) == 2:
        a, b = shown.get(ids[0]), shown.get(ids[1])
        if a is None or b is None or abs(a - b) > 34:
            flags.add('LONE_CHART')
            if a is not None or b is not None:
                flags.add('WRONG_CHART')
    rec_fl = next((f for f in rec.get('flips', []) if f.get('i') == p['i'] and f.get('dir') == p.get('dir')), {}) or {}
    return {'press': p['i'], 'dir': p.get('dir'), 'sym': p.get('sym'), 'flags': sorted(flags), 'full': sw_full,
            'warm': (rec_fl.get('warm') or {}).get('state'), 'typing': rec_fl.get('typing'), 'focus': (rec_fl.get('focus') or {}).get('pass'), 'charts': detail}


def pct(xs, q):
    xs = sorted(x for x in xs if x is not None)
    if not xs:
        return None
    return xs[min(len(xs) - 1, int(q * len(xs)))] if q < 1 else xs[-1]


def http_counts(rec: dict) -> dict:
    """{'429': n, '503': n, 'known': n}: the API answers of one pass by status (allRes[].rs; 'known' = entries with a
    status, 0 on a record made before the rig kept it)."""
    out = {'429': 0, '503': 0, 'known': 0}
    for e in rec.get('allRes') or []:
        rs = e.get('rs') if isinstance(e, dict) else None
        if isinstance(rs, int) and rs > 0:
            out['known'] += 1
            if rs in (429, 503):
                out[str(rs)] += 1
    if out['known']:
        return out
    # a record made before allRes kept the status: the per-switch fetch hooks' own status (phase.req[].st), which see
    # only the requests in each switch's window (deduplicated across the overlapping windows), so a lower bound
    seen = {}
    for f in rec.get('flips') or []:
        ph = (f or {}).get('phase') or {}
        for r in ph.get('req') or []:
            if isinstance(r, dict) and isinstance(r.get('st'), int):
                seen[(r.get('u'), round((ph.get('key') or 0) + (r.get('call') or 0)))] = r['st']
    for st in seen.values():
        out['known'] += 1
        if st in (429, 503):
            out[str(st)] += 1
    return out


def run_base(name: str) -> str:
    """'COV-def-dd-arrows@2' (an A/B side's 2nd run of the pass, lane.py) -> 'COV-def-dd-arrows'."""
    return re.sub(r'@\d+$', '', name)


def ticker_class(sym, planned: set, reused: set, first: set):
    """Which TICKERS row a switch counts in (2026-11-28, #3014 review): 'never-used' / 'reused' ONLY for the FIRST switch
    to one of the pass's planned tickers (freshTickers.list + typed); every other switch that names a symbol (the board's
    fixed start symbol, a tab revisit, the 2nd.. timeframe press on one ticker, a record with no plan) is
    'revisit/fixed': it is not a cold ticker, whatever the ledger says. None for a switch that names no symbol."""
    if not sym:
        return None
    s = str(sym).upper()
    if s not in planned or s in first:
        return 'revisit/fixed'
    first.add(s)
    return 'reused' if s in reused else 'never-used'


def board_of(name: str) -> str:
    """COV-<zoom>-<board>-<pattern> -> '<zoom> <board>' (arrows and typed together); the others by their own name."""
    m = re.match(r'COV-(def|zo)-([^-]+)-(arrows|typed)$', name)
    if m:
        return f'{m.group(1)} {m.group(2)}'
    m = re.match(r'COV-(def|zo)-tabs$', name)
    if m:
        return f'{m.group(1)} tabs'
    return name.replace('COV-', '')


def with_walls(raw: list, rec: dict) -> list:
    """The jump records with each press's wall clock (keyWall) joined from the pass record's flip of the same index."""
    # ⛔ (2026-11-30, the #3448 verify run 46490868788: 19 false STALE, every one showing its press's own minute) a TIMEFRAME
    # pass's flips carry no keyWall either; the page's timeOrigin + the press's performance.now() key IS its wall clock
    t0 = rec.get('timeOrigin')

    def wall(f):
        if f.get('keyWall') is not None:
            return f['keyWall']
        return t0 + f['key'] if isinstance(t0, (int, float)) and isinstance(f.get('key'), (int, float)) else None
    walls = {f.get('i'): wall(f) for f in (rec.get('flips') or []) if isinstance(f, dict)}
    return [({**p, 'keyWall': walls[p.get('i')]} if p.get('keyWall') is None and walls.get(p.get('i')) is not None else p) for p in raw]


def grade_dir(d: str, opts: dict, root: str = '.', exp: dict | None = None, cold_runs: set | None = None) -> dict:
    """Grade one directory of pass files. `exp` (the STALE expectation) is derived from this directory's bars unless
    given (an A/B grades both sides against one, derived from both). `cold_runs` (an A/B): the run files whose
    switches may count as never-used / reused; every other run of a pass met its tickers after an earlier run did."""
    names = sorted(os.path.basename(p)[:-len('.jump.json')] for p in glob.glob(os.path.join(d, '*.jump.json')))
    passes, problems = [], []
    for n in names:
        if not os.path.exists(os.path.join(d, n + '.json')):
            continue
        try:
            rec, raw = load_pass(d, n)
        except (OSError, ValueError) as e:
            problems.append(f'{n}: unreadable ({e})')
            continue
        passes.append((n, rec, raw, chart_tfs(rec, root)))
    if exp is None:
        exp = expectations(passes, opts)
    results, by, labels = [], {}, {}
    for n, rec, raw, tfs in passes:
        ft = rec.get('freshTickers') or {}
        planned = {str(x).upper() for x in (ft.get('list') or []) + (ft.get('typed') or [])}
        if cold_runs is not None and n not in cold_runs:
            planned = set()   # an A/B run after the pass's first (ABBA, the same tickers): revisit/fixed, never cold
        reused = {str(x).upper() for x in (ft.get('reused') or [])}
        wide = {str(x).upper() for x in (ft.get('wide') or [])}
        young = {str(x).upper() for x in ((rec.get('dateCover') or {}).get('young') or [])}
        first = set()
        prev_sym = None
        # ⛔ (2026-11-30, the random-flip run: the in-session STALE cap never applied) the jump record carries no press wall
        # clock; the pass record's flip of the same index does: it is joined here, or stale() judges at the sweep's end
        for p in sorted(with_walls(raw, rec), key=lambda q: q.get('key') or 0):
            r = grade_switch(p, rec, tfs, exp)
            if p.get('dir') in ARROW_DIRS:
                cur = str(p.get('sym') or '').upper() or None
                if cur is not None and cur == prev_sym:
                    r['flags'] = sorted(set(r.get('flags') or []) | {'NO_MOVE'}, key=lambda f: ORDER.index(f) if f in ORDER else 99)
                prev_sym = cur
            mark_pass(r, rec, p)
            r['pass'] = run_base(n)   # an A/B run's '<pass>@<k>' grades as its pass
            r['tickers'] = ticker_class(r.get('sym'), planned, reused, first)
            # (2026-11-28, the lead) a switch to a name from outside the cap universe is its OWN population: it counts only
            # in rows suffixed ' outside-cap' (its pass, board and ticker rows), never in the cap-universe numbers
            r['outside'] = str(r.get('sym') or '').upper() in wide
            # (2026-11-28) a dated pass's name that did not exist at the date (rig dateCover.young): graded apart too
            r['young'] = str(r.get('sym') or '').upper() in young
            results.append(r)
        for k in ('labels', 'labelsEnd'):
            lb = rec.get(k) or {}
            for f in ('runner', 'cpu', 'cores', 'chrome', 'colo', 'apiCommit', 'webBuild', 'webBuildId', 'build', 'isolate', 'os'):
                if lb.get(f) is not None:
                    labels.setdefault(f, set()).add(str(lb[f]))
        if rec.get('inconclusive'):
            problems.append(f"{n}: INCONCLUSIVE ({str(rec.get('error') or '')[:160]})")
        # (2026-11-28) a date pass whose view never reached its date measured some other view under a date's name
        if not date_landed(rec):
            problems.append(f"{n}: INVALID: asked to go to {rec['goToDate'].get('asked')} and the view never reached it ({json.dumps((rec['goToDate'].get('view') or {}))[:120]})")
    # every pass record, even one without a jump file (a pass stopped before its first switch)
    for p in glob.glob(os.path.join(d, 'COV-*.json')):
        n = os.path.basename(p)[:-5]
        if '.' in n or n in names:
            continue
        try:
            rec = json.load(open(p, encoding='utf-8'))
            problems.append(f"{n}: no switches recorded{(' (' + str(rec.get('error') or '')[:160] + ')') if rec.get('error') else ''}")
        except (OSError, ValueError):
            problems.append(f'{n}: unreadable')
    new_row = lambda: {'n': 0, 'fail': 0, 'flags': {}, 'full': [], 'warm': {}, 'focusFail': 0, 'h429': 0, 'h503': 0, 'hKnown': 0}  # noqa: E731
    for n, rec, _raw, _tfs in passes:
        h = http_counts(rec)
        for key in (run_base(n), 'BOARD ' + board_of(run_base(n))):
            g = by.setdefault(key, new_row())
            g['h429'] += h['429']
            g['h503'] += h['503']
            g['hKnown'] += h['known']
        if h['429']:
            problems.append(f"{n}: {h['429']} API answer(s) 429 from production's rate limiter (the bench account's budget: the INSTRUMENT, not the product)")
    for r in results:
        tk = [] if r.get('tickers') is None else ['TICKERS ' + r['tickers']]
        keys = [r['pass'], 'BOARD ' + board_of(r['pass']), *tk]
        if r.get('outside'):
            keys = [k + ' outside-cap' for k in keys]
        if r.get('young'):
            keys = [k + ' young-at-date' for k in keys]
        for key in keys:
            g = by.setdefault(key, new_row())
            g['n'] += 1
            g['fail'] += 1 if r['flags'] else 0
            for fl in r['flags']:
                g['flags'][fl] = g['flags'].get(fl, 0) + 1
            if r.get('full') is not None:
                g['full'].append(r['full'])
            if r.get('earliestFull') is not None:
                g.setdefault('earliest', []).append(r['earliestFull'])
            if r.get('warm'):
                g['warm'][r['warm']] = g['warm'].get(r['warm'], 0) + 1
            if r.get('focus') is False:
                g['focusFail'] += 1
    # the lane runner's per-pass record: wall time of the sweep, exit codes, a deploy that landed mid-pass
    hs = []
    for p in glob.glob(os.path.join(d, '*.health.json')):
        try:
            hs.append(json.load(open(p, encoding='utf-8')))
        except (OSError, ValueError):
            pass
    run = None
    if hs:
        t0 = min(h['before']['at'] for h in hs if (h.get('before') or {}).get('at'))
        t1 = max(h['after']['at'] for h in hs if (h.get('after') or {}).get('at'))
        wall = (datetime.fromisoformat(t1) - datetime.fromisoformat(t0)).total_seconds()
        run = {'from': t0, 'to': t1, 'wallSeconds': round(wall), 'passSeconds': sorted(h.get('seconds') for h in hs),
               'exits': {str(k): sum(1 for h in hs if h.get('exit') == k) for k in sorted({h.get('exit') for h in hs}, key=str)},
               'sessions': sorted({h.get('session') for h in hs}), 'deployDuring': sorted(h['pass'] for h in hs if h.get('deployDuring')),
               # per pass: the API pod's commit and the FRONT's (web-front: commit + build_id) at its start and end
               'builds': {h['pass']: {'api': [(h.get('before') or {}).get('apiCommit'), (h.get('after') or {}).get('apiCommit')],
                                      'front': [(h.get('before') or {}).get('webBuild'), (h.get('after') or {}).get('webBuild')],
                                      'frontBuildId': [(h.get('before') or {}).get('webBuildId'), (h.get('after') or {}).get('webBuildId')],
                                      'deploys': h.get('deploys') or (['api'] if h.get('deployDuring') else [])} for h in hs}}
        for h in hs:
            if h.get('exit') not in (0, None):
                problems.append(f"{h['pass']}: exit {h.get('exit')}")
    rows = {k: {'switches': g['n'], 'failed': g['fail'], 'flags': g['flags'], 'p50': pct(g['full'], 0.5), 'p100': pct(g['full'], 1),
                'warm': g['warm'], 'focusFail': g['focusFail'], 'http429': g['h429'] if g['hKnown'] else None, 'http503': g['h503'] if g['hKnown'] else None,
                'earliest': {'n': len(g['earliest']), 'p50': pct(g['earliest'], 0.5), 'p100': pct(g['earliest'], 1)} if g.get('earliest') else None}
            for k, g in by.items()}
    order = sorted((h.get('position', 0), h['pass'], h.get('side')) for h in hs if h.get('side'))
    return {'dir': d, 'run': run, 'order': order, 'passes': len(passes), 'switches': len(results), 'failedSwitches': sum(1 for r in results if r['flags']),
            'expect': exp, 'labels': {k: sorted(v) for k, v in labels.items()}, 'rows': rows, 'problems': problems, 'results': results}


def table(g: dict, cmp: dict | None = None, title: str = 'sweep') -> str:
    lb = g['labels']
    out = [f"### {title}: {g['passes']} passes, {g['switches']} switches, {g['failedSwitches']} failed",
           '',
           f"runner {', '.join(lb.get('runner', ['?']))} | CPU {', '.join(lb.get('cpu', ['?']))} x{', '.join(lb.get('cores', ['?']))} | "
           f"Chrome {', '.join(lb.get('chrome', ['?']))} | Cloudflare colo {', '.join(lb.get('colo', ['?']))} | "
           f"production API {', '.join(lb.get('apiCommit', ['?']))} | FRONT {', '.join(lb.get('webBuild', ['?']))} "
           f"({', '.join(lb.get('webBuildId', ['?']))}; they deploy apart) | front end {', '.join(lb.get('build', ['production']))} | "
           f"isolation {', '.join(lb.get('isolate', ['account (PC rig)']))}",
           '',
           f"STALE judged against: day {g['expect']['day']} ({g['expect']['dayHow']}), intraday {g['expect']['intradayHow']}",
           '']
    if g.get('run'):
        r = g['run']
        out[2:2] = [f"wall {r['wallSeconds']} s ({r['from']} to {r['to']}), {len(r['passSeconds'])} passes of {r['passSeconds'][0]}-{r['passSeconds'][-1]} s; "
                    f"exits {r['exits']}; session {', '.join(map(str, r['sessions']))}"
                    + (f"; A DEPLOY LANDED DURING {', '.join(r['deployDuring'])}" if r['deployDuring'] else ''), '',
                    'Builds per pass (API commit, FRONT commit and build_id; start -> end):', '',
                    *[f"- {n}: API {' -> '.join(dict.fromkeys(str(x) for x in b['api']))} | FRONT {' -> '.join(dict.fromkeys(str(x) for x in b['front']))} "
                      f"({' -> '.join(dict.fromkeys(str(x) for x in b['frontBuildId']))})"
                      + (f" | A DEPLOY LANDED ({', '.join(b['deploys'])})" if b['deploys'] else '') for n, b in sorted(r.get('builds', {}).items())], '']
    head = '| board / pass | switches | FAILED | ' + ' | '.join(ORDER) + ' | full p50 | full p100 | HTTP 429 | HTTP 503 |' + (' PC p50 | PC p100 | PC FAILED |' if cmp else '')
    out += [head, '|' + '---|' * (len(ORDER) + 7 + (3 if cmp else 0))]
    keys = sorted(g['rows'], key=lambda k: (0 if k.startswith('TICKERS ') else 1 if k.startswith('BOARD ') else 2, k))
    for k in keys:
        r = g['rows'][k]
        line = (f"| {k} | {r['switches']} | {r['failed']} | " + ' | '.join(str(r['flags'].get(o, 0)) for o in ORDER)
                + f" | {r['p50']} | {r['p100']} | {'?' if r.get('http429') is None else r['http429']} | {'?' if r.get('http503') is None else r['http503']} |")
        if cmp:
            c = cmp['rows'].get(k)
            line += f" {c['p50'] if c else '-'} | {c['p100'] if c else '-'} | {c['failed'] if c else '-'} |"
        out.append(line)
    nd = [(k, r['flags'].get('NO_DATA')) for k, r in sorted(g['rows'].items()) if r['flags'].get('NO_DATA')]
    if nd:
        out += ['', "NO_DATA (a timeframe press at a date where nothing exists for it: the server's no-data answer, a deep source after the date, the note on screen, no candles; never a pass, never timed):"]
        out += [f"- {k}: {n} switches" for k, n in nd]
    ea = [(k, r['earliest']) for k, r in sorted(g['rows'].items()) if r.get('earliest')]
    if ea:
        out += ['', "EARLIEST_BARS (a date before the symbol listed: its earliest bars, verified; kept OUT of the p50 / p100 above):"]
        out += [f"- {k}: {e['n']} switches, p50 {e['p50']} p100 {e['p100']}" for k, e in ea]
    if g['problems']:
        out += ['', 'Problems:'] + [f'- {p}' for p in g['problems']]
    return '\n'.join(out)


def ab_dirs(d: str):
    """(<d>/A, <d>/B) when the sweep is an A/B (both hold pass files), else None."""
    a, b = os.path.join(d, 'A'), os.path.join(d, 'B')
    has = lambda x: os.path.isdir(x) and bool(glob.glob(os.path.join(x, 'COV-*.json')))  # noqa: E731
    return (a, b) if has(a) and has(b) else None


def first_runs(a: str, b: str) -> dict:
    """{'A': {run files}, 'B': {run files}}: per pass, the ONE run that met its tickers first (the lowest lane position
    over both sides, from lane.py's health records). Every pass of an A/B runs 4+ times (ABBA) on the same tickers, so
    only that run's switches may count as never-used / reused. A pass with no health record has no cold run."""
    best = {}
    for side, x in (('A', a), ('B', b)):
        for p in glob.glob(os.path.join(x, '*.health.json')):
            try:
                h = json.load(open(p, encoding='utf-8'))
            except (OSError, ValueError):
                continue
            if h.get('pass') is None or not isinstance(h.get('position'), int):
                continue
            key = (h.get('lane'), h['pass'])
            run = os.path.basename(p)[:-len('.health.json')]
            if key not in best or h['position'] < best[key][0]:
                best[key] = (h['position'], side, run)
    out = {'A': set(), 'B': set()}
    for _pos, side, run in best.values():
        out[side].add(run)
    return out


def grade_ab(d: str, opts: dict, root: str = '.') -> tuple[dict, dict]:
    """Both sides against ONE expectation, derived from both sides' bars (or given)."""
    loaded = []
    for side in ab_dirs(d):
        for n in sorted(os.path.basename(p)[:-len('.jump.json')] for p in glob.glob(os.path.join(side, '*.jump.json'))):
            try:
                rec, raw = load_pass(side, n)
            except (OSError, ValueError):
                continue
            loaded.append((n, rec, raw, chart_tfs(rec, root)))
    exp = expectations(loaded, opts)
    a, b = ab_dirs(d)
    cold = first_runs(a, b)
    ga, gb = grade_dir(a, opts, root, exp, cold['A']), grade_dir(b, opts, root, exp, cold['B'])
    for g, x in ((ga, a), (gb, b)):   # the build job's record of a candidate side (vite_env.py meta), when there is one
        try:
            g['buildMeta'] = json.load(open(os.path.join(x, 'build-meta.json'), encoding='utf-8'))
        except (OSError, ValueError):
            g['buildMeta'] = None
    return ga, gb


def ab_table(ga: dict, gb: dict) -> str:
    """One row per board and pass: A, B and B minus A (full-frame ms; negative = B faster)."""
    side = lambda g: ', '.join(g['labels'].get('build', ['?']))  # noqa: E731
    d = lambda x, y: ('-' if x is None or y is None else f'{round(y - x):+d}')  # noqa: E731
    order = sorted(ga.get('order', []) + gb.get('order', []))
    out = [f"### A/B: A = {side(ga)} | B = {side(gb)}", '',
           f"same tickers on both sides; run order per pass {'; '.join(f'{p_} ' + ''.join(s for _, n_, s in order if n_ == p_) for p_ in dict.fromkeys(n_ for _, n_, _s in order)) or '?'} "
           "(ABBA / BAAB: a pass's FIRST run meets the server cold, so a claim needs the order balanced over passes or --reps, "
           "and an A/A calibration whose delta is ~0)", '',
           f"STALE judged against: day {ga['expect']['day']} ({ga['expect']['dayHow']}), intraday {ga['expect']['intradayHow']} (both sides)", '',
           *[f"side {k} built: {m.get('label')} entry {m.get('entry')}; production-parity {(m.get('parity') or {}).get('verdict')}; "
             f"VITE_* {len(m.get('viteEnv') or [])} set" for k, m in (('A', ga.get('buildMeta')), ('B', gb.get('buildMeta'))) if m], '',
           '| board / pass | A switches | A FAILED | A p50 | A p100 | B switches | B FAILED | B p50 | B p100 | B-A p50 | B-A p100 |',
           '|' + '---|' * 11]
    keys = sorted(set(ga['rows']) | set(gb['rows']), key=lambda k: (not k.startswith('BOARD '), k))
    for k in keys:
        ra, rb = ga['rows'].get(k) or {}, gb['rows'].get(k) or {}
        cell = lambda r, f: '-' if r.get(f) is None else str(r.get(f))  # noqa: E731
        out.append(f"| {k} | {cell(ra, 'switches')} | {cell(ra, 'failed')} | {cell(ra, 'p50')} | {cell(ra, 'p100')} | "
                   f"{cell(rb, 'switches')} | {cell(rb, 'failed')} | {cell(rb, 'p50')} | {cell(rb, 'p100')} | "
                   f"{d(ra.get('p50'), rb.get('p50'))} | {d(ra.get('p100'), rb.get('p100'))} |")
    return '\n'.join(out)


_TF_BASE = {'45': '15', '120': '60', '240': '60'}
_TF_LABEL = {'1': '1m', '5': '5m', '15': '15m', '30': '30m', '45': '45m', '60': '1h', '120': '2h', '240': '4h'}


def _no_data_note(txt: str, sym: str, tf: str) -> bool:
    """The chart's own no-data note for THIS press: it names the symbol (and, in the 'No <tf> bars for <sym>' form, the
    pressed timeframe's label). A note naming another symbol or timeframe is another press's."""
    s, lab = re.escape(sym), re.escape(_TF_LABEL.get(tf, tf))
    return bool(re.search(r'No chart data available for ' + s + r'\b', txt) or re.search(r'No ' + lab + r' bars for ' + s + r'\b', txt))


def no_data_press(rec: dict, p: dict) -> bool:
    """(lead's ruling, 2026-11-28) A timeframe press at a date where NOTHING EXISTS for that timeframe (a window before the
    symbol listed): its own class, NO_DATA (never a pass, never timed), only when ALL four hold, each from the run's own
    record, never inferred:
      (1) the press's own request for the pressed key (its native base, at the date: `to=`) answered the server's
          `bars(to-no-data)` (its Server-Timing, recorded per request);
      (2) an INDEPENDENT deep source says nothing exists there: the rig's per-press deep earliest for that symbol and
          timeframe (rig_dates.deepEarliest: the lake index, or a sealed non-partial /api/bars-history) is AFTER the date;
      (3) the chart's no-data note was on screen after the key (the rig's DOM capture);
      (4) no frame after that answer shows candles (nothing of the old timeframe left on screen).
    Any one missing: the press keeps its BLANK / WRONG_CHART."""
    g = rec.get('goToDate') or {}
    if p.get('dir') != 'tf' or not g.get('asked'):
        return False
    fl = next((f for f in rec.get('flips') or [] if f.get('i') == p.get('i') and f.get('dir') == 'tf'), None)
    if not fl:
        return False
    key = fl.get('key') if fl.get('key') is not None else p.get('key')
    sym = str(fl.get('sym') or p.get('sym') or '').upper()
    tf = str(fl.get('tf') or p.get('tf') or '')
    if key is None or not sym or not tf:
        return False
    base = _TF_BASE.get(tf, tf)
    # (1) the press's own answer: the server's no-data word for the pressed key at the date
    tf_re = re.compile(r'[?&]tf=' + re.escape(base) + r'(&|$)')
    ans = next((q for q in fl.get('res') or [] if f'/api/bars/{sym}?' in str(q.get('u'))
                and tf_re.search(str(q.get('u'))) and 'to=' in str(q.get('u')) and (q.get('s') or 0) >= key - 5
                and 'to-no-data' in str(q.get('st') or '')), None)
    if ans is None:
        return False
    # (2) the independent deep source: its earliest for this symbol and timeframe is after the date AND after the day the
    # press's own request asked to (`to=`: after an earliest-bars landing the presses ask around the view, not the date)
    mt = re.search(r'[?&]to=(\d{4}-\d{2}-\d{2})', str(ans.get('u')))
    to_day = mt.group(1) if mt else None
    want = g.get('wantDay')
    if not want:
        m = re.match(r'^(\d{1,2})/(\d{1,2})/(\d{4})$', str(g.get('asked') or ''))
        want = f"{m.group(3)}-{int(m.group(1)):02d}-{int(m.group(2)):02d}" if m else None
    deep = fl.get('deep') or {}
    e = deep.get('earliest') or {}
    first = _day_of(e.get('t')) if e.get('t') is not None else None
    if not want or not to_day or str(deep.get('tf')) != tf or not first or not first > want or not first > to_day:
        return False
    # (3) the chart's no-data note on screen after the key
    if not any(_no_data_note(str(d.get('txt') or ''), sym, tf) for d in fl.get('dom') or []
               if (d.get('t') or 0) >= key and d.get('w', 'flip-chart') in ('flip-chart', None)):
        return False
    # (4) no candles after the answer
    end = ans.get('e') or key
    if any(((f.get('c') or {}).get('flip-chart') or {}).get('nb') for f in p.get('frames') or [] if (f.get('t') or 0) > end + 2):
        return False
    return True


def mark_pass(r: dict, rec: dict, p: dict) -> dict:
    """A switch's marks from its PASS: INVALID (asked a date the view never reached; never timed), EARLIEST_BARS (the date
    was before the symbol listed: its earliest bars, verified by the rig; its own class, never a plain pass), PROFILED (a
    CPU-profiled switch: 100 us sampling and the alignment loop inflate it; never timed)."""
    if not date_landed(rec):
        # (2026-11-28) a go-to-date that left the view on the present FAILS each switch as DATE_NOT_MOVED (the rig goes on)
        r['flags'] = sorted(set(r['flags']) | {'DATE_NOT_MOVED' if (rec.get('goToDate') or {}).get('notMoved') else 'INVALID'})
        r['full'] = None
    elif (rec.get('goToDate') or {}).get('landedAs') in ('earliest-bars', 'earliest'):
        # its own class: kept out of the p50 / p100 (another frame than the date's), its time reported apart
        r['flags'] = sorted(set(r['flags']) | {'EARLIEST_BARS'})
        r['earliestFull'], r['full'] = r.get('full'), None
    if no_data_press(rec, p):
        # its own class (like EARLIEST_BARS): never a pass, never timed; the BLANK / WRONG_CHART of an empty frame drop
        r['flags'] = sorted((set(r['flags']) - {'BLANK', 'WRONG_CHART', 'OVER_30MS'}) | {'NO_DATA'})
        r['full'] = None
    if p.get('i') in set(rec.get('profiled') or []):
        r['flags'] = sorted(set(r['flags']) | {'PROFILED'})
        r['full'] = None
    return r


def _day_of(t):
    """A chart time ('YYYY-MM-DD', {year, month, day} or epoch seconds) as a day string, or None."""
    if isinstance(t, str):
        return t[:10] if re.match(r'^\d{4}-\d{2}-\d{2}', t) else None
    if isinstance(t, dict) and t.get('year'):
        return f"{int(t['year'])}-{int(t.get('month', 1)):02d}-{int(t.get('day', 1)):02d}"
    if isinstance(t, (int, float)):
        return datetime.fromtimestamp(t - 5 * 3600, tz=timezone.utc).strftime('%Y-%m-%d')
    return None


def date_landed(rec: dict) -> bool:
    """False for a pass that was asked to go to a date and whose record does not say the view reached it. A record from
    before the rig checked this has no `landed`: its recorded view is judged against the asked day (both ends needed)."""
    g = rec.get('goToDate')
    if not g:
        return True
    if 'landed' in g:
        return g['landed'] is True
    m = re.match(r'^(\d{1,2})/(\d{1,2})/(\d{4})$', str(g.get('asked') or ''))
    v = g.get('view') or {}
    if not m or v.get('from') is None or v.get('to') is None:
        return False
    day = f"{m.group(3)}-{int(m.group(1)):02d}-{int(m.group(2)):02d}"
    if isinstance(v['from'], (int, float)) and isinstance(v['to'], (int, float)):
        s = datetime(int(m.group(3)), int(m.group(1)), int(m.group(2)), tzinfo=timezone.utc).timestamp()
        return v['from'] < s + 86400 + 6 * 3600 and v['to'] >= s
    a, z = _day_of(v['from']), _day_of(v['to'])
    return bool(a and z and a <= day <= z)


def _tkey(t):
    """A bar time as a sortable number: unix seconds, a 'YYYY-MM-DD' date, or {year, month, day}; None when unknown."""
    if isinstance(t, (int, float)):
        return float(t)
    if isinstance(t, str) and len(t) >= 10:
        try:
            import datetime as _dt
            return _dt.datetime(int(t[0:4]), int(t[5:7]), int(t[8:10]), tzinfo=_dt.timezone.utc).timestamp()
        except ValueError:
            return None
    if isinstance(t, dict) and t.get('year'):
        import datetime as _dt
        return _dt.datetime(int(t['year']), int(t['month']), int(t['day']), tzinfo=_dt.timezone.utc).timestamp()
    return None


def _history_extents(post, cid, k0):
    """(first, final) of the chart's sampled history extent (`hx`: {oldest, count}) from its first paint (frame `k0`) on,
    each the newest sample at or before that frame; None when the probe sampled none (an older artifact)."""
    first = final = None
    for k, f in enumerate(post):
        hx = (f['c'].get(cid) or {}).get('hx')
        if not hx or hx.get('count') is None:
            continue
        if k <= k0 or first is None:   # the newest sample at or before the first paint, else the first one after it
            first = hx
        final = hx
    if first is None or final is None:
        return None
    return first, final


def _history_shrank(h0, h1):
    """Did the history lose rows between two extents? The oldest bar moved later, or the count fell by more than one."""
    o0, o1 = _tkey(h0.get('oldest')), _tkey(h1.get('oldest'))
    if o0 is not None and o1 is not None and o1 > o0:
        return True
    return h1['count'] < h0['count'] - 1


def self_check() -> None:
    """Synthetic switches the rules must tell apart: a clean one-paint switch, a late one, and a switch whose chart
    rescales after its first paint. A grader that passed (or failed) all three would hold nothing."""
    # a date pass: INVALID unless its view reached the date (the 2026-11-28 cloud passes sat at the present)
    assert date_landed({}) and date_landed({'goToDate': {'asked': '1/3/2006', 'landed': True}})
    assert not date_landed({'goToDate': {'asked': '1/3/2006', 'landed': False}})
    assert not date_landed({'goToDate': {'asked': '1/3/2006', 'view': {'from': '2026-05-29', 'to': '2026-12-08'}}})
    assert date_landed({'goToDate': {'asked': '1/3/2006', 'view': {'from': '2005-08-01', 'to': '2006-01-03'}}})
    assert not date_landed({'goToDate': {'asked': '1/3/2006', 'view': {'from': 1795438800, 'to': 1795788000}}})
    assert date_landed({'goToDate': {'asked': '1/3/2006', 'view': {'from': 1136210400, 'to': 1136320000}}})
    assert not date_landed({'goToDate': {'asked': '1/3/2006', 'view': {'from': '2005-08-01'}}})   # no 'to': never vacuous
    mk = lambda rec, i=0: mark_pass({'flags': [], 'full': 40}, rec, {'i': i})  # noqa: E731
    assert mk({'goToDate': {'asked': '1/3/2006', 'landed': False}}) == {'flags': ['INVALID'], 'full': None}
    assert mk({'goToDate': {'asked': '1/3/2006', 'landed': True, 'landedAs': 'earliest-bars'}}) == {'flags': ['EARLIEST_BARS'], 'full': None, 'earliestFull': 40}
    assert mk({'goToDate': {'asked': '1/3/2006', 'landed': True, 'landedAs': 'covers'}}) == {'flags': [], 'full': 40}
    assert mk({'goToDate': {'asked': '1/3/2006', 'landed': True, 'landedAs': 'date'}}) == {'flags': [], 'full': 40}
    assert mk({'goToDate': {'asked': '1/3/2006', 'landed': True, 'landedAs': 'earliest', 'earliestConfirmed': False}}) == {'flags': ['EARLIEST_BARS'], 'full': None, 'earliestFull': 40}
    assert mk({'goToDate': {'asked': '1/3/2006', 'landed': False, 'notMoved': True}}) == {'flags': ['DATE_NOT_MOVED'], 'full': None}
    assert mk({'profiled': [3, 4, 5]}, 4) == {'flags': ['PROFILED'], 'full': None} and mk({'profiled': [3, 4, 5]}, 2) == {'flags': [], 'full': 40}
    # NO_DATA: all four conditions, each from the run's record; any one missing keeps BLANK / WRONG_CHART
    def nd_rec(st='bars(to-no-data)=1', deep_t='2021-02-01', deep_tf='1', note='No chart data available for CDRO.', u='/api/bars/CDRO?tf=1&bars=1200&session=rth&to=2016-06-14'):
        return {'goToDate': {'asked': '6/14/2016', 'landed': True, 'wantDay': '2016-06-14'},
                'flips': [{'i': 10, 'dir': 'tf', 'sym': 'CDRO', 'tf': '1', 'key': 1000,
                           'res': [{'u': u, 's': 1018, 'e': 1117, 'st': st}],
                           'dom': [{'t': 1016, 'txt': note}],
                           'deep': {'tf': deep_tf, 'earliest': {'t': deep_t, 'source': 'lake'}}}]}
    nd_p = lambda frames=None: {'i': 10, 'dir': 'tf', 'sym': 'CDRO', 'tf': '1', 'key': 1000, 'frames': frames if frames is not None else [{'t': 1200, 'c': {'flip-chart': {}}}]}  # noqa: E731
    blank = lambda: {'flags': ['BLANK', 'OVER_30MS', 'WRONG_CHART'], 'full': None}  # noqa: E731
    assert mark_pass(blank(), nd_rec(), nd_p()) == {'flags': ['NO_DATA'], 'full': None}
    assert no_data_press(nd_rec(note='No 1m bars for CDRO at this date. Pick a later date or another timeframe.'), nd_p())
    assert not no_data_press(nd_rec(st='bars(to)=1'), nd_p()), '(1) the press answered with rows: no NO_DATA'
    assert not no_data_press(nd_rec(u='/api/bars/CDRO?tf=5&bars=1200&session=rth&to=2016-06-14'), nd_p()), '(1) another key answered no-data'
    assert not no_data_press(nd_rec(deep_t='2015-03-02'), nd_p()), '(2) the deep source holds bars before the date'
    assert not no_data_press(nd_rec(deep_t=None), nd_p()), '(2) no independent deep source: no NO_DATA'
    assert not no_data_press(nd_rec(deep_tf='60'), nd_p()), '(2) the deep source of another timeframe'
    assert not no_data_press(nd_rec(note='Loading CDRO...'), nd_p()), '(3) no note on screen'
    assert not no_data_press(nd_rec(), nd_p([{'t': 1200, 'c': {'flip-chart': {'nb': ['2026-11-01', 8.08]}}}])), '(4) candles after the answer'
    assert not no_data_press({**nd_rec(), 'goToDate': {}}, nd_p()), 'not a date pass'
    assert mark_pass(blank(), nd_rec(deep_t='2015-03-02'), nd_p()) == blank(), "any condition missing keeps the flags"
    # (review of #3068) after an earliest-bars landing the press asks `to=` around the view: a deep earliest before THAT day
    # means bars exist there, whatever the asked date (a wrong server to-no-data must not pass)
    assert not no_data_press(nd_rec(u='/api/bars/CDRO?tf=1&bars=1200&session=rth&to=2021-08-02'), nd_p()), '(2) the press asked to= after the deep earliest'
    assert not no_data_press(nd_rec(u='/api/bars/CDRO?tf=1&bars=1200&session=rth'), nd_p()), '(1/2) no to= day on the request'
    assert not no_data_press(nd_rec(u='/api/bars/CDRO?tf=1&bars=1200&session=rth&to=2016-01-04', deep_t='2016-03-01'), nd_p()), '(2) the deep earliest is before the ASKED date (bars exist there)'
    early = nd_rec(); early['flips'][0]['dom'] = [{'t': 990, 'txt': 'No chart data available for CDRO.'}]
    assert not no_data_press(early, nd_p()), '(3) a note from before the key (an earlier press)'
    assert not no_data_press(nd_rec(note='No chart data available for CGC.'), nd_p()), '(3) a note naming another symbol'
    assert not no_data_press(nd_rec(note='No 1h bars for CDRO at this date. Pick a later date'), nd_p()), '(3) a note naming another timeframe'
    other = nd_rec(); other['flips'][0]['dom'] = [{'t': 1016, 'txt': 'No chart data available for CDRO.', 'w': 'list-1'}]
    assert not no_data_press(other, nd_p()), "(3) another widget's note"
    assert date_landed({'goToDate': {'asked': '1/3/2006', 'view': {'from': {'year': 2005, 'month': 8, 'day': 1}, 'to': {'year': 2006, 'month': 1, 'day': 3}}}})
    assert not date_landed({'goToDate': {'asked': '1/3/2006', 'view': {'from': {'year': 2026, 'month': 5, 'day': 29}, 'to': {'year': 2026, 'month': 12, 'day': 8}}}})
    def fr(t, sym, close, ni=999, lr=(899, 999), y0=100.0):
        return {'t': t, 'c': {'flip-chart': {'hs': sym, 'lr': list(lr), 'nb': ['2026-11-27', close], 'ni': ni, 'y0': y0, 'y1': y0 - 3, 'r': [0, 0, 400, 300]}}}
    exp = {'day': '2026-11-27', 'week': '2026-11-23', 'month': '2026-11-01', 'intraday': {}, 'dayHow': 'given', 'intradayHow': 'given'}
    tfs = {'flip-chart': 'D'}
    clean = {'i': 0, 'dir': 'ArrowDown', 'sym': 'BBB', 'key': 1000, 'frames': [fr(990, 'AAA', 10), fr(1012, 'BBB', 20), fr(1029, 'BBB', 20)]}
    late = {'i': 1, 'dir': 'ArrowDown', 'sym': 'BBB', 'key': 1000, 'frames': [fr(990, 'AAA', 10), fr(1080, 'BBB', 20)]}
    jumpy = {'i': 2, 'dir': 'ArrowDown', 'sym': 'BBB', 'key': 1000, 'frames': [fr(990, 'AAA', 10), fr(1012, 'BBB', 20), fr(1029, 'BBB', 20, y0=150.0)]}
    old = {'i': 3, 'dir': 'ArrowDown', 'sym': 'BBB', 'key': 1000, 'frames': [fr(990, 'AAA', 10), {'t': 1012, 'c': {'flip-chart': {**fr(1012, 'BBB', 20)['c']['flip-chart'], 'nb': ['2026-11-20', 20]}}}]}
    # the old chart's own price ticking before the late switch (a tick, not a paint), and the mirror the rule must keep: the
    # new bars under the late header (same rows and view, but the close is the target's): WRONG_CHART
    tick = {'i': 4, 'dir': 'ArrowDown', 'sym': 'BBB', 'key': 1000, 'frames': [fr(990, 'AAA', 10), fr(1012, 'AAA', 11), fr(1080, 'BBB', 20, ni=500, lr=(400, 500))]}
    lag = {'i': 5, 'dir': 'ArrowDown', 'sym': 'BBB', 'key': 1000, 'frames': [fr(990, 'AAA', 10), fr(1012, 'AAA', 20), fr(1029, 'BBB', 20)]}
    # ...and a frame whose view moved is never a tick, whatever its close (the new bars framed under the late header)
    moved = {'i': 6, 'dir': 'ArrowDown', 'sym': 'BBB', 'key': 1000, 'frames': [fr(990, 'AAA', 10), fr(1012, 'AAA', 15, lr=(500, 999)), fr(1029, 'BBB', 20, lr=(500, 999))]}
    # no frame before the key: the first sampled frame still shows the old symbol (the base), the new one paints late
    nopre = {'i': 7, 'dir': 'ArrowDown', 'sym': 'BBB', 'key': 1000, 'frames': [fr(1012, 'AAA', 10, ni=349, lr=(-438, 352)), fr(1080, 'BBB', 20)]}
    # a prefix pair (old AAPL, target AA): both rules still apply (the header's first word is compared exactly)
    pnopre = {'i': 8, 'dir': 'ArrowDown', 'sym': 'AA', 'key': 1000, 'frames': [fr(1012, 'AAPL', 10, ni=349, lr=(-438, 352)), fr(1080, 'AA', 20)]}
    ptick = {'i': 9, 'dir': 'ArrowDown', 'sym': 'AA', 'key': 1000, 'frames': [fr(990, 'AAPL', 10), fr(1012, 'AAPL', 11), fr(1080, 'AA', 20, ni=500, lr=(400, 500))]}
    # CLOSE_MISMATCH: two charts of the symbol ending on different developing closes (the W+M board's two-week-old monthly
    # close), a ~0.6% gap (over the 0.5% tolerance) and a 0.4% one (under it), a second chart whose header names ANOTHER
    # symbol (never compared), charts in different sessions (D vs an after-hours intraday bar: skipped), and timeframe presses
    def fr2(t, sym, c1, c2, sym2=None, t1='2026-11-27', t2='2026-11-01'):
        a = fr(t, sym, c1)['c']['flip-chart']
        a = {**a, 'nb': [t1, c1]}
        return {'t': t, 'c': {'flip-chart': a, 'flip-chart-2': {**a, 'hs': sym2 or sym, 'nb': [t2, c2]}}}
    tfs2 = {'flip-chart': 'W', 'flip-chart-2': 'M'}
    cases = {
        'mism': ([fr2(990, 'AAA', 10, 10), fr2(1012, 'BBB', 169.35, 177.67)], {}, True),
        'agree': ([fr2(990, 'AAA', 10, 10), fr2(1012, 'BBB', 169.35, 169.36)], {}, False),
        'six-tenths': ([fr2(990, 'AAA', 10, 10), fr2(1012, 'BBB', 100.0, 100.6)], {}, True),
        'four-tenths': ([fr2(990, 'AAA', 10, 10), fr2(1012, 'BBB', 100.0, 100.4)], {}, False),
        'other-symbol': ([fr2(990, 'AAA', 10, 10), fr2(1012, 'BBB', 169.35, 50.0, sym2='CCC')], {}, False),
        'other-session': ([fr2(990, 'AAA', 10, 10), fr2(1012, 'BBB', 100.0, 103.0, t2=1795821000)], {}, False),   # 23:10 'UTC' = after hours
        'same-session-intraday': ([fr2(990, 'AAA', 10, 10), fr2(1012, 'BBB', 100.0, 103.0, t1=1795784340, t2=1795784100)], {}, True),
        'tf-press': ([fr2(990, 'BBB', 10, 10), fr2(1012, 'BBB', 100.0, 103.0)], {'dir': 'tf', 'tf': 'M'}, True),
        'tf-press-other': ([fr2(990, 'BBB', 10, 10), fr2(1012, 'BBB', 100.0, 103.0, sym2='CCC')], {'dir': 'tf', 'tf': 'M'}, False),
    }
    for nm, (frs, extra, want) in cases.items():
        sw = {'i': 40, 'dir': 'ArrowDown', 'sym': 'BBB', 'key': 1000, 'frames': frs, **extra}
        got = 'CLOSE_MISMATCH' in grade_switch(sw, {'flips': []}, tfs2, exp)['flags']
        assert got == want, (nm, got)
    assert close_check({'sym': 'BBB'}, cases['other-session'][0], ['flip-chart', 'flip-chart-2'], CLOSE_TOL)[1].get('skipped', '').startswith('sessions differ')
    assert _bar_session(1795784340) == 'rth' and _bar_session(1795821000) == 'ext' and _bar_session('2026-11-27') == 'rth'
    # (2026-11-30) STALE after hours: the frontier is a post-market bar (16:57 label on the 11/27 half day). A regular-hours chart at
    # the half day's last bar (12:59, 1m; 12:55, 5m) is current; one at 11:00 is stale; a normal day's 15:59 is current too
    e2 = {'day': '2026-11-27', 'intraday': {'1': rth_close_ts('2026-11-27') + 4 * 3600 - 180, '5': rth_close_ts('2026-11-27') + 4 * 3600 - 900}, 'intradayBySym': {}}
    assert not stale(rth_close_ts('2026-11-27') - 60, '1', e2) and not stale(rth_close_ts('2026-11-27') - 300, '5', e2), 'the half day close read as stale'
    assert stale(rth_close_ts('2026-11-27') - 2 * 3600, '1', e2), 'a chart two hours old after the half day was not stale'
    e3 = {'day': '2026-11-25', 'intraday': {'1': rth_close_ts('2026-11-25') + 3600}, 'intradayBySym': {}}
    assert not stale(rth_close_ts('2026-11-25') - 60, '1', e3) and stale(rth_close_ts('2026-11-25') - 3 * 3600, '1', e3)
    print('grade self-check: CLOSE_MISMATCH ok (a two-week-old close, 0.6% over / 0.4% under, another symbol, another session, timeframe presses told apart)')
    g = [grade_switch(p, {'flips': []}, tfs, exp) for p in (clean, late, jumpy, old, tick, lag, moved, nopre, pnopre, ptick)]
    assert 'SHORT_PAINT' not in g[8]['flags'] and g[8]['full'] == 80, g[8]
    assert g[9]['full'] == 80 and not g[9]['charts']['flip-chart']['wrong'], g[9]
    # (review of #2990) the WRONG_CHART rule names symbols exactly too, in both directions: the new AA header over the old
    # AAPL candles, and the old AAPL header over the new AA candles
    newhdr = {'i': 12, 'dir': 'ArrowDown', 'sym': 'AA', 'key': 1000, 'frames': [fr(990, 'AAPL', 10), fr(1012, 'AA', 10), fr(1080, 'AA', 20, ni=500, lr=(400, 500))]}
    oldhdr = {'i': 13, 'dir': 'ArrowDown', 'sym': 'AA', 'key': 1000, 'frames': [fr(990, 'AAPL', 10), fr(1012, 'AAPL', 20), fr(1029, 'AA', 20)]}
    gn, go = (grade_switch(x, {'flips': []}, tfs, exp) for x in (newhdr, oldhdr))
    assert 'WRONG_CHART' in gn['flags'] and gn['charts']['flip-chart']['wrong'][0]['kind'] == 'new-header-over-old-candles', gn
    assert 'WRONG_CHART' in go['flags'] and go['charts']['flip-chart']['wrong'][0]['kind'] == 'old-header-over-new-candles', go
    assert g[7]['flags'] == ['OVER_30MS'] and g[7]['full'] == 80, g[7]
    assert 'WRONG_CHART' in g[6]['flags'] and g[6]['charts']['flip-chart']['shown'] == 12, g[6]
    assert g[4]['flags'] == ['OVER_30MS'] and g[4]['full'] == 80 and not g[4]['charts']['flip-chart']['wrong'], g[4]
    assert 'WRONG_CHART' in g[5]['flags'] and g[5]['full'] == 12, g[5]
    assert g[0]['flags'] == [] and g[0]['full'] == 12, g[0]
    assert g[1]['flags'] == ['OVER_30MS'] and g[1]['full'] == 80, g[1]
    assert 'VISIBLE_CHANGE' in g[2]['flags'] and g[2]['full'] == 29, g[2]
    assert g[3]['flags'] == ['STALE'], g[3]
    # (2026-11-29, #3339) CHROME_JUMP: the range bar / volume legend in the first frame must already be where they settle
    def with_boxes(sw, first, later):
        sw = json.loads(json.dumps(sw))
        for f in sw['frames']:
            if f['t'] >= sw['key']:
                f['c']['flip-chart']['rb'] = first if f is sw['frames'][1] else later
        return sw
    jumped = with_boxes(clean, [10, 300, 200, 20], [10, 520, 200, 20])
    placed = with_boxes(clean, [10, 520, 200, 20], [10, 520, 200, 20])
    gj, gp = (grade_switch(x, {'flips': []}, tfs, exp) for x in (jumped, placed))
    assert 'CHROME_JUMP' in gj['flags'], gj
    assert 'CHROME_JUMP' not in gp['flags'] and gp['flags'] == [], gp
    # (2026-11-30) judged by the ANCHOR: a width-only change (ZKH's legend 74 -> 87 px at a fixed left edge) is text, not a
    # jump; a moved box, and a width change that PUSHES a sibling, are still caught; a right-anchored box by its right edge
    widened = with_boxes(clean, [10, 520, 160, 20], [10, 520, 200, 20])
    assert 'CHROME_JUMP' not in grade_switch(widened, {'flips': []}, tfs, exp)['flags'], "a width-only change read as a jump"
    lg0, lg1 = [10, 560, 74, 14], [10, 560, 87, 14]
    assert not chrome_moved({'rb': [100, 520, 200, 20], 'lg': lg0}, {'rb': [100, 520, 200, 20], 'lg': lg1})
    assert chrome_moved({'rb': [100, 520, 200, 20], 'lg': lg0}, {'rb': [113, 520, 200, 20], 'lg': lg1}), "a pushed sibling passed"
    assert chrome_moved({'lg': lg0}, {'lg': [10, 590, 74, 14]}), "a box moved down passed"
    assert not chrome_moved({'p': [300, 5, 60, 10]}, {'p': [280, 5, 80, 10]}, {'p': 'right'}), "a right-anchored widening read as a jump"
    assert chrome_moved({'p': [300, 5, 60, 10]}, {'p': [300, 5, 80, 10]}, {'p': 'right'}), "a right-anchored box whose right edge moved passed"
    # (F6/F8) timeframe presses: the old 1m chart (and a tick on it) is not the 5m paint; a frame back at 1m after the 5m paint
    # is a wrong chart; a press that never paints its timeframe is one too
    def tfr(t, close, sp, ni=999):
        f = fr(t, 'AAA', close, ni=ni)
        f['c']['flip-chart'].update({'nb': [1795784340, close], 'sp': sp})
        return f
    tfok = {'i': 20, 'dir': 'tf', 'tf': '5', 'sym': 'AAA', 'key': 1000, 'frames': [tfr(1015, 10, 60), tfr(1030, 11, 60), tfr(1272, 10, 300, ni=600)]}
    tfback = {'i': 21, 'dir': 'tf', 'tf': '5', 'sym': 'AAA', 'key': 1000, 'frames': [tfr(1015, 10, 60), tfr(1029, 10, 300, ni=600), tfr(1050, 10, 60)]}
    tfnever = {'i': 22, 'dir': 'tf', 'tf': '5', 'sym': 'AAA', 'key': 1000, 'frames': [tfr(1015, 10, 60), tfr(1030, 11, 60)]}
    tg = [grade_switch(x, {'flips': []}, tfs, {**exp, 'intraday': {'5': 0, '1': 0}}) for x in (tfok, tfback, tfnever)]
    assert tg[0]['charts']['flip-chart']['shown'] == 272 and 'WRONG_CHART' not in tg[0]['flags'] and 'VISIBLE_CHANGE' not in tg[0]['flags'], tg[0]
    assert 'WRONG_CHART' in tg[1]['flags'] and tg[1]['charts']['flip-chart']['wrong'][0]['kind'] == 'other-tf-after-the-press-painted', tg[1]
    assert 'WRONG_CHART' in tg[2]['flags'], tg[2]
    # (review of #3115) by the series' identity: IMRN-like 15m bars 2700 s apart (45m's gap) under dt '15' paint the press;
    # a 5m series drawn after the key whose gaps happen to be 900 s (dt '5') is the wrong chart, whatever the gaps say
    def tfd(t, close, sp, dt, ni=999):
        f = tfr(t, close, sp, ni=ni)
        f['c']['flip-chart']['dt'] = dt
        return f
    idok = {'i': 23, 'dir': 'tf', 'tf': '15', 'sym': 'AAA', 'key': 1000, 'frames': [tfd(990, 10, 300, '5'), tfd(1015, 10, 300, '5'), tfd(1040, 11, 2700, '15', ni=600)]}
    idbad = {'i': 24, 'dir': 'tf', 'tf': '15', 'sym': 'AAA', 'key': 1000, 'frames': [tfd(990, 10, 300, '5'), tfd(1015, 10, 900, '5', ni=600), tfd(1040, 10, 900, '5', ni=600)]}
    idsym = {'i': 25, 'dir': 'tf', 'tf': '15', 'sym': 'AAA', 'key': 1000, 'frames': [tfd(990, 10, 300, '5'), tfd(1015, 10, 300, '5'), tfd(1040, 11, 900, '15', ni=600)]}
    idsym['frames'][2]['c']['flip-chart']['ds'] = 'BBB'
    ti = [grade_switch(x, {'flips': []}, tfs, {**exp, 'intraday': {'5': 0, '15': 0}}) for x in (idok, idbad, idsym)]
    assert ti[0]['charts']['flip-chart']['shown'] == 40 and 'WRONG_CHART' not in ti[0]['flags'], ti[0]
    assert 'WRONG_CHART' in ti[1]['flags'], ti[1]
    assert 'WRONG_CHART' in ti[2]['flags'], ti[2]
    # (2026-11-28, EVGN rep 1) HISTORY_LOSS: the held rows SHRINK after the first paint (14,743 -> 267): a FAIL; growth is not
    hl = {'i': 26, 'dir': 'tf', 'tf': '15', 'sym': 'AAA', 'key': 1000, 'frames': [tfd(990, 10, 300, '5'), tfd(1015, 10, 900, '15', ni=14742), tfd(1040, 10, 900, '15', ni=266), tfd(1080, 10, 900, '15', ni=14742)]}
    hg = {'i': 27, 'dir': 'tf', 'tf': '15', 'sym': 'AAA', 'key': 1000, 'frames': [tfd(990, 10, 300, '5'), tfd(1015, 10, 900, '15', ni=266), tfd(1040, 10, 900, '15', ni=14742)]}
    th = [grade_switch(x, {'flips': []}, tfs, {**exp, 'intraday': {'5': 0, '15': 0}}) for x in (hl, hg)]
    assert 'HISTORY_LOSS' in th[0]['flags'], th[0]
    assert 'HISTORY_LOSS' not in th[1]['flags'], th[1]   # (growth is a history change, never a loss)
    # ⭐ (2026-11-29, run 46252538603) judged on the history itself when sampled: `ni` falls 12,316 rows with the oldest bar
    # and the count unchanged (a render-window index renumbered) is NOT a loss; the oldest bar moving later IS (DAR 15m
    # 23,292 -> 10,976); a count falling with the oldest bar unchanged IS; growth (an older oldest bar) is not
    def tfh(t, ni, oldest, count, hx=True):
        f = tfd(t, 10, 900, '15', ni=ni)
        if hx:
            f['c']['flip-chart']['hx'] = {'oldest': oldest, 'count': count}
        return f
    pre15 = tfd(990, 10, 300, '5')
    rc = {'i': 28, 'dir': 'tf', 'tf': '15', 'sym': 'AAA', 'key': 1000, 'frames': [pre15, tfh(1015, 23291, 1_700_000_000, 23292), tfh(1040, 10975, 1_700_000_000, 23292)]}
    lo = {'i': 29, 'dir': 'tf', 'tf': '15', 'sym': 'AAA', 'key': 1000, 'frames': [pre15, tfh(1015, 23291, 1_700_000_000, 23292), tfh(1040, 10975, 1_750_000_000, 10976)]}
    lc = {'i': 30, 'dir': 'tf', 'tf': '15', 'sym': 'AAA', 'key': 1000, 'frames': [pre15, tfh(1015, 23291, 1_700_000_000, 23292), tfh(1040, 23291, 1_700_000_000, 23000)]}
    gr = {'i': 31, 'dir': 'tf', 'tf': '15', 'sym': 'AAA', 'key': 1000, 'frames': [pre15, tfh(1015, 10975, 1_750_000_000, 10976), tfh(1040, 23291, 1_700_000_000, 23292)]}
    lm = {'i': 33, 'dir': 'tf', 'tf': '15', 'sym': 'AAA', 'key': 1000, 'frames': [pre15, tfh(1015, 23291, 1_700_000_000, 23292), tfh(1040, 23291, 1_700_090_000, 23292)]}
    # (review of #3228) ONLY THE OLDEST ROWS DROP: the newest index, the newest bar and the view all unchanged, the loss seen
    # only by the re-sampled extent (#3227's shape: rows before the view gone, the frame the member sees untouched)
    od = {'i': 34, 'dir': 'tf', 'tf': '15', 'sym': 'AAA', 'key': 1000, 'frames': [pre15, tfh(1015, 23291, 1_700_000_000, 23292), tfh(1265, 23291, 1_700_000_000, 23292, hx=False), tfh(1290, 23291, 1_740_000_000, 10976)]}
    dd = {'i': 32, 'dir': 'tf', 'tf': '15', 'sym': 'AAA', 'key': 1000, 'frames': [pre15, tfh(1015, 4999, '2006-01-03', 5000), tfh(1040, 4999, '2014-01-02', 5000)]}
    tx = [grade_switch(x, {'flips': []}, tfs, {**exp, 'intraday': {'5': 0, '15': 0}}) for x in (rc, lo, lc, gr, dd, lm, od)]
    assert 'HISTORY_LOSS' not in tx[0]['flags'], tx[0]   # the index moved, the history did not
    assert 'HISTORY_LOSS' in tx[1]['flags'], tx[1]
    assert 'HISTORY_LOSS' in tx[2]['flags'], tx[2]
    assert 'HISTORY_LOSS' not in tx[3]['flags'], tx[3]
    assert 'HISTORY_LOSS' in tx[4]['flags'], tx[4]       # daily date strings compare as dates
    assert 'HISTORY_LOSS' in tx[5]['flags'], tx[5]       # the oldest bar moved later with the count kept: rows lost
    assert 'HISTORY_LOSS' in tx[6]['flags'], tx[6]       # only the oldest rows dropped: newest index and bar unchanged
    # (2026-11-28) a thin name's own newest bar is its frontier (EVGN 1m 12:53 on a 13:00 half day); older than it is stale
    ex = {**exp, 'intraday': {'1': 1000}, 'intradayBySym': {'EVGN|1': 940, 'AAA|1': 1100}}
    assert not stale(940, '1', ex, 'EVGN') and stale(930, '1', ex, 'EVGN') and stale(940, '1', ex, 'AAA') and stale(940, '1', ex)
    assert not stale(1000, '1', ex, 'AAA')   # a name newer than the market frontier is judged by the frontier, never worse
    # (2026-11-30) in session: a press at 15:14:45Z (10:14:45 ET) showing its 10:14 bar is current though the sweep's frontier is
    # 10:24; one showing 10:05 is stale. The chart clock is ET wall-clock seconds labelled UTC
    import calendar as _cal
    et = lambda hh, mm: _cal.timegm((2026, 11, 30, hh, mm, 0))  # noqa: E731
    live = {'day': '2026-11-30', 'intraday': {'1': et(10, 24)}, 'intradayBySym': {}}
    wall = (_cal.timegm((2026, 11, 30, 15, 14, 45))) * 1000
    assert not stale(et(10, 14), '1', live, 'AAA', wall), 'a press showing its own current minute read as stale'
    assert stale(et(10, 5), '1', live, 'AAA', wall), 'a press ten minutes behind its own minute read as current'
    assert stale(et(10, 14), '1', live, 'AAA'), 'without the press time the sweep frontier still applies'
    # ...and the press time REACHES stale() through the real path: a jump record without keyWall gets it from its flip
    jr = with_walls([{'i': 3, 'dir': 'ArrowDown', 'sym': 'AAA', 'key': 5, 'frames': []}], {'flips': [{'i': 3, 'keyWall': wall}]})
    assert jr[0].get('keyWall') == wall, ('the press wall clock was not joined into the jump record', jr)
    # ...and a timeframe pass's flips carry no keyWall: the page timeOrigin + the press key is the wall clock
    jt = with_walls([{'i': 0, 'dir': 'tf', 'tf': '1', 'sym': 'AAA', 'key': 5, 'frames': []}], {'timeOrigin': wall - 5, 'flips': [{'i': 0, 'key': 5}]})
    assert jt[0].get('keyWall') == wall, ('a timeframe press got no wall clock from timeOrigin + key', jt)
    assert press_chart_time(_cal.timegm((2026, 7, 1, 14, 0, 0)) * 1000) == _cal.timegm((2026, 7, 1, 10, 0, 0)), 'EDT offset'
    assert press_chart_time(_cal.timegm((2026, 11, 30, 15, 0, 0)) * 1000) == _cal.timegm((2026, 11, 30, 10, 0, 0)), 'EST offset'
    assert tf_paints('240', 14400) and not tf_paints('240', 3600) and tf_paints('M', 30 * 86400) and tf_paints('5', None) is None
    # (2026-11-28) a thin ticker: ACGLN M -> 1m drawn at 180 s (below the old interval), IMRN 5m -> 15m at 2700 s (the series
    # swapped: the old gap 300 is no multiple of 900, the rows moved); an old thin 5m chart still on screen is not 15m
    assert tf_paints('1', 180, 'M') and tf_paints('15', 4500, '5', {'sp': 300, 'ni': 16080}, 21598)   # 4500 = 5 x 900
    assert not tf_paints('15', 4500, '5', {'sp': 4500, 'ni': 21598}, 21598)   # the old thin 5m series itself (4500 = 15 x 300)
    assert not tf_paints('15', 4500, '5', {'sp': 300, 'ni': 16080}, 16081)    # rows moved by a live bar only
    assert not tf_paints('15', 4500, '5') and not tf_paints('15', 1000, 'D') and not tf_paints('5', 60, 'D')
    # (review of #3115) a gap that is a whole multiple of a LARGER interval is that interval's as much as the pressed one's:
    # 30m, 1h, 5m and 45m (IMRN's 2700 s) never grade as the pressed timeframe
    assert not tf_paints('15', 1800, 'D') and not tf_paints('15', 3600, 'D') and not tf_paints('1', 300, 'D')
    assert not tf_paints('15', 1800, '5', {'sp': 300, 'ni': 16080}, 8040) and not tf_paints('15', 2700, '5', {'sp': 300, 'ni': 16080}, 5000)
    # the series' identity decides when the frame carries it, whatever the gaps say
    assert frame_paints('15', {'dt': '15', 'sp': 2700}) and not frame_paints('15', {'dt': '5', 'sp': 900}) and frame_paints('60', {'dt': '1h'})
    assert frame_paints('15', {'sp': 900}) and frame_paints('15', {'sp': None}) is None
    # (review of #3115) the right timeframe of the WRONG symbol is not the press; the right one (any case) is
    assert not frame_paints('15', {'dt': '15', 'ds': 'BBB'}, sym='AAA') and frame_paints('15', {'dt': '15', 'ds': 'aaa'}, sym='AAA')
    assert not frame_paints('15', {'sp': 900, 'ds': 'BBB'}, sym='AAA')
    # (F7) STALE on a timeframe press is judged at its own timeframe
    e7 = expectations([('x', {}, [{'dir': 'tf', 'tf': '45', 'frames': [{'c': {'flip-chart': {'nb': [5000, 1]}}}]}], {'flip-chart': 'D'})], {})
    assert '45' in e7['intraday'], e7
    # BLANK: the chart had bars, then a frame after the key shows none (both under the old header and at the target)
    def bl(t, sym):
        f = fr(t, sym, 0)
        f['c']['flip-chart']['nb'] = None
        return f
    blank1 = {'i': 30, 'dir': 'ArrowDown', 'sym': 'BBB', 'key': 1000, 'frames': [fr(990, 'AAA', 10), bl(1012, 'AAA'), fr(1029, 'BBB', 20)]}
    blank2 = {'i': 31, 'dir': 'ArrowDown', 'sym': 'BBB', 'key': 1000, 'frames': [fr(990, 'AAA', 10), bl(1012, 'BBB'), bl(1180, 'BBB'), fr(1260, 'BBB', 20)]}
    nobars = {'i': 32, 'dir': 'ArrowDown', 'sym': 'BBB', 'key': 1000, 'frames': [bl(990, 'AAA'), fr(1012, 'BBB', 20)]}
    gb = [grade_switch(x, {'flips': []}, tfs, exp) for x in (blank1, blank2, nobars)]
    assert 'BLANK' in gb[0]['flags'] and 'BLANK' in gb[1]['flags'], gb[:2]
    assert 'BLANK' not in gb[2]['flags'], gb[2]   # a chart that never had bars before the key is the first paint's case
    assert 'BLANK' not in g[0]['flags']
    assert pct([5, 1, 9, 3], 0.5) == 5 and pct([5, 1, 9, 3], 1) == 9 and pct([], 1) is None
    assert run_base('COV-def-dd-arrows@2') == 'COV-def-dd-arrows' and run_base('COV-MEM50') == 'COV-MEM50'
    assert board_of('COV-zo-m5h1-typed') == 'zo m5h1' and board_of('COV-def-tabs') == 'def tabs' and board_of('COV-MEM50') == 'MEM50'
    # A/B: the side-by-side table carries both sides' numbers and B minus A, and a missing row on one side is '-'
    ga = {'labels': {'build': ['production']}, 'order': [(0, 'P', 'A')], 'expect': exp,
          'rows': {'BOARD def dd': {'switches': 12, 'failed': 1, 'p50': 20, 'p100': 90}, 'P': {'switches': 12, 'failed': 1, 'p50': 20, 'p100': 90}}}
    gb = {'labels': {'build': ['master@abc']}, 'order': [(1, 'P', 'B')], 'expect': exp,
          'rows': {'BOARD def dd': {'switches': 12, 'failed': 0, 'p50': 17, 'p100': 95}}}
    t = ab_table(ga, gb)
    assert 'A = production | B = master@abc' in t and '| BOARD def dd | 12 | 1 | 20 | 90 | 12 | 0 | 17 | 95 | -3 | +5 |' in t, t
    assert '| P | 12 | 1 | 20 | 90 | - | - | - | - | - | - |' in t and 'per pass P AB' in t, t
    hc = http_counts({'allRes': [{'rs': 200}, {'rs': 429}, {'rs': 429}, {'rs': 503}, {'rs': 0}, {}]})
    assert hc == {'429': 2, '503': 1, 'known': 4}, hc
    ph = {'flips': [{'phase': {'key': 1000, 'req': [{'u': '/a', 'call': -5, 'st': 429}, {'u': '/b', 'call': 1, 'st': 503}]}},
                    {'phase': {'key': 2000, 'req': [{'u': '/a', 'call': -1005, 'st': 429}, {'u': '/c', 'call': 1, 'st': 200}]}}]}
    assert http_counts(ph) == {'429': 1, '503': 1, 'known': 3}, http_counts(ph)   # the same /a request seen by two windows: once
    # the ticker rows: only the FIRST switch to a PLANNED ticker is never-used / reused; a second switch to it, an
    # unplanned symbol (the board's SPY) and a record with no plan count as revisit/fixed
    fs = set()
    assert [ticker_class(x, {'AAA', 'BBB'}, {'BBB'}, fs) for x in ('AAA', 'BBB', 'AAA', 'SPY', None)] == ['never-used', 'reused', 'revisit/fixed', 'revisit/fixed', None]
    assert ticker_class('AAA', set(), set(), set()) == 'revisit/fixed'
    import tempfile
    with tempfile.TemporaryDirectory() as td:
        again = {**late, 'i': 9, 'key': 5000, 'frames': [{**f, 't': f['t'] + 4000} for f in late['frames']]}
        for name, sws, ftk in (('COV-def-dd-arrows', [clean], {'list': ['BBB'], 'reused': ['BBB']}),
                               ('COV-def-dd-typed', [late, again], {'list': ['BBB'], 'reused': []}),
                               ('COV-def-dd-old', [late], {})):
            json.dump({'flips': [], 'freshTickers': ftk, 'tf': 'D'}, open(os.path.join(td, name + '.json'), 'w'))
            json.dump(sws, open(os.path.join(td, name + '.jump.json'), 'w'))
        gd = grade_dir(td, {'expect-day': '2026-11-27'})
        ru, nu, rv = (gd['rows'].get('TICKERS ' + k) for k in ('reused', 'never-used', 'revisit/fixed'))
        assert ru and nu and rv and ru['switches'] == 1 and ru['p100'] == 12 and nu['switches'] == 1 and rv['switches'] == 2, gd['rows']
        assert table(gd).index('TICKERS never-used') < table(gd).index('BOARD def dd'), 'the ticker split is not at the top of the table'
        assert 'TICKERS never-used outside-cap' not in gd['rows'] and 'TICKERS reused outside-cap' not in gd['rows'], 'a row for names nobody tagged'
    # (2026-11-28) NO_MOVE: an arrow press whose selected row is the previous press's (the board never moved) fails; a
    # press that moved does not
    with tempfile.TemporaryDirectory() as td:
        stuck = {**clean, 'i': 1, 'key': 3000, 'frames': [{**f, 't': f['t'] + 2000} for f in clean['frames']]}
        moved2 = {**stuck, 'i': 2, 'key': 5000, 'sym': 'CCC', 'frames': [fr(4990, 'BBB', 20), fr(5012, 'CCC', 30), fr(5029, 'CCC', 30)]}
        json.dump({'flips': [], 'freshTickers': {}, 'tf': 'D'}, open(os.path.join(td, 'COV-def-dd-arrows.json'), 'w'))
        json.dump([clean, stuck, moved2], open(os.path.join(td, 'COV-def-dd-arrows.jump.json'), 'w'))
        gm = grade_dir(td, {'expect-day': '2026-11-27'})
        flags_by_press = [r['flags'] for r in sorted(gm['results'], key=lambda r: r.get('press', 0))]
        assert 'NO_MOVE' not in flags_by_press[0] and 'NO_MOVE' in flags_by_press[1] and 'NO_MOVE' not in flags_by_press[2], flags_by_press
        assert gm['rows']['BOARD def dd']['failed'] >= 1, gm['rows']['BOARD def dd']
    # a name from outside the cap universe (the ledger's wide pool) counts in its own row too, beside its never-used row
    with tempfile.TemporaryDirectory() as td:
        json.dump({'flips': [], 'freshTickers': {'list': ['BBB'], 'reused': [], 'wide': ['BBB']}, 'tf': 'D'}, open(os.path.join(td, 'COV-def-dd-arrows.json'), 'w'))
        json.dump([clean], open(os.path.join(td, 'COV-def-dd-arrows.jump.json'), 'w'))
        gw = grade_dir(td, {'expect-day': '2026-11-27'})
        rw = gw['rows']
        assert rw.get('TICKERS never-used outside-cap', {}).get('switches') == 1 and 'TICKERS never-used' not in rw, rw
        assert rw.get('COV-def-dd-arrows outside-cap', {}).get('switches') == 1 and rw.get('BOARD def dd outside-cap', {}).get('switches') == 1, rw
        assert rw.get('COV-def-dd-arrows', {}).get('switches', 0) == 0, 'an outside-cap switch was counted in the cap-universe row' 
    # a dated pass's name that did not exist at the date (rig dateCover.young) is graded apart in ' young-at-date' rows
    with tempfile.TemporaryDirectory() as td:
        json.dump({'flips': [], 'freshTickers': {'list': ['BBB'], 'reused': []}, 'dateCover': {'young': ['BBB'], 'covers': []}, 'tf': 'D'},
                  open(os.path.join(td, 'COV-def-dd-arrows.json'), 'w'))
        json.dump([clean], open(os.path.join(td, 'COV-def-dd-arrows.jump.json'), 'w'))
        ry = grade_dir(td, {'expect-day': '2026-11-27'})['rows']
        assert ry.get('COV-def-dd-arrows young-at-date', {}).get('switches') == 1 and ry.get('COV-def-dd-arrows', {}).get('switches', 0) == 0, ry
    # an A/B pass runs ABBA on the SAME tickers: only its first run (lowest position over both sides) counts as cold
    with tempfile.TemporaryDirectory() as td:
        for side, k, pos in (('A', 1, 0), ('B', 1, 1), ('B', 2, 2), ('A', 2, 3)):
            os.makedirs(os.path.join(td, side), exist_ok=True)
            run = f'COV-def-dd-arrows@{k}'
            json.dump({'flips': [], 'freshTickers': {'list': ['BBB']}, 'tf': 'D'}, open(os.path.join(td, side, run + '.json'), 'w'))
            json.dump([clean], open(os.path.join(td, side, run + '.jump.json'), 'w'))
            json.dump({'pass': 'COV-def-dd-arrows', 'lane': 'L01', 'side': side, 'run': k, 'position': pos, 'exit': 0, 'seconds': 1,
                       'before': {'at': '2026-11-28T08:00:00+00:00'}, 'after': {'at': '2026-11-28T08:00:01+00:00'}},
                      open(os.path.join(td, side, run + '.health.json'), 'w'))
        assert first_runs(os.path.join(td, 'A'), os.path.join(td, 'B')) == {'A': {'COV-def-dd-arrows@1'}, 'B': set()}
        gA, gB = grade_ab(td, {'expect-day': '2026-11-27'})
        assert gA['rows']['TICKERS never-used']['switches'] == 1 and gA['rows']['TICKERS revisit/fixed']['switches'] == 1, gA['rows']
        assert 'TICKERS never-used' not in gB['rows'] and gB['rows']['TICKERS revisit/fixed']['switches'] == 2, gB['rows']
    # both builds per pass, and a FRONT-only deploy is flagged (the API's commit alone would have hidden it)
    with tempfile.TemporaryDirectory() as td:
        hb = {"pass": "P", "exit": 0, "seconds": 80, "session": "x", "deploys": ["front"], "deployDuring": True,
              "before": {"at": "2026-11-28T08:00:00+00:00", "apiCommit": "93b68df463", "webBuild": "271b53f2d2", "webBuildId": "assets/index-A.js"},
              "after": {"at": "2026-11-28T08:01:20+00:00", "apiCommit": "93b68df463", "webBuild": "7ddc3190ad", "webBuildId": "assets/index-B.js"}}
        json.dump(hb, open(os.path.join(td, 'P.health.json'), 'w'))
        tb = table(grade_dir(td, {'expect-day': '2026-11-27'}))
        assert '- P: API 93b68df463 | FRONT 271b53f2d2 -> 7ddc3190ad (assets/index-A.js -> assets/index-B.js) | A DEPLOY LANDED (front)' in tb, tb
    print('grade self-check: ok (NO_MOVE; http 429/503 counted; A/B table; only the first run of an A/B pass cold; API + FRONT builds per pass; reused / never-used split; clean / late / visible change / stale / old-chart tick / late header / no pre-key frame / prefix pair / timeframe presses told apart)')


def main() -> int:
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    opts = dict(a[2:].split('=', 1) for a in sys.argv[1:] if a.startswith('--') and '=' in a)
    flags = {a for a in sys.argv[1:] if a.startswith('--') and '=' not in a}
    if '--self-check' in flags:
        self_check()
        grade_acts.self_check()
        return 0
    if not args:
        print(__doc__)
        return 1
    d = args[0]
    pos = sys.argv[1:]
    cmp_dir = pos[pos.index('--compare') + 1] if '--compare' in pos else opts.get('compare')
    md = pos[pos.index('--md') + 1] if '--md' in pos else opts.get('md')
    if ab_dirs(d):
        ga, gb = grade_ab(d, opts)
        text = ab_table(ga, gb) + '\n\n' + table(ga, None, 'side A') + '\n\n' + table(gb, None, 'side B')
        print(text)
        json.dump({'A': ga['results'], 'B': gb['results']}, open(os.path.join(d, 'grade.json'), 'w', encoding='utf-8'), indent=1, default=str)
        json.dump({k: {kk: vv for kk, vv in g.items() if kk != 'results'} for k, g in (('A', ga), ('B', gb))},
                  open(os.path.join(d, 'summary.json'), 'w', encoding='utf-8'), indent=1, default=str)
        if md:
            open(md, 'w', encoding='utf-8').write(text + '\n')
        return 0
    g = grade_dir(d, opts)
    c = grade_dir(cmp_dir, opts) if cmp_dir else None
    # (2026-11-28) the interaction passes (ACT-*) have their own grader and table (grade_acts.py); a sweep of only
    # those prints no empty switch table
    ga = grade_acts.grade_dir(d)
    text = table(g, c, 'cloud sweep' if cmp_dir else 'sweep') if g['passes'] or not ga['actions'] else ''
    if c:
        text += '\n\n' + table(c, None, f'compared: {cmp_dir}')
    if ga['actions'] or ga['problems']:
        text = (text + '\n\n' if text else '') + grade_acts.table(ga)
        json.dump(ga, open(os.path.join(d, 'acts.json'), 'w', encoding='utf-8'), indent=1, default=str)
    print(text)
    json.dump(g['results'], open(os.path.join(d, 'grade.json'), 'w', encoding='utf-8'), indent=1, default=str)
    json.dump({k: v for k, v in g.items() if k != 'results'}, open(os.path.join(d, 'summary.json'), 'w', encoding='utf-8'), indent=1, default=str)
    if md:
        open(md, 'w', encoding='utf-8').write(text + '\n')
    return 0


if __name__ == '__main__':
    sys.exit(main())

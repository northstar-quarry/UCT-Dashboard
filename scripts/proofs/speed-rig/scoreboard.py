"""The 40 ms scoreboard (ACT-score-*): every member interaction graded against the owner's bar.

(2026-11-30, the owner) EVERY interaction <= 40 ms at p100 (p50 ~15). Each row is one interaction class; each instance is
measured twice and the WORSE of the two is its score:
  INP      input -> next paint: the longest Event Timing entry of that input (entries under 16 ms are not reported by the
           browser; an input with none is counted as < 16 and shown as 16)
  content  input -> the first frame showing what the input asked for (the right symbol on every linked chart with its label
           agreeing, the right timeframe, the popup open / closed, the page's content in place with nothing loading, the
           typed prefix in the dropdown); an instance that never got there inside its cap scores as its cap (a FAIL)
Continuous gestures (hover, pan, zoom, list scroll) score every input event's INP, plus the worst frame gap while moving.
Charts open: navigation start -> every chart drawing its symbol with bars (the new document's clock).
For each FAIL: the top 3 causes inside the failing instances' windows, from the 1 ms CPU profile (self time, source-mapped
when the maps are given) and the LoAF forced style / layout time.

    python -I scoreboard.py <download dir> [--maps=<dir with <side>/assets/*.map>] [--live=<json>] [--md=<out.md>]
    python -I scoreboard.py <download dir> --buffer      (the double buffer's table alone: any passes run with --db-stats=1)

THE DOUBLE BUFFER'S HIT RATE (2026-12-02): for every pass that recorded window.__uctDoubleBuffer (--db-stats=1), per side:
decisions (one per chart per press), flips, full switches, the hit rate, and each refusal reason's count. A list walk is
instant only when it flips, so this is the number beside the milliseconds.

--live: {"label": ..., "values": [ms, ...]} or {"label": ..., "p50": .., "p95": .., "p100": .., "n": ..} for the live
tick receive -> paint row (measured by the live passes, not this one).
"""
import bisect
import collections
import glob
import json
import os
import re
import sys

BAR = 40.0
B64 = {c: i for i, c in enumerate('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/')}


def vlq(seg):
    out, val, shift = [], 0, 0
    for ch in seg:
        d = B64[ch]
        val += (d & 31) << shift
        if d & 32:
            shift += 5
        else:
            out.append(-(val >> 1) if val & 1 else val >> 1)
            val, shift = 0, 0
    return out


class Maps:
    def __init__(self, root):
        self.root, self.cache = root, {}

    def load(self, side, js):
        k = (side, js)
        if k in self.cache:
            return self.cache[k]
        p = os.path.join(self.root or '', side, 'assets', js + '.map') if self.root else ''
        if not p or not os.path.exists(p):
            self.cache[k] = None
            return None
        m = json.load(open(p, encoding='utf-8'))
        lines, src, sl, sc = [], 0, 0, 0
        for line in m['mappings'].split(';'):
            col, segs = 0, []
            for s in line.split(','):
                if not s:
                    continue
                v = vlq(s)
                col += v[0]
                if len(v) >= 4:
                    src += v[1]; sl += v[2]; sc += v[3]
                    segs.append((col, src, sl))
            lines.append(segs)
        self.cache[k] = (lines, m.get('sources') or [])
        return self.cache[k]

    def orig(self, side, url, line, col):
        js = (url or '').split('?')[0].rsplit('/', 1)[-1]
        mp = self.load(side, js) if js else None
        if not mp or line is None or line < 0 or line >= len(mp[0]) or not mp[0][line]:
            return None
        segs = mp[0][line]
        i = bisect.bisect_right([s[0] for s in segs], col) - 1
        if i < 0:
            return None
        s = segs[i]
        return f"{re.sub(r'^(\.\./)+', '', mp[1][s[1]] if s[1] < len(mp[1]) else '?')}:{s[2] + 1}"


def q(xs, p):
    xs = sorted(xs)
    return None if not xs else round(xs[min(len(xs) - 1, int(round(p * (len(xs) - 1))))], 1)


def klass(cls):
    """An instance's row: timeframes, menus and page switches each get their own row by what was asked."""
    if cls.startswith('menu open'):
        return 'menu / modal open'
    return cls


def score_sweep(a):
    """[(class, instance score, inp, content, window(t0, t1), note)] from one 'score sweep' record."""
    ev = a.get('ev') or []
    by_start = sorted(ev, key=lambda e: e['s'])
    starts = [e['s'] for e in by_start]
    out = []
    inps = collections.defaultdict(list)
    for k, ty, ts in a.get('inp') or []:
        inps[k].append((ty, ts))
    frames = a.get('frames') or []
    for C in a.get('rec') or []:
        t0, end = C.get('t0'), C.get('end')
        if t0 is None:
            out.append((klass(C['cls']), None, None, None, None, 'NO INPUT SEEN'))
            continue
        if C.get('cont'):
            # every input event of the gesture: its own Event Timing entry (same start), else < 16
            for ty, ts in inps.get(C['k'], []):
                i = bisect.bisect_left(starts, ts - 0.6)
                d = None
                while i < len(by_start) and by_start[i]['s'] <= ts + 0.6:
                    e = by_start[i]
                    if e['n'] in (ty, 'pointermove' if ty == 'pointermove' else ty, 'mousemove', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'wheel'):
                        d = max(d or 0, e['d'])
                    i += 1
                v = d if d is not None else 16.0
                out.append((klass(C['cls']), v, v, None, (ts, ts + v), None))
            fg = [d for t, d in frames if t0 <= t <= (end or t0)]
            if fg:
                out.append((klass(C['cls']) + ' [worst frame gap]', max(fg), None, None, (t0, end), None))
            continue
        # a discrete input: its interaction's entries (the input's own start, and its interactionId's siblings)
        i = bisect.bisect_left(starts, t0 - 0.6)
        ids, inp = set(), None
        while i < len(by_start) and by_start[i]['s'] <= t0 + 0.6:
            e = by_start[i]
            inp = max(inp or 0, e['d'])
            if e.get('id'):
                ids.add(e['id'])
            i += 1
        for e in ev:
            if e.get('id') and e['id'] in ids:
                inp = max(inp or 0, e['d'])
        inp = inp if inp is not None else 16.0
        content = None
        note = None
        if C.get('want'):
            if C.get('hit') is not None:
                content = round(C['hit'] - t0, 1)
            else:
                content = round((end or t0) - t0, 1)
                note = 'NEVER CORRECT inside the cap'
        v = max(inp, content if content is not None else 0)
        out.append((klass(C['cls']), v, inp, content, (t0, t0 + v), note))
    return out


def is_library(url):
    """A third-party library's script (a built vendor chunk, or node_modules in a dev / source-mapped url)."""
    u = (url or '').replace(chr(92), '/')
    return u.rsplit('/', 1)[-1].startswith('vendor-') or '/node_modules/' in u


def profile_base(prof, prof_at, mark=None):
    """performance.now() at profile.startTime. With the rig's clock mark (interactions.mjs `profMark`: the page time a busy
    function named __rigClockMark started, right after Profiler.start), the mark's first sample fixes it to the sampling
    interval; else the midpoint of the reads either side of Profiler.start (off by up to half their gap: 800 ms on the
    9-chart board, 2026-12-01)."""
    if mark is not None and prof:
        nodes = {n['id']: n for n in prof['nodes']}
        t = 0
        for sid, dt in zip(prof.get('samples') or [], prof.get('timeDeltas') or []):
            t += dt
            nd = nodes.get(sid)
            if nd and nd['callFrame'].get('functionName') == '__rigClockMark':
                return mark - t / 1000.0
    return (prof_at[0] + prof_at[1]) / 2.0 if prof_at else None


def profile_causes(prof, prof_at, windows, maps, side, top=3, mark=None):
    """Top `top` self-time locations of the CPU profile inside the windows (page clock)."""
    if not prof or not windows or not prof_at:
        return []
    base = profile_base(prof, prof_at, mark)      # performance.now() at profile.startTime
    nodes = {n['id']: n for n in prof['nodes']}
    parent = {c: n['id'] for n in prof['nodes'] for c in (n.get('children') or [])}

    def chain(nid):
        while nid is not None:
            yield nodes[nid]
            nid = parent.get(nid)
    t = prof['startTime']
    ws = sorted(windows)
    agg = collections.Counter()
    for sid, dt in zip(prof.get('samples') or [], prof.get('timeDeltas') or []):
        t += dt
        pt = base + (t - prof['startTime']) / 1000.0
        j = bisect.bisect_right([w[0] for w in ws], pt) - 1
        if j < 0 or pt > ws[j][1]:
            continue
        nd = nodes.get(sid)
        if not nd:
            continue
        cf = nd['callFrame']
        fn = cf.get('functionName') or '(anonymous)'
        if fn in ('(idle)', '(root)', '(program)'):   # (program): the browser's own native work, not attributable
            continue
        # the measuring rig's own page scripts (sourceURL rig-probe.js): its cost, reported apart, never a product cause. ONLY
        # when the rig's code is the nearest script frame: the rig's rAF / fetch / canvas wrappers also sit BELOW product
        # callbacks, and that work is the product's
        # (2026-12-01, scoreboard v3: 'LWC bm 294 ms' in the arrow windows was ALL under rig-probe.js, the sampler's per-frame
        # series.data() copy, charged to the product because the nearest script frame was the library's) a library frame
        # (a vendor chunk, node_modules) is transparent: the nearest APP or RIG frame decides
        near = next((x for x in chain(sid) if x['callFrame'].get('url') and not is_library(x['callFrame'].get('url'))), None)
        if near is not None and 'rig-probe' in (near['callFrame'].get('url') or ''):
            agg[('(the rig probe itself)', '')] += dt / 1000.0
            continue
        if fn == '(garbage collector)':
            agg[(fn, '')] += dt / 1000.0
            continue
        # a native frame (no url): named by its nearest script caller
        js = next((x for x in chain(sid) if x['callFrame'].get('url')), None)
        jcf = js['callFrame'] if js else cf
        loc = maps.orig(side, jcf.get('url'), jcf.get('lineNumber'), jcf.get('columnNumber')) or ((jcf.get('url') or '').rsplit('/', 1)[-1][:40] + (f":{jcf.get('lineNumber')}" if jcf.get('url') else ''))
        name = fn if cf.get('url') or not js else f"{fn} <- {jcf.get('functionName') or '(anonymous)'}"
        agg[(name, loc)] += dt / 1000.0
    return [(round(v), fn, loc) for (fn, loc), v in agg.most_common(top)]


def loaf_style(loaf, windows):
    """Forced style + layout ms of LoAF scripts inside the windows, and the scripts that forced the most."""
    tot, by = 0, collections.Counter()
    for lf in loaf or []:
        for s in lf.get('scripts') or []:
            if any(w0 - 1 <= s['s'] <= w1 for w0, w1 in windows) and s.get('fs'):
                tot += s['fs']
                by[(s.get('fn') or s.get('inv') or '?', (s.get('src') or '').rsplit('/', 1)[-1])] += s['fs']
    return tot, by.most_common(2)


def buffer_rows(root):
    """[(side, pass, runs, decisions, flips, switches, hit %, {reason: n})] over every pass JSON under `root` that recorded
    the double buffer (`dbPass.present`), the repeats of a pass summed, sorted by pass then side."""
    acc = {}
    for f in sorted(glob.glob(os.path.join(root, '**', '*.json'), recursive=True)):
        if f.endswith('.act.json') or f.endswith('.jump.json'):
            continue
        try:
            j = json.load(open(f, encoding='utf-8'))
        except (OSError, ValueError):
            continue
        db = j.get('dbPass') if isinstance(j, dict) else None
        if not isinstance(db, dict) or not db.get('present'):
            continue
        side = os.path.basename(os.path.dirname(f))
        name = re.sub(r'@\d+$', '', os.path.basename(f)[:-len('.json')])
        a = acc.setdefault((name, side), {'runs': 0, 'flips': 0, 'switches': 0, 'why': collections.Counter()})
        a['runs'] += 1
        a['flips'] += int(db.get('flips') or 0)
        a['switches'] += int(db.get('switches') or 0)
        for k, v in (db.get('why') or {}).items():
            if k != 'flip' and v:
                a['why'][k] += int(v)
    rows = []
    for (name, side), a in sorted(acc.items()):
        n = a['flips'] + a['switches']
        rows.append((side, name, a['runs'], n, a['flips'], a['switches'], round(100.0 * a['flips'] / n, 1) if n else None, dict(sorted(a['why'].items(), key=lambda kv: (-kv[1], kv[0])))))
    return rows


def buffer_table(root):
    """The markdown lines of the double buffer's table ([] when no pass recorded it)."""
    rows = buffer_rows(root)
    if not rows:
        return []
    out = ['## Double buffer: flips and full switches', '',
           'One decision per chart per press. A full switch is a press the hidden layer could not show; its reason is counted.', '',
           '| pass | side | runs | decisions | flips | full switches | hit rate | reasons |', '|---|---|---|---|---|---|---|---|']
    for side, name, runs, n, flips, switches, rate, why in rows:
        out.append(f"| {name} | {side} | {runs} | {n} | {flips} | {switches} | {'-' if rate is None else f'{rate}%'} | {', '.join(f'{k} {v}' for k, v in why.items()) or '-'} |")
    out.append('')
    return out


def main():
    if '--buffer' in sys.argv:
        root = [a for a in sys.argv[1:] if not a.startswith('--')][0]
        lines = buffer_table(root)
        print('\n'.join(lines) if lines else 'no pass recorded the double buffer (run with --db-stats=1)')
        return
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    opts = dict(a[2:].split('=', 1) for a in sys.argv[1:] if a.startswith('--') and '=' in a)
    root = args[0]
    maps = Maps(opts.get('maps'))
    # --maps-side=A: an A/A run builds one front end (maps-A.tar) that both sides serve
    map_side = opts.get('maps-side')
    rows = collections.defaultdict(list)       # class -> [(score, inp, content, window, note, side, run)]
    sweeps = []
    for f in sorted(glob.glob(os.path.join(root, '**', 'ACT-score*.act.json'), recursive=True)):
        side = os.path.basename(os.path.dirname(f))
        recs = json.load(open(f, encoding='utf-8'))
        for a in recs:
            if a.get('kind') != 'score':
                continue
            if a.get('sub') == 'score sweep':
                prof_f = f[:-len('.act.json')] + '.score.cpuprofile'
                prof = json.load(open(prof_f, encoding='utf-8')) if os.path.exists(prof_f) else None
                sweeps.append((f, side, a, prof))
                for cls, v, inp, content, win, note in score_sweep(a):
                    rows[cls].append((v, inp, content, win, note, len(sweeps) - 1))
            elif str(a.get('sub', '')).startswith('open:'):
                cls = 'Charts open: cold' if a.get('cold') else 'Charts open: warm reload'
                v = a.get('hit')
                rows[cls].append((v if v is not None else 30000.0, None, v, None, None if v is not None else 'NEVER DREW', None))
    live = None
    if opts.get('live'):
        live = json.load(open(opts['live'], encoding='utf-8'))
    order = ['flip: arrow', 'flip: watchlist click', 'flip: typed + Enter', 'search keystroke']
    order += sorted(k for k in rows if k.startswith('tf: '))
    order += ['crosshair hover', 'crosshair hover [worst frame gap]', 'pan (drag)', 'pan (drag) [worst frame gap]', 'zoom (wheel)',
              'zoom (wheel) [worst frame gap]', 'watchlist scroll', 'watchlist scroll [worst frame gap]', 'menu / modal open', 'menu close (Escape)']
    order += [k for k in rows if k.startswith('page: ')]
    order += ['Charts open: warm reload', 'Charts open: cold']
    order += [k for k in rows if k not in order]
    lines = ['| interaction | n | p50 | p95 | p100 | vs 40 ms | INP p100 | content p100 | never correct |', '|---|---|---|---|---|---|---|---|---|']
    fails = []
    for cls in order:
        xs = rows.get(cls)
        if not xs:
            continue
        sc = [x[0] for x in xs if x[0] is not None]
        p50, p95, p100 = q(sc, .5), q(sc, .95), q(sc, 1.0)
        inps = [x[1] for x in xs if x[1] is not None]
        cons = [x[2] for x in xs if x[2] is not None]
        never = sum(1 for x in xs if x[4])
        ok = p100 is not None and p100 <= BAR and not never
        lines.append(f"| {cls} | {len(xs)} | {p50} | {p95} | {p100} | {'PASS' if ok else 'FAIL'} | {q(inps, 1.0) if inps else '-'} | {q(cons, 1.0) if cons else '-'} | {never or ''} |")
        if not ok:
            fails.append(cls)
    if live:
        v = live.get('values')
        p50, p95, p100, n = (q(v, .5), q(v, .95), q(v, 1.0), len(v)) if v else (live.get('p50'), live.get('p95'), live.get('p100'), live.get('n'))
        lines.append(f"| live tick receive -> paint ({live.get('label', '')}) | {n} | {p50} | {p95} | {p100} | {'PASS' if p100 is not None and p100 <= BAR else 'FAIL'} | - | - | |")
    out = ['## The 40 ms scoreboard', '', f'Bar: every interaction <= {int(BAR)} ms at p100 (p50 target ~15). Score = the worse of INP (input -> next paint) and input -> content-correct paint.', ''] + lines
    out += ['', '## FAIL causes (top 3 per row, inside the failing instances\' windows)', '']
    for cls in fails:
        xs = rows[cls]
        bad = [x for x in xs if x[0] is None or x[0] > BAR or x[4]]
        out.append(f"### {cls}: {len(bad)} of {len(xs)} over {int(BAR)} ms" + (f" ({sum(1 for x in xs if x[4])} never correct)" if any(x[4] for x in xs) else ''))
        if cls.startswith('Charts open'):
            out.append('- (the open is profiled by LoAF only; see the open records)')
            out.append('')
            continue
        by_sweep = collections.defaultdict(list)
        for x in bad:
            if x[3] and x[5] is not None:
                by_sweep[x[5]].append(x[3])
        causes = collections.Counter()
        style = 0
        stl = collections.Counter()
        for si, wins in by_sweep.items():
            f, side, a, prof = sweeps[si]
            for ms, fn, loc in profile_causes(prof, a.get('profAt'), wins, maps, map_side or side, top=12, mark=a.get('profMark')):
                causes[(fn, loc)] += ms
            t, by = loaf_style(a.get('loaf'), wins)
            style += t
            for k2, v2 in by:
                stl[k2] += v2
        rig = causes.pop(('(the rig probe itself)', ''), 0)
        for (fn, loc), ms in causes.most_common(3):
            out.append(f"- {ms} ms self: `{fn}` {loc}")
        if rig:
            out.append(f"- (measurement overhead, not a cause: the rig's own probe {rig} ms in these windows)")
        if style:
            out.append(f"- forced style/layout in LoAF scripts: {style} ms (most: {', '.join(f'{a} {b} {v} ms' for (a, b), v in stl.most_common(2))})")
        worst = sorted(bad, key=lambda x: -(x[0] or 0))[:3]
        out.append('- worst instances: ' + '; '.join(f"{x[0]} ms (INP {x[1]}, content {x[2]}{', ' + x[4] if x[4] else ''})" for x in worst))
        out.append('')
    out.extend(buffer_table(root))
    text = '\n'.join(out) + '\n'
    print(text)
    if opts.get('md'):
        tmp = opts['md'] + '.tmp'
        open(tmp, 'w', encoding='utf-8').write(text)
        os.replace(tmp, opts['md'])


def self_check():
    # an arrow flip: input at 100, Event Timing 24 ms, content at 152 -> score 52 (content wins); a keystroke with no entry -> 16
    a = {'ev': [{'n': 'keydown', 's': 100.0, 'd': 24, 'id': 7}, {'n': 'keyup', 's': 130.0, 'd': 40, 'id': 7}],
         'rec': [{'k': 0, 'cls': 'flip: arrow', 'want': {'kind': 'sym'}, 't0': 100.0, 'hit': 152.0, 'end': 600.0},
                 {'k': 1, 'cls': 'search keystroke', 'want': {'kind': 'text'}, 't0': 700.0, 'hit': 712.0, 'end': 900.0},
                 {'k': 2, 'cls': 'tf: 5m', 'want': {'kind': 'tf'}, 't0': 1000.0, 'hit': None, 'end': 6000.0},
                 {'k': 3, 'cls': 'crosshair hover', 'cont': True, 't0': 7000.0, 'end': 7100.0}],
         'inp': [[3, 'pointermove', 7000.0], [3, 'pointermove', 7016.0]], 'frames': [[7010.0, 16.7], [7050.0, 40.0]]}
    r = score_sweep(a)
    assert r[0][:4] == ('flip: arrow', 52.0, 40, 52.0), r[0]          # keyup's 40 joins by interactionId
    assert r[1][1] == 16.0 and r[1][3] == 12.0, r[1]
    assert r[2][5] == 'NEVER CORRECT inside the cap' and r[2][1] == 5000.0, r[2]
    assert [x[1] for x in r[3:5]] == [16.0, 16.0] and r[5][0].endswith('[worst frame gap]') and r[5][1] == 40.0, r[3:]
    prof = {'nodes': [{'id': 1, 'callFrame': {'functionName': 'hot', 'url': '', 'lineNumber': 0, 'columnNumber': 0}}], 'startTime': 0,
            'samples': [1, 1, 1], 'timeDeltas': [1000, 1000, 50000]}
    c = profile_causes(prof, [99.0, 101.0], [(100.5, 103.0)], Maps(None), 'B')
    assert c and c[0][1] == 'hot' and c[0][0] == 2, c                  # the third sample (at +52 ms) is outside the window
    # a library frame under the rig's probe is the rig's cost; the same library frame under an app frame is the product's
    def lib_prof(caller_url):
        return {'nodes': [{'id': 1, 'callFrame': {'functionName': '(root)', 'url': '', 'lineNumber': 0, 'columnNumber': 0}, 'children': [2]},
                          {'id': 2, 'callFrame': {'functionName': 'caller', 'url': caller_url, 'lineNumber': 0, 'columnNumber': 0}, 'children': [3]},
                          {'id': 3, 'callFrame': {'functionName': 'bm', 'url': 'https://x/assets/vendor-charts-abc.js', 'lineNumber': 0, 'columnNumber': 0}}],
                'startTime': 0, 'samples': [3, 3], 'timeDeltas': [1000, 1000]}
    c = profile_causes(lib_prof('rig-probe.js'), [99.0, 101.0], [(100.5, 103.0)], Maps(None), 'B')
    assert c and c[0][1] == '(the rig probe itself)', c
    c = profile_causes(lib_prof('https://x/assets/StockChart-abc.js'), [99.0, 101.0], [(100.5, 103.0)], Maps(None), 'B')
    assert c and c[0][1] == 'bm', c
    # the clock mark: a sample of __rigClockMark 5 ms into the profile, the mark's page time 1000 -> base 995, whatever the
    # reads around Profiler.start say (their midpoint, 1500, would put the sample 500 ms late)
    mk = {'nodes': [{'id': 1, 'callFrame': {'functionName': '(root)', 'url': '', 'lineNumber': 0, 'columnNumber': 0}, 'children': [2]},
                    {'id': 2, 'callFrame': {'functionName': '__rigClockMark', 'url': 'rig-probe.js', 'lineNumber': 0, 'columnNumber': 0}}],
          'startTime': 0, 'samples': [1, 2], 'timeDeltas': [4000, 1000]}
    assert profile_base(mk, [1000.0, 2000.0], 1000.0) == 995.0, profile_base(mk, [1000.0, 2000.0], 1000.0)
    assert profile_base(mk, [1000.0, 2000.0]) == 1500.0
    # the double buffer's table: repeats of a pass summed per side, 'flip' never a reason, a pass without the record left out
    import tempfile
    with tempfile.TemporaryDirectory() as d:
        def put(side, name, body):
            os.makedirs(os.path.join(d, 'L01', side), exist_ok=True)
            json.dump(body, open(os.path.join(d, 'L01', side, name), 'w', encoding='utf-8'))
        put('A', 'ACT-walk@1.json', {'dbPass': {'present': True, 'flips': 3, 'switches': 1, 'why': {'flip': 3, 'stale': 1}}})
        put('A', 'ACT-walk@2.json', {'dbPass': {'present': True, 'flips': 1, 'switches': 3, 'why': {'flip': 1, 'stale': 1, 'no-front': 2}}})
        put('B', 'ACT-walk@1.json', {'dbPass': {'present': True, 'flips': 4, 'switches': 0, 'why': {'flip': 4}}})
        put('B', 'ACT-other@1.json', {'dbPass': {'present': False, 'flips': 0, 'switches': 0, 'why': {}}})
        put('B', 'ACT-walk@1.act.json', [{'dbPass': {'present': True}}])
        put('B', 'ACT-none@1.json', {'flips': []})
        got = buffer_rows(d)
        assert got == [('A', 'ACT-walk', 2, 8, 4, 4, 50.0, {'no-front': 2, 'stale': 2}), ('B', 'ACT-walk', 1, 4, 4, 0, 100.0, {})], got
        t = buffer_table(d)
        assert '| ACT-walk | A | 2 | 8 | 4 | 4 | 50.0% | no-front 2, stale 2 |' in t and '| ACT-walk | B | 1 | 4 | 4 | 0 | 100.0% | - |' in t, t
    with tempfile.TemporaryDirectory() as d:
        assert buffer_table(d) == []
    print('scoreboard self-check: ok (the double buffer table; content beats INP, interactionId siblings, < 16 default, never-correct scores its cap, gesture events, frame gap, profile windowing, a library frame under the rig probe is the rig cost, the clock mark fixes the profile base)')


if __name__ == '__main__':
    if '--self-check' in sys.argv:
        self_check()
    else:
        main()

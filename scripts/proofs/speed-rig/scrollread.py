"""The scrolled-back roll check (ACT-live* with --live-scroll=back|edge; #3497).

At every bucket roll (a chart's newestIndex grows by d bars), the visible logical range on the SAME frame against the frame
before it:
  back   (the view scrolled toward older bars): the view must NOT move: |delta from|, |delta to| <= 0.01 bar -> HELD, else MOVED
  edge   (the view at the newest bar): the view moves by exactly d: |delta - d| <= 0.01 on both ends -> FOLLOWED, else WRONG
Any change of the range between rolls (no newestIndex change) is a DRIFT, counted apart (a pan the rig did not make).

    python -I scrollread.py <download dir> [--pass REGEX]
"""
import glob
import json
import os
import re
import sys


def check(rows, mode, follow_ms=250):
    """rows: [t, id, ni, from, to] in order -> {id: {'rolls', 'ok', 'bad', 'drift', 'lagMs'}}. A roll is judged on the range
    `follow_ms` after it (or just before the next roll), against the range on the frame before it: the view may follow a
    frame later (run 46670016088: the edge chart's range moved one bar exactly one frame, 10-15 ms, after newestIndex grew);
    that delay is recorded per roll (lagMs) and is no failure. A range change with no roll near it is DRIFT."""
    out = {}
    by = {}
    for r in rows:
        by.setdefault(r[1], []).append(r)
    for cid, rs in by.items():
        o = out.setdefault(cid, {'rolls': 0, 'ok': 0, 'bad': [], 'drift': 0, 'lagMs': []})
        rolls = [k for k in range(1, len(rs)) if None not in rs[k][2:] and None not in rs[k - 1][2:] and rs[k][2] > rs[k - 1][2]]
        claimed = set()
        for n, k in enumerate(rolls):
            t0, ni0, f0, to0 = rs[k - 1][0], rs[k - 1][2], rs[k - 1][3], rs[k - 1][4]
            d = rs[k][2] - ni0
            end = rs[rolls[n + 1]][0] if n + 1 < len(rolls) else float('inf')
            last = k
            for m in range(k, len(rs)):
                if rs[m][0] > min(rs[k][0] + follow_ms, end - 1):
                    break
                last = m
                claimed.add(m)
            f1, to1 = rs[last][3], rs[last][4]
            want = 0 if mode == 'back' else d
            o['rolls'] += 1
            moved = [m for m in range(k, last + 1) if abs(rs[m][3] - f0) > 0.01]
            if moved:
                o['lagMs'].append(round(rs[moved[0]][0] - rs[k][0]))
            if abs((f1 - f0) - want) <= 0.01 and abs((to1 - to0) - want) <= 0.01:
                o['ok'] += 1
            elif len(o['bad']) < 8:
                o['bad'].append({'t': rs[k][0], 'ni': [ni0, rs[k][2]], 'from': [round(f0, 3), round(f1, 3)], 'to': [round(to0, 3), round(to1, 3)]})
        for k in range(1, len(rs)):
            if k in claimed or None in rs[k][2:] or None in rs[k - 1][2:]:
                continue
            if rs[k][2] == rs[k - 1][2] and (abs(rs[k][3] - rs[k - 1][3]) > 0.01 or abs(rs[k][4] - rs[k - 1][4]) > 0.01):
                o['drift'] += 1
    return out


def main():
    root = sys.argv[1]
    pre = re.compile(sys.argv[sys.argv.index('--pass') + 1]) if '--pass' in sys.argv else None
    for f in sorted(glob.glob(os.path.join(root, '**', 'ACT-l*.act.json'), recursive=True)):
        name = os.path.basename(f)
        if pre and not pre.search(name):
            continue
        meta_f = f[:-len('.act.json')] + '.json'
        mode = None
        if os.path.exists(meta_f):
            m = json.load(open(meta_f, encoding='utf-8'))
            mode = ((m.get('acts') or {}).get('liveScroll') or {}).get('mode')
        rows = [r for a in json.load(open(f, encoding='utf-8')) for r in (a.get('scroll') or [])]
        if not rows or not mode:
            continue
        res = {}
        for cid in sorted({r[1] for r in rows}):
            m = mode if (mode == 'edge' or cid == 'flip-chart') else 'edge'   # 'back' scrolls the first chart only
            res[cid] = dict(check([r for r in rows if r[1] == cid], m)[cid], mode=m)
        for cid, o in res.items():
            mode_c = o['mode']
            verdict = 'PASS' if o['rolls'] and o['ok'] == o['rolls'] and not o['drift'] else ('NO ROLL SEEN' if not o['rolls'] else 'FAIL')
            print(f"{name} [{mode_c}] {cid}: rolls {o['rolls']}, {'held' if mode_c == 'back' else 'followed by exactly the new bars'} {o['ok']}, drift {o['drift']}, follow lag ms {sorted(o['lagMs'])} -> {verdict}"
                  + (f"; first bad {o['bad'][:3]}" if o['bad'] else ''))


def self_check():
    # back: a roll that leaves the range is HELD; a roll that drags it along is MOVED
    r = check([[0, 'c', 100, 50.0, 80.0], [10, 'c', 101, 50.0, 80.0], [20, 'c', 102, 51.0, 81.0]], 'back')
    assert r['c']['rolls'] == 2 and r['c']['ok'] == 1 and len(r['c']['bad']) == 1, r
    # edge: exactly one bar per roll; two bars on a 2-bar roll; half a bar is WRONG
    e = check([[0, 'c', 100, 70.0, 100.5], [10, 'c', 101, 71.0, 101.5], [20, 'c', 103, 73.0, 103.5], [30, 'c', 104, 73.5, 104.0]], 'edge')
    assert e['c']['rolls'] == 3 and e['c']['ok'] == 2, e
    d = check([[0, 'c', 100, 50.0, 80.0], [10, 'c', 100, 49.0, 79.0]], 'back')
    assert d['c']['drift'] == 1 and d['c']['rolls'] == 0, d
    lag = check([[0, 'c', 100, 70.0, 100.5], [10, 'c', 101, 70.0, 100.5], [22, 'c', 101, 71.0, 101.5]], 'edge')
    assert lag['c']['ok'] == 1 and lag['c']['lagMs'] == [12] and lag['c']['drift'] == 0, lag
    stuck = check([[0, 'c', 100, 70.0, 100.5], [10, 'c', 101, 70.0, 100.5], [600, 'c', 101, 71.0, 101.5]], 'edge')
    assert stuck['c']['ok'] == 0 and stuck['c']['drift'] == 1, stuck
    print('scrollread self-check: ok (held / moved, exactly-d follow, drift apart)')


if __name__ == '__main__':
    self_check() if '--self-check' in sys.argv else main()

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


def check(rows, mode):
    """rows: [t, id, ni, from, to] in order. -> {id: {'rolls', 'ok', 'bad': [...], 'drift'}}"""
    out = {}
    prev = {}
    for t, cid, ni, f, to in rows:
        o = out.setdefault(cid, {'rolls': 0, 'ok': 0, 'bad': [], 'drift': 0})
        p = prev.get(cid)
        prev[cid] = (t, ni, f, to)
        if p is None or None in (ni, f, to, p[1], p[2], p[3]):
            continue
        d = ni - p[1]
        df, dt = f - p[2], to - p[3]
        if d > 0:
            o['rolls'] += 1
            want = 0 if mode == 'back' else d
            if abs(df - want) <= 0.01 and abs(dt - want) <= 0.01:
                o['ok'] += 1
            elif len(o['bad']) < 8:
                o['bad'].append({'t': t, 'ni': [p[1], ni], 'from': [round(p[2], 3), round(f, 3)], 'to': [round(p[3], 3), round(to, 3)]})
        elif d == 0 and (abs(df) > 0.01 or abs(dt) > 0.01):
            o['drift'] += 1
    return out


def main():
    root = sys.argv[1]
    pre = re.compile(sys.argv[sys.argv.index('--pass') + 1]) if '--pass' in sys.argv else None
    for f in sorted(glob.glob(os.path.join(root, '**', 'ACT-live*.act.json'), recursive=True)):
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
        res = check(rows, mode)
        for cid, o in res.items():
            verdict = 'PASS' if o['rolls'] and o['ok'] == o['rolls'] and not o['drift'] else ('NO ROLL SEEN' if not o['rolls'] else 'FAIL')
            print(f"{name} [{mode}] {cid}: rolls {o['rolls']}, {'held' if mode == 'back' else 'followed by exactly the new bars'} {o['ok']}, drift {o['drift']} -> {verdict}"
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
    print('scrollread self-check: ok (held / moved, exactly-d follow, drift apart)')


if __name__ == '__main__':
    self_check() if '--self-check' in sys.argv else main()

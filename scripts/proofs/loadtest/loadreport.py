"""The load test's per-step tables, from every shard's output (loadgen.mjs) and the PC-side monitor (monitor.py).

    python -I loadreport.py <download dir> [--monitor=<monitor.jsonl>] [--steps=50,150,300,500] [--md=<out.md>]

Per step: requests, the 5xx / 429 / error rate, p50 / p95 / p99 by endpoint class (client side, to the last byte) and the
server's own `Server-Timing` total where it sent one; the edge route mix (X-Bars-Edge) of /api/bars; the streams (connects,
refusals at capacity and where they began, event age: receive - server sent_ms, receive - ingest_ms); the monitor's
service readings over the step (bars-api cpu / rss / threads, stream-edge counters, write-lock waits, leader latency).
"""
import collections
import glob
import gzip
import json
import os
import re
import sys


def q(xs, p):
    xs = sorted(x for x in xs if x is not None)
    return None if not xs else xs[min(len(xs) - 1, int(round(p * (len(xs) - 1))))]


def lines(path):
    op = gzip.open if path.endswith('.gz') else open
    with op(path, 'rt', encoding='utf-8') as f:
        for ln in f:
            ln = ln.strip()
            if ln:
                try:
                    yield json.loads(ln)
                except ValueError:
                    pass


def srv_total(st):
    """The server's own time from a Server-Timing header: the largest dur (app= or the bars total), ms."""
    if not st:
        return None
    durs = [float(m) for m in re.findall(r'dur=([0-9.]+)', st)]
    m = re.findall(r'(?:^|,)\s*(?:app|bars)[^,]*?=([0-9.]+)', st)
    vals = durs + [float(x) for x in m]
    return max(vals) if vals else None


def st_parts(st):
    """Server-Timing as {component: ms}: `name;desc="x";dur=y` (named name[desc]) and the bars route's packed
    `bars(kind)=x,pre_sqlite=y` form. As the server sent it: an edge-cached answer carries the ORIGIN's timing from when
    it was built, not this request's."""
    out = {}
    for part in (st or '').split(','):
        part = part.strip()
        m = re.match(r'^([A-Za-z_][\w\-]*(?:\([^)]*\))?)\s*(.*)$', part) if part else None
        if not m:
            continue
        name, rest = m.group(1), m.group(2)
        d = re.search(r'desc="?([^";]+)"?', rest)
        v = re.search(r'dur=([0-9.]+)', rest) or re.match(r'^=([0-9.]+)', rest)
        if v:
            out[name + (f'[{d.group(1)}]' if d else '')] = float(v.group(1))
    return out


def breakdown(recs, eps):
    """Per endpoint: client ttfb / total p50 and p95, the edge route mix, each Server-Timing component's p50 / p95 (ms)."""
    res = []
    for ep in eps:
        xs = [r for r in recs if r.get('ep') == ep]
        if not xs:
            continue
        comp = collections.defaultdict(list)
        for r in xs:
            for k, v in st_parts(r.get('srv')).items():
                comp[k].append(v)
        edge = collections.Counter(r.get('edge') or '-' for r in xs)
        res.append(f"- {ep}: n {len(xs)}, client ttfb p50 {q([r.get('ttfb') for r in xs], .5)} p95 {q([r.get('ttfb') for r in xs], .95)}, "
                   f"total p50 {q([r.get('ms') for r in xs], .5)} p95 {q([r.get('ms') for r in xs], .95)} ms; edge {dict(edge)}; server-timing: "
                   + ', '.join(f"{k} p50 {q(v, .5)} p95 {q(v, .95)}" for k, v in sorted(comp.items(), key=lambda kv: -(q(kv[1], .95) or 0))[:8]))
    return res


def main():
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    opts = dict(a[2:].split('=', 1) for a in sys.argv[1:] if a.startswith('--') and '=' in a)
    root = args[0]
    steps = [int(x) for x in opts.get('steps', '50,150,300,500').split(',')]
    req = collections.defaultdict(lambda: collections.defaultdict(list))   # step -> ep -> [rec]
    allstep = collections.defaultdict(list)
    for f in glob.glob(os.path.join(root, '**', 'requests.jsonl*'), recursive=True):
        for r in lines(f):
            s = r.get('step', -1)
            req[s][r.get('ep')].append(r)
            allstep[s].append(r)
    streams = collections.defaultdict(list)
    for f in glob.glob(os.path.join(root, '**', 'streams.jsonl*'), recursive=True):
        for r in lines(f):
            streams[r.get('step', -1)].append(r)
    aborts = [json.load(open(f, encoding='utf-8')) for f in glob.glob(os.path.join(root, '**', 'abort.json'), recursive=True)]
    mon = list(lines(opts['monitor'])) if opts.get('monitor') and os.path.exists(opts['monitor']) else []
    out = ['## The 500-member load test', '']
    if aborts:
        out += ['**ABORTED**: ' + '; '.join(f"{a.get('at')} step {a.get('step')}: {a.get('reason')}" for a in aborts), '']
    for s in sorted(k for k in allstep if k is not None and k >= 0):
        rs = allstep[s]
        n = len(rs)
        e5 = sum(1 for r in rs if (r.get('st') or 0) >= 500 or r.get('err'))
        e429 = sum(1 for r in rs if r.get('st') == 429)
        t0, t1 = min(r['t'] for r in rs), max(r['t'] for r in rs)
        out.append(f"### step {s}: {steps[s] if s < len(steps) else '?'} members")
        out.append(f"{n} requests over {round((t1 - t0) / 1000)} s ({round(n / max(1, (t1 - t0) / 1000), 1)} req/s); 5xx+errors {e5} ({round(100 * e5 / max(1, n), 2)}%), 429 {e429} ({round(100 * e429 / max(1, n), 2)}%)")
        isdata = lambda ep: bool(re.match(r'^(bars|hist|stream|poll:bars-tail)', str(ep or '')))  # noqa: E731 (loadgen's isData)
        out.append(f"data path (bars, hist, stream connects) p95 {q([r.get('ms') for r in rs if isdata(r.get('ep'))], .95)} ms; web p95 {q([r.get('ms') for r in rs if not isdata(r.get('ep'))], .95)} ms")
        # the join burst (a member's first 30 s: j = 1) apart from steady state
        for lab, jj in (('steady', 0), ('joining', 1)):
            sub = [r for r in rs if (r.get('j') or 0) == jj]
            if sub:
                out.append(f"  {lab}: {len(sub)} requests; data p95 {q([r.get('ms') for r in sub if isdata(r.get('ep'))], .95)} ms; web p50 {q([r.get('ms') for r in sub if not isdata(r.get('ep'))], .5)} p95 {q([r.get('ms') for r in sub if not isdata(r.get('ep'))], .95)} ms")
        out.append('')
        out.append('| endpoint | n | p50 | p95 | p99 | server p95 | 5xx/err | 429 | statuses |')
        out.append('|---|---|---|---|---|---|---|---|---|')
        for ep, xs in sorted(req[s].items(), key=lambda kv: -len(kv[1])):
            ms = [x.get('ms') for x in xs]
            srv = [srv_total(x.get('srv')) for x in xs]
            sts = collections.Counter(str(x.get('st') or x.get('err')) for x in xs)
            out.append(f"| {ep} | {len(xs)} | {q(ms, .5)} | {q(ms, .95)} | {q(ms, .99)} | {q(srv, .95)} | {sum(1 for x in xs if (x.get('st') or 0) >= 500 or x.get('err'))} | {sum(1 for x in xs if x.get('st') == 429)} | {', '.join(f'{k}:{v}' for k, v in sts.most_common(4))} |")
        edge = collections.Counter((x.get('edge') or '-') for ep, xs in req[s].items() if ep.startswith('bars:') for x in xs)
        if edge:
            out.append('')
            out.append('/api/bars edge routes: ' + ', '.join(f'{k} {v}' for k, v in edge.most_common()))
        st = streams.get(s, [])
        for kind in ('bars', 'prices'):
            sk = [x for x in st if x.get('kind') == kind]
            if not sk:
                continue
            con = sum(1 for x in sk if x['ev'] == 'connect')
            ref = [x for x in sk if x['ev'] == 'refused']
            fail = [x for x in sk if x['ev'] == 'failed']
            ev = [x for x in sk if x['ev'] == 'event']
            a_s = [x.get('ageSent') for x in ev]
            a_i = [x.get('ageIngest') for x in ev]
            a_t = [x.get('ageTs') for x in ev]
            line = f"stream {kind}: {con} connected, {len(ref)} refused" + (f" (first at {min(x['t'] for x in ref)} : {ref[0].get('reason', '')[:60]})" if ref else '') + f", {len(fail)} failed; events {len(ev)}"
            if any(v is not None for v in a_s):
                line += f"; age vs sent_ms p50 {q(a_s, .5)} p95 {q(a_s, .95)} p99 {q(a_s, .99)}"
            if any(v is not None for v in a_i):
                line += f"; vs ingest p50 {q(a_i, .5)} p95 {q(a_i, .95)} p99 {q(a_i, .99)}"
            if any(v is not None for v in a_t):
                line += f"; vs payload ts p50 {q(a_t, .5)} p95 {q(a_t, .95)}"
            out.append('')
            out.append(line)
        ms = [m for m in mon if t0 <= m.get('t', 0) <= t1]
        if ms:
            out.append('')
            keys = sorted({k for m in ms for k in m if k not in ('t',) and isinstance(m.get(k), (int, float))})
            out.append('monitor over the step: ' + '; '.join(f"{k} max {max(m[k] for m in ms if isinstance(m.get(k), (int, float)))}" for k in keys))
        out.append('')
    slow = [e for e in opts.get('breakdown', 'bars-history:D,bars:15:first,bars:60:first,page:research-snapshot').split(',') if e]
    for s_ in sorted(k for k in allstep if k is not None and k >= 0):
        bl = breakdown(allstep[s_], slow)
        if bl:
            out += [f'### server-timing breakdown, step {s_} ({steps[s_] if s_ < len(steps) else "?"} members)', ''] + bl + ['']
    text = '\n'.join(out) + '\n'
    print(text)
    if opts.get('md'):
        open(opts['md'] + '.tmp', 'w', encoding='utf-8').write(text)
        os.replace(opts['md'] + '.tmp', opts['md'])


if __name__ == '__main__':
    main()

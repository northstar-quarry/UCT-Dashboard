import json, sys, collections, statistics, re, math
D = json.load(open(sys.argv[1], encoding='utf-8'))
R = D['requests']
print('requests', len(R), 'full tools', D['fullTools'], 'full bytes', D['fullBytes'], 'pool', D['poolTools'], 'extras', D['extras'], 'limit', D['limit'], 'budget', D['budget'])
TUNED = {'nlm1-dev', 'corpus.json', 'dev-nl1.json', 'agentExec widget tune', 'agentExec widget tune2', 'agentExec list tune', 'agentExec journal tune2'}
def q(xs, p):
    xs = sorted(xs); return xs[min(len(xs)-1, int(p*len(xs)))]
for router in ('v1', 'v2'):
    print('\n=====', router)
    ins = sum(r[router]['in'] for r in R); print('IN', ins, 'OUT', len(R)-ins, f'({(len(R)-ins)/len(R):.1%} out)')
    byset = collections.defaultdict(lambda: [0, 0])
    for r in R: byset[r['set']][0] += 1; byset[r['set']][1] += (not r[router]['in'])
    for s, (n, o) in sorted(byset.items()): print(f'  {s:32s} n={n:4d} out={o:3d} ({o/n:.0%}) {"tuned" if s in TUNED else "held-out"}')
    cause = collections.Counter(); causeReq = collections.Counter(); grp = collections.Counter()
    for r in R:
        if r[router]['in']: continue
        cs = set(c['cause'] for c in r[router]['causes'])
        for c in r[router]['causes']: cause[c['cause']] += 1; grp[(c['cause'], c.get('g'))] += 1
        key = '+'.join(sorted(cs)); causeReq[key] += 1
    print(' causes per missing action:', dict(cause))
    print(' causes per OUT request:', dict(causeReq))
    print(' top (cause, group):', grp.most_common(15))
    tools = [r[router]['tools'] for r in R]; byt = [r[router]['bytes'] for r in R]
    print(f' tools/call: mean {statistics.mean(tools):.1f} median {q(tools,.5)} p10 {q(tools,.1)} p90 {q(tools,.9)} max {max(tools)}')
    print(f' bytes/call: mean {statistics.mean(byt):.0f} median {q(byt,.5)} p10 {q(byt,.1)} p90 {q(byt,.9)} max {max(byt)}')
    full = sum(1 for r in R if r[router]['selected'] == ['FULL']); print(' full-manifest calls', full)
    # irrelevance: share of offered tools that are expected (in any plan)
    prec = []; expB = []
    capB = {c['name']: c['bytes'] for c in D['caps']}
    for r in R:
        exp = set(a for p in r['plans'] for a in p); names = r[router]['names']
        hit = sum(1 for n in names if n in exp); prec.append(hit / max(1, len(names)))
        expB.append(sum(capB.get(n, 0) for n in names if n in exp) / max(1, r[router]['bytes']))
    print(f' share of offered tools that are expected: mean {statistics.mean(prec):.1%} median {q(prec,.5):.1%}; share of bytes that are expected tools: mean {statistics.mean(expB):.1%}')
# correction narrowing on both, and set/cat for typos
json.dump({'note': 'derived'}, open(sys.argv[1] + '.done', 'w'))

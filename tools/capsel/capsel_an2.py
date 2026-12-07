import json, sys, collections, statistics, re, math
D = json.load(open(sys.argv[1], encoding='utf-8'))
R = D['requests']; CAPS = D['caps']; GROUPS = D['groups']
NL = {'nlm1-dev', 'corpus.json', 'dev-nl1.json', 'heldout-v1.json', 'heldout-v2.json'}
HELD = {'heldout-v1.json', 'heldout-v2.json'} | {s for s in set(r['set'] for r in R) if 'held-out' in s}
byName = {c['name']: c for c in CAPS}
ALWAYS = {g['id'] for g in GROUPS if g['always']}
print('groups', len(GROUPS), 'always', ALWAYS, 'caps', len(CAPS), 'domains', collections.Counter(c['domain'] for c in CAPS).most_common(40))
print('study caps in catalog:', [c['name'] for c in CAPS if c['domain'] == 'study'], 'outside:', [c['name'] for c in CAPS if c['outside']])
exp_study = [r['id'] for r in R if any(a.startswith('study.') for p in r['plans'] for a in p)]
print('requests expecting study.*:', len(exp_study))
grpSize = collections.Counter(c['group'] for c in CAPS); grpBytes = collections.Counter()
for c in CAPS: grpBytes[c['group']] += c['bytes']
print('group sizes (tools, bytes):', sorted(((g, grpSize[g], grpBytes[g]) for g in grpSize), key=lambda x: -x[2]))

STOP = set('the a an of to in on for and or with is are be by as at it this that from your you my me i its use when only not no any all one each new set read list show'.split())
def toks(s):
    s = re.sub(r'([a-z])([A-Z])', r'\1 \2', s or '')
    w = re.findall(r'[a-z0-9]+', s.lower())
    out = []
    for t in w:
        if t in STOP or len(t) < 2: continue
        if len(t) > 4 and t.endswith('s'): t = t[:-1]
        out.append(t)
    return out
docs = {c['name']: toks(c['name'].replace('.', ' ') + ' ' + c['summary'] + ' ' + c['hints']) for c in CAPS}
N = len(docs); df = collections.Counter()
for d in docs.values(): df.update(set(d))
idf = {t: math.log((N - n + .5) / (n + .5) + 1) for t, n in df.items()}
avgdl = statistics.mean(len(d) for d in docs.values())
tf = {n: collections.Counter(d) for n, d in docs.items()}
def bm25(query, k1=1.2, b=0.75):
    qt = toks(query); sc = {}
    for n, f in tf.items():
        dl = len(docs[n]); s = 0
        for t in qt:
            if t in f: s += idf[t] * f[t] * (k1 + 1) / (f[t] + k1 * (1 - b + b * dl / avgdl))
        sc[n] = s
    return sc
def vec(n):
    f = tf[n]; v = {t: (1 + math.log(c)) * idf[t] for t, c in f.items()}; nrm = math.sqrt(sum(x * x for x in v.values())) or 1
    return {t: x / nrm for t, x in v.items()}
V = {n: vec(n) for n in docs}
def cos(a, b): va, vb = V[a], V[b]; return sum(x * vb.get(t, 0) for t, x in va.items())

# ── (2) overlap ─────────────────────────────────────────────────────────────────────────────────────────────────────
names = list(docs)
pairs = []
for i in range(len(names)):
    for j in range(i + 1, len(names)):
        a, b = names[i], names[j]
        if byName[a]['group'] == byName[b]['group']: continue
        s = cos(a, b)
        if s >= 0.35: pairs.append((round(s, 3), a, byName[a]['group'], b, byName[b]['group']))
pairs.sort(reverse=True)
print('\ncross-group capability pairs with TF-IDF cosine >= 0.35:', len(pairs))
for p in pairs[:30]: print('  ', p)
gp = collections.Counter((min(p[2], p[4]), max(p[2], p[4])) for p in pairs)
print('group pairs by count of overlapping cap pairs:', gp.most_common(15))

for router in ('v1', 'v2'):
    print('\n== misses vs overlap,', router)
    subst = collections.Counter(); near = 0; tot = 0; nearList = []
    for r in R:
        x = r[router]
        if x['in']: continue
        for c in x['causes']:
            if c['cause'] != 'group-miss': continue
            tot += 1
            e = c['a']; offered = [n for n in x['names'] if n in V]
            best = max(((cos(e, n), n) for n in offered), default=(0, None))
            if best[0] >= 0.35: near += 1; nearList.append((round(best[0], 2), e, best[1], r['set']))
            for g in x['selected']:
                if g not in ALWAYS: subst[(c['g'], g)] += 1
    print(f' group-miss actions: {tot}; a textually near capability (cos>=0.35) WAS offered instead: {near}')
    print(' examples:', collections.Counter((e, n) for _, e, n, _ in nearList).most_common(12))
    print(' expected-group -> offered groups (top):', subst.most_common(15))

# ── (4) retrieval experiments ───────────────────────────────────────────────────────────────────────────────────────
alwaysCaps = [c['name'] for c in CAPS if c['group'] in ALWAYS]
alwaysBytes = sum(byName[n]['bytes'] for n in alwaysCaps)
print('\nalways-on caps:', len(alwaysCaps), 'bytes', alwaysBytes)
def evaluate(label, pick, subset):
    ins = 0; tools = []; byts = []
    for r in subset:
        sel = set(pick(r)) | set(alwaysCaps)
        ok = any(all(a in sel for a in p) for p in r['plans']); ins += ok
        tools.append(len(sel)); byts.append(sum(byName[n]['bytes'] for n in sel if n in byName))
    n = len(subset)
    return f'{label:44s} in {ins}/{n} ({ins/n:.1%})  tools mean {statistics.mean(tools):5.1f}  bytes mean {statistics.mean(byts):7.0f}'
scores = {r['id']: bm25(r['text']) for r in R}
def topk(k): return lambda r: [n for n, _ in sorted(scores[r['id']].items(), key=lambda x: -x[1])[:k]]
def grpScores(r):
    gs = collections.defaultdict(list)
    for n, s in scores[r['id']].items(): gs[byName[n]['group']].append(s)
    return {g: sum(sorted(v, reverse=True)[:3]) for g, v in gs.items()}
def topg(g):
    def f(r):
        gs = grpScores(r); top = [x for x, _ in sorted(gs.items(), key=lambda kv: -kv[1]) if x not in ALWAYS][:g]
        return [c['name'] for c in CAPS if c['group'] in top]
    return f
def current(router): return lambda r: r[router]['names']
def hybrid(router, k): return lambda r: list(r[router]['names']) + topk(k)(r)
def oracleGroup(r): eg = set(r['v1']['expectedGroups']); return [c['name'] for c in CAPS if c['group'] in eg]
def oracleTools(r): return [a for a in r['plans'][0]]
for label, subset in (('ALL', R), ('NL corpora', [r for r in R if r['set'] in NL]), ('HELD-OUT only', [r for r in R if r['set'] in HELD])):
    print(f'\n--- retrieval comparison: {label} (n={len(subset)}) ---')
    print(evaluate('current v1 routing', current('v1'), subset))
    print(evaluate('current v2 routing', current('v2'), subset))
    for k in (10, 15, 20, 30, 40): print(evaluate(f'BM25 top-{k} tools (+always)', topk(k), subset))
    for g in (1, 2, 3, 4): print(evaluate(f'BM25 top-{g} groups (+always)', topg(g), subset))
    for k in (5, 10): print(evaluate(f'v2 routing + BM25 top-{k} tools', hybrid('v2', k), subset))
    print(evaluate('ORACLE expected groups (+always)', oracleGroup, subset))
    print(evaluate('ORACLE expected tools only (+always)', oracleTools, subset))

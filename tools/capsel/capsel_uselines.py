import json, sys, re, math, collections, statistics
sys.stdout.reconfigure(encoding='utf-8')
D = json.load(open(sys.argv[1], encoding='utf-8')); U = json.load(open(sys.argv[2], encoding='utf-8'))['groups']
R = D['requests']; CAPS = D['caps']; G = {g['id']: g for g in D['groups']}
byG = collections.defaultdict(list)
for c in CAPS: byG[c['group']].append(c)
STOP = set('the a an of to in on for and or with is are be by as at it this that from your you my me i its use when only not no any all one each new set read list show what how do does can'.split())
def toks(s):
    s = re.sub(r'([a-z])([A-Z])', r'\1 \2', s or ''); out = []
    for t in re.findall(r'[a-z0-9]+', s.lower()):
        if t in STOP or len(t) < 2: continue
        if len(t) > 4 and t.endswith('s'): t = t[:-1]
        out.append(t)
    return out
def build(docs):
    N = len(docs); df = collections.Counter()
    for d in docs.values(): df.update(set(d))
    idf = {t: math.log((N - n + .5) / (n + .5) + 1) for t, n in df.items()}; avg = statistics.mean(len(d) for d in docs.values()) or 1
    tf = {g: collections.Counter(d) for g, d in docs.items()}
    def score(q, k1=1.2, b=0.75):
        qt = toks(q); out = {}
        for g, f in tf.items():
            dl = len(docs[g]); out[g] = sum(idf[t] * f[t] * (k1 + 1) / (f[t] + k1 * (1 - b + b * dl / avg)) for t in qt if t in f)
        return out
    return score
ids = [g for g in G if g != 'agent']
variants = {
  'A title only': {g: toks(G[g]['title']) for g in ids},
  'B title + action names + summaries': {g: toks(G[g]['title'] + ' ' + ' '.join(c['name'].replace('.', ' ') + ' ' + c['summary'] for c in byG[g])) for g in ids},
  'C title + use-when lines': {g: toks(G[g]['title'] + ' ' + ' '.join(U.get(g, {}).get('when', []))) for g in ids},
  'D title + use-when + action names': {g: toks(G[g]['title'] + ' ' + ' '.join(U.get(g, {}).get('when', [])) + ' ' + ' '.join(c['name'].replace('.', ' ') for c in byG[g])) for g in ids},
}
HELD = {'heldout-v1.json', 'heldout-v2.json'} | {s for s in set(r['set'] for r in R) if 'held-out' in s}
subsets = {'ALL': R, 'held-out (others wrote them)': [r for r in R if r['set'] in HELD], 'coverage-groups (new)': [r for r in R if r['set'] == 'coverage-groups'],
           'NL corpora': [r for r in R if r['set'] in ('nlm1-dev', 'corpus.json', 'dev-nl1.json', 'heldout-v1.json', 'heldout-v2.json')]}
grpBytes = collections.Counter()
for c in CAPS: grpBytes[c['group']] += c['bytes']
alwaysB = grpBytes['agent']
for name, docs in variants.items():
    sc = build(docs); print(f'\n== {name}')
    for sname, sub in subsets.items():
        hits = {1: 0, 2: 0, 3: 0}; bytes3 = []
        for r in sub:
            E = set(g for g in r['v1']['expectedGroups'] if g != 'agent')
            if not E: E = set()
            s = sc(r['text']); ranked = [g for g, _ in sorted(s.items(), key=lambda kv: -kv[1])]
            for k in (1, 2, 3):
                if E <= set(ranked[:k]): hits[k] += 1
            bytes3.append(alwaysB + sum(grpBytes[g] for g in ranked[:3]))
        n = len(sub)
        print(f'  {sname:30s} n={n:4d}  top1 {hits[1]/n:5.1%}  top2 {hits[2]/n:5.1%}  top3 {hits[3]/n:5.1%}   main-call bytes if top-3 groups sent: {statistics.mean(bytes3):7.0f}')
# bytes of stage-1 menus
menuA = sum(len(json.dumps({'id': g, 'title': G[g]['title']})) for g in G)
menuC = sum(len(json.dumps({'id': g, 'title': G[g]['title'], 'when': U.get(g, {}).get('when', []), 'notWhen': U.get(g, {}).get('notWhen', [])})) for g in G)
print(f'\nstage-1 menu bytes (all 56 groups): titles only {menuA}; titles + use lines {menuC} (+{menuC-menuA}, ~{(menuC-menuA)/3.6:.0f} tokens at 3.6 B/token)')
print('entries with lines:', len([g for g in G if g in U]), 'of', len(G))
cur = {r: statistics.mean(x[r]['bytes'] for x in R) for r in ('v1', 'v2')}
print('current main-call tool bytes mean (same requests):', {k: round(v) for k, v in cur.items()})
for router in ('v1','v2'):
  for sname, sub in subsets.items(): print(f'  current {router} IN on {sname}: {sum(x[router]["in"] for x in sub)/len(sub):.1%}')

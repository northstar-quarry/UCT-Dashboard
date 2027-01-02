"""zz_counts.py: does every number on a card stay the same whatever stands beside it, and does the list behind it hold as many trades as it says? Asks the widget engine directly, for three kinds of made-up members."""
import collections
from zzlib import *
KINDS = {'both': {}, 'options': {'trades': 0, 'options': 27, 'second': False}, 'shares': {'trades': 150, 'options': 0}}
p = prepare(page=False, browser=False); members(KINDS); p.terminate(); p.wait()
os.environ['AUTH_DB_PATH'] = str(DATA / 'auth.db'); os.environ['DATA_DIR'] = str(DATA)
for x in ('scripts', 'tools', ''): sys.path.insert(0, str(REPO / x) if x else str(REPO))
os.chdir(REPO)
for f in ('JOURNAL_WORKSPACE_ENABLED', 'JOURNAL_TIER3_ENABLED'): os.environ[f] = '1'
from api.services import auth_db
assert str(DATA) in auth_db._DB_PATH, auth_db._DB_PATH
from api.services.journal_two.widget_engine import run as R, drill as D
from api.services.journal_two.widget_engine.plan import PlanError
R.CACHE_TTL_S = 0.001
CAT = json.loads((REPO / 'app/src/pages/journal-2-0/board/catalogue.json').read_text(encoding='utf8'))['widgets']
def board(uid, cards, settings):
    out = {}
    for i in range(0, len(cards), 24):
        part = cards[i:i + 24]
        for c in R.run_plans_batch(uid, [(w['id'], w['plan']) for w in part], lane='board', extras={w['id']: {'settings': settings} for w in part})['cards']: out[c['key']] = c
    return out
def facts(c):
    p = c.get('payload')
    return c.get('message') if not p else json.dumps({k: p.get(k) for k in ('value', 'rows', 'points', 'count', 'notice', 'capped', 'cells', 'series')}, sort_keys=True, default=str)
c = auth_db.get_connection(); wrong = 0
for who in KINDS:
    uid = c.execute('SELECT id FROM users WHERE email = ?', (mail(who),)).fetchone()[0]; acc = [r[0] for r in c.execute('SELECT id FROM j2_accounts WHERE user_id = ? ORDER BY id', (uid,))]
    n = c.execute('SELECT (SELECT COUNT(*) FROM j2_trades WHERE user_id = ?), (SELECT COUNT(*) FROM j2_option_strategies WHERE user_id = ?)', (uid, uid)).fetchone(); say(who, 'share trades', n[0], 'option trades', n[1])
    last = {'range': {'token': 'last_20_trades'}}
    looks = [('no filter', {}), ('one account', {'accountId': acc[-1]}), ('long only', {'scope': {'sides': ['Long']}}), ('one setup', {'scope': {'setups': ['Breakout']}}), ('last 20 trades', last), ('last 20, long only', {**last, 'scope': {'sides': ['Long']}}), ('last 20, one setup', {**last, 'scope': {'setups': ['Breakout']}}),
             ('this month', {'range': {'token': 'this_month'}}), ('last 30 days', {'range': {'token': 'last_30d'}}), ('this year', {'range': {'token': 'ytd'}}), ('all time', {'range': {'token': 'all'}}), ('last month', {'range': {'token': 'last_month'}})]
    cards = [w for w in CAT if w['plan']['source'] in ('closed_trades', 'options_strategies', 'open_positions')]
    for name, st in looks:
        try: beside = board(uid, cards, st)
        except Exception as e: say(who, name, 'NOT POSSIBLE', type(e).__name__, str(e)[:200]); continue
        moved = []; off = []; asked = 0; empty = 0
        for w in cards:
            if facts(board(uid, [w], st)[w['id']]) != facts(beside[w['id']]): moved.append(w['id'])
            p = beside[w['id']].get('payload')
            if not p or p.get('sample'): empty += 1; continue
            rows = p.get('rows') or []
            cells = [({'label': r['label'], **({'label2': r['label2']} if r.get('label2') is not None else {})}, r.get('n')) for r in rows] if w['plan'].get('split') and not p.get('truncated') else [({}, p.get('count'))]
            if w['plan'].get('split') and any('rolling' in str(m) for m in w['plan']['measures']): cells = [({}, p.get('count'))]
            for cell, n in cells:
                if n is None: continue
                asked += 1
                try: got = D.drill(uid, w['plan'], st, cell)['count']
                except PlanError as e: got = e.sentence
                if got != n: off.append((w['id'], cell, n, got))
        wrong += len(moved) + len(off); say(f'{who:8} {name:20} {len(cards)} cards ({empty} without an answer), {asked} lists | another number beside other cards: {len(moved)} {moved} | list and number differ: {len(off)}')
        for i, cell, n, got in off[:12]: print('      ', i, '|', '/'.join(cell.values()) or 'all', n, 'on the card,', got, 'in the list', flush=True)
say('all in order' if not wrong else f'NOT IN ORDER: {wrong}'); sys.exit(1 if wrong else 0)

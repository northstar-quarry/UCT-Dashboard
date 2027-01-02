"""Shared bits of the throw-away on-screen checks: build, boot, made-up members, a browser. Everything here is invented and lives only for one run."""
import asyncio, concurrent.futures as cf, datetime as dt, difflib, http.cookiejar, json, os, pathlib, random, re, secrets, shutil, subprocess, sys, time, traceback, urllib.error, urllib.request
HERE = pathlib.Path(__file__).resolve().parent; REPO = HERE.parents[1]; OUT = REPO / 'remote-out'; OUT.mkdir(exist_ok=True)
TMP = pathlib.Path(os.environ.get('RUNNER_TEMP') or '/tmp') / 'zz-screens'; TMP.mkdir(parents=True, exist_ok=True); DATA = TMP / 'data'
PORT = '8077'; BASE = 'http://127.0.0.1:' + PORT; PW = secrets.token_urlsafe(14) + 'aA1!'; T0 = time.time()
CHROME = next((x for x in map(shutil.which, ('google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser')) if x), None)      # there already
LAUNCH = {'executable_path': CHROME} if CHROME else {}
def say(*a): print(f'{time.time() - T0:5.0f}s', *a, flush=True)
def sh(name, cmd, cwd=REPO, env=None, limit=900):
    t = time.time(); r = subprocess.run(cmd, cwd=cwd, env={**os.environ, **(env or {})}, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=limit)
    say(name, 'exit', r.returncode, f'{time.time() - t:.0f}s'); r.returncode and print(r.stdout[-3000:], flush=True); assert r.returncode == 0, name
def prepare(page=True, browser=True):
    jobs = []
    with cf.ThreadPoolExecutor(2) as ex:
        if browser and not CHROME: jobs.append(ex.submit(sh, 'chromium', [sys.executable, '-m', 'playwright', 'install', 'chromium'], REPO, {'PLAYWRIGHT_HOST_PLATFORM_OVERRIDE': 'ubuntu24.04-x64'}))
        if page: jobs.append(ex.submit(sh, 'page build', ['npm', 'run', 'build'], REPO / 'app', {'NODE_OPTIONS': '--max-old-space-size=6144'}))
    for j in jobs: j.result()
    log = open(OUT / 'server.log', 'w'); p = subprocess.Popen([sys.executable, str(HERE / 'boot.py'), str(DATA), PORT, str(TMP)], cwd=REPO, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)      # its end sends a stop to its whole group
    for _ in range(150):
        if p.poll() is not None: break
        try:
            with urllib.request.urlopen(BASE + '/api/health', timeout=3) as r:
                if r.status == 200: say('server is up'); return p
        except Exception: pass
        time.sleep(2)
    print((OUT / 'server.log').read_text()[-4000:]); raise SystemExit('the server did not start')
# --- members
def client(): return urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
def call(c, method, path, body=None):
    q = urllib.request.Request(BASE + path, method=method, data=None if body is None else json.dumps(body).encode(), headers={'Content-Type': 'application/json'})
    try:
        with c.open(q, timeout=90) as r: t = r.read(); return r.status, (json.loads(t) if t[:1] in (b'{', b'[') else t[:200])
    except urllib.error.HTTPError as e: return e.code, e.read()[:300]
def mail(who): return f'zz-{who}@local.dev'
def login(who):
    c = client(); a = call(c, 'POST', '/api/auth/signup', {'email': mail(who), 'password': PW, 'display_name': 'Alex Morgan'}); s, b = call(c, 'POST', '/api/auth/login', {'email': mail(who), 'password': PW})
    assert s == 200, (who, a, s, b); return c
TODAY = dt.datetime.now(dt.timezone(dt.timedelta(hours=-5))).date()
def back(n):
    d = TODAY - dt.timedelta(days=n)
    while d.weekday() >= 5: d -= dt.timedelta(days=1)
    return d.isoformat()
def ahead(n):
    d = TODAY + dt.timedelta(days=n)
    while d.weekday() != 4: d += dt.timedelta(days=1)
    return d.isoformat()
E1, E2 = ahead(21), ahead(56)
def leg(side, kind, strike, px, qty, exp=None): return {'side': side, 'contract_type': kind, 'strike': strike, 'expiration': exp or E2, 'qty': qty, 'entry_price': px}
SETUPS = ['VCP', 'Breakout', 'Pullback to 21 EMA', 'Failed breakdown']
def made(ty, k, q):     # legs, and the exit prices of a gain and of a loss
    return {'long_call': ([leg('buy', 'call', k, 4.0, q)], [7.4], [1.6]), 'long_put': ([leg('buy', 'put', k, 3.6, q)], [6.9], [1.2]), 'short_put': ([leg('sell', 'put', k, 2.6, q)], [.4], [5.1]), 'short_call': ([leg('sell', 'call', k, 2.2, q)], [.3], [4.4]),
        'vertical_debit_call': ([leg('buy', 'call', k, 9.0, q), leg('sell', 'call', k + 10, 5.0, q)], [14.0, 6.2], [5.0, 2.9]), 'vertical_debit_put': ([leg('buy', 'put', k, 8.0, q), leg('sell', 'put', k - 10, 4.4, q)], [13.0, 5.8], [4.0, 2.2]),
        'vertical_credit_put': ([leg('sell', 'put', k, 4.1, q), leg('buy', 'put', k - 10, 1.6, q)], [.7, .2], [8.0, 3.4]), 'iron_condor': ([leg('buy', 'put', k - 15, 1.0, q), leg('sell', 'put', k - 10, 1.8, q), leg('sell', 'call', k + 10, 2.0, q), leg('buy', 'call', k + 15, 1.1, q)], [.1, .3, .4, .1], [.2, .3, 5.2, 2.0])}[ty]
DIR = {'long_call': 'bullish', 'long_put': 'bearish', 'short_put': 'bullish', 'short_call': 'bearish', 'vertical_debit_call': 'bullish', 'vertical_debit_put': 'bearish', 'vertical_credit_put': 'bullish', 'iron_condor': 'neutral'}
SY = {'SPY': 680, 'NVDA': 135, 'TSLA': 260, 'QQQ': 610, 'AMD': 150, 'META': 590}
def option(c, a, sym, ty, win, xb, hold, setup, q):
    """An option trade that has ended `xb` days ago (None: still open)."""
    legs, up, down = made(ty, SY[sym], q); s, st = call(c, 'POST', '/api/j2/options', {'accountId': a, 'underlying': sym, 'strategyType': ty, 'direction': DIR[ty], 'entryDate': back((xb or 0) + hold), 'legs': legs, 'fees': 1.3 * q, 'setup': setup, 'notes': ''})
    assert s < 400, (sym, ty, s, st)
    if xb is None: return st['id']
    s, r = call(c, 'POST', f"/api/j2/options/{st['id']}/close", {'exitPrices': {str(i): p for i, p in enumerate(up if win else down)}, 'exitDate': back(xb), 'exitFees': 1.3 * q}); assert s < 400, (sym, ty, s, r); return st['id']
def accounts(c): s, acc = call(c, 'GET', '/api/j2/accounts'); return acc.get('accounts', acc) if isinstance(acc, dict) else acc
def settle_account(c, a, size, goals):
    s, st = call(c, 'GET', f'/api/j2/accounts/{a}/settings'); st.update({'setups': SETUPS, 'startingBalance': size, 'accountSize': size}); s, b = call(c, 'PUT', f'/api/j2/accounts/{a}/settings', st); assert s < 400, b
    s, b = call(c, 'PUT', f'/api/j2/accounts/{a}/goals', goals); assert s < 400, b
def shares(dice, a, sym, xb, i):
    px = {'NVDA': 132, 'PLTR': 82, 'AMD': 148, 'META': 590, 'AVGO': 208, 'HOOD': 41, 'RKLB': 26}[sym] * dice.uniform(.9, 1.1); long = dice.random() < .8; risk = px * .045; r = dice.choices([-1, -.4, .9, 2.4], weights=[38, 12, 30, 20])[0]
    return {'accountId': a, 'symbol': sym, 'side': 'Long' if long else 'Short', 'shares': max(5, int(dice.uniform(250, 700) / risk)), 'entryPrice': round(px, 2), 'exitPrice': round(px + (r * risk if long else -r * risk), 2), 'entryDate': back(xb + dice.randint(0, 5)), 'exitDate': back(xb),
            'entryTimeEt': '09:45', 'exitTimeEt': '14:20', 'originalStop': round(px - risk if long else px + risk, 2) if i % 9 else None, 'setup': dice.choice(SETUPS + [None]), 'fees': 1.5, 'mistakeTags': ['Sold too early'] if i % 7 == 0 else [], 'emotionTags': ['calm'] if i % 2 else []}
def member(admin, who, trades=44, options=12, second=True):
    """A member with made-up trades. The same words and numbers for everyone of one kind, so that two of them can be compared."""
    c = login(who); dice = random.Random(11)
    for path, body in (('/api/auth/admin/comp-access', {'email': mail(who), 'action': 'grant'}), ('/api/auth/admin/verify-email', {'email': mail(who)})): s, b = call(admin, 'POST', path, body); assert s < 400, (path, s, b)
    A = accounts(c)[0]['id']; B = A
    if second: s, b = call(c, 'POST', '/api/j2/accounts', {'name': 'Swing IRA', 'color': 'teal', 'startingBalance': 50000}); assert s < 400, b; B = b['id']
    for a, size, goals in ((A, 80000, {'daily': 500, 'weekly': 1500, 'monthly': 5000, 'yearly': 60000}), (B, 50000, {'monthly': 2500})): settle_account(c, a, size, goals)
    rows = [shares(dice, A if i % 3 else B, dice.choice(['NVDA', 'PLTR', 'AMD', 'META', 'AVGO', 'HOOD', 'RKLB']), int(i * 3.1), i) for i in range(trades)]
    for r in rows: s, b = call(c, 'POST', '/api/j2/trades', r); assert s < 400, (s, b)
    if trades:
        for i, (sym, sd, n, e, st, a) in enumerate([('PLTR', 'Long', 100, 76.4, 71.9, A), ('NVDA', 'Long', 40, 131.2, 124.5, A), ('AMD', 'Short', 60, 151.0, 158.0, B), ('RKLB', 'Long', 200, 24.1, None, B)]):
            s, b = call(c, 'POST', '/api/j2/positions', {'accountId': a, 'symbol': sym, 'side': sd, 'shares': n, 'entryPrice': e, 'stopPrice': st, 'setup': SETUPS[i % 4], 'entryDate': back(4 + i)}); assert s < 400, (s, b)
    types = list(DIR)
    for i in range(options): option(c, A if i % 3 else B, list(SY)[i % 6], types[(i * 3) % 8], i % 5 not in (1, 3), int(i * 4.2), 2 + i % 6, (SETUPS[1:] + [None])[i % 4], 1 + i % 3)
    for i, (sym, ty) in enumerate((('SPY', 'long_call'), ('TSLA', 'iron_condor'), ('NVDA', 'short_put'))): option(c, A, sym, ty, True, None, 2 + i, SETUPS[i], 1)
    return who
def members(plan):
    admin = login('admin'); t = time.time()
    with cf.ThreadPoolExecutor(3) as ex: done = [f.result() for f in [ex.submit(member, admin, who, **kw) for who, kw in plan.items()]]
    say('members made:', ', '.join(done), f'{time.time() - t:.0f}s')
# --- browser
INIT = "try { sessionStorage.setItem('uct_intro_seen_session','1'); localStorage.setItem('uct_intro_seen_v1','1'); } catch (e) {}"
PRICE = {'NVDA': 137.42, 'PLTR': 84.16, 'AVGO': 206.88, 'TSLA': 259.31, 'HOOD': 44.05, 'RKLB': 25.72}
# There are no prices on the test machine, and the price chart says so in turns, for as long as one looks: that is no page still loading.
CHART = r"^(Loading (chart|[A-Z.]{1,6}( · \\S+)?)…|No price history found for |Check the spelling|.*thinly traded|.*may be unavailable|Retry$)"
KNOWN = re.compile(r'^503 /api/(bars|stream|j2/broker/sync|snapshot|quotes)|^console: .*503')      # the same: no prices, no broker
WORDS = "(m) => (m.innerText || '').split('\\n').map((x) => x.replace(/\\s+/g, ' ').trim()).filter((x) => x && !/^\\d{1,2}:\\d\\d(:\\d\\d)?( [AP]M)?( ET)?$/.test(x) && !new RegExp('" + CHART + "').test(x))"
BUSY = """() => [...document.querySelectorAll('[class*="waiting"],[class*="skeleton" i],[aria-busy="true"]')].filter(e => { if (e.closest('[data-render-unavailable]')) return false; const r = e.getBoundingClientRect(); return r.width > 4 && r.height > 4 && r.top < innerHeight && r.bottom > 0 && getComputedStyle(e).visibility !== 'hidden' }).length + ((""" + WORDS + """)(document.body).some((x) => /Loading/.test(x)) ? 1 : 0)"""
async def context(b, who, w, h, look='uct', state=None):
    """`look`: theme, or theme|blue-orange, or theme|board=ember."""
    parts = look.split('|'); touch = w <= 1024
    ctx = await b.new_context(viewport={'width': w, 'height': h}, reduced_motion='reduce', storage_state=state, has_touch=touch, is_mobile=touch and w < 700, locale='en-US', timezone_id='America/Chicago'); await ctx.add_init_script(INIT)
    async def prefs(route):
        if route.request.method != 'GET': await route.fulfill(status=200, content_type='application/json', body='{"ok":true}'); return
        r = await route.fetch()
        try: j = await r.json()
        except Exception: await route.fulfill(response=r); return
        bag = j.get('preferences', j) if isinstance(j, dict) else j; bag['theme'] = parts[0]
        for p in parts[1:]:
            if p.startswith('board='):
                d = bag.get('charts_density'); d = json.loads(d) if isinstance(d, str) and d else (d or {}); d['theme'] = {'id': p[6:], 'name': p[6:]}; bag['charts_density'] = d
            elif p == 'privacy': bag['privacy_mode'] = 'on'
            else: bag['updown_colors'] = p
        await route.fulfill(response=r, body=json.dumps(j), content_type='application/json')
    async def live(route):
        from urllib.parse import urlparse, parse_qs
        out = {}
        for i, x in enumerate([x.strip().upper() for x in parse_qs(urlparse(route.request.url).query).get('tickers', [''])[0].split(',') if x.strip()]):
            px = PRICE.get(x, 50 + (sum(map(ord, x)) % 220)); pct = [1.84, -0.92, 0.41, 2.73, -1.35, 0.08][sum(map(ord, x)) % 6]; prev = px / (1 + pct / 100)
            out[x] = {'price': round(px, 2), 'change': round(px - prev, 2), 'change_pct': pct, 'prev_close': round(prev, 2), 'open': round(prev * 1.002, 2), 'high': round(px * 1.01, 2), 'low': round(px * .985, 2), 'volume': 18400000}
        await route.fulfill(status=200, content_type='application/json', body=json.dumps(out))
    await ctx.route(re.compile(r'/api/auth/preferences(\?.*)?$'), prefs); await ctx.route(re.compile(r'/api/live-prices\?'), live); return ctx
async def sign_in(b, who):
    f = TMP / f'state-{who}.json'; ctx = await b.new_context(); r = await ctx.request.post(BASE + '/api/auth/login', data={'email': mail(who), 'password': PW}); assert r.status == 200, (who, r.status)
    await ctx.storage_state(path=str(f)); await ctx.close(); return str(f)
async def settle(pg, ms=500, limit=30000):
    t = time.time(); calm = 0
    while (time.time() - t) * 1000 < limit and calm < 3:
        try: n = await pg.evaluate(BUSY)
        except Exception: n = 1
        calm = calm + 1 if n == 0 else 0; await pg.wait_for_timeout(250)
    await pg.wait_for_timeout(ms)
async def clear_first_run(pg):
    for name in ('Skip intro', 'Skip for now', 'Skip tour', 'Not now', 'Got it'):
        at = pg.get_by_role('button', name=name, exact=True)
        try:
            if await at.count() and await at.first.is_visible(): await at.first.click(timeout=1500); await pg.wait_for_timeout(250)
        except Exception: pass
async def go(pg, path):
    # With a key of its own, as the app's router writes it: without one, two entries in a row are one and the same to it, and the first jump after a load was no arrival.
    await pg.evaluate("(p) => { const s = { usr: null, key: Math.random().toString(36).slice(2, 10), idx: ((window.history.state || {}).idx || 0) + 1 }; window.history.pushState(s, '', p); window.dispatchEvent(new PopStateEvent('popstate', { state: s })) }", path)

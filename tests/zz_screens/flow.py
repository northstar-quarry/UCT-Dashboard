"""flow.py <width>: every page follows an option trade without a reload.
An option trade is made, closed on screen, given a setup on screen (in the log on a wide screen, in its window on a phone) and deleted on screen; then a share trade is deleted from its own page. After each step the tab
that was open all the time walks through its pages, and beside it a new tab with nothing in its memory: both must say the same, and after the deletes everything must read as before. Four members with the same made-up
trades walk at the same time, each through its own share of the pages. A page is read when its text has stood still for 1.2 s and nothing on it is loading (60 s at most, then it is named)."""
from zzlib import *
from playwright.async_api import async_playwright
W = int(sys.argv[1]); PHONE = W < 700; H = 2600; SYM = 'COST'
INS = ('playbook', 'analytics', 'metrics', 'exit', 'psychology', 'discipline', 'regime')
PAGES = {'today': (None, {'board': 'Today'}), 'trades': ('/journal/trades?seg=closed', {'board': 'Trades', 'slot': 'Trade log'}), 'calendar': ('/journal/calendar', {'board': 'Calendar'}),
         'open': ('/journal/trades?seg=open', {'board': 'Trades', 'slot': 'Open book'}), 'performance': (None, {'board': 'Performance'}), 'compass': ('/journal/compass', {'board': 'Compass'}),
         'accounts': ('/journal/accounts', {'path': '/journal/accounts'}), 'myplaybook': ('/journal-2-0/playbook', {'path': '/journal-2-0/playbook'}), 'report': ('/journal-2-0/report', {'path': '/journal-2-0/report'}),
         **{'ins-' + k: ('/journal/insights?ins=' + k, {'section': k}) for k in INS}}      # Insights has no place of its own in the bar
GROUPS = {'a': ('today', 'trades', 'calendar', 'open'), 'b': ('trades', 'performance', 'compass', 'accounts', 'myplaybook'), 'c': ('trades', 'ins-playbook', 'ins-analytics', 'ins-metrics', 'ins-exit'), 'd': ('trades', 'ins-psychology', 'ins-discipline', 'ins-regime', 'report')}
STATE = r"""() => { const m = document.querySelector('main') || document.body, one = (x) => (x.innerText || '').replace(/\s+/g, ' ').trim()
  const chosen = (label) => [...document.querySelectorAll('[role=tablist][aria-label="' + label + '"] [role=tab][aria-selected=true]')]
  const own = (""" + WORDS + r""")(m)
  const said = [...m.querySelectorAll('[data-chrome=body] svg[aria-label], [data-chrome=body] [role=img][aria-label]')].map((e) => 'picture: ' + e.getAttribute('aria-label'))
  const busy = [...m.querySelectorAll('[class*="waiting"],[class*="skeleton" i],[aria-busy="true"]')].filter((e) => { if (e.closest('[data-render-unavailable]')) return false; const r = e.getBoundingClientRect(); return r.width > 4 && r.height > 4 && r.top < innerHeight && r.bottom > 0 }).length + (own.some((x) => /Loading/.test(x)) ? 1 : 0)
  return { board: chosen('Boards').map((e) => e.dataset.name)[0] || null, slot: chosen('Tabs in this slot').map(one), section: m.querySelector('[data-section]')?.dataset.section || null, path: location.pathname, busy, text: [...own, ...said] } }"""
CLOCK = re.compile(r'\bago\b|^\d{1,2}:\d\d|updated|just now|^Trade deleted\.$|^Made in the UCT Journal', re.I)
def there(s, rule): return all((v in s['slot']) if k == 'slot' else s[k] == v for k, v in rule.items())
def differ(a, b):
    a, b = [x for x in a if not CLOCK.search(x)], [x for x in b if not CLOCK.search(x)]
    return [d for d in difflib.unified_diff(a, b, lineterm='', n=0) if d[:1] in '+-' and d[:3] not in ('+++', '---')]
async def close_it(pg):
    """On a wide page a button, on a phone in the menu beside the name."""
    await pg.get_by_role('button', name=f'Options for {SYM}').first.wait_for(timeout=60000); at = pg.get_by_role('button', name='Close strategy').first
    if await at.count() and await at.is_visible(): await at.click(); return
    await pg.get_by_role('button', name=f'Options for {SYM}').first.click(); await pg.wait_for_timeout(300); await pg.get_by_role('menuitem', name='Close strategy').click()
class Walk:
    def __init__(self, b, who, pages): self.b, self.who, self.pages, self.bad, self.lost, self.errs, self.slow, self.log = b, who, pages, [], [], [], {}, []
    def say(self, *a): line = f'{time.time() - T0:5.0f}s {self.who}: ' + ' '.join(str(x) for x in a); self.log.append(line); print(line, flush=True)
    async def shot(self, pg, name): await pg.screenshot(path=str(OUT / f'flow-{W}-{self.who}-{name}.png'))
    async def reach(self, pg, name, tag, limit=60):
        """Go to a page inside the app and read it when it stands still. Returns its lines."""
        path, rule = PAGES[name]; t = time.time(); came = None; last = None; since = None; s = None
        if path is None: await pg.locator(f'[role=tablist][aria-label="Boards"] [role=tab][data-name="{rule["board"]}"]').click(timeout=30000)
        else: await go(pg, path)
        while time.time() - t < limit:
            s = await pg.evaluate(STATE); now = time.time()
            if there(s, rule):
                came = came or now - t
                if s['busy'] or s['text'] != last: last, since = s['text'], now
                elif now - since >= 1.2: break
            await pg.wait_for_timeout(200)
        else: self.lost.append((tag, name, 'came after %.0fs, still moving' % came if came else 'never came', s and {k: s[k] for k in ('board', 'slot', 'section', 'path', 'busy')})); await self.shot(pg, f'LOST-{name}-{len(self.lost)}')
        self.slow.setdefault(name, []).append((tag, round(came or -1, 1), round(time.time() - t, 1))); return s['text']
    async def opened(self, st):
        ctx = await context(self.b, self.who, W, H, 'uct', st); pg = await ctx.new_page()
        pg.on('pageerror', lambda e: self.errs.append(str(e)[:160])); pg.on('console', lambda m: m.type == 'error' and 'Failed to load resource' not in m.text and self.errs.append('console: ' + m.text[:160]))
        pg.on('response', lambda r: r.status >= 500 and not KNOWN.match(f'{r.status} {r.url[len(BASE):]}') and self.errs.append(f'{r.status} {r.url[len(BASE):][:120]}'))
        await pg.goto(BASE + '/journal', wait_until='domcontentloaded', timeout=90000); await settle(pg, 600, 60000); await clear_first_run(pg); return ctx, pg
    async def tour(self, pg, tag): return {n: await self.reach(pg, n, tag) for n in self.pages}
    async def both(self, st, pg, step):
        """The tab that was open all the time, and a new one beside it."""
        async def anew():
            ctx, new = await self.opened(st); got = await self.tour(new, step + ', new tab'); await ctx.close(); return got
        return await asyncio.gather(self.tour(pg, step), anew())
    async def row(self, pg, want):
        for _ in range(20):          # a long list draws more rows as it is scrolled
            if await want.count(): break
            await pg.evaluate("() => { const r = [...document.querySelectorAll('[data-row-key]')].at(-1); r && r.scrollIntoView({ block: 'end' }) }"); await pg.wait_for_timeout(350)
        await want.first.scroll_into_view_if_needed(timeout=15000); return want.first
    def judge(self, step, old, new, before=None, same=False):
        for n in self.pages:
            d = differ(old[n], new[n]); c = differ(before[n], old[n]) if before else []
            if d: self.bad.append((n, step)); self.say('STALE after', step, n, d[:12])
            if same and c: self.bad.append((n, step + ': not as before')); self.say('NOT AS BEFORE after', step, n, c[:12])
            elif c: self.say('  ', n, 'after', step + ':', len(c), 'lines changed', c[:6])
    async def go(self):
        st = await sign_in(self.b, self.who); ctx, pg = await self.opened(st); api = ctx.request; self.pg = pg
        accts = await (await api.get(BASE + '/api/j2/accounts')).json(); accts = accts.get('accounts', accts); acc = next((a for a in accts if a['name'] == 'Default'), accts[0])['id']
        first = await self.tour(pg, 'first'); self.say('every page read once; came / stood still after', {n: v[-1][1:] for n, v in self.slow.items()})
        r = await api.post(BASE + '/api/j2/options', headers={'Origin': BASE}, data={'underlying': SYM, 'strategyType': 'long_call', 'direction': 'bullish', 'entryDate': back(9), 'accountId': acc, 'fees': 1.3, 'legs': [{'side': 'buy', 'contractType': 'call', 'strike': 950, 'expiration': E2, 'qty': 2, 'entryPrice': 5.0}]})
        made_ = await r.json(); assert r.status < 300, made_; sid = made_['id']
        await pg.reload(wait_until='domcontentloaded'); await settle(pg, 600, 60000); await clear_first_run(pg); before = await self.tour(pg, 'before')
        # closed on screen
        await go(pg, f'/journal-2-0/position/{SYM}'); await close_it(pg); box = pg.get_by_role('dialog').last; await box.wait_for()
        await box.get_by_label('Leg 1 exit price').fill('8'); await pg.wait_for_timeout(250); await self.shot(pg, '1-close'); self.say('close window:', ' '.join((await box.inner_text()).split())[:260])
        await box.get_by_role('button', name='Close strategy').click(); await box.wait_for(state='detached', timeout=20000); await pg.wait_for_timeout(700); await self.shot(pg, '2-closed')
        ended = await (await api.get(f'{BASE}/api/j2/options/{sid}')).json(); self.say('server:', ended['status'], ended['pnlDollar'], ended.get('result')); after, new = await self.both(st, pg, 'closing'); self.judge('closing', after, new, before)
        # its setup, picked on screen
        await self.reach(pg, 'trades', 'to pick'); want = await self.row(pg, pg.get_by_role('button', name=re.compile(f'^Open {SYM}' if PHONE else f'^Setup for {SYM}')))
        if PHONE:
            await want.click(); where = pg.get_by_role('dialog').last; await where.wait_for(); await settle(pg, 500); await self.shot(pg, '3-window'); pick = where.get_by_role('button', name=re.compile('^Setup')).first; await pick.scroll_into_view_if_needed(timeout=8000)
        else: pick = want
        await pick.click(); await pg.wait_for_timeout(300); await self.shot(pg, '4-setups'); names = [' '.join((await o.inner_text()).split()) for o in await pg.get_by_role('option').all()]; take = next(x for x in names if 'No setup' not in x)
        await pg.get_by_role('option', name=take).first.click(); await pg.wait_for_timeout(900); self.say('picked', take, 'of', names, '| the button says:', ' '.join((await pick.inner_text()).split())); await self.shot(pg, '5-picked')
        if PHONE: await pg.keyboard.press('Escape'); await pg.wait_for_timeout(500)
        ended = await (await api.get(f'{BASE}/api/j2/options/{sid}')).json(); self.say('server:', ended['setup']); assert ended['setup'] == take; after2, new2 = await self.both(st, pg, 'the setup'); self.judge('the setup', after2, new2, after)
        # deleted on screen, from its window: every page must read as it did before the trade was there
        await self.reach(pg, 'trades', 'to delete'); await (await self.row(pg, pg.get_by_role('button', name=re.compile(f'^Open {SYM}' if PHONE else f'^{SYM} ')))).click(); box = pg.get_by_role('dialog').last; await box.wait_for(); await settle(pg, 500)
        await box.get_by_role('button', name='More for this trade').click(); await pg.wait_for_timeout(350); await self.shot(pg, '6-menu'); self.say('menu:', [' '.join((await o.inner_text()).split()) for o in await pg.get_by_role('menuitem').all()])
        await pg.get_by_role('menuitem', name='Delete trade').click(); ask = pg.get_by_role('dialog').last; await pg.wait_for_timeout(400); await self.shot(pg, '7-question')
        self.say('question:', ' '.join((await ask.inner_text()).split())[:300], '| focus on:', await pg.evaluate("() => document.activeElement?.innerText || document.activeElement?.tagName"))
        await ask.get_by_role('button', name='Delete trade').click(); await pg.wait_for_function("() => !document.querySelector('[role=dialog]')", timeout=20000); await pg.wait_for_timeout(500); await self.shot(pg, '8-deleted')
        gone = await api.get(f'{BASE}/api/j2/options/{sid}'); self.say('server after the delete:', gone.status); assert gone.status == 404; after3, new3 = await self.both(st, pg, 'deleting'); self.judge('deleting', after3, new3, first, same=True)
        # a share trade, from its own page
        r = await api.post(BASE + '/api/j2/trades', headers={'Origin': BASE}, data={'symbol': SYM, 'side': 'Long', 'shares': 3, 'entryPrice': 900, 'entryDate': back(12), 'exitPrice': 930, 'exitDate': back(8), 'originalStop': 880, 'accountId': acc}); share = await r.json(); assert r.status < 300, share; tid = share['id']
        await go(pg, f'/journal-2-0/trade/{tid}'); await pg.get_by_role('button', name='More for this trade').click(timeout=60000); await pg.wait_for_timeout(350); await self.shot(pg, '9-share-menu'); self.say('menu:', [' '.join((await o.inner_text()).split()) for o in await pg.get_by_role('menuitem').all()])
        await pg.get_by_role('menuitem', name='Delete trade').click(); ask = pg.get_by_role('dialog').last; await pg.wait_for_timeout(400); await self.shot(pg, '10-share-question'); self.say('question:', ' '.join((await ask.inner_text()).split())[:300])
        await ask.get_by_role('button', name='Delete trade').click(); await pg.wait_for_function("() => !location.pathname.includes('/trade/')", timeout=20000); await settle(pg, 800); await self.shot(pg, '11-share-gone'); self.say('landed on', await pg.evaluate('() => location.pathname + location.search'))
        gone = await api.get(f'{BASE}/api/j2/trades/{tid}'); self.say('server after the delete:', gone.status); assert gone.status == 404; again = await self.tour(pg, 'share deleted'); self.judge('deleting the share trade', again, again, first, same=True)
        self.done = True
    async def run(self):
        self.done = False
        try: await self.go()
        except Exception as e:
            self.say('STOPPED:', type(e).__name__, str(e)[:900]); print(traceback.format_exc()[-1500:], flush=True)
            try: await self.shot(self.pg, 'STOPPED'); self.say('on screen:', ' | '.join((await self.pg.evaluate(STATE))['text'][:40]))
            except Exception as x: self.say('no picture:', x)
        self.say('came / stood still, every walk:', json.dumps(self.slow)); return self
async def main():
    prepare(); members({f'{g}{W}': {} for g in GROUPS})
    async with async_playwright() as p:
        b = await p.chromium.launch(**LAUNCH); walks = await asyncio.gather(*(Walk(b, f'{g}{W}', pages).run() for g, pages in GROUPS.items())); await b.close()
    print('\n==== what it comes to', W); ok = True
    for w in walks:
        print(w.who, 'walked to the end' if w.done else 'DID NOT GET TO THE END', '| pages that did not follow:', w.bad or 'none', '| never still:', w.lost or 'none', '| errors:', sorted(set(w.errs))[:8] or 'none'); ok = ok and w.done and not w.bad and not w.lost and not w.errs
    (OUT / f'flow-{W}.txt').write_text('\n'.join(x for w in walks for x in w.log), encoding='utf8'); say('all in order' if ok else 'NOT IN ORDER'); os._exit(0 if ok else 1)
asyncio.run(main())

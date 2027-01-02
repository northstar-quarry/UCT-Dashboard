"""looks.py: every page that counts closed trades, in several looks and sizes, for a member with share and option trades and one with option trades only: text that is hard to read, cut, or outside the screen, pages that
never stand still, errors. Then an option trade's window (one of the member's own, one that the broker only listed), its menu, the question before it is deleted, the window that closes a strategy, and the printed report."""
import sqlite3
from zzlib import *
from playwright.async_api import async_playwright
PROBE = (HERE / 'look.js').read_text(encoding='utf8'); BAD = []; NOTED = []; ERRS = []; LOST = []
INS = ('playbook', 'analytics', 'metrics', 'exit', 'edge', 'psychology', 'discipline', 'regime', 'coach', 'winners')
PAGES = {'today': '/journal', 'performance': '/journal?j2tab=analytics', 'trades': '/journal/trades?seg=closed', 'open': '/journal/trades?seg=open', 'calendar': '/journal/calendar', 'compass': '/journal/compass', 'accounts': '/journal/accounts',
         'myplaybook': '/journal-2-0/playbook', 'report': '/journal-2-0/report?period=all', **{'ins-' + k: '/journal/insights?ins=' + k for k in INS}}
LOOKS = {'both': ('uct', 'light|board=ember', 'uct:sand', 'uct:nord|blue-orange', 'oled'), 'options': ('uct', 'light|board=ember')}; WIDTHS = (1440, 820, 390)
FOLDS = """() => { let n = 0; for (const b of document.querySelectorAll('[data-section] button[aria-expanded=false], main details:not([open]) > summary')) { if (/menu|listbox|dialog/.test(b.getAttribute('aria-haspopup') || '') || /^(About|What) /.test(b.getAttribute('aria-label') || '') || !b.innerText.trim()) continue; b.click(); n++ } return n }"""
SEEN = "() => (document.documentElement.getAttribute('data-theme') || 'uct') + '/' + (document.documentElement.getAttribute('data-updown') || '-') + '/' + getComputedStyle(document.body).backgroundColor.replace(/[^0-9,]/g, '')"
def slug(x): return re.sub('[^a-z0-9]+', '-', x.lower()).strip('-')
def listen(pg, tag):
    pg.on('pageerror', lambda e: ERRS.append(f'{tag}: {str(e)[:160]}')); pg.on('console', lambda m: m.type == 'error' and 'Failed to load resource' not in m.text and ERRS.append(f'{tag}: console: {m.text[:160]}')); pg.on('response', lambda r: r.status >= 500 and not KNOWN.match(f'{r.status} {r.url[len(BASE):]}') and ERRS.append(f'{tag}: {r.status} {r.url[len(BASE):][:120]}'))
async def looked(pg, tag, name):
    d = await pg.evaluate(PROBE); await pg.screenshot(path=str(OUT / f'{slug(tag)}--{name}.jpg'), type='jpeg', quality=62)
    broken = [x for x in d['low'] if x.startswith('BROKEN')]
    if d['low'] or d['cut'] or d['out'] or d['wide']: NOTED.append(f"{tag} {name}: low {d['low'] or '-'} | cut {d['cut'] or '-'} | out {d['out'] or '-'}{' WIDE ' + str(d['wide']) if d['wide'] else ''}"); print('  ', NOTED[-1], flush=True)
    if broken or d['wide'] or d['out']: BAD.append(NOTED[-1])
async def still(pg, tag, name, limit=45):
    t = time.time(); last = None; since = t
    while time.time() - t < limit:
        n, text = await pg.evaluate(BUSY), await pg.evaluate('() => (' + WORDS + ")(document.querySelector('main') || document.body).join('|')"); now = time.time()
        if n or text != last: last, since = text, now
        elif now - since >= .9: return
        await pg.wait_for_timeout(200)
    LOST.append(f'{tag} {name}')
async def walk(b, who, look, w, st, lanes):
    async with lanes:
        tag = f'{who} {w} {look}'; t = time.time(); ctx = await context(b, who, w, 2600 if w > 700 else 3400, look, st); pg = await ctx.new_page(); listen(pg, tag)
        try:
            await pg.goto(BASE + '/journal', wait_until='domcontentloaded', timeout=90000); await settle(pg, 600, 60000); await clear_first_run(pg); seen = await pg.evaluate(SEEN)
            for name, path in PAGES.items():
                await go(pg, path); await pg.wait_for_timeout(350); await still(pg, tag, name)
                for _ in range(2):
                    if not await pg.evaluate(FOLDS): break
                    await pg.wait_for_timeout(300); await still(pg, tag, name)
                await looked(pg, tag, name)
            say(tag, f'[{seen}] {len(PAGES)} pages, {time.time() - t:.0f}s')
        except Exception as e: BAD.append(f'{tag} STOPPED {type(e).__name__} {str(e)[:300]}'); say(BAD[-1]); await pg.screenshot(path=str(OUT / f'{slug(tag)}--STOPPED.jpg'), type='jpeg', quality=62)
        await ctx.close()
async def said(at): return ' '.join((await at.inner_text()).split())
async def windows(b, look, w, st, own, listed, held, lanes):
    async with lanes:
        tag = f'window {w} {look}'; ctx = await context(b, 'both', w, 1000 if w > 700 else 844, look, st); pg = await ctx.new_page(); listen(pg, tag)
        try:
            await pg.goto(BASE + '/journal', wait_until='domcontentloaded', timeout=90000); await settle(pg, 600, 60000); await clear_first_run(pg)
            for name, sid in (('own', own), ('listed', listed)):
                await go(pg, '/journal-2-0/trade/opt:' + sid); box = pg.get_by_role('dialog').last; await box.wait_for(timeout=45000); await still(pg, tag, name); await looked(pg, tag, name); words = await said(box)
                if look == 'uct': say(tag, name + ':', words[:520])
                if name == 'listed' and re.search(r'held \d|Days held\W*\d', words, re.I): BAD.append(f'{tag}: says how long it was held: {words[:300]}')
                await box.get_by_role('button', name='More for this trade').click(); await pg.wait_for_timeout(350); await looked(pg, tag, name + '-menu'); menu = [await said(x) for x in await pg.get_by_role('menuitem').all()]
                if look == 'uct': say(tag, name, 'menu:', menu)
                await pg.get_by_role('menuitem', name='Delete trade').click(); await pg.wait_for_timeout(450); await looked(pg, tag, name + '-question'); ask = pg.get_by_role('dialog').last
                if look == 'uct': say(tag, name, 'question:', (await said(ask))[:300])
                await ask.get_by_role('button', name='Cancel').click(); await pg.wait_for_timeout(350); assert await pg.get_by_role('dialog').count() == 1, 'the trade stays open behind the question'
                await pg.keyboard.press('Escape'); await pg.wait_for_function("() => !document.querySelector('[role=dialog]')", timeout=15000)
            await go(pg, f'/journal-2-0/position/{held}'); more = pg.get_by_role('button', name=f'Options for {held}').first; await more.wait_for(timeout=45000); at = pg.get_by_role('button', name='Close strategy').first; wide = await at.count() and await at.is_visible(); await (at if wide else more).click(); await pg.wait_for_timeout(300)
            if not wide: await looked(pg, tag, 'close-menu'); await pg.get_by_role('menuitem', name='Close strategy').click()
            box = pg.get_by_role('dialog').last; await box.wait_for(); await pg.wait_for_timeout(500); await looked(pg, tag, 'close')
            if look == 'uct': say(tag, 'close:', (await said(box))[:300])
        except Exception as e: BAD.append(f'{tag} STOPPED {type(e).__name__} {str(e)[:300]}'); say(BAD[-1]); await pg.screenshot(path=str(OUT / f'{slug(tag)}--STOPPED.jpg'), type='jpeg', quality=62)
        await ctx.close()
async def printed(b, who, look, st, lanes):
    async with lanes:
        tag = f'print {who} {look}'; ctx = await context(b, who, 1200, 1000, look, st); pg = await ctx.new_page(); listen(pg, tag)
        await pg.goto(BASE + PAGES['report'], wait_until='domcontentloaded', timeout=90000); await settle(pg, 600, 60000); await clear_first_run(pg); await still(pg, tag, 'report')
        await pg.emulate_media(media='print'); await pg.wait_for_timeout(600); await pg.pdf(path=str(OUT / f'{slug(tag)}.pdf'), format='Letter', print_background=False); await ctx.close()
def at_the_broker():
    """One ended and one open option trade become trades that the broker only listed: nobody knows when they were opened."""
    c = sqlite3.connect(DATA / 'auth.db', timeout=30); uid = c.execute('SELECT id FROM users WHERE email = ?', (mail('both'),)).fetchone()[0]
    own, listed = [r[0] for r in c.execute("SELECT id FROM j2_option_strategies WHERE user_id = ? AND status != 'open' ORDER BY closed_at DESC, id LIMIT 2", (uid,))]
    sid, held = c.execute("SELECT id, underlying FROM j2_option_strategies WHERE user_id = ? AND status = 'open' ORDER BY id LIMIT 1", (uid,)).fetchone()
    for x in (listed, sid): c.execute("UPDATE j2_option_strategies SET external_id = 'bkoptpos:zz:' || id, source = 'broker' WHERE id = ?", (x,))
    c.commit(); c.close(); return own, listed, held
async def main():
    prepare(); members({'both': {}, 'options': {'trades': 0, 'options': 27, 'second': False}}); own, listed, held = at_the_broker(); lanes = asyncio.Semaphore(4)
    async with async_playwright() as p:
        b = await p.chromium.launch(**LAUNCH); st = {who: await sign_in(b, who) for who in LOOKS}
        await asyncio.gather(*(walk(b, who, look, w, st[who], lanes) for who, looks in LOOKS.items() for look in looks for w in WIDTHS), *(windows(b, look, w, st['both'], own, listed, held, lanes) for look in ('uct', 'light|board=ember', 'uct:nord|blue-orange') for w in (1440, 390)),
                             *(printed(b, who, 'uct', st[who], lanes) for who in LOOKS), printed(b, 'both', 'light|board=ember', st['both'], lanes)); await b.close()
    print('\n==== what it comes to'); print(len(NOTED), 'views with something to look at'); print('never still:', LOST or 'none'); print('errors:', sorted(set(ERRS))[:20] or 'none'); print('wrong:', *(BAD or ['nothing']), sep='\n  ')
    (OUT / 'looks.txt').write_text('\n'.join(['wrong:', *BAD, '', 'never still:', *LOST, '', 'errors:', *ERRS, '', 'to look at:', *NOTED]), encoding='utf8'); say('all in order' if not (BAD or LOST or ERRS) else 'NOT IN ORDER'); sys.stdout.flush(); os._exit(1 if BAD or LOST or ERRS else 0)
asyncio.run(main())

"""daynote.py: one note for each day, seen and used in a real browser. Days with every kind of note are made, each is looked at in several looks and sizes
(reading and writing), and then the story is played: old words, one press, typing, leaving, coming back, the Notebook, privacy mode, letters typed too early."""
import json, pathlib, urllib.request
from zzlib import *
from playwright.async_api import async_playwright
PROBE = (HERE / 'look.js').read_text(encoding='utf8'); BAD = []; NOTED = []; ERRS = []
SAFARI = sys.argv[1:] == ['webkit']      # an iPhone's and an iPad's engine, touched with a finger
LOOKS = ('uct', 'light') if SAFARI else ('uct', 'light|board=ember', 'uct:sand', 'uct:nord|blue-orange', 'oled', 'light', 'uct|privacy'); WIDTHS = (820, 390) if SAFARI else (1440, 820, 390)
def slug(x): return re.sub('[^a-z0-9]+', '-', x.lower()).strip('-')
def listen(pg, tag):
    pg.on('pageerror', lambda e: not (SAFARI and 'ResizeObserver loop completed' in str(e)) and ERRS.append(f'{tag}: {str(e)[:200]}'))   # Safari's word for 'next frame', harmless
   ; pg.on('console', lambda m: m.type == 'error' and 'Failed to load resource' not in m.text and not (SAFARI and 'interactive-widget' in m.text) and ERRS.append(f'{tag}: console: {m.text[:200]}'))
    pg.on('response', lambda r: r.status >= 500 and not KNOWN.search(f"{r.status} {r.url.replace(BASE, '')}") and ERRS.append(f"{tag}: {r.status} {r.url.replace(BASE, '')[:120]}"))
# --- the days
def p(t=''): return {'type': 'paragraph', **({'content': [{'type': 'text', 'text': t}]} if t else {})}
def h(t, n=2): return {'type': 'heading', 'attrs': {'level': n}, 'content': [{'type': 'text', 'text': t}]}
def lst(kind, item, *lines, **at): return {'type': kind, **({'attrs': at} if at else {}), 'content': [{'type': item, **({'attrs': {'checked': c}} if item == 'taskItem' else {}), 'content': [p(t)]} for t, c in lines]}
RICH = [h('Morning', 1), p('Futures flat, NVDA strong before the open. I only want the first pullback, and I keep the size at $4,000 until the first trade works.'), h('Plan'),
        lst('taskList', 'taskItem', ('Stops in before the open', True), ('Half size on the first trade', False)), lst('bulletList', 'listItem', ('NVDA over 182.50, stop 179.20', 0), ('PLTR only if the market holds', 0)),
        lst('orderedList', 'listItem', ('Wait for the first 15 minutes', 0), ('Then the trend of the day', 0), start=1),
        {'type': 'table', 'content': [{'type': 'tableRow', 'content': [{'type': 'tableHeader', 'content': [p(x)]} for x in ('Level', 'Why')]}, {'type': 'tableRow', 'content': [{'type': 'tableCell', 'content': [p(x)]} for x in ('182.50', 'Breakout on volume')]}]},
        {'type': 'horizontalRule'}, {'type': 'blockquote', 'content': [p('Trade what is there.')]}, p('Made $1,250 and gave $310 back.')]
OLD = {'prepNotes': 'Watch NVDA over 182.50\nStop 179.20, risk $300', 'midDayNotes': 'Flat by noon', 'recapNotes': 'Sold the second half too early.\n\nNext time half at 2R', 'notes': 'Slept badly'}
def days(c):
    """name -> day; each a trading day of the last weeks, newest first."""
    out, n = {}, 1
    for name in ('empty', 'old', 'note', 'both', 'shared', 'locked', 'named', 'story', 'early', 'quiet'):
        d = back(n)
        while d in out.values(): n += 1; d = back(n)
        out[name] = d; n += 1
    def note(name, *blocks, title=None):
        s, b = call(c, 'POST', '/api/j2/notes/daily', {'date': out[name]}); assert s < 400, b
        s, b = call(c, 'PUT', f"/api/j2/notes/{b['note']['id']}", {'bodyJson': {'type': 'doc', 'content': list(blocks)}, **({'title': title} if title else {})}); assert s < 400, b
        return b['note']['id']
    def old(name, **texts): s, b = call(c, 'PUT', f'/api/j2/calendar/day/{out[name]}/notes', texts or OLD); assert s < 400, b
    ids = {'note': note('note', *RICH), 'both': note('both', p('Only the open today.'), p('Then out.')), 'shared': note('shared', p('My friends read this one.')), 'locked': note('locked', p('Finished, nothing to add.')), 'named': note('named', p('The best day of the month.'), title='The day NVDA broke out')}
    for name in ('old', 'both', 'shared', 'locked'): old(name)
    old('story', prepNotes='Old plan for the story', rules=[{'id': 'r1', 'label': 'Wait for the open', 'checked': True}])
    s, b = call(c, 'POST', f"/api/j2/notes/{ids['shared']}/share", {}); say('share', s)
    s, b = call(c, 'PATCH', f"/api/j2/notes/{ids['locked']}/lock", {'locked': True}); say('lock', s, str(b)[:80])
    return out, ids
def glance(c, day): s, b = call(c, 'GET', f'/api/j2/notes/daily?date={day}&full=1'); assert s == 200, b; return b
def text_of(c, day): g = glance(c, day); return [x['text'] for x in (g['note'] or {'lines': []})['lines']]
# --- looking
async def still(pg, limit=45):
    t = time.time(); last = None; since = t
    while time.time() - t < limit:
        n, text = await pg.evaluate(BUSY), await pg.evaluate('() => (' + WORDS + ")(document.querySelector('main') || document.body).join('|')"); now = time.time()
        if n or text != last: last, since = text, now
        elif now - since >= .9: return True
        await pg.wait_for_timeout(200)
    return False
async def looked(pg, tag, name):
    d = await pg.evaluate(PROBE); await pg.screenshot(path=str(OUT / f'{slug(tag)}--{name}.jpg'), type='jpeg', quality=70)
    if d['low'] or d['cut'] or d['out'] or d['wide']: NOTED.append(f"{tag} {name}: low {d['low'] or '-'} | cut {d['cut'] or '-'} | out {d['out'] or '-'}{' WIDE ' + str(d['wide']) if d['wide'] else ''}"); print('  ', NOTED[-1], flush=True)
    if [x for x in d['low'] if x.startswith('BROKEN')] or d['wide'] or d['out']: BAD.append(NOTED[-1])
async def day_page(pg, day): await go(pg, f'/journal-2-0/calendar/{day}'); await pg.wait_for_timeout(350); await still(pg)
def note(pg): return pg.locator('section').filter(has=pg.get_by_role('heading', name='Note', exact=True)).first
WRITE = re.compile(r'^Write')
async def press_write(pg):
    b = note(pg).get_by_role('button', name=WRITE).first; await b.scroll_into_view_if_needed(); await (b.tap() if SAFARI else b.click())
async def writing(pg, limit=45000): await pg.locator('.ProseMirror[contenteditable=true]').first.wait_for(state='visible', timeout=limit); await pg.wait_for_timeout(700)
async def walk(b, look, w, st, where, lanes):
    async with lanes:
        tag = f'{w} {look}'; t = time.time(); ctx = await context(b, 'pages', w, 1400 if w > 700 else 1800, look, st); pg = await ctx.new_page(); listen(pg, tag)
        try:
            await pg.goto(BASE + '/journal/calendar', wait_until='domcontentloaded', timeout=90000); await settle(pg, 600, 60000); await clear_first_run(pg); await looked(pg, tag, 'month')
            for name in ('empty', 'old', 'note', 'both', 'shared', 'locked', 'named'): await day_page(pg, where[name]); await looked(pg, tag, name)
            await day_page(pg, where['note']); await press_write(pg); await writing(pg); await looked(pg, tag, 'note-writing')
            await go(pg, '/journal'); await still(pg); await looked(pg, tag, 'today')
            say(tag, f'{time.time() - t:.0f}s')
        except Exception as e: BAD.append(f'{tag} STOPPED {type(e).__name__} {str(e)[:400]}'); say(BAD[-1]); await pg.screenshot(path=str(OUT / f'{slug(tag)}--STOPPED.jpg'), type='jpeg', quality=70)
        await ctx.close()
# --- the story
GRIP = """() => { const g = document.querySelector('.uctBlockHandle:not([hidden]) svg'), c = document.querySelector('[data-day-note]'), p = document.querySelector('[data-day-note] .ProseMirror > *'); if (!g || !c || !p) return null;
  const a = g.getBoundingClientRect(), b = c.getBoundingClientRect(), t = p.getBoundingClientRect(); return [Math.round(a.left - b.left), Math.round(t.left - a.right)]; }"""
async def grip_inside(pg, tag):
    """The handle of a paragraph stands between the card's border and the text. A finger has no handle."""
    if SAFARI: return
    await note(pg).locator('.ProseMirror > *').first.hover(); await pg.wait_for_timeout(250); at = await pg.evaluate(GRIP); check(at and at[0] >= 1 and at[1] >= 0, f'{tag}: the handle stands inside the card', at)
def check(ok, what, *more):
    print('  ', 'ok  ' if ok else 'BAD ', what, *([] if ok else more), flush=True)
    if not ok: BAD.append(f"{what} {' '.join(map(str, more))}"[:600])
def same_session(state):
    """The browser's own sign-in, for reading back: a second one of the same member would throw the browser out."""
    o = urllib.request.build_opener(); o.addheaders = [('Cookie', '; '.join(f"{k['name']}={k['value']}" for k in json.loads(pathlib.Path(state).read_text())['cookies']))]; return o
async def story(b, who, w, lanes):
    async with lanes:
        tag = f'story {w}'; st = await sign_in(b, who); c = same_session(st); where, ids = days(c); ctx = await context(b, who, w, 1000 if w > 700 else 844, 'uct', st); pg = await ctx.new_page(); listen(pg, tag); sent = []
        pg.on('request', lambda r: r.method != 'GET' and re.search(r'/api/j2/(notes|calendar)', r.url) and sent.append(f"{r.method} {r.url.replace(BASE, '')}"))
        try:
            await pg.goto(BASE + '/journal/calendar', wait_until='domcontentloaded', timeout=90000); await settle(pg, 600, 60000); await clear_first_run(pg)
            # looking writes nothing
            for name in ('empty', 'old', 'both', 'shared', 'story'):
                await day_page(pg, where[name]); n = await pg.get_by_role('heading', name='Note', exact=True).count(); check(n == 1, f'{tag}: one note card on the page', name, n)
            check(not sent, f'{tag}: looking at five days sends nothing', sent)
            # one press takes the old words in
            await day_page(pg, where['story']); body = await pg.locator('main').inner_text(); check('Old plan for the story' in body, f'{tag}: the old words are on the page'); await looked(pg, tag, '1-old-words')
            await press_write(pg); await writing(pg); await looked(pg, tag, '2-writing'); await grip_inside(pg, tag); await looked(pg, tag, '2-handle'); page = pg.locator('.ProseMirror').first; check('Old plan for the story' in await page.inner_text(), f'{tag}: they stand in the editor'); n = await pg.get_by_role('heading', name='Note', exact=True).count(); check(n == 1, f'{tag}: still one note card', n)
            await pg.keyboard.type('New words of the story'); await pg.wait_for_timeout(2500); check(text_of(c, where['story'])[-1:] == ['New words of the story'] and 'Old plan for the story' in text_of(c, where['story']), f'{tag}: both are saved', text_of(c, where['story']))
            check('old' not in glance(c, where['story']), f'{tag}: nothing waits any more')
            await day_page(pg, where['quiet']); await day_page(pg, where['story']); body = await pg.locator('main').inner_text(); check('New words of the story' in body and body.count('Old plan for the story') == 1, f'{tag}: back on the day it reads once', body[:600]); await looked(pg, tag, '3-back')
            # an empty day, typed right after the press
            n = len(sent); await day_page(pg, where['early']); await press_write(pg); await pg.keyboard.type('Typed at once'); await writing(pg); await pg.wait_for_timeout(2500)
            check(text_of(c, where['early'])[-1:] == ['Typed at once'], f'{tag}: letters typed right after the press arrive', text_of(c, where['early'])); print('    sent:', sent[n:], flush=True)
            # typed and gone before the editor is there
            await day_page(pg, where['quiet']); await press_write(pg); await pg.keyboard.type('Gone at once'); await go(pg, '/journal'); await pg.wait_for_timeout(3500); g = glance(c, where['quiet']); said = str(g); check(said.count('Gone at once') == 1, f'{tag}: letters typed and left behind are kept once', said[:400])
            # the shared note takes nothing without a yes
            await day_page(pg, where['shared']); await press_write(pg); await pg.wait_for_timeout(3500); await looked(pg, tag, '4-shared'); check(text_of(c, where['shared'])[:1] == ['My friends read this one.'] and 'Slept badly' not in text_of(c, where['shared']) and 'old' in glance(c, where['shared']), f'{tag}: private words stay out of a shared note', glance(c, where['shared']))
            check('Others can read this note' in await note(pg).inner_text(), f'{tag}: and the page says why'); await note(pg).get_by_role('button', name='Add to the note').click(); await pg.wait_for_timeout(600); await writing(pg); await pg.wait_for_timeout(2500)
            check('Slept badly' in text_of(c, where['shared']) and 'old' not in glance(c, where['shared']), f'{tag}: a yes puts them in', text_of(c, where['shared'])); await looked(pg, tag, '4-shared-added')
            await day_page(pg, where['locked']); body = await pg.locator('main').inner_text(); check('Finished, nothing to add.' in body, f'{tag}: a locked note reads'); await looked(pg, tag, '5-locked')
            # the same note in the Notebook, and back
            await go(pg, f"/journal/notebook?note={glance(c, where['story'])['note']['id']}"); await writing(pg); check('New words of the story' in await pg.locator('.ProseMirror').first.inner_text(), f'{tag}: the Notebook shows the same note'); await looked(pg, tag, '6-notebook')
            await day_page(pg, where['note']); await press_write(pg); await writing(pg); await pg.reload(wait_until='domcontentloaded'); await settle(pg, 600, 60000); check('Made $1,250' in await pg.locator('main').inner_text(), f'{tag}: a reload while writing shows the day again')
            say(tag, 'played')
        except Exception as e: BAD.append(f'{tag} STOPPED {type(e).__name__} {str(e)[:500]}'); say(BAD[-1]); await pg.screenshot(path=str(OUT / f'{slug(tag)}--STOPPED.jpg'), type='jpeg', quality=70)
        await ctx.close()
def webkit():
    # the machine may be newer than this Playwright knows: then the packages of the one before
    for more in ({}, {'PLAYWRIGHT_HOST_PLATFORM_OVERRIDE': 'ubuntu24.04-x64'}):
        r = subprocess.run([sys.executable, '-m', 'playwright', 'install', '--with-deps', 'webkit'], env={**os.environ, **more}, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=600); say('webkit', more or 'as it is', 'exit', r.returncode)
        if r.returncode == 0: os.environ.update(more); return
        print(r.stdout[-1500:], flush=True)
    raise SystemExit('no WebKit on this machine')
async def main():
    if SAFARI: webkit()
    prepare(browser=not SAFARI); members({'pages': {'trades': 14, 'options': 3, 'second': False}, 's1440': {'trades': 4, 'options': 0, 'second': False}, 's390': {'trades': 4, 'options': 0, 'second': False}, 's820': {'trades': 4, 'options': 0, 'second': False}})
    where, ids = days(login('pages')); say(where); lanes = asyncio.Semaphore(4)
    async with async_playwright() as p:
        b = await (p.webkit.launch() if SAFARI else p.chromium.launch(**LAUNCH)); st = await sign_in(b, 'pages')
        await asyncio.gather(*(story(b, f's{w}', w, lanes) for w in WIDTHS), *(walk(b, look, w, st, where, lanes) for look in LOOKS for w in WIDTHS)); await b.close()
    print('\n==== what it comes to'); print(len(NOTED), 'views with something to look at'); print('errors:', *(sorted(set(ERRS))[:30] or ['none']), sep='\n  '); print('wrong:', *(BAD or ['nothing']), sep='\n  ')
    (OUT / 'daynote.txt').write_text('\n'.join(['wrong:', *BAD, '', 'errors:', *ERRS, '', 'to look at:', *NOTED]), encoding='utf8'); say('all in order' if not (BAD or ERRS) else 'NOT IN ORDER'); sys.exit(1 if BAD or ERRS else 0)
asyncio.run(main())

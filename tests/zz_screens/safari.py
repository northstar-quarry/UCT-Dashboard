"""safari.py: where the keyboard goes in Safari's engine when a day's note is opened with "Write". Every step says which element has the focus,
where the selection stands and what the note holds. Compared with a tap into the text, and with the Notebook's own page."""
import sys
sys.argv = [sys.argv[0], 'webkit']
import pathlib
_src = (pathlib.Path(__file__).resolve().parent / 'daynote.py').read_text(encoding='utf8')
exec(compile(_src[:_src.index('async def walk(')], 'daynote.py', 'exec'))
exec(compile(_src[_src.index('def check('):_src.index('async def story(')], 'daynote.py', 'exec'))
exec(compile(_src[_src.index('def webkit():'):_src.index('async def main():')], 'daynote.py', 'exec'))
EARS = """(() => { const say = []; window.__say = say; const name = (e) => !e ? 'none' : e === document.body ? 'BODY' : (e.tagName || '?') + '.' + String((e.className && e.className.baseVal) || e.className || '').slice(0, 36) + (e.isContentEditable ? '[ce]' : '');
 window.__name = name; for (const k of ['focusin', 'focusout', 'keydown', 'beforeinput', 'input', 'touchstart', 'mousedown', 'click'])
  document.addEventListener(k, (e) => say.push(Math.round(performance.now()) + ' ' + k + ' ' + name(e.target) + (e.key ? ' key ' + e.key : '') + (e.data ? ' data ' + e.data : '') + (e.relatedTarget ? ' -> ' + name(e.relatedTarget) : '')), true) })()"""
WHERE = """() => { const s = getSelection(), p = document.querySelector('.ProseMirror'), n = s && s.anchorNode; return { active: __name(document.activeElement), doc: document.hasFocus(), sel: !n ? 'no selection' : p && p.contains(n) ? 'in the text at ' + (n.nodeType === 3 ? JSON.stringify(n.data.slice(-20)) : n.nodeName) + ':' + s.anchorOffset : 'outside, in ' + __name(n.nodeType === 3 ? n.parentElement : n),
  fields: document.querySelectorAll('[data-day-note] textarea').length, text: p ? p.innerText.replace(/\\n+/g, ' / ').slice(-70) : 'no editor' } }"""
ASKED = """(() => { const first = HTMLElement.prototype.focus; window.__asked = []; HTMLElement.prototype.focus = function (o) { const mine = this.classList?.contains('ProseMirror'), before = mine && getComputedStyle(this).visibility;
  first.call(this, o); if (mine) window.__asked.push(Math.round(performance.now()) + ' ' + before + (document.activeElement === this ? ' TAKEN' : ' refused, now on ' + window.__name(document.activeElement))) } })()"""
async def told(pg, what): print('      ', what, json.dumps(await pg.evaluate(WHERE), ensure_ascii=False), flush=True)
async def heard(pg, n=26): print('       heard:', ' | '.join((await pg.evaluate('() => { const s = window.__say; window.__say = []; const say = s.slice(); s.length = 0; window.__say = s; return say }'))[:n]), flush=True)
async def case(pg, c, tag, day, word, between=None, early=None):
    await day_page(pg, day); await heard(pg, 0); await press_write(pg); await told(pg, 'pressed')
    if early: await pg.keyboard.type(early)
    await writing(pg); await told(pg, 'the editor is there')
    if between: await between(); await told(pg, 'after that')
    print('       asked:', ' | '.join((await pg.evaluate('() => window.__asked.splice(0)'))[:12]), flush=True)
    await pg.keyboard.type(word); await pg.wait_for_timeout(300); await told(pg, 'typed'); await heard(pg, 12); await pg.wait_for_timeout(2500)
    lines = text_of(c, day); check(any(word.strip() in x for x in lines), f'{tag}: what was typed is in the note', lines[-3:])
async def one(b, who, w, touch, motion):
    tag = f"{w} {'finger' if touch else 'mouse'} {'still' if motion == 'reduce' else 'moving'}"; st = await sign_in(b, who); c = same_session(st); where, ids = days(c)
    ctx = await b.new_context(viewport={'width': w, 'height': 844 if w < 700 else 1000}, storage_state=st, has_touch=touch, is_mobile=touch and w < 700, locale='en-US', timezone_id='America/Chicago', reduced_motion=motion)
    await ctx.add_init_script(INIT); await ctx.add_init_script(EARS); await ctx.add_init_script(ASKED); pg = await ctx.new_page(); listen(pg, tag)
    global SAFARI; SAFARI = touch      # tap with a finger, click with a mouse
    try:
        await pg.goto(BASE + '/journal/calendar', wait_until='domcontentloaded', timeout=90000); await settle(pg, 600, 60000); await clear_first_run(pg)
        say(tag, 'plain'); await case(pg, c, f'{tag} plain', where['old'], 'Alpha one')
        say(tag, 'picture'); await case(pg, c, f'{tag} picture', where['both'], 'Beta two', lambda: pg.screenshot(path=str(OUT / f'{slug(tag)}-beta.jpg'), type='jpeg', quality=60))
        say(tag, 'hover'); await case(pg, c, f'{tag} hover', where['note'], 'Gamma three', lambda: note(pg).locator('.ProseMirror > *').first.hover())
        say(tag, 'early'); await case(pg, c, f'{tag} early', where['empty'], ' and more', early='At once')
        last = lambda: (note(pg).locator('.ProseMirror > *').last.tap() if touch else note(pg).locator('.ProseMirror > *').last.click())
        say(tag, 'touched'); await case(pg, c, f'{tag} touched', where['story'], 'Delta four', last)
        say(tag, 'the Notebook'); await go(pg, f"/journal/notebook?note={ids['named']}"); await writing(pg); await heard(pg, 0); at = pg.locator('.ProseMirror > *').last; await (at.tap() if touch else at.click()); await told(pg, 'touched'); await pg.keyboard.type('Epsilon five'); await pg.wait_for_timeout(2800); await told(pg, 'typed'); await heard(pg)
        check(any('Epsilon five' in x for x in text_of(c, where['named'])), f'{tag} Notebook: what was typed is in the note', text_of(c, where['named'])[-3:])
    except Exception as e: BAD.append(f'{tag} STOPPED {type(e).__name__} {str(e)[:500]}'); say(BAD[-1]); await pg.screenshot(path=str(OUT / f'{slug(tag)}--STOPPED.jpg'), type='jpeg', quality=70)
    await ctx.close()
async def main():
    webkit(); prepare(browser=False); members({k: {'trades': 4, 'options': 0, 'second': False} for k in ('m390', 'm820', 'm1440', 'n390', 'n1440')})
    async with async_playwright() as p:
        b = await p.webkit.launch()
        await asyncio.gather(*(one(b, *how) for how in (('m390', 390, True, 'reduce'), ('n390', 390, True, 'no-preference'), ('m820', 820, True, 'reduce'), ('m1440', 1440, False, 'reduce'), ('n1440', 1440, False, 'no-preference'))))
        await b.close()
    print('\n==== what it comes to'); print('errors:', *(sorted({e for e in ERRS if 'interactive-widget' not in e})[:30] or ['none']), sep='\n  '); print('wrong:', *(BAD or ['nothing']), sep='\n  '); sys.exit(1 if BAD else 0)
asyncio.run(main())

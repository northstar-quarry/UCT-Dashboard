// @vitest-environment node
// THROWAWAY (frame builder, 2026-12-30): the kept clip in Safari's engine and in Firefox, the product's own switch off and on: same picture, same hits,
// the hidden chart's fixed children cut, before and after flips? (Chrome was checked on 12-29: frameClip.lab.test.js.)
import { it, expect } from 'vitest'
import { writeFileSync, readFileSync, mkdirSync, existsSync } from 'node:fs'
import { spawnSync, spawn } from 'node:child_process'
import { join } from 'node:path'
import { OUT, say, J, diff, decode, serve } from './labkit'

const PORT = 5461, DIR = join(OUT, 'engines')
const PY = `
import json, sys, time
from playwright.sync_api import sync_playwright
url, out = sys.argv[1], sys.argv[2]
FIXED = open(out + '/fixed.js', encoding='utf-8').read(); HITS = open(out + '/hits.js', encoding='utf-8').read()
FORM = """()=>JSON.stringify([...document.querySelectorAll('[data-db-layer]')].map(e=>{const s=getComputedStyle(e);return [e.getAttribute('data-db-layer'),s.clip,s.clipPath,s.position]}))"""
READY = """()=>{if(!(window.__lab&&document.querySelector('[data-company-logo]')))return false;const s=__lab.state();return s.n>0&&s.covered+s.done===s.n&&s.anims===0&&s.fonts==='loaded'}"""
rep = []
with sync_playwright() as p:
    for engine in sys.argv[3].split(','):
        b = getattr(p, engine).launch()
        rep.append({'engine': engine, 'version': b.version})
        for theme in ('dark', 'light'):
            for run, key in (('off', '0'), ('off again', '0'), ('on', '1')):
                c = b.new_context(viewport={'width': 1484, 'height': 911}); c.add_init_script("try{localStorage.setItem('uct.press.keptClip','%s')}catch(e){}" % key)
                g = c.new_page(); errs = []; g.on('pageerror', lambda e: errs.append(str(e)[:200]))
                for n in range(3):
                    try:
                        g.goto(url + '&theme=' + theme, timeout=90000); g.wait_for_function(READY, timeout=90000); break
                    except Exception as e: errs.append('load ' + str(e)[:200])
                time.sleep(1.2)
                for step in ('as mounted', 'flipped', 'flipped back', 'with fixed children', 'fixed children flipped'):
                    if 'flipped' in step: g.evaluate('()=>{__flip()}')
                    if step == 'with fixed children': g.evaluate('()=>' + FIXED)
                    time.sleep(0.7); f = '%s-%s-%s-%s.png' % (engine, theme, run.replace(' ', '_'), step.replace(' ', '_')); g.screenshot(path=out + '/' + f)
                    rep.append({'engine': engine, 'theme': theme, 'run': run, 'step': step, 'file': f, 'hits': g.evaluate('()=>' + HITS), 'form': g.evaluate(FORM), 'errs': errs[:3]})
                c.close()
        b.close()
json.dump(rep, open(out + '/report.json', 'w'))
`
const FIXED = `(()=>{for(const l of document.querySelectorAll('[data-db-layer]')){const d=document.createElement('div');const f=l.getAttribute('data-db-layer')==='front';d.id=f?'fx-front':'fx-hidden';d.style.cssText='position:fixed;z-index:9;width:160px;height:60px;top:300px;left:'+(f?100:300)+'px;background:'+(f?'rgb(0,200,0)':'rgb(200,0,0)');l.appendChild(d)}return 1})()`
const HITS = `(()=>{const s=document.querySelector('[data-db-layer]').parentElement.getBoundingClientRect(),o={};for(let i=1;i<12;i++)for(let j=1;j<12;j++){const e=document.elementFromPoint(s.left+s.width*i/12,s.top+s.height*j/12),l=e&&e.closest('[data-db-layer]'),k=l?l.getAttribute('data-db-layer'):'none';o[k]=(o[k]||0)+1}
  const at=(x)=>{const e=document.elementFromPoint(x,330);return e?(e.id||e.tagName):'none'};return JSON.stringify({grid:o,front:at(150),hidden:at(350)})})()`
const sh = (cmd, args) => { const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 12 * 60000 }); if (r.status !== 0) throw new Error(`${cmd} ${args.slice(0, 4).join(' ')}: ${(r.stderr || r.stdout || String(r.error)).slice(-600)}`); return r.stdout }
const px = (buf, x, y) => { const a = decode(buf), i = (y * a.w + x) * a.bpp; return [a.px[i], a.px[i + 1], a.px[i + 2]].join(',') }

it('the kept clip in the other engines', { timeout: 40 * 60000 }, async () => {
  mkdirSync(DIR, { recursive: true }); writeFileSync(join(DIR, 'run.py'), PY); writeFileSync(join(DIR, 'fixed.js'), FIXED); writeFileSync(join(DIR, 'hits.js'), HITS)
  const IMAGE = 'mcr.microsoft.com/playwright/python:v1.58.0-noble'   // (Playwright does not install on this runner's Ubuntu 26.04; its own container carries the three engines)
  sh('docker', ['pull', '--quiet', IMAGE])
  const s = await serve('after', PORT), bad = []
  try {
    const c = spawn('docker', ['run', '--rm', '--network', 'host', '--ipc', 'host', '-v', `${DIR}:/w`, IMAGE, 'sh', '-c',
      `python3 -m pip install --quiet --break-system-packages playwright==1.58.0 && python3 /w/run.py 'http://127.0.0.1:${PORT}/frame-lab.html?mode=board&kinds=loaded&dress=1&extra=1' /w chromium,webkit,firefox`]); let err = ''
    c.stderr.on('data', (d) => { err = (err + d).slice(-1500) }); const code = await new Promise((ok) => c.on('exit', ok))
    if (code !== 0) say(`the driver ended with ${code}: ${err}`)
    expect(existsSync(join(DIR, 'report.json')), err).toBe(true)
    const rep = JSON.parse(readFileSync(join(DIR, 'report.json'), 'utf8')); for (const r of rep) if (r.version) say(`ENGINE ${r.engine} ${r.version}`)
    const pic = (e, t, run, step) => rep.find((r) => r.engine === e && r.theme === t && r.run === run && r.step === step)
    for (const e of ['chromium', 'webkit', 'firefox']) for (const t of ['dark', 'light']) for (const step of ['as mounted', 'flipped', 'flipped back', 'with fixed children', 'fixed children flipped']) {
      const [a, a2, b] = ['off', 'off again', 'on'].map((r) => pic(e, t, r, step)); if (!a || !a2 || !b) { bad.push(`${e} ${t} ${step}: missing`); continue }
      const [A, A2, B] = [a, a2, b].map((r) => readFileSync(join(DIR, r.file))), d = diff(A, B), c0 = diff(A, A2), slim = (x) => (x.same ? 'EQUAL' : `${x.n} px, by at most ${x.max}, box ${J(x.box)}`)
      const fixed = /fixed/.test(step) ? `; fixed box of the shown ${px(A, 150, 330)} / ${px(B, 150, 330)}, of the hidden ${px(A, 350, 330)} / ${px(B, 350, 330)}` : ''
      say(`${e} ${t} ${step}: picture ${slim(d)} (control ${slim(c0)}); hits ${a.hits === b.hits ? 'the same' : `${a.hits} / ${b.hits}`}${fixed}${b.errs.length ? ` errors ${b.errs.join(' | ')}` : ''}`)
      if (step === 'as mounted' && t === 'dark') say(`     form off ${a.form} | on ${b.form}`)
      if (!d.same || a.hits !== b.hits) bad.push(`${e} ${t} ${step}`)
    }
  } finally { await s.close().catch(() => {}) }
  say(bad.length ? `NOT THE SAME: ${bad.join('; ')}` : 'THE SAME IN ALL THREE ENGINES')
  expect(bad).toEqual([])
})

// @vitest-environment node
// THROWAWAY (frame builder, 2026-12-30): PAINTED AHEAD. The button goes down: the waiting chart is painted under the shown one (opacity 0). The release
// changes two opacity values and nothing else. What does the click's own frame cost then, what does the press's, and is the picture the same?
import { it, expect } from 'vitest'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { OUT, say, sleep, J, serve, chrome, tab, diff, q } from './labkit'

const PORT = 5451, URL_ = `http://127.0.0.1:${PORT}/frame-lab.html?mode=board&kinds=loaded&dress=2&extra=1`
const ROW = '[data-watch-sym]'
const VARIANTS = {
  'A today': { key: '0', how: 'flip' }, 'D kept clip': { key: '1', how: 'flip' },
  'E1 ahead, always promoted': { key: '0', how: 'ahead', always: true }, 'E2 ahead, promoted at the press': { key: '0', how: 'ahead' },
  'E0 both painted always (bound)': { key: '0', how: 'both' },
  'A today, tap 10 ms': { key: '0', how: 'flip', hold: 10 }, 'E2 ahead, tap 10 ms': { key: '0', how: 'ahead', hold: 10 },
}
const PARTS = ['Layerize', 'Paint', 'PrePaint', 'Commit', 'UpdateLayoutTree', 'Layout', 'HitTest', 'script', 'other']
const kindOf = (n) => (PARTS.includes(n) ? n : /FunctionCall|EvaluateScript|FireAnimationFrame|v8\.|V8\.|RunMicrotasks|EventDispatch|TimerFire|GC/.test(n) ? 'script' : 'other')
function own(evs, from, to) {
  const o = Object.fromEntries(PARTS.map((p) => [p, 0])), st = []
  for (const e of evs) {
    if (e.ts < from) continue
    if (e.ts >= to) break
    while (st.length && st[st.length - 1].end <= e.ts) st.pop()
    const d = (e.dur ?? 0) / 1000, top = st[st.length - 1]
    if (top) o[top.k] -= d
    const k = kindOf(e.name); o[k] += d; st.push({ end: e.ts + (e.dur || 0), k })
  }
  return o
}
const total = (o) => PARTS.reduce((a, n) => a + o[n], 0)
// the page's side: `how` flip = the product's own swap; ahead = paint on the press, opacity on the release, tidy after the frame; both = both layers painted for good
const PAGE = (v, tidyMs) => `(()=>{const OPEN='rect(-9999px, 9999px, 9999px, -9999px)',CUT='rect(0px, 0px, 0px, 0px)';
  let f=document.querySelector('[data-db-layer="front"]'),h=document.querySelector('[data-db-layer="shadow"]');const how=${J(v.how)},always=${!!v.always};
  if(how!=='flip'){h.className=f.className;h.removeAttribute('data-layer-rest');h.style.clip=how==='both'?OPEN:CUT;f.style.clip=OPEN;if(how==='both')h.style.opacity='0';if(how==='both'||always){f.style.willChange='opacity';h.style.willChange='opacity'}}
  let armed=false;const arm=()=>{if(armed)return;armed=true;h.style.opacity='0';h.style.clip=OPEN;if(!always){f.style.willChange='opacity';h.style.willChange='opacity'}};
  const tidy=(o,n)=>{if(o!==h)return;o.style.clip=CUT;o.style.opacity='';if(!always){o.style.willChange='';n.style.willChange=''}};
  const r=[...document.querySelectorAll('${ROW}')],cls=[...r[2].classList].filter(c=>!r[3].classList.contains(c));let last=null,k=0;
  window.__ev=[];new PerformanceObserver((l)=>{for(const e of l.getEntries())if(e.name==='click'||e.name==='pointerdown')__ev.push([e.name,Math.round(e.startTime*10)/10,Math.round((e.processingStart-e.startTime)*10)/10,Math.round((e.processingEnd-e.processingStart)*10)/10,e.duration])}).observe({type:'event',durationThreshold:16,buffered:false});
  addEventListener('pointerdown',(e)=>{if(!e.target.closest('${ROW}'))return;console.timeStamp('down');if(how==='ahead')arm()},true);
  addEventListener('click',(e)=>{const row=e.target.closest('${ROW}');if(!row)return;console.timeStamp('flip');
    if(how==='flip')__flip();else{if(how==='ahead')arm();f.style.opacity='0';h.style.opacity='1';const o=f;f=h;h=o;f.setAttribute('data-db-layer','front');h.setAttribute('data-db-layer','shadow');armed=false;
      if(how==='ahead')requestAnimationFrame(()=>setTimeout(()=>{console.timeStamp('tidy');tidy(o,f)},${tidyMs}))}
    for(const c of cls){if(last)last.classList.remove(c);row.classList.add(c)}last=row;k++;const L=f.querySelectorAll('[data-dress="line"] b');for(let i=0;i<24&&i<L.length;i++)L[i].textContent=String((i*37+k*13)%997)},true);
  return JSON.stringify(r.slice(4,18).map(x=>{const b=x.getBoundingClientRect();return[Math.round(b.left+b.width/2),Math.round(b.top+b.height/2)]}))})()`

it('painted ahead', { timeout: 45 * 60000 }, async () => {
  const s = await serve('after', PORT), b = await chrome(), res = {}, bad = []
  const open = async (v, tidyMs) => { const t = await tab(b); await t.send('Page.addScriptToEvaluateOnNewDocument', { source: `try{localStorage.setItem('uct.press.keptClip',${J(v.key)})}catch(e){}` }); await t.go(URL_); await t.settled(); const at = JSON.parse(await t.ask(PAGE(v, tidyMs))); await sleep(300); return { t, at } }
  try {
    { const t = await tab(b); try { await t.go(URL_) } catch { await t.go(URL_) } await sleep(5000); await t.close() }
    // the pictures: at rest, the button held, right after the release (before the tidy), after the tidy, at every step against today's
    const pics = {}
    for (const name of ['A today', 'A today', 'D kept clip', 'E1 ahead, always promoted', 'E2 ahead, promoted at the press', 'E0 both painted always (bound)']) {
      const { t, at } = await open(VARIANTS[name], 1500), P = {}, [x, y] = at[3]; const again = name === 'A today' && pics[name]
      const m = (type) => t.send('Input.dispatchMouseEvent', { type, x, y, ...(type === 'mouseMoved' ? {} : { button: 'left', clickCount: 1 }) })
      await m('mouseMoved'); await sleep(500); P.rest = await t.shot(); await m('mousePressed'); await sleep(500); P.held = await t.shot(); const lh = await t.layers()
      await m('mouseReleased'); await sleep(700); P.flipped = await t.shot(); await sleep(1600); P.tidied = await t.shot(); const lt = await t.layers(); await m('mousePressed'); await sleep(300); await m('mouseReleased'); await sleep(2300); P.back = await t.shot()
      if (!pics[name]) pics[name] = P
      const say1 = Object.keys(P).map((k) => { const d = diff(pics['A today'][k], P[k]); if (!d.same && !again) bad.push(`${name} ${k}`); return `${k} ${d.same ? 'EQUAL' : `${d.n} px, at most ${d.max}, box ${J(d.box)}`}` })
      say(`PICTURES ${name}${again ? ' (control)' : ''}: ${say1.join('; ')} | layers held ${lh.length} (${lh.filter((l) => l.draws).length} draw), after ${lt.length} (${lt.filter((l) => l.draws).length})`)
      if (t.errs.length) say(`   errors ${t.errs.slice(0, 2).join(' | ').slice(0, 300)}`)
      await t.close()
    }
    for (const rate of [1, 3]) for (let round = 0; round < 4; round++) {
      const names = Object.keys(VARIANTS), order = names.map((_, i) => names[(round % 2 ? names.length - 1 - i + round : i + round) % names.length])
      for (const name of order) {
        const v = VARIANTS[name], { t, at } = await open(v, 100); await t.send('Emulation.setCPUThrottlingRate', { rate }); await t.send('Page.bringToFront')
        const press = async (i) => { const [x, y] = at[i % at.length]; await t.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }); await sleep(260); await t.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }); await sleep(v.hold ?? 70); await t.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }); await sleep(560) }
        for (let i = 0; i < 3; i++) await press(i)
        await t.ask('void(__ev.length=0)'); const ev = await t.trace(async () => { for (let i = 3; i < 15; i++) await press(i) }); const times = await t.ask('__ev')
        const main = ev.find((e) => e.name === 'Commit' && e.ph === 'X'); if (!main) { say(`no Commit in the trace of ${name}`); await t.close(); continue }
        const mine = ev.filter((e) => e.ph === 'X' && e.pid === main.pid && e.tid === main.tid).sort((x, y) => x.ts - y.ts || (y.dur || 0) - (x.dur || 0))
        const mk = (n) => ev.filter((e) => e.name === 'TimeStamp' && e.pid === main.pid && e.tid === main.tid && (e.args?.data?.message || e.args?.data?.name) === n).map((e) => e.ts).sort((x, y) => x - y), cs = mine.filter((e) => e.name === 'Commit')
        const o = (res[`${rate}x ${name}`] ||= { parts: Object.fromEntries(PARTS.map((p) => [p, []])), sum: [], wall: [], down: [], late: [], noLayerize: 0, click: [], wait: [], pd: [] })
        const flips = mk('flip'), downs = mk('down'), tidies = mk('tidy')
        flips.forEach((m) => { const c = cs.find((e) => e.ts >= m); if (!c) return; const end = c.ts + c.dur, p = own(mine, m, end); for (const n of PARTS) o.parts[n].push(p[n]); o.sum.push(total(p)); o.wall.push((end - m) / 1000); if (!p.Layerize) o.noLayerize++ })
        downs.forEach((m) => { const c = cs.find((e) => e.ts >= m), f1 = flips.find((x) => x > m) ?? Infinity; if (c && c.ts < f1 + 200000) o.down.push(total(own(mine, m, Math.min(c.ts + c.dur, f1)))) })
        tidies.forEach((m) => { const c = cs.find((e) => e.ts >= m); if (c) o.late.push(total(own(mine, m, c.ts + c.dur))) })
        for (const [n, , w, , d] of times) { if (n === 'click') { o.click.push(d); o.wait.push(w) } else o.pd.push(d) }
        if (t.errs.length) say(`ERRORS ${name} ${t.errs.slice(0, 2).join(' | ').slice(0, 300)}`)
        await t.close()
      }
      writeFileSync(join(OUT, 'ahead.json'), J(res))
    }
  } finally { b.kill(); await s.close().catch(() => {}) }
  const f = (x) => (x == null ? '-' : x.toFixed(1)), pp = (v) => `${f(q(v, 0.5))} (p90 ${f(q(v, 0.9))})`
  for (const [k, o] of Object.entries(res)) say(`AHEAD ${k.padEnd(36)} click's frame ${pp(o.sum)}, to the commit ${pp(o.wall)} | release to pixels ${pp(o.click)}, its wait ${pp(o.wait)} | press's frame ${pp(o.down)}, tidy ${pp(o.late)} | ${PARTS.map((p) => `${p} ${f(q(o.parts[p], 0.5))}`).join(', ')} | without Layerize ${o.noLayerize} of ${o.sum.length}`)
  say(bad.length ? `PICTURES DIFFER: ${bad.join('; ')}` : 'EVERY PICTURE THE SAME')
  expect(Object.keys(res).length).toBe(Object.keys(VARIANTS).length * 2)
})

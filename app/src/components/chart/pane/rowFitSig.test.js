// (2026-12-11, the 8-linked-chart profile: 1.5 ms of each typed Enter serialising header rows) THE ROW'S MARKUP IS READ
// AGAIN ONLY WHEN THE ROW CHANGED (./rowFitSig), and never stale in the same task.
//   R1 an unchanged row: the signature is answered without reading the markup again
//   R2 a change made in this very task (a React commit, then its layout effect's read): a new signature at once
//   R3 a change of digits only answers the same signature (every digit reads as 0), a change of letters another
//   R4 no MutationObserver: the markup is read on every call, as before
// (2026-12-13, the flip's forced layout) THE PAGE'S LAYOUT GENERATION MOVES ONLY FOR WHAT CAN LAY SOMETHING OUT
//   G1 the tab title written on every switch (ChartsTitleSync, #5226) keeps every fit: the signature is the same
//   G2 ...and so do a script or a module preload added to <head>
//   G3 CONTROL: a stylesheet added, a style rule rewritten, a stylesheet link, the theme attribute: each a new generation
import { describe, it, expect, vi, afterEach } from 'vitest'
import { rowFitSig, layoutGeneration } from './rowFitSig'

/** A row whose markup reads are counted. */
function row(html) {
  const el = document.createElement('div')
  el.innerHTML = html
  document.body.appendChild(el)
  const desc = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML')
  let reads = 0
  Object.defineProperty(el, 'innerHTML', { configurable: true, get() { reads++; return desc.get.call(this) }, set(v) { desc.set.call(this, v) } })
  return { el, reads: () => reads }
}
afterEach(() => { document.body.innerHTML = ''; vi.unstubAllGlobals() })

describe('rowFitSig: the markup read once per change', () => {
  it('R1 an unchanged row is answered without reading its markup again', () => {
    const r = row('<span>NVDA</span><b>+1.25%</b>')
    const a = rowFitSig(r.el)
    expect(r.reads(), 'NON-VACUITY: the first call reads it').toBe(1)
    for (let i = 0; i < 5; i++) expect(rowFitSig(r.el)).toBe(a)
    expect(r.reads()).toBe(1)
  })
  it('R2 a change in this same task is seen by the next read (no stale signature)', () => {
    const r = row('<span>NVDA</span><b>+1.25%</b>')
    const a = rowFitSig(r.el)
    r.el.querySelector('span').textContent = 'MSFTX'          // a commit...
    const b = rowFitSig(r.el)                                  // ...and its layout effect's read, no await between
    expect(b).not.toBe(a)
    expect(r.reads()).toBe(2)
    r.el.querySelector('b').setAttribute('class', 'wide')      // an attribute: the same
    expect(rowFitSig(r.el)).not.toBe(b)
  })
  it('R3 digits only: the same signature; letters: another', async () => {
    const r = row('<span>NVDA</span><b>+1.25%</b>')
    const a = rowFitSig(r.el)
    r.el.querySelector('b').textContent = '+9.87%'
    expect(rowFitSig(r.el)).toBe(a)
    await Promise.resolve()
    r.el.querySelector('b').textContent = '+9.8x%'
    expect(rowFitSig(r.el)).not.toBe(a)
  })
  it('R4 no MutationObserver: read on every call, as before', () => {
    vi.stubGlobal('MutationObserver', undefined)
    const r = row('<span>AMD</span>')
    rowFitSig(r.el); rowFitSig(r.el); rowFitSig(r.el)
    expect(r.reads()).toBe(3)
  })
})

// the observer's callback runs after the task (a microtask): wait past it
const settle = () => new Promise((r) => setTimeout(r, 0))

describe('rowFitSig: the layout generation moves only for what can lay something out', () => {
  it('G1 the tab title written on a switch keeps every fit (the flip reads no layout for it)', async () => {
    const r = row('<span>NVDA</span><b>+1.25%</b>')
    const a = rowFitSig(r.el)
    const g = layoutGeneration()
    document.title = 'Charts · QQQ — UCT Intelligence'   // creates the <title> the first time
    await settle()
    document.title = 'Charts · SLV — UCT Intelligence'   // rewrites its text
    await settle()
    document.querySelector('title').firstChild.data = 'Charts · XLK — UCT Intelligence'
    await settle()
    expect(layoutGeneration()).toBe(g)
    expect(rowFitSig(r.el)).toBe(a)
  })
  it('G2 ...and so do a script and a module preload a lazy chunk adds', async () => {
    const r = row('<span>AMD</span>')
    const a = rowFitSig(r.el)
    const g = layoutGeneration()
    const pre = document.createElement('link')
    pre.setAttribute('rel', 'modulepreload')
    pre.setAttribute('href', '/assets/x.js')
    document.head.appendChild(pre)
    const sc = document.createElement('script')
    sc.textContent = '/* nothing */'
    document.head.appendChild(sc)
    await settle()
    sc.textContent = '/* still nothing */'
    await settle()
    pre.remove(); sc.remove()
    await settle()
    expect(layoutGeneration()).toBe(g)
    expect(rowFitSig(r.el)).toBe(a)
  })
  it('G3 CONTROL: a stylesheet, a rewritten rule, a stylesheet link and the theme each start a new generation', async () => {
    const r = row('<span>AMD</span>')
    const steps = [
      () => { const st = document.createElement('style'); st.id = 'g3'; st.textContent = '.x{font-size:20px}'; document.head.appendChild(st) },
      () => { document.getElementById('g3').textContent = '.x{font-size:30px}' },
      () => { const l = document.createElement('link'); l.setAttribute('rel', 'stylesheet'); l.setAttribute('href', '/a.css'); document.head.appendChild(l) },
      () => { document.documentElement.setAttribute('data-theme', 'light') },
      () => { document.getElementById('g3').remove() },
    ]
    for (const step of steps) {
      const a = rowFitSig(r.el)
      const g = layoutGeneration()
      step()
      await settle()
      expect(layoutGeneration(), String(step)).not.toBe(g)
      expect(rowFitSig(r.el), String(step)).not.toBe(a)
    }
  })
})

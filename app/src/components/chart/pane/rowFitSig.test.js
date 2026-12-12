// (2026-12-11, the 8-linked-chart profile: 1.5 ms of each typed Enter serialising header rows) THE ROW'S MARKUP IS READ
// AGAIN ONLY WHEN THE ROW CHANGED (./rowFitSig), and never stale in the same task.
//   R1 an unchanged row: the signature is answered without reading the markup again
//   R2 a change made in this very task (a React commit, then its layout effect's read): a new signature at once
//   R3 a change of digits only answers the same signature (every digit reads as 0), a change of letters another
//   R4 no MutationObserver: the markup is read on every call, as before
import { describe, it, expect, vi, afterEach } from 'vitest'
import { rowFitSig } from './rowFitSig'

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

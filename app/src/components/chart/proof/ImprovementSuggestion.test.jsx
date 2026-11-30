// H11 panel: closed it computes nothing; opened it shows one suggestion with its before / after against the base rate
// and the period it held on; the change is applied ONLY by the member's press, and a refused press is said.
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { parseFormula } from '../engine/ast/parse'
import { applyPatch } from '../builder/authoring/index'
import { settingsOf } from '../builder/authoring/derivedSettings'
import ImprovementSuggestion from './ImprovementSuggestion'

const P = (src) => { const r = parseFormula(src); if (!r.ok) throw new Error(r.error); return r.ast }
const DEF = applyPatch(null, { contract: 'uct.authoring.patch/1', baseRevision: 0, assumptions: [],
  ops: [{ op: 'create', name: 'x', outputs: [{ key: 'sig', label: 'Signal', tree: P('close > sma(close, 20)') }] }] },
{ gateCtx: { tf: 'D', symbol: 'AAPL' } }).definition
const N = 300
let seed = 11
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
const BARS = (() => { let c = 100; return Array.from({ length: N }, (_, i) => { c *= 1 + (rnd() - 0.5) * 0.04; return { t: i, o: c, h: c, l: c * 0.99, c } }) })()
const rose = (i) => i + 10 < N && BARS[i + 10].c > BARS[i].c
const fires = (pick) => BARS.map((_, i) => (i % 3 === 0 && pick(i) ? 1 : 0))
const lengthOf = (d) => settingsOf(d)[0].value
const compute = vi.fn((d) => ({ outputs: [{ key: 'sig', values: lengthOf(d) === 30 ? fires(rose) : (lengthOf(d) === 20 ? fires((i) => i % 2 === 0 || rose(i)) : fires((i) => !rose(i))) }] }))

function openPanel(container) {
  const d = container.querySelector('[data-improvement]')
  d.open = true
  fireEvent(d, new Event('toggle'))
}

describe('H11 ImprovementSuggestion', () => {
  it('computes nothing until opened, then suggests with before / after beside the base rate', async () => {
    compute.mockClear()
    const onApply = vi.fn(() => ({ ok: true }))
    const { container } = render(<ImprovementSuggestion def={DEF} bars={BARS} compute={compute} onApply={onApply} />)
    await new Promise((r) => { setTimeout(r, 20) })
    expect(compute).not.toHaveBeenCalled()
    openPanel(container)
    await waitFor(() => expect(container.querySelector('[data-improvement-suggest]')).toBeTruthy())
    const lines = [...container.querySelectorAll('[data-improvement-line]')].map((n) => n.textContent)
    expect(lines).toHaveLength(2)
    for (const l of lines) expect(l).toMatch(/\(every bar: /)
    expect(container.querySelector('[data-improvement-period]').textContent).toMatch(/halves|half/)
    expect(onApply).not.toHaveBeenCalled()
    fireEvent.click(container.querySelector('[data-improvement-apply]'))
    expect(onApply).toHaveBeenCalledTimes(1)
    expect(onApply.mock.calls[0][1]).toBe(30)
    expect(onApply.mock.calls[0][0].value).toBe(20)
    expect(screen.getByRole('status').textContent).toMatch(/Applied/)
  })

  it('a refused press says why and changes nothing it reports as applied', async () => {
    const onApply = vi.fn(() => ({ ok: false, message: 'The formula changed after this was suggested. Open the suggestion again.' }))
    const { container } = render(<ImprovementSuggestion def={DEF} bars={BARS} compute={compute} onApply={onApply} />)
    openPanel(container)
    await waitFor(() => expect(container.querySelector('[data-improvement-apply]')).toBeTruthy())
    fireEvent.click(container.querySelector('[data-improvement-apply]'))
    expect(screen.getByRole('alert').textContent).toMatch(/changed after this was suggested/)
    expect(container.querySelector('[data-improvement-applied]')).toBeNull()
  })
})

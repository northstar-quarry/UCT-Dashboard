// H15: the proof and backtest sections fit a 390 px phone (`phoneFit.js`). jsdom has no layout, so this rail pins
// the RULES each section carries; the layout itself was measured in Chromium at 390 and 360 px (the PR records it:
// without these rules the About sheet scrolled to 551 px wide, with them it is exactly the screen's width).
import { describe, it, expect } from 'vitest'
import { render, fireEvent, waitFor } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import SignalBacktest from './SignalBacktest'
import FindMoreLikeThis from './FindMoreLikeThis'
import { FIT_BOX, FIT_TABLE, FIT_CELL } from './phoneFit'

const close = { type: 'series', name: 'close' }
const def = { id: 'fit-1', compute: { kind: 'ast', fn: 'h', ast: close, trees: { v: close } }, plots: [{ key: 'v' }], inputs: [], meta: { name: 'Fit' } }
const bars = Array.from({ length: 120 }, (_, i) => ({ t: i, o: 100 + (i % 9), h: 101 + (i % 9), l: 99 + (i % 9), c: 100 + (i % 9) }))
const compute = () => ({ outputs: [{ key: 'v', title: 'Buy', values: bars.map((_, i) => (i % 4 === 0 ? 1 : 0)) }] })

describe('H15 phone fit', () => {
  it('the rules: a box never wider than its parent, a long word breaks, a table shares its width', () => {
    expect(FIT_BOX).toMatchObject({ minWidth: 0, maxWidth: '100%', overflowWrap: 'anywhere' })
    expect(FIT_TABLE).toMatchObject({ tableLayout: 'fixed' })
    expect(FIT_CELL).toMatchObject({ overflowWrap: 'anywhere' })
  })

  it('the G7 backtest box and its table carry them', async () => {
    const { container } = render(<SignalBacktest def={def} bars={bars} compute={compute} />)
    const box = container.querySelector('[data-signal-backtest]')
    expect(box.style.maxWidth).toBe('100%')
    expect(box.style.overflowWrap).toBe('anywhere')
    box.open = true
    fireEvent(box, new Event('toggle'))
    await waitFor(() => expect(container.querySelector('table')).not.toBeNull())
    expect(container.querySelector('table').style.tableLayout).toBe('fixed')
    expect(container.querySelector('td').style.overflowWrap).toBe('anywhere')
  })

  it('the find-more box carries them', () => {
    const { container } = render(<FindMoreLikeThis defId="u_0123456789ab" fetcher={async () => ({ ok: false, status: 500 })} />)
    expect(container.querySelector('[data-find-more]').style.maxWidth).toBe('100%')
  })

  it('a proof chip wraps on the phone tier, and the list text column may shrink', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/components/chart/proof/ProofBadges.module.css'), 'utf-8')
    expect(css).toMatch(/@media \(max-width: 640px\) \{\s*\.chip \{\s*white-space: normal;/)
    expect(css).toContain('grid-template-columns: 14px minmax(0, 1fr);')
  })
})

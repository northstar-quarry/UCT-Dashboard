// A narrow list says its setups in fewer words; the full ones stay in the row.
import { render } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import BoardRow from '../BoardRow'
import { shortWords, tightWords } from '../shortWords'
import { EXIT_WARNING_NAMES, exitWarningWords, setupWords } from '../../rsRows'
import { NO_FACT } from '../../rowFact'
import { PLAIN_STRUCTURE_NAMES } from '../../plainWords'

describe('short words', () => {
  test.each([
    ['Uptrend, no setup', 'Uptrend'], ['Pullback to the 8-day', '8-day pullback'], ['Pullback to the 21-day', '21-day pullback'],
    ['Pullback to the 8-day, tight range', '8-day, tight'], ['At pivot, tight range', 'At pivot, tight'], ['Below its 50-day line', 'Below 50-day'],
    ['RS high 12 sessions ago', 'RS high 12d ago'], ['RS high yesterday', 'RS high 1d ago'], ['14% below its high', '14% off high'],
  ])('%s is %s', (words, short) => expect(shortWords(words)).toBe(short))
  test('words that are short already are left as they are', () => {
    for (const w of ['Extended', 'At pivot', 'Tight range', 'RS high today', '', null]) expect(shortWords(w)).toBeNull()
  })
  test('every setup the rows can name fits a narrow list one way or the other', () => {
    const all = ['below_50', 'extended', 'at_pivot', 'pullback_8', 'pullback_21', 'uptrend'].flatMap(rs_setup => [setupWords({ rs_setup }), setupWords({ rs_setup, rs_tight: 1 })])
    expect(all.every(Boolean)).toBe(true)
    for (const w of all) expect((shortWords(w) || w).length, w).toBeLessThanOrEqual(15)
  })
  test('an exit warning is its name where the list is narrowest', () => {
    for (const name of EXIT_WARNING_NAMES) for (const age of [0, 1, 12]) {
      const words = exitWarningWords({ rs_exit_last: name, rs_exit_bars_ago: age })
      expect(tightWords(words)).toBe(name.replace(/^(Grateful Dead) Break$/, '$1'))
    }
    expect(tightWords('RS high yesterday')).toBeNull()
  })
  // A list 402 wide (a window 1440 across) on Windows, whose scrollbar takes ten of it: what its other cells leave for the
  // longest names, each beside its dot. Widths of the names: the page's own type at 12.5px, measured 2026-12-28.
  test('the longest names and the dot beside them fit the narrowest list that shows them', () => {
    const css = readFileSync(join(globalThis.process.cwd(), 'src/pages/screener/focus/board/Board.module.css'), 'utf8')
    const at = (from, re) => Number(re.exec(css.slice(css.indexOf(from)))[1])
    const band = '@container screener-results (min-width: 400.1px) and (max-width: 460px)', cells = '@container screener-results (min-width: 400.1px) and (max-width: 440px)'
    expect(css.indexOf(band)).toBeGreaterThan(css.indexOf(cells)) // the later one counts
    const row = { left: at(band, /padding-left: (\d+)px/), rs: at(band, /--w-rs_rank, calc\((\d+)px/), spark: at(band, /\.cSpark \{ width: (\d+)px/), ticker: at(cells, /--w-ticker, calc\((\d+)px/), chg: at(cells, /--w-chg_pct_1d, calc\((\d+)px/), price: at(cells, /--w-price, calc\((\d+)px/) }
    const right = at('@container screener-results (max-width: 460px) { .rLine {', /padding-right: (\d+)px/), gap = at('@container screener-results (max-width: 460px) { .rLine {', /gap: (\d+)px/)
    const room = 402 - 10 - Object.values(row).reduce((a, b) => a + b) - right - 6 - 18 - 7 * gap // 6 and 18: the radar's dot and the logo
    const dot = at(band, /\.cSetup \{ gap: (\d+)px/) + 5
    for (const [name, wide] of [['21-day pullback', 88.6], ['High Tight Flag', 87.5], ['Double bottom', 87.3], ['Exhaustion run', 86.3], ['Breaking down', 85.1], ['RS high 3d ago', 85], ['8-day pullback', 84.4], ['Grateful Dead', 79.9]]) expect(room - dot, name).toBeGreaterThanOrEqual(wide)
  })
  // The widths are the page's own (12.5px, measured 2026-12-27): the cell of a laptop's list holds about 90 pixels.
  test('every name in the base library fits the narrowest list that shows it', () => {
    const lib = readFileSync(join(globalThis.process.cwd(), '../api/services/screener/base_catalog.py'), 'utf8')
    const labels = [...lib.matchAll(/\blabel="([^"]+)"/g)].map(m => m[1])
    expect(labels.length).toBeGreaterThan(25)
    const wide = new Set(['High Tight Flag']) // 15 letters, 88 pixels
    for (const label of labels) {
      const words = PLAIN_STRUCTURE_NAMES[label] || label
      const drawn = tightWords(words) || shortWords(words) || words
      expect(wide.has(drawn) || drawn.length <= 14, `${label}: ${drawn}`).toBe(true)
    }
    expect(tightWords('No trades in the last session')).toBe('No trades')
    const css = readFileSync(join(globalThis.process.cwd(), 'src/pages/screener/focus/board/Board.module.css'), 'utf8')
    expect(css).toContain('.rLine[data-near] .cSetupText[data-tight]::after { content: attr(data-tight); }')
    expect(tightWords('Flat Base')).toBeNull()
  })
  test('a screen about the buy point says how far the price is from it, beside the base', () => {
    const row = near => render(<BoardRow r={{ ticker: 'NVDA' }} i={0} sel={false} price={1} chg={0} mode="line" caption="Short boxy base · 2.1% below pivot 9" near={near} onSelect={() => {}} />)
    const { getByText, unmount } = row('2.1% below')
    expect(getByText('2.1% below').closest('[role="option"]')).toHaveAttribute('data-near')
    expect(getByText('Short boxy base').parentElement.dataset.short).toBe('Boxy base')
    unmount()
    const plain = row(null)
    expect(plain.container.querySelector('[data-near]')).toBeNull()
    expect(plain.queryByText('2.1% below')).toBeNull()
    plain.unmount()
    // a row with no value keeps the number's place: without it a narrow list drew that row's mini chart there
    const none = row(NO_FACT)
    expect(none.getByText('—').closest('[role="option"]')).toHaveAttribute('data-near')
    expect(none.getByText('—')).toHaveAttribute('title', 'No value for this stock')
    expect(row('5.0% below').getByText('5.0% below')).not.toHaveAttribute('title')
  })
  test('the row holds both: the full words as its text and title, the short ones for the stylesheet', () => {
    const { getByText } = render(<BoardRow r={{ ticker: 'NVDA' }} i={0} sel={false} price={1} chg={0} mode="line" caption="Uptrend, no setup" onSelect={() => {}} />)
    const cell = getByText('Uptrend, no setup').parentElement
    expect(cell.dataset.short).toBe('Uptrend')
    expect(cell.parentElement.title).toBe('Uptrend, no setup')
    const css = readFileSync(join(globalThis.process.cwd(), 'src/pages/screener/focus/board/Board.module.css'), 'utf8')
    expect(css).toContain('.cSetupText[data-short]::after { content: attr(data-short); }')
  })
})

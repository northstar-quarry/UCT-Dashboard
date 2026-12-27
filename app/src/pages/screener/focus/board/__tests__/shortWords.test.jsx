// A narrow list says its setups in fewer words; the full ones stay in the row.
import { render } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import BoardRow from '../BoardRow'
import { shortWords } from '../shortWords'
import { setupWords } from '../../rsRows'

describe('short words', () => {
  test.each([
    ['Uptrend, no setup', 'Uptrend'], ['Pullback to the 8-day', '8-day pullback'], ['Pullback to the 21-day', '21-day pullback'],
    ['Pullback to the 8-day, tight range', '8-day, tight'], ['At pivot, tight range', 'At pivot, tight'], ['Below its 50-day line', 'Below 50-day'],
    ['RS high 12 sessions ago', 'RS high 12d ago'], ['14% below its high', '14% off high'],
  ])('%s is %s', (words, short) => expect(shortWords(words)).toBe(short))
  test('words that are short already are left as they are', () => {
    for (const w of ['Extended', 'At pivot', 'Tight range', 'RS high today', '', null]) expect(shortWords(w)).toBeNull()
  })
  test('every setup the rows can name fits a narrow list one way or the other', () => {
    const all = ['below_50', 'extended', 'at_pivot', 'pullback_8', 'pullback_21', 'uptrend'].flatMap(rs_setup => [setupWords({ rs_setup }), setupWords({ rs_setup, rs_tight: 1 })])
    expect(all.every(Boolean)).toBe(true)
    for (const w of all) expect((shortWords(w) || w).length, w).toBeLessThanOrEqual(15)
  })
  test('the row holds both: the full words as its text and title, the short ones for the stylesheet', () => {
    const { getByText } = render(<BoardRow r={{ ticker: 'NVDA' }} i={0} sel={false} price={1} chg={0} mode="line" caption="Uptrend, no setup" onSelect={() => {}} />)
    const cell = getByText('Uptrend, no setup').parentElement
    expect(cell.dataset.short).toBe('Uptrend')
    expect(cell.parentElement.title).toBe('Uptrend, no setup')
    const css = readFileSync(join(process.cwd(), 'src/pages/screener/focus/board/Board.module.css'), 'utf8')
    expect(css).toContain('.cSetupText[data-short]::after { content: attr(data-short); }')
  })
})

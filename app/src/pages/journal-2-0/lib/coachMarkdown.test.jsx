import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'
import { codeWords, plainWords, renderInline, renderMarkdown } from './coachMarkdown'

const draw = (md) => render(<div>{renderMarkdown(md)}</div>).container.firstChild
const shape = (el) => [...el.children].map((n) => `${n.tagName} ${n.textContent}`)

describe('what Compass writes, drawn', () => {
  it('emphasis, code, quotes and small headings are drawn; none of their marks stay in the words', () => {
    const el = draw('#### Next\n\nBuy *half size* with `a tight stop`, and **never *more***.\n\n> Trade the first pullback,\n> not the first candle.\n\n- One\n> Two')
    expect(shape(el)).toEqual(['H3 Next', 'P Buy half size with a tight stop, and never more.', 'BLOCKQUOTE Trade the first pullback,\nnot the first candle.', 'UL One', 'BLOCKQUOTE Two'])
    expect([...el.querySelectorAll('em')].map((n) => n.textContent)).toEqual(['half size', 'more'])
    expect(el.querySelector('code').textContent).toBe('a tight stop')
    expect(el.querySelector('strong em').textContent).toBe('more')
    expect(el.textContent).not.toMatch(/[*`>#]/)
  })

  it('a star or an underscore that is not a mark stays what it is', () => {
    const el = draw('2*3*4 lots, 5 * 3 * 2, a_ and _b')
    expect(el.textContent).toBe('2*3*4 lots, 5 * 3 * 2, a_ and _b')
    expect(el.querySelector('em')).toBeNull()
    expect(draw('An _early_ exit').querySelector('em').textContent).toBe('early')
  })

  it('a code is written as words, with a capital only at the start of a line', () => {
    expect(codeWords('early_exit cost you, and so did fomo_entry and adding_to_loser')).toBe('Early exit cost you, and so did FOMO entry and adding to loser')
    expect(draw('- `early_exit`: 4 trades\n- Your early_exit').textContent).toBe('Early exit: 4 tradesYour early exit')
  })

  it('a backslash before a mark is not a word either', () => {
    const el = draw('It cost \\$1,240 on fomo\\_entry, 2 \\* 3 lots')
    expect(el.textContent).toBe('It cost $1,240 on FOMO entry, 2 * 3 lots')
    expect(el.querySelector('[data-private]').textContent).toBe('$1,240')
    expect(plainWords('Your early\\_exit cost \\$40')).toBe('Your early exit cost $40')
  })

  it('the member’s dollars carry the privacy mask, everywhere in the text', () => {
    const el = draw('## Net +$842.10\n\nYou made **+$2,140** and paid `$12`.\n\n- Fees: $3.50\n\n> It cost $40.')
    const masked = [...el.querySelectorAll('[data-private]')].map((n) => n.textContent)
    expect(masked).toEqual(['+$842.10', '+$2,140', '$12', '$3.50', '$40'])
    const rest = el.cloneNode(true); rest.querySelectorAll('[data-private]').forEach((n) => n.remove())
    expect(rest.textContent).not.toContain('$')
  })

  it('the words without their marks, to copy or to read aloud', () => {
    expect(plainWords('## Risk\n- **Two** early_exit trades\n\n---\n\n> Wait for *9:45*.\n* Then `buy`')).toBe('Risk\n- Two early exit trades\n\n\nWait for 9:45.\n- Then buy')
    expect(plainWords(null)).toBe('')
  })

  it('a table the member asked for is a table: names over the columns, numbers at the right, dollars masked, no bar left', () => {
    const el = draw('Here it is:\n| Setup | Trades | P&L | Note |\n|:---|---:|---|---|\n| **Breakout** | 12 | -$1,240 | early_exit |\n| Pullback | 30 | +$2,140.50 | |\nThat is all.')
    expect([...el.children].map((n) => n.tagName)).toEqual(['P', 'DIV', 'P'])
    const rows = [...el.querySelectorAll('tr')].map((tr) => [...tr.children].map((c) => c.textContent))
    expect(rows).toEqual([['Setup', 'Trades', 'P&L', 'Note'], ['Breakout', '12', '-$1,240', 'Early exit'], ['Pullback', '30', '+$2,140.50', '']])
    expect([...el.querySelectorAll('thead th')].map((c) => 'right' in c.dataset)).toEqual([false, true, true, false])
    expect([...el.querySelectorAll('tbody th')].map((c) => c.getAttribute('scope'))).toEqual(['row', 'row'])
    expect([...el.querySelectorAll('[data-private]')].map((n) => n.textContent)).toEqual(['-$1,240', '+$2,140.50'])
    expect(el.textContent).not.toMatch(/\||--/)
  })

  it('a table and a block of code still being written show no marks either', () => {
    expect(draw('| Setup | Tra').textContent).toBe('SetupTra')
    expect(draw('| Setup | Trades |\n|--').textContent).toBe('SetupTrades')
    expect(draw('|--')?.textContent).toBe('')
    expect(draw('```\nstop = low - 0.10').textContent).toBe('stop = low - 0.10')
  })

  it('a block of code, a small heading, a list to tick and a link: the words, without their marks', () => {
    const el = draw('```text\nif price < stop:\n    sell $500\n```\n##### Next\n- [ ] Wait\n- [x] Read [the note](/journal/notebook) and [this](https://example.com/a)')
    expect(shape(el)).toEqual(['PRE if price < stop:\n    sell $500', 'H3 Next', 'UL WaitRead the note and this (https://example.com/a)'])
    expect(el.querySelector('pre [data-private]').textContent).toBe('$500')
    expect(el.querySelector('a')).toBeNull()
  })

  it('a table and a block of code are plain words too, to copy or to read aloud', () => {
    expect(plainWords('| Setup | Trades |\n|---|---|\n| **Breakout** | 12 |\n\n```\nhalf size\n```\n- [ ] Wait')).toBe('Setup, Trades\nBreakout, 12\n\nhalf size\n- Wait')
  })

  it('takes nothing, and a number, without throwing', () => {
    expect(renderMarkdown('')).toEqual([])
    expect(render(<p>{renderInline(12)}</p>).container.textContent).toBe('12')
  })
})

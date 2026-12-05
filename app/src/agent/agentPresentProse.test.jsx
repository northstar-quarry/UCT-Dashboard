// ⭐ THE CARD HOLDS THE NUMBERS; PROSE ONLY INTERPRETS (owner live findings 2026-12-05: "Fundamentals responses duplicate
// the same information in cards and prose"). A capability answers with its full text (the transcript and history keep
// it) AND a card (labelled figures or a table). present.js shows the figures ONCE, in the card: a prose line whose every
// figure the card already shows is left out of the prose the member sees (under the card and under Details). A line
// with anything else (a source, a freshness note, a figure the card does not show) stays whole.
// Every ticker and value below is invented.
import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'
import { presentOf, interpretiveText } from './present'
import AgentResult from './AgentResult'

const PROFILE = {
  text: [
    'ABCD — Example Corp · Technology / Software',
    'Price $123.45, +1.20% today',
    'Market cap $1.23T · P/E 45.60 trailing, 30.10 forward',
    'Next earnings: Jan 22, 2027 (scheduled date from the data vendor)',
    'Source: UCT fundamentals (data vendor snapshot, refreshed about every 30 minutes).',
  ].join('\n'),
  present: { kind: 'metrics', title: 'ABCD — Example Corp', short: 'ABCD', items: [
    { label: 'Price', value: '$123.45', aka: ['price'] },
    { label: 'Change', value: '+1.20%', aka: ['change'] },
    { label: 'Market cap', value: '$1.23T', aka: ['market cap'] },
    { label: 'P/E (trailing)', value: '45.60', aka: ['pe'] },
    { label: 'P/E (forward)', value: '30.10', aka: ['forward pe'] },
    { label: 'Next earnings', value: 'Jan 22, 2027', aka: ['earnings'] },
  ] },
}
const count = (hay, needle) => hay.split(needle).length - 1

describe('fundamentals: each figure once, in the card', () => {
  it('the profile card: Details keeps the source line, never a line that only restates the card', () => {
    const v = presentOf(PROFILE, { message: 'tell me about ABCD' })
    expect(v.kind).toBe('metrics')
    expect(v.details.text).toContain('Source: UCT fundamentals')
    expect(v.details.text).toContain('ABCD — Example Corp · Technology / Software')
    for (const fig of ['$123.45', '$1.23T', '45.60', 'Jan 22, 2027']) expect(v.details.text).not.toContain(fig)
    const { container } = render(<AgentResult view={v} />)
    for (const fig of ['$123.45', '$1.23T', '45.60', '30.10', '+1.20%']) expect(count(container.textContent, fig)).toBe(1)
  })
  it('asked for DEPTH: the prose under the card interprets and discloses; it does not repeat the figures', () => {
    const v = presentOf(PROFILE, { message: 'explain ABCD fundamentals in detail' })
    expect(v.kind).toBe('metrics')
    expect(v.text).toContain('Source: UCT fundamentals')
    expect(v.text).not.toContain('$1.23T')
    const { container } = render(<AgentResult view={v} />)
    for (const fig of ['$123.45', '$1.23T', '45.60', '30.10']) expect(count(container.textContent, fig)).toBe(1)
  })
  it('FOCUS on one figure: Details holds the full grid, and no prose line restating it', () => {
    const v = presentOf(PROFILE, { message: "what's ABCD's market cap?" })
    expect(v).toMatchObject({ kind: 'value', value: '$1.23T' })
    expect(v.details.items).toHaveLength(6)
    expect(v.details.text).not.toMatch(/Market cap \$1\.23T/)
    expect(v.details.text).toContain('Source: UCT fundamentals')
  })
  it('fundamentals history (prose + table): the value lines live in the table only; the lead and the notes stay', () => {
    const text = [
      'ABCD (Example Corp) over time, each value as known when its filing became public:',
      '• Revenue: $1.20B (period to Mar 31, 2026), $1.10B (period to Dec 31, 2025)',
      'A value updates when the 10-Q or 10-K is filed, which can follow the earnings release by days.',
    ].join('\n')
    const table = { columns: [{ key: 'metric', label: 'Metric' }, { key: 'period', label: 'Period end' }, { key: 'value', label: 'Value' }],
      rows: [{ metric: 'Revenue', period: 'Mar 31, 2026', value: '$1.20B' }, { metric: 'Revenue', period: 'Dec 31, 2025', value: '$1.10B' }] }
    const v = presentOf({ text, table }, { message: 'ABCD revenue history' })
    expect(v.kind).toBe('table')
    expect(v.text).toBe('ABCD (Example Corp) over time, each value as known when its filing became public:')
    expect(v.details.text).not.toContain('$1.20B')
    expect(v.details.text).toContain('A value updates when the 10-Q or 10-K is filed')
  })
})

describe('interpretiveText: what counts as restating', () => {
  const shown = ['$1.23T', '45.60', 'Jan 22, 2027']
  it('drops a line only when EVERY figure in it is one the card shows', () => {
    expect(interpretiveText('Market cap $1.23T · P/E 45.60 trailing', shown)).toBe('')
    expect(interpretiveText('Market cap $1.23T · P/E 45.60 trailing, 12.30 forward', shown)).toBe('Market cap $1.23T · P/E 45.60 trailing, 12.30 forward')
  })
  it('keeps lines with no figures, or only small counts (never read as a card figure)', () => {
    expect(interpretiveText('Source: a vendor snapshot.\nRefreshed about every 30 minutes.', shown)).toBe('Source: a vendor snapshot.\nRefreshed about every 30 minutes.')
  })
  it('a figure inside a longer number is not the card\'s figure', () => {
    expect(interpretiveText('Book value 145.60', shown)).toBe('Book value 145.60')
  })
  it('nothing shown → the text as it is', () => {
    expect(interpretiveText('Price $1.00', [])).toBe('Price $1.00')
  })
})

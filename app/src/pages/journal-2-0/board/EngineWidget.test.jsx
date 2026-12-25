import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import EngineWidget from './EngineWidget'
import { FILTERED_OUT, LOADING_SENTENCE, NOTHING_YET } from './boardWords'
import Waiting from './Waiting'

const EMPTY = 'No closed trades in this range. Widen the range, or log a trade.'
const card = (over = {}) => ({ payload: { view: 'number', sourceKey: 'closed_trades', empty: EMPTY, measures: [], rows: [], scope: {}, ...over } })

describe('a board widget with nothing to show', () => {
  it('blames the board\'s filters when they are why, and does not send the member to log a trade', () => {
    render(<EngineWidget card={card({ scope: { sides: ['Short'] } })} asked={{ sides: ['Short'] }} />)
    expect(screen.getByText(FILTERED_OUT)).toBeInTheDocument()
    expect(screen.queryByText('Log a trade')).toBeNull()
  })
  it('keeps its own sentence with no filter, with one its data has no field for, and for another source', () => {
    const { rerender } = render(<EngineWidget card={card()} />)
    expect(screen.getByText(/Widen the range/)).toBeInTheDocument()
    rerender(<EngineWidget card={card()} asked={{ sides: ['Short'] }} />)
    expect(screen.getByText(/Widen the range/)).toBeInTheDocument()
    rerender(<EngineWidget card={card({ sourceKey: 'notes', empty: 'No notes match.', scope: { symbol: 'NVDA' } })} asked={{ symbol: 'NVDA' }} />)
    expect(screen.getByText('No notes here yet.')).toBeInTheDocument()
  })
})

describe('privacy mode', () => {
  const P = { view: 'number', sourceKey: 'closed_trades', scope: {}, rows: [], measures: [{ label: 'Net P&L', fmt: 'money', kind: 'sum' }, { label: 'Win rate', fmt: 'pct', kind: 'avg' }],
    value: { v1: 4812.5, n1: 9, s1: '', v2: 0.5, n2: 9, s2: '', n: 9 } }
  const B = { ...P, view: 'bar', value: undefined, rows: [{ label: 'Flag', v1: 1500, n1: 9, s1: '', v2: 0.5, n2: 9, s2: '' }, { label: 'VCP', v1: -900, n1: 9, s1: '', v2: 0.4, n2: 9, s2: '' }] }
  afterEach(() => { delete document.documentElement.dataset.privacy })
  const words = c => c.innerHTML       // the spoken labels and tooltips too, not only what is drawn
  it('writes none of the member\'s dollars, in any view, and keeps the percents', () => {
    document.documentElement.dataset.privacy = 'on'
    for (const payload of [P, B, { ...B, view: 'table' }, { ...B, view: 'list' }]) {
      const { container, unmount } = render(<EngineWidget card={{ payload }} />)
      expect(words(container), payload.view).not.toMatch(/4,?812|1,?500|\$|\b900\b/)
      expect(words(container), payload.view).toMatch(/50\.0%/)
      expect(container.querySelector('[data-testid="engine-widget"]').hasAttribute('data-private-chart'), payload.view).toBe(payload.view === 'bar')
      unmount()
    }
  })
  it('CONTROL: with it off they are written, and nothing is masked', () => {
    const { container } = render(<EngineWidget card={{ payload: P }} />)
    expect(words(container)).toMatch(/\+\$4,813/)              // a board rounds from $1,000 (4,812.50 here)
    expect(container.querySelector('[data-masked]')).toBeNull()
  })
})

const AVG = { ...{ view: 'bar', sourceKey: 'closed_trades', scope: {}, measures: [{ label: 'Expectancy (R)', fmt: 'r', kind: 'avg', unit: 'trades' }] },
  coverage: [{ have: 58, total: 63, reason: '5 have no stop' }], value: { v1: 0.8, n1: 58, s1: '', n: 63 },
  rows: [{ label: 'VCP', v1: 1.3, n1: 9, s1: 'small', n: 9 }, { label: 'Flag', v1: null, n1: 3, s1: 'hide', n: 3 }, { label: 'Pullback', v1: 0.5, n1: 40, s1: '', n: 40 }] }

describe('small samples on a board', () => {
  it('fades the figure and says what fading means once, in the line that carries the notes', () => {
    for (const view of ['bar', 'table']) {
      const { container, unmount } = render(<EngineWidget card={{ payload: { ...AVG, view } }} />)
      const keys = screen.getAllByTestId('small-key')
      expect(keys, view).toHaveLength(1)
      expect(keys[0].textContent).toBe('Faded: small sample')
      expect(keys[0].parentElement.contains(screen.getByTestId('built-coverage')), view).toBe(true)
      if (view === 'bar') {
        expect(container.querySelectorAll('rect[data-small]')).toHaveLength(1)
        expect(container.querySelectorAll('text[data-small]')).toHaveLength(1)
      } else {
        const faint = text => screen.getByText(text, { exact: false, selector: 'td' }).className
        expect(faint('+1.3R')).toMatch(/faint/)
        expect(faint('+0.5R')).not.toMatch(/faint/)
        expect(container.querySelector('td [class*="altCaption"]').textContent).toBe(', small sample')   // a screen reader is told
      }
      expect(container.textContent).toContain('Too few (3)')
      expect(container.textContent).not.toContain('Not enough trades yet')
      unmount()
    }
  })
  it('CONTROL: says nothing about fading when no figure is faded', () => {
    render(<EngineWidget card={{ payload: { ...AVG, rows: [AVG.rows[2]] } }} />)
    expect(screen.queryByTestId('small-key')).toBeNull()
  })
})

describe('several empty widgets on one board', () => {
  it('a hushed one says only that there is nothing; the reason is another widget\'s to give', () => {
    render(<EngineWidget card={card()} hush />)
    expect(screen.getByText(NOTHING_YET)).toBeInTheDocument()
    expect(screen.queryByText(/Widen the range/)).toBeNull()
    expect(screen.queryByText('Log a trade')).toBeNull()
  })
})

describe('until the figures arrive', () => {
  it('draws the shape it is about to be, and says "Loading" once, to a screen reader only', () => {
    for (const kind of ['number', 'chart', 'bar', 'table', 'list', 'part']) {
      const { container, unmount } = render(<Waiting kind={kind} />)
      expect(screen.getByRole('status')).toHaveAttribute('data-kind', kind)
      expect(container.querySelectorAll('i').length, kind).toBeGreaterThan(0)
      expect(screen.getByText(LOADING_SENTENCE)).toHaveClass('sr-only')
      unmount()
    }
  })
  it('a part that may end as one sentence waits as one line', () => {
    const { container } = render(<Waiting kind="line" />)
    expect(container.querySelectorAll('i')).toHaveLength(1)
  })
})

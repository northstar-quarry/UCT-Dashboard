import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import SavedIndicatorScans from './SavedIndicatorScans'
import { indicatorsFrom } from './builderModel'

const nameOf = (id) => ({ u_aaaaaaaaaaaa: 'My RSI' }[id] || 'An indicator no longer saved')
const outputLabelOf = (_id, k) => ({ rsi: 'RSI', buy: 'Buy signal' }[k] || k)
const base = { onRetry: () => {}, onDelete: async () => ({ ok: true }), nameOf, outputLabelOf }

const SCANS = [
  { scan_id: 'isc_1', def_id: 'u_aaaaaaaaaaaa', output: 'rsi', name: 'Oversold', params: { length: 9 },
    test: { kind: 'level', condition: 'cross_below', threshold: 30 },
    list: { ran_at: 1765526400, result: { state: 'done', session: '2026-12-11', hit_count: 2,
      hits: [{ sym: 'AAA', t: '2026-12-11', value: 28.4 }, { sym: 'BBB', t: '2026-12-11', value: 29.9 }],
      coverage: { universe: 6000, answered: 5800, hits: 2, refused: 150, not_reached: 50 },
      refusals: { 'data-late': { count: 150, why: 'the newest closed bar is 2026-12-09', symbols: ['CCC', 'DDD'] },
        'not-reached': { count: 50, why: 'the nightly budget ended first', symbols: ['ZZZ'] } } } } },
  { scan_id: 'isc_2', def_id: 'u_aaaaaaaaaaaa', output: 'rsi', name: null, params: {},
    test: { kind: 'level', condition: 'above', threshold: 70 }, list: null },
  { scan_id: 'isc_4', def_id: 'u_aaaaaaaaaaaa', output: 'rsi', name: null, params: {}, op: 'and',
    test: { kind: 'level', condition: 'above', threshold: 70 },
    conditions: [{ output: 'rsi', test: { kind: 'level', condition: 'above', threshold: 70 } },
      { output: 'buy', test: { kind: 'signal', policy: 'is_true' } }],
    list: { ran_at: 1765526400, result: { state: 'done', session: '2026-12-11', op: 'and', hit_count: 1,
      hits: [{ sym: 'NVDA', t: '2026-12-11', value: 75.5, values: [75.5, 1] }],
      coverage: { universe: 3, answered: 2, hits: 1, refused: 1, not_reached: 0 },
      refusals: { 'no-value': { count: 1, why: 'no value on the newest bar', symbols: ['QQQ'], cond: 1 } } } } },
  { scan_id: 'isc_3', def_id: 'u_gonegonegone', output: 'x', name: 'Gone', params: {},
    test: { kind: 'signal', policy: 'is_true' },
    list: { ran_at: 1765526400, result: { state: 'refused', gate: 'not-found', why: 'this indicator is not one of your saved indicators' } } },
]

describe('SavedIndicatorScans', () => {
  it('loading, error with retry, and empty states', () => {
    const onRetry = vi.fn()
    const { rerender } = render(<SavedIndicatorScans {...base} status="loading" scans={[]} />)
    expect(screen.getByTestId('saved-loading')).toBeTruthy()
    rerender(<SavedIndicatorScans {...base} onRetry={onRetry} status="error" error="The server answered 500." scans={[]} />)
    expect(screen.getByTestId('saved-error').textContent).toMatch(/500/)
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(onRetry).toHaveBeenCalled()
    rerender(<SavedIndicatorScans {...base} status="ready" scans={[]} />)
    expect(screen.getByTestId('saved-empty').textContent).toMatch(/No saved scans yet/)
  })

  it('shows each nightly list: hits, coverage and refusals by name', () => {
    render(<SavedIndicatorScans {...base} status="ready" scans={SCANS} />)
    const first = document.querySelector('[data-scan-id="isc_1"]')
    expect(within(first).getByText('Oversold')).toBeTruthy()
    expect(first.textContent).toMatch(/My RSI · RSI crosses below 30 · your settings/)
    expect(first.textContent).toMatch(/2 hits of 6000 symbols · 150 refused · 50 not reached · session 2026-12-11/)
    expect(within(first).getByLabelText('Nightly hits').textContent).toMatch(/AAA.*28\.40.*BBB/)
    const late = first.querySelector('[data-refusal="data-late"]')
    expect(late.textContent).toMatch(/Data is late.*data-late.*150/)
    expect(late.textContent).toMatch(/2026-12-09/)
    expect(late.textContent).toMatch(/CCC, DDD and 148 more/)
    expect(first.querySelector('[data-refusal="not-reached"]').textContent).toMatch(/ZZZ/)
  })

  it('says when a scan has not run yet, and names a refused night', () => {
    render(<SavedIndicatorScans {...base} status="ready" scans={SCANS} />)
    const second = document.querySelector('[data-scan-id="isc_2"]')
    expect(within(second).getByText('RSI is above 70')).toBeTruthy()
    expect(within(second).getByTestId('saved-not-run').textContent).toMatch(/03:10 ET/)
    const third = document.querySelector('[data-scan-id="isc_3"]')
    expect(third.textContent).toMatch(/An indicator no longer saved/)
    expect(within(third).getByTestId('saved-refused').textContent).toMatch(/Indicator not found.*not-found/)
  })

  it('a several-condition scan reads as its conditions joined, its hits named by output, its refusals by condition', () => {
    render(<SavedIndicatorScans {...base} status="ready" scans={SCANS} />)
    const four = document.querySelector('[data-scan-id="isc_4"]')
    expect(within(four).getByText('RSI is above 70 AND Buy signal is true')).toBeTruthy()
    expect(within(four).getByLabelText('Nightly hits').textContent).toBe('NVDA RSI 75.50 · Buy signal yes')
    expect(four.querySelector('[data-refusal="no-value"]').textContent).toMatch(/no-value · 1 · condition 2/)
  })

  it('deletes only after a confirm, and names a failed delete', async () => {
    const onDelete = vi.fn(async () => ({ ok: false, why: 'no such scan' }))
    render(<SavedIndicatorScans {...base} onDelete={onDelete} status="ready" scans={SCANS} />)
    fireEvent.click(screen.getByRole('button', { name: 'Delete Oversold' }))
    expect(onDelete).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Delete for good' }))
    await waitFor(() => expect(onDelete).toHaveBeenCalledWith('isc_1'))
    expect((await screen.findByRole('alert')).textContent).toMatch(/no such scan/)
  })

  it('opens a saved scan in the builder', () => {
    const onOpen = vi.fn()
    render(<SavedIndicatorScans {...base} onOpen={onOpen} status="ready" scans={SCANS} />)
    fireEvent.click(within(document.querySelector('[data-scan-id="isc_1"]')).getByRole('button', { name: 'Open in builder' }))
    expect(onOpen).toHaveBeenCalledWith(SCANS[0])
  })
})

describe('indicatorsFrom', () => {
  it('groups the catalog by indicator, keeps the outputs in order, joins the stored document, skips house rows', () => {
    const catalog = [
      { key: 'ind:u_aaaaaaaaaaaa.rsi', label: 'My RSI: RSI', def_id: 'u_aaaaaaaaaaaa', indicator: 'My RSI', output: 'RSI' },
      { key: 'ind:u_aaaaaaaaaaaa.sig', label: 'My RSI: Signal', def_id: 'u_aaaaaaaaaaaa', indicator: 'My RSI', output: 'Signal' },
      { key: 'ind:h:rs_rating', label: 'RS Rating', group: 'UCT indicators' },
    ]
    const got = indicatorsFrom(catalog, [{ def_id: 'u_aaaaaaaaaaaa', definition: { inputs: [] } }])
    expect(got).toEqual([{ defId: 'u_aaaaaaaaaaaa', name: 'My RSI', definition: { inputs: [] },
      outputs: [{ key: 'rsi', label: 'RSI' }, { key: 'sig', label: 'Signal' }] }])
  })
})

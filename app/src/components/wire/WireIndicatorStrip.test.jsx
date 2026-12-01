// H15 — the member's own indicator over today's wire names (WireIndicatorStrip.jsx).
// CLAIMED: each tile is G11's server cell (value / Yes-No / the refusal word, its sentence the tooltip); only the
// member's OWN indicators are offered (never the house list); with none, or no wire names, nothing renders and nothing
// is computed; the request carries exactly the wire's names; nothing is ever POSTed anywhere but the cells door.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { AuthContext } from '../../context/AuthContext'
import WireIndicatorStrip, { pickerGroups } from './WireIndicatorStrip'

const MINE = 'ind:u_0123456789ab.value'
const MINE2 = 'ind:u_aaaaaaaaaaaa.fire'

function serve({ catalog, cells }) {
  const calls = []
  global.fetch = vi.fn(async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null })
    if (url === '/api/user-definitions/columns/catalog') return { ok: true, status: 200, json: async () => ({ columns: catalog }) }
    if (url === '/api/user-definitions/columns') {
      const { keys, syms } = JSON.parse(init.body)
      return { ok: true, status: 200, json: async () => ({ columns: Object.fromEntries(keys.map((k) => [k, { label: k, cells: Object.fromEntries(syms.map((s) => [s, cells[k]?.[s]])) }])) }) }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  })
  return calls
}

const mount = (syms, user = { id: 7 }) => render(
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    <AuthContext.Provider value={{ user }}><WireIndicatorStrip syms={syms} /></AuthContext.Provider>
  </SWRConfig>,
)

afterEach(() => { cleanup(); window.localStorage.clear() })

describe('WireIndicatorStrip', () => {
  it('shows the member\'s own indicator over the wire\'s names, from the server\'s cells', async () => {
    const calls = serve({
      catalog: [{ key: 'ind:h:rsi', label: 'RSI', group: 'UCT indicators' }, { key: MINE, label: 'Tight Pullback', group: 'Your indicators' }],
      cells: { [MINE]: {
        NVDA: { state: 'value', value: 12.3456, t: '2026-11-27' },
        AMD: { state: 'refused', reason: 'data-late', word: 'Late', why: 'the next session is still missing' },
      } },
    })
    mount(['NVDA', 'amd'])
    await waitFor(() => expect(document.querySelector('[data-sym="NVDA"]')?.textContent).toBe('NVDA12.35'))
    const amd = document.querySelector('[data-sym="AMD"]')
    expect(amd.textContent).toBe('AMDLate')
    expect(amd.getAttribute('title')).toBe('the next session is still missing')
    expect(screen.getAllByRole('option').map((o) => o.value)).toEqual([MINE])            // never the house list
    const posts = calls.filter((c) => c.method === 'POST')
    expect(posts.every((c) => c.url === '/api/user-definitions/columns')).toBe(true)
    expect(posts.at(-1).body).toEqual({ keys: [MINE], syms: ['AMD', 'NVDA'] })
  })

  it('switching the indicator re-reads its cells and is remembered for this member', async () => {
    serve({
      catalog: [{ key: MINE, label: 'Tight Pullback' }, { key: MINE2, label: 'Breakout: fire' }],
      cells: { [MINE2]: { NVDA: { state: 'signal', fired: true, t: '2026-11-27' } } },
    })
    mount(['NVDA'])
    const select = await screen.findByRole('combobox')
    fireEvent.change(select, { target: { value: MINE2 } })
    await waitFor(() => expect(document.querySelector('[data-sym="NVDA"]').textContent).toBe('NVDAYes'))
    expect(window.localStorage.getItem('uct.wire.indicator.7')).toBe(MINE2)
  })

  it('renders nothing, and computes nothing, with no saved indicator or no wire names', async () => {
    let calls = serve({ catalog: [{ key: 'ind:h:rsi', label: 'RSI' }], cells: {} })
    const { container } = mount(['NVDA'])
    await waitFor(() => expect(calls.length).toBe(1))
    expect(container.innerHTML).toBe('')
    expect(calls.some((c) => c.method === 'POST')).toBe(false)
    cleanup()
    calls = serve({ catalog: [{ key: MINE, label: 'Tight Pullback' }], cells: {} })
    const again = mount([])
    expect(again.container.innerHTML).toBe('')
    expect(calls).toEqual([])
  })

  it('a many-output indicator is one optgroup under its name, each output by its own label', async () => {
    const U = 'u_bbbbbbbbbbbb'
    serve({
      catalog: [
        { key: MINE, label: 'Tight Pullback', group: 'Your indicators', def_id: 'u_0123456789ab', indicator: 'Tight Pullback', output: null },
        { key: `ind:${U}.value`, label: 'Uncharted: Trend', group: 'Your indicators', def_id: U, indicator: 'Uncharted', output: 'Trend' },
        { key: `ind:${U}.out2`, label: 'Uncharted: out2', group: 'Your indicators', def_id: U, indicator: 'Uncharted', output: 'out2' },
      ],
      cells: {},
    })
    mount(['NVDA'])
    await screen.findByRole('combobox')
    const groups = [...document.querySelectorAll('optgroup')]
    expect(groups.map((g) => g.getAttribute('label'))).toEqual(['Uncharted'])
    expect([...groups[0].querySelectorAll('option')].map((o) => [o.value, o.textContent])).toEqual([[`ind:${U}.value`, 'Trend'], [`ind:${U}.out2`, 'out2']])
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Tight Pullback', 'Trend', 'out2'])
  })
})

describe('pickerGroups', () => {
  it('keeps catalog order, one option per one-output indicator, one group per many-output one', () => {
    expect(pickerGroups([
      { key: 'a', label: 'A' },
      { key: 'b1', label: 'B: x', indicator: 'B', output: 'x', defId: 'u_b' },
      { key: 'c', label: 'C' },
      { key: 'b2', label: 'B: y', indicator: 'B', output: 'y', defId: 'u_b' },
      { key: 'd1', label: 'B (2): x', indicator: 'B (2)', output: 'x', defId: 'u_d' },
    ])).toEqual([
      { key: 'a', label: 'A' },
      { label: 'B', options: [{ key: 'b1', label: 'x' }, { key: 'b2', label: 'y' }] },
      { key: 'c', label: 'C' },
      { label: 'B (2)', options: [{ key: 'd1', label: 'x' }] },
    ])
  })
})

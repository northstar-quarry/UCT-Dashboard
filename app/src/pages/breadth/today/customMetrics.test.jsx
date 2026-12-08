// Custom breadth metrics (owner 2026-12-04): describe it → read it back → Add card; custom ids survive reloads.
import { afterEach, describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { SWRConfig } from 'swr'
import CustomMetricBuilder from './CustomMetricBuilder'
import { isCustomId, panelDef, sanitizePanel, setCustomDefs, customCatalog, PANEL_BY_ID } from './intradayPanels'

const KEY = 'custom:0123456789ab'
const RULE = { measure: 'count', when: { cmp: [{ field: 'price' }, '>=', { field: 'day_high', pct: -0.25 }] } }

afterEach(() => { vi.unstubAllGlobals(); setCustomDefs([]) })

describe('custom metric ids', () => {
  it('a stored custom panel is kept while the list loads, and a malformed one is not', () => {
    expect(isCustomId(KEY)).toBe(true)
    expect(isCustomId('custom:nothex!')).toBe(false)
    expect(sanitizePanel({ id: KEY, universe: 'nyse' })).toEqual({ id: KEY })     // custom reads UCT only
    expect(sanitizePanel({ id: 'custom:../../x' })).toBeNull()
    expect(panelDef(KEY)).toMatchObject({ id: KEY, custom: true, pending: true })
  })

  it('the member list becomes panel defs, and a new list replaces the old', () => {
    setCustomDefs([{ key: KEY, name: 'At high of day', measure: 'pct', readback: 'Each minute, …' }])
    expect(PANEL_BY_ID[KEY]).toMatchObject({ label: 'At high of day', kind: 'pct', group: 'Custom', about: 'Each minute, …' })
    expect(customCatalog().map(d => d.id)).toEqual([KEY])
    setCustomDefs([])
    expect(PANEL_BY_ID[KEY]).toBeUndefined()
  })
})

const route = (url, init) => {
  const method = init?.method ?? 'GET'
  if (url.endsWith('/custom/compile')) {
    const { text } = JSON.parse(init.body)
    return text.includes('weather')
      ? { ok: false, reason: "That can't be measured with the data we have." }
      : { ok: true, rule: RULE, name: 'At high of day', source: 'template',
          readback: "Each minute, the number of stocks where price now is at or above 0.25% below today's high.",
          now: { session: '2026-12-04', value: 412, count: 412, of: 2400 } }
  }
  if (url.endsWith('/custom/preview')) {
    return { ok: true, rule: { ...RULE, measure: 'pct' }, readback: 'Each minute, the % of stocks where …',
             now: { session: '2026-12-04', value: 17.2, count: 412, of: 2400 } }
  }
  if (url.endsWith('/custom') && method === 'POST') return { id: '0123456789ab', key: KEY, name: JSON.parse(init.body).name }
  return { metrics: [], max: 12 }
}

const mount = props => {
  const fetchMock = vi.fn(async (url, init) => ({
    ok: true, status: 200, json: async () => route(url, init), headers: new Headers(),
  }))
  vi.stubGlobal('fetch', fetchMock)
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <CustomMetricBuilder {...props} />
    </SWRConfig>,
  )
  return fetchMock
}

describe('CustomMetricBuilder', () => {
  it('builds from plain English, reads it back with the value right now, and adds the card', async () => {
    const onCreated = vi.fn()
    const fetchMock = mount({ onClose: vi.fn(), onCreated })
    fireEvent.change(screen.getByTestId('custom-metric-text'), { target: { value: 'stocks at the high of the day' } })
    fireEvent.click(screen.getByTestId('custom-metric-build'))
    expect(await screen.findByTestId('custom-metric-readback')).toHaveTextContent("0.25% below today's high")
    expect(screen.getByTestId('custom-metric-now')).toHaveTextContent('412')
    expect(screen.getByTestId('custom-metric-name')).toHaveValue('At high of day')

    // Signature: a dropdown, the chosen option carrying the ✓
    fireEvent.click(screen.getByTestId('custom-metric-show'))
    expect(screen.getByRole('option', { name: /Count/ })).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(screen.getByRole('option', { name: /% of stocks/ }))
    await waitFor(() => expect(screen.getByTestId('custom-metric-now')).toHaveTextContent('17.2%'))

    fireEvent.change(screen.getByTestId('custom-metric-name'), { target: { value: 'HOD' } })
    fireEvent.click(screen.getByTestId('custom-metric-add'))
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(KEY))
    const saved = fetchMock.mock.calls.find(([u, i]) => u.endsWith('/custom') && i?.method === 'POST')
    expect(JSON.parse(saved[1].body)).toMatchObject({ name: 'HOD', rule: { measure: 'pct' } })
  })

  it('a starter builds in one click, and a request it cannot measure says why', async () => {
    mount({ onClose: vi.fn(), onCreated: vi.fn() })
    fireEvent.change(screen.getByTestId('custom-metric-text'), { target: { value: 'stocks where the weather is nice' } })
    fireEvent.click(screen.getByTestId('custom-metric-build'))
    expect(await screen.findByRole('alert')).toHaveTextContent("can't be measured")
    fireEvent.click(screen.getByRole('button', { name: 'At the high of the day' }))
    expect(await screen.findByTestId('custom-metric-readback')).toBeInTheDocument()
  })

  it('a choice shows at once, and the newest choice wins over a slower answer (owner 2026-12-07)', async () => {
    const answers = []
    const fetchMock = vi.fn((url, init) => {
      if (url.endsWith('/custom/preview')) {
        return new Promise(resolve => answers.push({ resolve, rule: JSON.parse(init.body).rule }))
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => route(url, init), headers: new Headers() })
    })
    vi.stubGlobal('fetch', fetchMock)
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <CustomMetricBuilder onClose={vi.fn()} onCreated={vi.fn()} forColumn />
      </SWRConfig>,
    )
    fireEvent.change(screen.getByTestId('custom-metric-text'), { target: { value: 'stocks at the high of the day' } })
    fireEvent.click(screen.getByTestId('custom-metric-build'))
    await screen.findByTestId('custom-metric-readback')

    fireEvent.click(screen.getByTestId('custom-metric-show'))
    fireEvent.click(screen.getByRole('option', { name: /% of stocks/ }))
    // the dropdown shows the choice before the server answers; the controls stay usable, Add waits
    expect(screen.getByTestId('custom-metric-show')).toHaveTextContent('% of stocks')
    expect(screen.getByTestId('custom-metric-show')).not.toBeDisabled()
    expect(screen.getByTestId('custom-metric-add')).toBeDisabled()
    expect(screen.getByTestId('custom-metric-add')).toHaveTextContent('Add column')

    fireEvent.click(screen.getByTestId('custom-metric-show'))
    fireEvent.click(screen.getByRole('option', { name: /Count/ }))
    expect(screen.getByTestId('custom-metric-show')).toHaveTextContent('Count')
    const reply = (a, value) => a.resolve({ ok: true, status: 200, headers: new Headers(), json: async () => ({
      ok: true, rule: a.rule, readback: `reads ${a.rule.measure}`, now: { session: '2026-12-04', value, count: 412, of: 2400 } }) })
    reply(answers[1], 412)                                        // the newest answers first…
    await waitFor(() => expect(screen.getByTestId('custom-metric-readback')).toHaveTextContent('reads count'))
    reply(answers[0], 17.2)                                       // …and the older, slower one is ignored
    await new Promise(r => setTimeout(r, 0))
    expect(screen.getByTestId('custom-metric-readback')).toHaveTextContent('reads count')
    expect(screen.getByTestId('custom-metric-show')).toHaveTextContent('Count')
    expect(screen.getByTestId('custom-metric-add')).not.toBeDisabled()
  })

  it('Escape closes it', () => {
    const onClose = vi.fn()
    mount({ onClose, onCreated: vi.fn() })
    fireEvent.keyDown(screen.getByTestId('custom-metric-builder'), { key: 'Escape' })
    expect(onClose).toHaveBeenCalled()
  })
})

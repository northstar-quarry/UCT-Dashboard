// Lane R2 (the iPad two-pane): in a landscape tablet window a row shows that stock's page docked beside the list
// (TickerHubSheet), the shown row is marked, ↑/↓ walk the rows, and Edit keeps the alert's chart one press away.
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { vi, afterEach, beforeEach, test, expect } from 'vitest'
import { MQ } from '../styles/breakpoints'
import { TickerHubProvider, useTickerHub } from '../components/mobile/TickerHubContext'
import AlertsCenter from './AlertsCenter'

const ROWS = [
  { id: 'a1', sym: 'NVDA', target_price: 140, direction: 'above', is_active: 1, created_at: '2026-12-18T10:00:00Z' },
  { id: 'a2', sym: 'MSFT', target_price: 400, direction: 'below', is_active: 1, created_at: '2026-12-17T10:00:00Z' },
  { id: 'f1', sym: 'AMD', target_price: 99.5, direction: 'below', is_active: 0, triggered_at: '2026-12-18T19:31:00Z' },
]
let dock
beforeEach(() => {
  dock = true
  window.matchMedia = (q) => ({ matches: q === MQ.dockPane ? dock : false, media: q,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
  globalThis.fetch = vi.fn(async () => new Response(JSON.stringify(ROWS), { status: 200, headers: { 'content-type': 'application/json' } }))
})
afterEach(() => { cleanup(); delete globalThis.fetch })

function Shown() { const { sym } = useTickerHub(); return <output data-testid="shown">{sym || ''}</output> }
const ui = () => render(
  <MemoryRouter initialEntries={['/alerts']}>
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <TickerHubProvider>
        <Routes>
          <Route path="/alerts" element={<><AlertsCenter /><Shown /></>} />
          <Route path="/charts" element={<p>the chart page</p>} />
        </Routes>
      </TickerHubProvider>
    </SWRConfig>
  </MemoryRouter>,
)
const row = (sym) => screen.getByRole('link', { name: new RegExp(`^${sym}: `) })

test('two panes: a row shows its stock beside the list, marked as shown; it does not leave the page', async () => {
  ui()
  await screen.findByRole('link', { name: /NVDA: .*Show its stock page/ })
  fireEvent.click(row('MSFT'))
  expect(screen.getByTestId('shown').textContent).toBe('MSFT')
  expect(screen.queryByText('the chart page')).toBeNull()
  expect(row('MSFT').getAttribute('aria-current')).toBe('true')
  expect(row('NVDA').getAttribute('aria-current')).toBeNull()
})

test('↑/↓ walk the rows across both sections and show each; Home and End jump; the ends stop', async () => {
  ui()
  await screen.findByRole('link', { name: /^NVDA: / })
  row('NVDA').focus()
  fireEvent.keyDown(row('NVDA'), { key: 'ArrowDown' })
  expect(document.activeElement).toBe(row('MSFT'))
  expect(screen.getByTestId('shown').textContent).toBe('MSFT')
  fireEvent.keyDown(row('MSFT'), { key: 'ArrowDown' })
  expect(document.activeElement).toBe(row('AMD'))
  expect(screen.getByTestId('shown').textContent).toBe('AMD')
  fireEvent.keyDown(row('AMD'), { key: 'ArrowDown' })
  expect(document.activeElement).toBe(row('AMD'))
  fireEvent.keyDown(row('AMD'), { key: 'Home' })
  expect(document.activeElement).toBe(row('NVDA'))
  fireEvent.keyDown(row('NVDA'), { key: 'ArrowUp' })
  expect(document.activeElement).toBe(row('NVDA'))
  fireEvent.keyDown(row('NVDA'), { key: 'End' })
  expect(document.activeElement).toBe(row('AMD'))
})

test('a key from anything but a row is left alone (the Delete button, a modifier chord)', async () => {
  ui()
  await screen.findByRole('link', { name: /^NVDA: / })
  const del = screen.getByRole('button', { name: /Delete the NVDA alert/ })
  del.focus()
  fireEvent.keyDown(del, { key: 'ArrowDown' })
  expect(document.activeElement).toBe(del)
  row('NVDA').focus()
  fireEvent.keyDown(row('NVDA'), { key: 'ArrowDown', metaKey: true })
  expect(document.activeElement).toBe(row('NVDA'))
})

test('Edit opens the alert on its chart', async () => {
  ui()
  const edit = await screen.findByRole('link', { name: 'Edit the NVDA alert on its chart' })
  expect(edit.getAttribute('href')).toBe('/charts?sym=NVDA&alert=a1')
  fireEvent.click(edit)
  await waitFor(() => expect(screen.getByText('the chart page')).toBeTruthy())
})

test('control: one pane (portrait, a phone, a desktop window): a row opens its chart and arrows only move focus', async () => {
  dock = false
  ui()
  await screen.findByRole('link', { name: /NVDA: .*Open on the chart/ })
  expect(screen.queryByRole('link', { name: /^Edit the/ })).toBeNull()
  row('NVDA').focus()
  fireEvent.keyDown(row('NVDA'), { key: 'ArrowDown' })
  expect(document.activeElement).toBe(row('MSFT'))
  expect(screen.getByTestId('shown').textContent).toBe('')
  fireEvent.click(row('NVDA'))
  await waitFor(() => expect(screen.getByText('the chart page')).toBeTruthy())
})

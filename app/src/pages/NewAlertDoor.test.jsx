// Lane AL (top-tier audit round 3, #3): "New alert" on /alerts picks a symbol with the app's own search, then opens
// the phone alert sheet for it. The three pieces are the real modules' doors, stubbed here to their contracts.
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { forwardRef, useImperativeHandle } from 'react'
import { vi, afterEach, beforeEach, test, expect } from 'vitest'

let mockTouch = true
vi.mock('../hooks/useBreakpoint', async (orig) => ({ ...(await orig()), useIsTouch: () => mockTouch }))
vi.mock('./charts/mobile/MobileSymbolSheet', () => ({
  default: ({ onPick, onClose }) => (
    <div role="dialog" aria-label="Symbol search">
      <button type="button" onClick={() => onPick('nvda ')}>pick NVDA</button>
      <button type="button" onClick={onClose}>close search</button>
    </div>
  ),
}))
vi.mock('./charts/mobile/MobileAlertSheet', () => ({
  default: ({ sym, onClose }) => (
    <div role="dialog" aria-label={`Alert — ${sym}`}><button type="button" onClick={onClose}>close alert</button></div>
  ),
}))
const opened = []
vi.mock('../components/chart/SymbolSearch', () => ({
  default: forwardRef(function Stub({ displayLabel, ariaLabel, onSymbolChange }, ref) {
    useImperativeHandle(ref, () => ({ openWith: (t) => opened.push(t) }), [])
    return (
      <span>
        <button type="button" aria-label={ariaLabel}>{displayLabel}</button>
        <button type="button" onClick={() => onSymbolChange('AMD')}>choose AMD</button>
      </span>
    )
  }),
}))

import NewAlertDoor, { alertSymbol } from './NewAlertDoor'
import AlertsCenter from './AlertsCenter'

beforeEach(() => { mockTouch = true; opened.length = 0 })
afterEach(() => { cleanup(); delete globalThis.fetch })

const door = () => render(<MemoryRouter><NewAlertDoor /></MemoryRouter>)

test('touch: New alert opens the phone symbol search, and a pick opens the alert sheet for that symbol', async () => {
  door()
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'New alert: pick a symbol' }))
  fireEvent.click(await screen.findByRole('button', { name: 'pick NVDA' }))
  expect(await screen.findByRole('dialog', { name: 'Alert — NVDA' })).toBeTruthy()
  expect(screen.queryByRole('dialog', { name: 'Symbol search' }), 'the search closes once a symbol is picked').toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'close alert' }))
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('touch: closing the search without a pick opens no alert sheet', async () => {
  door()
  fireEvent.click(screen.getByRole('button', { name: 'New alert: pick a symbol' }))
  fireEvent.click(await screen.findByRole('button', { name: 'close search' }))
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('desktop: one press loads the ticker dropdown already open, and a choice opens the alert sheet', async () => {
  mockTouch = false
  door()
  fireEvent.click(screen.getByRole('button', { name: 'New alert: pick a symbol' }))
  fireEvent.click(await screen.findByRole('button', { name: 'choose AMD' }))
  expect(opened, 'the dropdown opened on mount, empty').toEqual([''])
  expect(await screen.findByRole('dialog', { name: 'Alert — AMD' })).toBeTruthy()
})

test('alertSymbol: trims and upper-cases, blank is nothing', () => {
  expect(alertSymbol(' nvda ')).toBe('NVDA')
  expect(alertSymbol('')).toBeNull()
  expect(alertSymbol(null)).toBeNull()
})

test('/alerts carries the New alert door, with nothing loaded before the press', async () => {
  globalThis.fetch = vi.fn(async () => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } }))
  render(<MemoryRouter><SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><AlertsCenter /></SWRConfig></MemoryRouter>)
  expect(screen.getByRole('button', { name: 'New alert: pick a symbol' })).toBeTruthy()
  await screen.findByText(/No price alerts yet\. Press New alert above/)
  expect(screen.queryByRole('dialog')).toBeNull()
})

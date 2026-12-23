// X7 (2026-12-20): `?hub=SYM` on any page opens the ticker hub over it, then the instruction leaves the URL.
import { render, cleanup, act } from '@testing-library/react'
import { MemoryRouter, Routes, Route, useLocation, useNavigate } from 'react-router-dom'
import { afterEach, test, expect } from 'vitest'
import TickerHubUrlDoor from './TickerHubUrlDoor'
import { readHubParam, stripHubParam, hubLinkHere, HUB_HOME, takeHubAlert } from '../../lib/hubLink'
import { TickerHubProvider, useTickerHub } from './TickerHubContext'

afterEach(cleanup)

let seen
let go
function Probe() {
  const loc = useLocation()
  const { sym } = useTickerHub()
  go = useNavigate()
  seen = { path: loc.pathname, search: loc.search, hash: loc.hash, sym }
  return null
}
const at = (url) => render(
  <MemoryRouter initialEntries={[url]}>
    <TickerHubProvider>
      <Routes><Route path="*" element={<><TickerHubUrlDoor /><Probe /></>} /></Routes>
    </TickerHubProvider>
  </MemoryRouter>,
)

test('the hub opens on the named ticker, over the same page, and the param is stripped (others kept)', () => {
  at('/today?hub=nvda&x=1#top')
  expect(seen).toEqual({ path: '/today', search: '?x=1', hash: '#top', sym: 'NVDA' })
})

test('a second link while on the page is read too (each navigation is its own instruction)', () => {
  at('/today')
  expect(seen.sym).toBeNull()
  act(() => { go('/research/AMD?hub=AMD') })
  expect(seen).toMatchObject({ path: '/research/AMD', search: '', sym: 'AMD' })
})

test('a hostile value opens nothing and is still stripped', () => {
  at('/today?hub=%3Cscript%3E')
  expect(seen).toMatchObject({ path: '/today', search: '', sym: null })
})

test('the pure readers', () => {
  expect(readHubParam('?hub=brk.b')).toBe('BRK.B')
  expect(readHubParam('?hub=')).toBeNull()
  expect(readHubParam('?hub=a b')).toBeNull()
  expect(stripHubParam('?a=1&hub=X')).toBe('?a=1')
  expect(stripHubParam('?hub=X')).toBe('')
})

// Lane Y4: an alert's `/today?hub=SYM` opens the hub over the page the member is on (the bell, Today, a notification).
test('a hub link is re-aimed at the page the member is on, keeping that page\'s own query and hash', () => {
  expect(HUB_HOME).toBe('/today')
  expect(hubLinkHere('/today?hub=NVDA', { pathname: '/charts', search: '', hash: '' })).toBe('/charts?hub=NVDA')
  expect(hubLinkHere('/today?hub=nvda', { pathname: '/morning-wire', search: '?date=2026-12-18', hash: '#top-picks' }))
    .toBe('/morning-wire?date=2026-12-18&hub=NVDA#top-picks')
  // an older hub instruction on the page is replaced, never doubled
  expect(hubLinkHere('/today?hub=AMD', { pathname: '/screener', search: '?hub=NVDA', hash: '' })).toBe('/screener?hub=AMD')
})

test('every other link is returned unchanged', () => {
  const here = { pathname: '/charts', search: '', hash: '' }
  for (const p of ['/research/NVDA', '/charts?sym=NVDA&alert=a1', '/today', '/today?hub=NVDA&x=1', '/today?hub=..%2Fx',
    '/alerts', 'https://evil.example/today?hub=NVDA', '//evil.example/today?hub=NVDA', null, undefined]) {
    expect(hubLinkHere(p, here)).toBe(p)
  }
  expect(hubLinkHere('/today?hub=NVDA', null)).toBe('/today?hub=NVDA')
})

test('the re-aimed link opens the hub over that page through the door', () => {
  at(hubLinkHere('/today?hub=NVDA', { pathname: '/charts', search: '', hash: '' }))
  expect(seen).toEqual({ path: '/charts', search: '', hash: '', sym: 'NVDA' })
})

// Lane SH (uct-ios v13): Siri's "Set a price alert" link carries `alert=`; the door hands it to the hub sheet for that
// ticker only, and strips it with the hub param.
test('an alert instruction is handed over for its ticker and leaves the URL', () => {
  at('/today?hub=nvda&alert=below:150&x=1')
  expect(seen).toEqual({ path: '/today', search: '?x=1', hash: '', sym: 'NVDA' })
  expect(takeHubAlert('AMD')).toBeNull()
  expect(takeHubAlert('NVDA')).toEqual({ sym: 'NVDA', side: 'below', price: '150' })
  expect(takeHubAlert('NVDA')).toBeNull() // once
})

test('a hostile alert value opens the hub without a form, and is stripped too', () => {
  at('/today?hub=NVDA&alert=%3Cscript%3E')
  expect(seen).toMatchObject({ search: '', sym: 'NVDA' })
  expect(takeHubAlert('NVDA')).toBeNull()
})

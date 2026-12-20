// X7 (2026-12-20): `?hub=SYM` on any page opens the ticker hub over it, then the instruction leaves the URL.
import { render, cleanup, act } from '@testing-library/react'
import { MemoryRouter, Routes, Route, useLocation, useNavigate } from 'react-router-dom'
import { afterEach, test, expect } from 'vitest'
import TickerHubUrlDoor, { readHubParam, stripHubParam } from './TickerHubUrlDoor'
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

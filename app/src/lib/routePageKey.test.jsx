// One page with several addresses is not rebuilt between them; every other change of address is a new page.
import { useEffect, useState, Fragment } from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { MemoryRouter, Outlet, Route, Routes, useNavigate } from 'react-router-dom'
import { useOnePage, usePageKey } from './routePageKey'

const seen = { nav: null, born: 0 }
function Shell() {
  const nav = useNavigate()
  useEffect(() => { seen.nav = nav })
  return <Fragment key={usePageKey()}><Outlet /></Fragment>
}
function Page({ name, one = false }) {
  useOnePage('/journal', one)
  const [id] = useState(() => { seen.born += 1; return seen.born })
  return <p>{`${name} ${id}`}</p>
}
const at = (url, one) => {
  seen.born = 0
  return render(<MemoryRouter initialEntries={[url]}><Routes><Route element={<Shell />}>
    <Route path="/journal/*" element={<Page name="journal" one={one} />} />
    <Route path="/journal-2-0/*" element={<Page name="detail" />} />
    <Route path="/charts" element={<Page name="charts" />} />
  </Route></Routes></MemoryRouter>)
}
const go = to => act(() => { seen.nav(to) })
afterEach(cleanup)

describe('the page key', () => {
  it('stands still between the addresses of one page, from the first', () => {
    at('/journal/trades', true)
    expect(screen.getByText('journal 1')).toBeTruthy()         // saying so did not rebuild it either
    for (const to of ['/journal/calendar', '/journal', '/journal/notebook/research/NVDA']) go(to)
    expect(screen.getByText('journal 1')).toBeTruthy()
  })
  it('leaving is a new page, and coming back is another', () => {
    at('/journal/trades', true)
    go('/charts'); expect(screen.getByText('charts 2')).toBeTruthy()
    go('/journal/calendar'); expect(screen.getByText('journal 3')).toBeTruthy()
    go('/journal/trades'); expect(screen.getByText('journal 3')).toBeTruthy()
    go('/journal-2-0/trade/7'); expect(screen.getByText('detail 4')).toBeTruthy()    // a name that only starts the same
  })
  it('CONTROL: a page that says nothing is rebuilt for every address, as it always was', () => {
    at('/journal/trades', false)
    go('/journal/calendar')
    expect(screen.getByText('journal 2')).toBeTruthy()
    go('/journal/trades')
    expect(screen.getByText('journal 3')).toBeTruthy()
  })
})

// (2026-11-30, page switches: rig 46461779439, Options Flow -> Breadth BLANK 4/8) A SWITCH TO A PAGE WHOSE CHUNK IS STILL
// LOADING KEEPS THE PAGE IT LEAVES ON SCREEN. react-router applies a location change in a transition, and a transition keeps
// an already-shown <Suspense> boundary's content until the new page is ready; but RouteErrorBoundary was keyed by the
// pathname, so every switch remounted the shell and its route boundary, and a NEW boundary shows its fallback: an empty
// <main>. The shell (Layout's shape here: a route <Suspense>, the page keyed per path inside it) is no longer remounted.
//   B1 (red first) the page left stays painted while the next page's chunk loads; no empty fallback
//   B2 the next page paints once its chunk lands
import { render, act, screen } from '@testing-library/react'
import { Fragment, Suspense, lazy } from 'react'
import { MemoryRouter, Routes, Route, Outlet, useNavigate } from 'react-router-dom'
import { test, expect } from 'vitest'
import RouteErrorBoundary from './RouteErrorBoundary'
import { usePageKey } from '../lib/routePageKey'

let land
const Breadth = lazy(() => new Promise((r) => { land = () => r({ default: () => <div>breadth page</div> }) }))
let navigate
function Nav() { navigate = useNavigate(); return null }
function Shell() {
  return <main><Suspense fallback={<div data-testid="route-fallback" />}><Fragment key={usePageKey()}><Outlet /></Fragment></Suspense></main>
}

test('B1 + B2 the page left stays painted while the next chunk loads, then the next page paints', async () => {
  render(
    <MemoryRouter initialEntries={['/options-flow']}>
      <Nav />
      <RouteErrorBoundary>
        <Routes>
          <Route element={<Shell />}>
            <Route path="/options-flow" element={<div>flow page</div>} />
            <Route path="/breadth" element={<Breadth />} />
          </Route>
        </Routes>
      </RouteErrorBoundary>
    </MemoryRouter>,
  )
  expect(screen.getByText('flow page')).toBeTruthy()
  await act(async () => { navigate('/breadth') })
  await act(async () => { await new Promise((r) => setTimeout(r, 30)) })
  expect(screen.queryByTestId('route-fallback'), 'an empty <main> while the chunk loads').toBeNull()
  expect(screen.getByText('flow page'), 'the page left was taken down before the next was ready').toBeTruthy()
  await act(async () => { land() })
  await act(async () => { await new Promise((r) => setTimeout(r, 30)) })
  expect(screen.getByText('breadth page')).toBeTruthy()
})

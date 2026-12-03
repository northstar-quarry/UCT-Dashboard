// (2026-11-30, page switches: rig 46461779439) THE WORKSPACE OUTLIVES A ROUTE CHANGE (ChartsDeskHost `routeKeep`). The
// workspace is stubbed: this proves the host keeps ONE instance hidden in <Activity>, that nothing of it runs while hidden
// (every subscription its effects make is released), and when it lets it go.
//   RK1 /charts -> /journal -> /charts: the SAME instance (created once), hidden (display: none) while away, shown on return
//   RK2 while hidden, every subscription the workspace's effects made is released (a stream, a poll, a timer: none live)
//   RK3 the workspace is told it is route-hidden (its board handle is written from that)
//   RK4 kept past KEPT_BOARD_MAX_HIDDEN_MS: its teardown (disposeRef) runs once and it unmounts
//   RK5 with the keep off (the default here: jsdom reports no device memory) a route change unmounts it, as before
//   RK6 a pop-out open: the desk hold applies (hidden prop, live), not the route keep
//   RL-H1 (2026-11-30) the LAYER route keep: one instance kept CONNECTED (its effects never torn down), its wrapper out of
//         the page (inert, aria-hidden, fixed, marked) while away and back on return; its SWR reads poll only while shown
//   RL-H2 the layer route keep with a pop-out open: the desk hold, and the wrapper takes no space
//   RK7 the host tells the workspace it is hidden BEFORE the hide tears its effects down (its board handle must say hidden
//       when its charts' cleanups run), and shown on the return
import { render, act, cleanup, waitFor } from '@testing-library/react'
import { MemoryRouter, Routes, Route, Outlet, useNavigate } from 'react-router-dom'
import { vi, test, expect, beforeEach, afterEach } from 'vitest'

const S = vi.hoisted(() => ({ created: 0, live: 0, props: null, disposed: 0, order: [], swr: null }))
vi.mock('./ChartsWorkspace', async () => {
  const { useEffect, useState, useLayoutEffect } = await import('react')
  const { useSWRConfig } = await import('swr')
  return {
    default: function StubWorkspace(props) {
      S.swr = useSWRConfig()
      useState(() => { S.created += 1; return 0 })
      S.props = props
      // a stream subscription and a poll, as the real board's widgets make in their effects
      useEffect(() => { S.live += 1; const t = setInterval(() => {}, 1000); return () => { S.live -= 1; S.order.push('cleanup'); clearInterval(t) } }, [])
      useLayoutEffect(() => {
        if (!props.disposeRef) return
        const d = () => { S.disposed += 1 }
        d.setRouteHidden = (h) => { S.order.push(h ? 'hide' : 'show') }
        props.disposeRef.current = d
      }, [props.disposeRef])
      return <div data-testid="workspace" data-hidden={props.hidden ? 'y' : 'n'} />
    },
  }
})

import ChartsDeskHost, { ChartsRouteSlot } from './ChartsDeskHost'
import { KEPT_BOARD_MAX_HIDDEN_MS } from './boardKeepAlive'
import { registerPopout } from '../../lib/popoutRegistry'

let navigate
function Nav() { navigate = useNavigate(); return null }
let keep = true
let layer = false
function Shell() { return (<><Nav /><ChartsDeskHost routeKeep={keep} routeLayer={layer} /><Outlet /></>) }
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)) })
async function at(route) {
  render(
    <MemoryRouter initialEntries={[route]}>
      <Routes>
        <Route element={<Shell />}>
          <Route path="/charts" element={<ChartsRouteSlot />} />
          <Route path="/journal" element={<div>journal</div>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  )
  await settle()
  if (route === '/charts') { await waitFor(() => expect(S.live).toBe(1), { timeout: 10000 }); await settle() }
}
const go = async (to) => { await act(async () => { navigate(to) }); await settle() }
const ws = () => document.querySelector('[data-testid="workspace"]')
const shown = (el) => { for (let n = el; n; n = n.parentElement) if (n.style && n.style.display === 'none') return false; return true }

beforeEach(() => { Object.assign(S, { created: 0, live: 0, props: null, disposed: 0, order: [], swr: null }); keep = true; layer = false })
afterEach(() => { cleanup(); vi.useRealTimers() })

test('RK1-RK3 one instance kept hidden across a route change, nothing of it live while away, shown on return', async () => {
  await at('/charts')
  expect(S.created).toBe(1)
  expect(S.live, 'NON-VACUITY: live on /charts').toBe(1)
  await go('/journal')
  expect(ws(), 'the workspace was unmounted').not.toBeNull()
  expect(shown(ws()), 'the kept workspace is visible behind the page').toBe(false)
  expect(S.live, 'a subscription of the hidden workspace is still live').toBe(0)
  expect(S.props.routeHidden).toBe(true)
  expect(S.props.hidden, 'the desk hold (live, hidden prop) is not the route keep').toBe(false)
  await go('/charts')
  expect(S.created, 'the return mounted a new workspace').toBe(1)
  expect(shown(ws())).toBe(true)
  expect(S.live).toBe(1)
  expect(S.props.routeHidden).toBe(false)
})

test('RK4 kept past its limit: the teardown runs once and the workspace goes', async () => {
  await at('/charts')
  vi.useFakeTimers({ shouldAdvanceTime: true })
  await go('/journal')
  expect(ws()).not.toBeNull()
  await act(async () => { vi.advanceTimersByTime(KEPT_BOARD_MAX_HIDDEN_MS + 1) })
  expect(S.disposed).toBe(1)
  expect(ws()).toBeNull()
})

test('RK5 the keep off: a route change unmounts the workspace, as before', async () => {
  keep = false
  await at('/charts')
  await go('/journal')
  expect(ws()).toBeNull()
  expect(S.live).toBe(0)
})

test('RK6 a pop-out open: the desk hold (live, hidden prop), not the route keep', async () => {
  await at('/charts')
  const off = registerPopout({ id: 'rk6', kind: 'widget' })
  try {
    await go('/journal')
    expect(S.props.hidden).toBe(true)
    expect(S.props.routeHidden).toBe(false)
    expect(S.live, 'the desk keeps the workspace live for its windows').toBe(1)
  } finally { if (typeof off === 'function') act(() => off()) }
})

test('RK7 the hide is written before the effects are torn down; the show on the return', async () => {
  await at('/charts')
  S.order.length = 0
  await go('/journal')
  expect(S.order.slice(0, 2)).toEqual(['hide', 'cleanup'])
  await go('/charts')
  expect(S.order).toContain('show')
})


const wrapper = () => ws()?.parentElement

test('RL-H1 the layer route keep: one instance, connected while away, its wrapper out of the page; SWR only while shown', async () => {
  layer = true
  await at('/charts')
  expect(S.live, 'NON-VACUITY: live on /charts').toBe(1)
  expect(S.swr.isVisible(), 'NON-VACUITY: shown, its reads poll').toBe(true)
  expect(wrapper().hasAttribute('inert')).toBe(false)
  await go('/journal')
  expect(S.created).toBe(1)
  expect(S.live, 'the layer route keep tore the workspace effects down (the reconnect a return then pays)').toBe(1)
  expect(S.props.routeHidden).toBe(true)
  expect(S.props.routeLayer).toBe(true)
  expect(wrapper().hasAttribute('inert'), 'the hidden workspace can take focus or keys').toBe(true)
  expect(wrapper().getAttribute('aria-hidden')).toBe('true')
  expect(wrapper().hasAttribute('data-charts-route-hidden')).toBe(true)
  expect(S.swr.isVisible(), 'the hidden workspace reads still poll').toBe(false)
  await go('/charts')
  expect(S.created, 'the return mounted a new workspace').toBe(1)
  expect(S.live).toBe(1)
  expect(S.props.routeHidden).toBe(false)
  expect(wrapper().hasAttribute('inert')).toBe(false)
  expect(wrapper().hasAttribute('data-charts-route-hidden')).toBe(false)
  expect(S.swr.isVisible()).toBe(true)
})

test('RL-H2 the layer route keep with a pop-out open: the desk hold, and the wrapper takes no space', async () => {
  layer = true
  await at('/charts')
  const off = registerPopout({ id: 'rlh2', kind: 'widget' })
  try {
    await go('/journal')
    expect(S.props.hidden).toBe(true)
    expect(S.props.routeHidden).toBe(false)
    expect(wrapper().style.display, 'the wrapper of a desk-held workspace takes space on the page').toBe('contents')
  } finally { if (typeof off === 'function') act(() => off()) }
})

// RL-H3 (a source rail: jsdom lays nothing out) the hidden wrapper stays LAID OUT: content-visibility would skip its layout,
// and every ResizeObserver inside then sees 0 x 0 (A/B 46524759516: the charts dropped their canvases, the lists ~900 rows)
test('RL-H3 the hidden wrapper is never content-visibility hidden, and is fixed, invisible and contained', async () => {
  const { readFileSync } = await import('node:fs')
  const path = await import('node:path')
  const css = readFileSync(path.resolve(process.cwd(), 'src/pages/charts/ChartsDeskHost.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const hidden = css.match(/\.routeLayerHidden\s*\{([^}]*)\}/)?.[1] || ''
  expect(hidden, 'NON-VACUITY: the class').toMatch(/position:\s*fixed/)
  expect(hidden).toMatch(/visibility:\s*hidden/)
  expect(hidden).toMatch(/contain:\s*strict/)
  expect(hidden, 'content-visibility skips the hidden workspace\'s layout').not.toMatch(/content-visibility/)
})

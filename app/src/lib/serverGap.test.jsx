import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { createServerGap, confirmGapByHealth, statusOf, GAP_WINDOW_MS, POLL_MS, GIVE_UP_MS } from './serverGap'
import ServerUpdatingBanner from '../components/ServerUpdatingBanner'

function harness(health) {
  let t = 0
  const timers = []
  const onBack = vi.fn()
  const gap = createServerGap({
    now: () => t,
    setTimer: (fn, ms) => timers.push({ fn, at: t + ms }),
    checkHealth: () => Promise.resolve(health()),
    onBack,
  })
  const run = async (ms) => {
    t += ms
    for (;;) {
      const i = timers.findIndex((x) => x.at <= t)
      if (i < 0) break
      const [x] = timers.splice(i, 1)
      await x.fn()
    }
  }
  return { gap, onBack, run, advance: (ms) => { t += ms } }
}

describe('the deploy gap is said once, and the page refills when the new pod answers', () => {
  it('two gateway errors within the window mean "updating"; one, or a 503/401, does not', () => {
    const h = harness(() => false)
    h.gap.report(502)
    expect(h.gap.getState()).toBe('ok')
    h.gap.report(503); h.gap.report(401); h.gap.report(undefined)
    expect(h.gap.getState()).toBe('ok')
    h.advance(GAP_WINDOW_MS + 1)
    h.gap.report(504)
    expect(h.gap.getState()).toBe('ok')     // the first 502 aged out
    h.gap.report(502)
    expect(h.gap.getState()).toBe('updating')
  })

  it('polls health, and on the first answer clears and revalidates everything, once', async () => {
    let up = false
    const h = harness(() => up)
    h.gap.report(502); h.gap.report(502)
    await h.run(POLL_MS)
    expect(h.gap.getState()).toBe('updating')
    expect(h.onBack).not.toHaveBeenCalled()
    up = true
    await h.run(POLL_MS)
    expect(h.gap.getState()).toBe('ok')
    expect(h.onBack).toHaveBeenCalledTimes(1)
  })

  it('gives up after the limit rather than showing the banner forever', async () => {
    const h = harness(() => false)
    h.gap.report(502); h.gap.report(502)
    for (let i = 0; i < GIVE_UP_MS / POLL_MS + 2; i++) await h.run(POLL_MS)
    expect(h.gap.getState()).toBe('ok')
    expect(h.onBack).not.toHaveBeenCalled()
  })

  it('the banner shows only while updating', () => {
    const h = harness(() => false)
    const { rerender } = render(<ServerUpdatingBanner gap={h.gap} />)
    expect(screen.queryByRole('status')).toBeNull()
    h.gap.report(502); h.gap.report(502)
    rerender(<ServerUpdatingBanner gap={h.gap} />)
    expect(screen.getByRole('status').textContent).toMatch(/Updating UCT/)
  })

  it('a read that carries its status only in its words counts too (the Journal\'s readers), and other numbers do not', () => {
    const h = harness(() => false)
    expect([new Error('502'), new Error('tasks 504'), Object.assign(new Error('no'), { status: 502 })].map(statusOf)).toEqual([502, 504, 502])
    for (const e of [new Error('500'), new Error('15020 rows'), new Error('Failed to fetch'), Object.assign(new Error('502'), { status: 404 }), null, undefined]) h.gap.report(statusOf(e))
    expect(h.gap.getState()).toBe('ok')
    h.gap.report(statusOf(new Error('502'))); h.gap.report(statusOf(new Error('Request failed (502)')))
    expect(h.gap.getState()).toBe('updating')
  })

  it('App wires every SWR error into the detector and revalidates all keys when the pod is back', async () => {
    const src = (await import('node:fs')).readFileSync((await import('node:path')).resolve(globalThis.process.cwd(), 'src/App.jsx'), 'utf8')
    expect(src).toMatch(/onError: \(err, key, config\) => \{ appServerGap\(\)\.report\(statusOf\(err\)\);/) // and lib/keepAsking.js, whose own test asks it live
    expect(src).toMatch(/appServerGap\(\(\) => \{ swrMutateAll\(\(\) => true\) \}\)/)
    expect(src).toMatch(/<ServerUpdatingBanner \/>/)
  })
})


describe('only a GATEWAY gap says "updating" (the app stamps its own answers)', () => {
  const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }

  it('a stamped report is not counted at all', () => {
    const gap = createServerGap({ setTimer: () => {}, checkHealth: () => Promise.resolve(false) })
    gap.report(502, { stamped: true }); gap.report(502, { stamped: true })
    expect(gap.getState()).toBe('ok')
  })

  it('two 502s while web still answers (app-stamped health): no banner, and the count starts over', async () => {
    const gap = createServerGap({ setTimer: () => {}, checkHealth: () => Promise.resolve(false),
      confirmGap: () => Promise.resolve(false) })
    gap.report(502); gap.report(502)
    expect(gap.getState()).toBe('checking')
    await flush()
    expect(gap.getState()).toBe('ok')
    gap.report(502)
    expect(gap.getState()).toBe('ok')          // one hit after the reset is not a gap
  })

  it('two 502s while web is away (unstamped health): the banner shows, never flashed while a candidate', async () => {
    const seen = []
    const gap = createServerGap({ setTimer: () => {}, checkHealth: () => Promise.resolve(false),
      confirmGap: () => Promise.resolve(true) })
    gap.subscribe((st) => seen.push(st))
    gap.report(502); gap.report(504)
    await flush()
    expect(gap.getState()).toBe('updating')
    expect(seen).toEqual(['updating'])
  })

  it("confirmGapByHealth: an app-stamped health answer means web is up; the front door's gap 502 or a failure means away", async () => {
    const res = (status, h = {}) => Promise.resolve(new Response('x', { status, headers: h }))
    expect(await confirmGapByHealth(() => res(200, { 'X-UCT-App': '1' }))).toBe(false)
    expect(await confirmGapByHealth(() => res(502, { 'X-UCT-App': '1' }))).toBe(false)
    expect(await confirmGapByHealth(() => res(502, { 'X-Front-Gap': '1' }))).toBe(true)
    expect(await confirmGapByHealth(() => Promise.reject(new TypeError('Failed to fetch')), () => false)).toBe(true)
  })

  it('a probe that fails while the browser is OFFLINE is not a deploy: the banner stays away', async () => {
    const fail = () => Promise.reject(new TypeError('Failed to fetch'))
    expect(await confirmGapByHealth(fail, () => true)).toBe(false)
    const gap = createServerGap({ setTimer: () => {}, checkHealth: () => Promise.resolve(false),
      confirmGap: () => confirmGapByHealth(fail, () => true) })
    gap.report(502); gap.report(502)
    await flush()
    expect(gap.getState()).toBe('ok')
  })
})

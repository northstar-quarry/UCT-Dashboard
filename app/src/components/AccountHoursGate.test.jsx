// THE SHELL NEVER CARRIES THE CHART ENGINE FOR THE EXTENDED-HOURS SWITCH (2026-12-28, review of #6708, finding 1).
// AccountHours tells the device store whether the member's own chart shows extended hours. Its static imports reach the
// chart engine (789 KB compressed), and Layout mounted it for every browser whose switch was on: with the switch on for
// members, every page of the app, phones included, would have fetched the engine. The gate mounts it only where a device
// client has asked for the account's word (after a chart has painted, where the engine is loaded already).
//   G1-G5  what is fetched and mounted, with the real switch, the real extHours, the real first-paint mark and the real gate
//   S1-S4  the source: Layout reaches AccountHours through the gate only, and what the gate adds to the entry imports nothing heavy
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { Suspense } from 'react'
import { act, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const chunk = vi.hoisted(() => ({ requested: 0, mounted: 0 }))
vi.mock('./AccountHours', () => {
  chunk.requested += 1                      // the lazy chunk was asked for (the factory runs at its first import)
  return { default: () => { chunk.mounted += 1; return null } }
})
import AccountHoursGate from './AccountHoursGate'
import { _setEthSwitch, _resetAccountHoursAsked, accountHoursAsked, ETH_PACKS_KEY } from '../data/deviceStore/ethSwitch'
import { onEthPacksWanted, _resetExtHours } from '../data/deviceStore/extHours'
import { markFirstChartPaint, __resetFirstChartPaint } from '../lib/firstChartPaint'

const COOKIES = ['uct_eth_packs', 'uct_chart_speed', 'uct_device_store']
/** A new page in a browser: its cookie, its own key, no device client yet, no chart painted yet. */
function page({ cookie = '', local = null } = {}) {
  for (const c of COOKIES) document.cookie = `${c}=; Max-Age=0; path=/`
  if (cookie) document.cookie = `${cookie}; path=/`
  localStorage.removeItem(ETH_PACKS_KEY)
  if (local != null) localStorage.setItem(ETH_PACKS_KEY, local)
  _resetExtHours(); _setEthSwitch(null); _resetAccountHoursAsked(); __resetFirstChartPaint()
}
const shell = () => render(<Suspense fallback={null}><AccountHoursGate /></Suspense>)
/** What client.js does in `start`, after the first chart paint or 15 s into a page with none. */
const clientAsks = () => act(() => { onEthPacksWanted(() => {}) })
/** What StockChart does when the page's first chart is up. */
const chartPaints = () => act(() => { markFirstChartPaint() })
/** Long enough for a lazy chunk that WAS asked for to load and mount. */
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)) })

beforeEach(() => { chunk.mounted = 0 })
afterEach(() => { page() })

describe('what the shell fetches for the extended-hours switch', () => {
  // ⛔ G1-G4 MUST RUN BEFORE G5: `requested` counts the chunk's one and only load in this file (a module is loaded once).
  it('G1 the switch on for every browser, on a page with no device client (a phone, the store off, no chart): nothing', async () => {
    page({ cookie: 'uct_eth_packs=100' })
    shell()
    chartPaints()                              // (a chart alone is not enough either)
    await settle()
    expect(accountHoursAsked()).toBe(false)
    expect([chunk.requested, chunk.mounted]).toEqual([0, 0])
  })

  it('G2 the switch on and a device client asks, on a page where no chart has painted (its 15 s start): nothing', async () => {
    page({ cookie: 'uct_eth_packs=100' })
    shell()
    clientAsks()
    await settle()
    expect(accountHoursAsked()).toBe(false)
    expect([chunk.requested, chunk.mounted]).toEqual([0, 0])
  })

  it('G3 a chart painted and a device client asks, and the switch is off: nothing', async () => {
    page()
    shell()
    chartPaints()
    clientAsks()
    await settle()
    expect(accountHoursAsked()).toBe(true)
    expect([chunk.requested, chunk.mounted]).toEqual([0, 0])
  })

  it('G4 the same with the server saying every browser and this browser saying 0: nothing', async () => {
    page({ cookie: 'uct_eth_packs=100', local: '0' })
    shell()
    chartPaints()
    clientAsks()
    await settle()
    expect([chunk.requested, chunk.mounted]).toEqual([0, 0])
  })

  it('G5 the switch on, a chart painted and a device client asking, in any order: the reader is loaded and mounted', async () => {
    page({ cookie: 'uct_eth_packs=100' })
    const first = shell()
    clientAsks()                               // the client first (its 15 s start), the chart later
    await settle()
    expect(chunk.requested).toBe(0)
    chartPaints()
    await waitFor(() => expect(chunk.mounted).toBeGreaterThan(0))
    expect(chunk.requested).toBe(1)
    first.unmount()

    chunk.mounted = 0
    page({ cookie: 'uct_eth_packs=100' })
    const second = shell()
    chartPaints()                              // the usual order: the chart, then the client, the shell already up
    await settle()
    expect(chunk.mounted).toBe(0)
    clientAsks()
    await waitFor(() => expect(chunk.mounted).toBeGreaterThan(0))
    second.unmount()

    chunk.mounted = 0
    page({ cookie: 'uct_eth_packs=100' })
    chartPaints()
    clientAsks()                               // ...or both before the shell mounts
    shell()
    await waitFor(() => expect(chunk.mounted).toBeGreaterThan(0))
  })
})

describe('the source: one door, and a light one', () => {
  const SRC = join(process.cwd(), 'src')      // vitest runs from app/
  const read = (rel) => readFileSync(join(SRC, rel), 'utf8')
  /** Every module a file imports STATICALLY (import / export ... from), comments dropped. */
  const statics = (text) => {
    const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    return [...code.matchAll(/^\s*(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]/gm), ...code.matchAll(/^\s*import\s*['"]([^'"]+)['"]/gm)].map((m) => m[1])
  }

  it('S1 Layout mounts the gate and never names AccountHours itself', () => {
    const layout = read('components/Layout.jsx')
    expect(layout).toContain('<AccountHoursGate />')
    expect(statics(layout)).toContain('./AccountHoursGate')
    expect(layout.replace(/AccountHoursGate/g, '')).not.toMatch(/AccountHours/)
    expect(statics(layout).filter((m) => /deviceStore/.test(m))).toEqual([])
  })

  it('S2 the gate imports React and the switch, and reaches AccountHours only by a lazy import', () => {
    const gate = read('components/AccountHoursGate.jsx')
    expect(statics(gate)).toEqual(['react', '../data/deviceStore/ethSwitch'])
    expect(gate).toMatch(/lazy\(\(\) => import\('\.\/AccountHours'\)/)
  })

  it('S3 what the gate adds to the entry imports one leaf and nothing else', () => {
    expect(statics(read('data/deviceStore/ethSwitch.js'))).toEqual(['../../lib/persistence/rolloutBucket'])
    expect(statics(read('lib/persistence/rolloutBucket.js'))).toEqual([])
  })

  it('S4 why the gate exists: AccountHours does reach the chart engine by static imports', () => {
    // (the day this fails AccountHours has become light, and whether it still needs a gate can be asked again)
    expect(statics(read('components/AccountHours.jsx'))).toContain('./chart/pane/ownChartSettings')
    expect(statics(read('components/chart/pane/ownChartSettings.js'))).toContain('../chartDefaults')
    // ...and why a painted chart is the right moment: the one caller of markFirstChartPaint already imports that code
    expect(statics(read('components/StockChart.jsx'))).toContain('./chart/chartDefaults')
    expect(read('components/StockChart.jsx')).toMatch(/markFirstChartPaint\(\)/)
  })
})

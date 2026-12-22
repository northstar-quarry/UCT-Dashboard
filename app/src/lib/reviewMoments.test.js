// Where the store-rating prompt's moments come from (lib/reviewPrompt.js; uct-ios bridge v8 `store-review`): the two
// alert writers and the three watchlist-add doors, each only after the server said yes; the crash screen; the session
// count in Layout. And main.jsx follows the phone's text size before the first paint.
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./nativeBridge', () => ({ hasNativeCapability: vi.fn(() => true), requestStoreReview: vi.fn() }))

import * as bridge from './nativeBridge'
import { noteAppError, notePositiveMoment } from './reviewMoments'
import { ERROR_KEY } from './reviewPrompt'

const SRC = path.resolve(globalThis.process.cwd(), 'src')
const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8').replace(/\r\n/g, '\n')

beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); bridge.hasNativeCapability.mockReturnValue(true) })

describe('the doors', () => {
  it('a crash screen reaches the prompt module inside the phone app', async () => {
    noteAppError()
    await vi.waitFor(() => expect(Number(localStorage.getItem(ERROR_KEY))).toBeGreaterThan(0))
  })

  it('do nothing in a browser or the desktop app', async () => {
    bridge.hasNativeCapability.mockReturnValue(false)
    notePositiveMoment('watchlist_add')
    noteAppError()
    await new Promise((r) => setTimeout(r, 50))
    expect(localStorage.getItem(ERROR_KEY)).toBeNull()
    expect(bridge.requestStoreReview).not.toHaveBeenCalled()
  })

  it('both doors gate on the capability, then hand the moment to the lazily fetched prompt module', () => {
    const src = read('lib/reviewMoments.js')
    expect(src).toMatch(/export function notePositiveMoment\(kind\) \{\n\s*if \(!hasNativeCapability\('store-review'\)\) return\n\s*import\('\.\/reviewPrompt'\)\.then\(\(m\) => m\.notePositiveMoment\(kind\)\)/)
    expect(src).toMatch(/export function noteAppError\(\) \{\n\s*if \(!hasNativeCapability\('store-review'\)\) return/)
    // first-open bytes: never a static import of the prompt module
    expect(src).not.toMatch(/^import [^\n]*from '\.\/reviewPrompt'/m)
  })
})

describe('the moments are successes, never attempts', () => {
  it('a price alert: after the server stored it', () => {
    const src = read('hooks/useWatchlistAlerts.js')
    expect(src).toMatch(/revalidateAllAlerts\(\)\n\s*notePositiveMoment\('alert_created'\)[^\n]*\n\s*return \{ ok: true, alert \}/)
  })

  it('an indicator alert: inside `if (r.ok)`', () => {
    const src = read('hooks/useIndicatorAlerts.js')
    expect(src).toMatch(/if \(r\.ok\) \{\n\s*revalidateListings\(\)\n\s*notePositiveMoment\('alert_created'\)/)
  })

  it('a watchlist add: only on an ok answer (ticker actions, the chart, a flag)', () => {
    expect(read('components/TickerActions.jsx')).toMatch(/if \(r && r\.ok\) notePositiveMoment\('watchlist_add'\)/)
    expect(read('components/StockChart.jsx')).toMatch(/if \(r\.ok\) notePositiveMoment\('watchlist_add'\)/)
    expect(read('hooks/useFlagged.js')).toMatch(/if \(add\.length\) notePositiveMoment\('watchlist_add'\)/)
  })

  it('a crash screen stops the prompt for days', () => {
    expect(read('components/ErrorBoundary.jsx')).toMatch(/componentDidCatch[\s\S]{0,800}noteAppError\(\)/)
  })

  it('sessions are counted only in a shell with the capability, off first load', () => {
    const src = read('components/Layout.jsx')
    expect(src).toMatch(/const ReviewPromptHost = lazy\(\(\) => import\('\.\/mobile\/ReviewPromptHost'\)/)
    expect(src).toMatch(/hasNativeCapability\('store-review'\) && <Suspense fallback=\{null\}><ReviewPromptHost \/><\/Suspense>/)
  })

  it("main.jsx follows the phone's text size before the first render", () => {
    const src = read('main.jsx')
    const at = src.indexOf('installSystemTextSize()')
    expect(at).toBeGreaterThan(-1)
    expect(at).toBeLessThan(src.indexOf('createRoot('))
  })
})

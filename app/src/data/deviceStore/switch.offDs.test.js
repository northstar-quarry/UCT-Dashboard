// @vitest-environment jsdom
// WHY THE STORE IS OFF, AS THE SWITCH REPORT'S `ds` NAMES IT (switch.deviceStoreOffDs, 2026-12-08). Field data only: the
// decision stays deviceStoreEnabled's; this names the part of it that said no. Each case is its own page load.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('./client', () => ({ getDeviceClient: vi.fn(() => ({ start() { return this } })) }))

const realMatchMedia = window.matchMedia
/** A screen whose matchMedia EVALUATES every `and`-joined feature (as switch.default.test's), throwing on any other. */
function screen({ width, pointer, hover }) {
  const feature = (f) => {
    const m = /^\(\s*([a-z-]+)\s*:\s*([a-z0-9-]+)\s*\)$/.exec(f.trim())
    if (m && m[1] === 'min-width') return width >= Number(m[2].slice(0, -2))
    if (m && m[1] === 'pointer') return pointer === m[2]
    if (m && m[1] === 'hover') return hover === m[2]
    throw new Error(`the fake screen cannot evaluate ${JSON.stringify(f)}`)
  }
  window.matchMedia = (q) => ({ matches: String(q).split(/\band\b/).map(feature).every(Boolean), media: q })
}
function connection(c) { Object.defineProperty(navigator, 'connection', { value: c, configurable: true }) }
const clearKills = () => { document.cookie = 'uct_chart_speed=; max-age=0; path=/'; document.cookie = 'uct_device_store=; max-age=0; path=/' }
async function pageLoad() { vi.resetModules(); return import('./switch') }

beforeEach(() => { localStorage.clear(); clearKills(); connection(undefined); delete window.uctDesktop })
afterEach(() => { window.matchMedia = realMatchMedia; connection(undefined); localStorage.clear(); clearKills() })

const MOUSE = { width: 1440, pointer: 'fine', hover: 'hover' }

describe('deviceStoreOffDs', () => {
  it('on (a mouse desktop, no key): null, exactly when the store is enabled', async () => {
    screen(MOUSE)
    const sw = await pageLoad()
    expect(sw.deviceStoreEnabled()).toBe(true)
    expect(sw.deviceStoreOffDs()).toBeNull()
  })

  it.each([
    ['a mouse in a window under 1025 px', { ...MOUSE, width: 1000 }, 'off:media-width'],
    ['a touch-first screen (pointer coarse)', { width: 1440, pointer: 'coarse', hover: 'none' }, 'off:media-pointer'],
    ['a fine pointer that cannot hover', { width: 1440, pointer: 'fine', hover: 'none' }, 'off:media-hover'],
    ['a phone (pointer first, whatever the width)', { width: 390, pointer: 'coarse', hover: 'none' }, 'off:media-pointer'],
  ])('default off, %s: %s', async (_, scr, want) => {
    screen(scr)
    const sw = await pageLoad()
    expect(sw.deviceStoreEnabled()).toBe(false)
    expect(sw.deviceStoreOffDs()).toBe(want)
  })

  it('a metered connection on a mouse desktop: off:metered', async () => {
    screen(MOUSE)
    connection({ saveData: true })
    const sw = await pageLoad()
    expect(sw.deviceStoreOffDs()).toBe('off:metered')
  })

  it("the member's '0', another stored value, and a kill: their own names; '1' on a phone is on", async () => {
    screen({ width: 390, pointer: 'coarse', hover: 'none' })
    localStorage.setItem('uct.deviceStore', '0')
    expect((await pageLoad()).deviceStoreOffDs()).toBe('off:stored-0')
    localStorage.setItem('uct.deviceStore', 'off')
    expect((await pageLoad()).deviceStoreOffDs()).toBe('off:stored-other')
    localStorage.setItem('uct.deviceStore', '1')
    expect((await pageLoad()).deviceStoreOffDs()).toBeNull()
    document.cookie = 'uct_device_store=0; path=/'
    expect((await pageLoad()).deviceStoreOffDs()).toBe('off:killed')
  })

  it('the code-level rollback: off:rollout', async () => {
    screen(MOUSE)
    const sw = await pageLoad()
    sw.__setDeviceStoreDefaultSwitchForTests(false)
    expect(sw.deviceStoreEnabled()).toBe(false)
    expect(sw.deviceStoreOffDs()).toBe('off:rollout')
  })

  it("source.deviceStoreDs: the off name first, then 'unserved' for a timeframe the device never serves, 'starting' before the client", async () => {
    screen({ ...MOUSE, width: 1000 })
    vi.resetModules()
    let src = await import('./source')
    expect(src.deviceStoreDs('5')).toBe('off:media-width')
    screen(MOUSE)
    vi.resetModules()
    src = await import('./source')
    expect(src.deviceStoreDs('5')).toBe('starting')
    expect(src.deviceStoreDs('240')).toBe('unserved')
    expect(src.deviceStoreDs('60e')).toBe('unserved')
  })

  it('one answer per page load: a later resize does not move it', async () => {
    screen({ ...MOUSE, width: 1000 })
    const sw = await pageLoad()
    expect(sw.deviceStoreOffDs()).toBe('off:media-width')
    screen({ width: 1440, pointer: 'coarse', hover: 'none' })
    expect(sw.deviceStoreOffDs()).toBe('off:media-width')
  })
})

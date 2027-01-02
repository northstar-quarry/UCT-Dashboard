// The watcher survives the leaf remounting between polls (RouteErrorBoundary remounts Layout on
// every navigation when no pop-out is open). Real `watch` behaviour, fake timers.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'
import UpdateReadyToast from '../components/UpdateReadyToast'
import {
  acquireBuildWatch, __resetBuildWatchForTests, WARM_AFTER_MS, WARM_RETRY_MS, WARM_TRIES, WARM_PRESS_MS,
} from './buildWatch'
import { __resetReloadGuardForTests, isUpdateAnnounced, reloadNow } from './reloadGuard'
import * as quietReload from './quietReload'
import { noteBoardSeeded, releaseBoardSeeds } from '../hooks/usePreferences'

// the reload itself is a stand-in (jsdom cannot navigate); every rule of the quiet reload is the real module's
vi.mock('./reloadGuard', async (real) => ({ ...(await real()), reloadNow: vi.fn() }))

let script
beforeEach(() => {
  vi.useFakeTimers()
  __resetBuildWatchForTests()
  __resetReloadGuardForTests()
  script = document.createElement('script')
  script.type = 'module'
  script.setAttribute('src', '/assets/index-old.js')
  document.head.appendChild(script)
})
afterEach(() => {
  cleanup()
  __resetBuildWatchForTests()
  script.remove()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const stubHealth = (id) => {
  const f = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ build_id: id }) })
  vi.stubGlobal('fetch', f)
  return f
}
const FIVE_MIN = 300000

describe('build watcher singleton', () => {
  it('fires on 2 matching polls even when the leaf is remounted between them', async () => {
    const fetchMock = stubHealth('assets/index-new.js')
    const first = render(<UpdateReadyToast />)
    await act(async () => { await vi.advanceTimersByTimeAsync(FIVE_MIN + 1) })
    expect(isUpdateAnnounced()).toBe(false)
    first.unmount()
    render(<UpdateReadyToast />)
    await act(async () => { await vi.advanceTimersByTimeAsync(FIVE_MIN) })
    expect(isUpdateAnnounced()).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('two mounted leaves share ONE interval', async () => {
    const fetchMock = stubHealth('assets/index-old.js')
    render(<><UpdateReadyToast /><UpdateReadyToast /></>)
    await act(async () => { await vi.advanceTimersByTimeAsync(FIVE_MIN + 1) })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('asks /build.json first, and health only when that answer is unusable', async () => {
    // A server with no /build.json route answers it with the app shell: ok, and not JSON.
    const fetchMock = vi.fn(async (url) => (url === '/build.json'
      ? { ok: true, json: async () => { throw new SyntaxError('Unexpected token <') } }
      : { ok: true, json: async () => ({ build_id: 'assets/index-new.js' }) }))
    vi.stubGlobal('fetch', fetchMock)
    render(<UpdateReadyToast />)
    await act(async () => { await vi.advanceTimersByTimeAsync(FIVE_MIN + 1) })
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(['/build.json', '/api/health'])
    await act(async () => { await vi.advanceTimersByTimeAsync(FIVE_MIN) })
    expect(isUpdateAnnounced()).toBe(true)
  })

  it('announces from /build.json alone when it names a newer build', async () => {
    const fetchMock = vi.fn(async (url) => (url === '/build.json'
      ? { ok: true, json: async () => ({ build_id: 'assets/index-new.js', commit: 'abc' }) }
      : { ok: true, json: async () => ({ build_id: 'assets/index-old.js' }) }))
    vi.stubGlobal('fetch', fetchMock)
    render(<UpdateReadyToast />)
    await act(async () => { await vi.advanceTimersByTimeAsync(FIVE_MIN * 2 + 1) })
    expect(isUpdateAnnounced()).toBe(true)
    expect(fetchMock.mock.calls.every((c) => c[0] === '/build.json')).toBe(true)
  })

  it('stops after the last leaf unmounts for good', async () => {
    const fetchMock = stubHealth('assets/index-new.js')
    render(<UpdateReadyToast />).unmount()
    await act(async () => { await vi.advanceTimersByTimeAsync(FIVE_MIN * 3) })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

// THE QUIET RELOAD'S MODULE IS HERE BEFORE THE RELEASE (2026-12-31). After a release the page server holds the new build's files
// alone: this page's own quietReload file answers 404, so a page that asks for it only then never moves by itself.
//   L1 the file is gone once the release is out: the page still reloads, once, when it has been open two hours
//   L2 visible during the session: no reload; hidden: soon after
//   L3 two builds going back and forth: never confirmed, no reload; one reload per build when an old copy of the page comes back
//   L4 the first fetches fail: asked again every WARM_RETRY_MS, WARM_TRIES times at most
//   L5 first open: nothing asked for in the first minute, and nothing at all by a page closed before; remounts are one page
//   L6 never within a press, and at idle
//   L4c ...each time under a new address   L7 the release is confirmed before the file could be fetched: armed as soon as it comes, for the newest build only
//   L8 a page in use, or loaded hours ago: the ten quiet minutes begin when the release is confirmed
//   L9 release after release: a hidden page moves once in two hours
//   L10 a browser whose alerts might no longer ring after it (Safari, Firefox): the note stays, no reload
//   L11 no charts board in front (the Screener): the note stays, no reload; once there is one: it goes
describe('the quiet reload is fetched before the release', () => {
  const MIN = 60_000, HOUR = 60 * MIN
  const OWN = 'assets/index-old.js', NEW = 'assets/index-new.js', NEWER = 'assets/index-newer.js'
  const BUILT = '2026-12-09T13:00:00.000Z', LATER = '2026-12-09T14:00:00.000Z', LATEST = '2026-12-09T14:30:00.000Z'
  const EVENING = '2026-12-09T23:00:00.000Z', SESSION = '2026-12-09T15:00:00.000Z'      // 18:00 and 10:00 in New York
  let server, load, release
  const board = { asShown: () => true }                                    // a charts board in front, and the stored one is the one it shows

  /** A charts page opened at `at`; the server has its build. `load` is the browser's import of the page's own quietReload file. */
  function open(at = EVENING) {
    vi.setSystemTime(new Date(at))
    Object.defineProperty(navigator, 'userAgentData', { value: { brands: [] }, configurable: true })   // Chrome, Edge, the desktop app
    server = { id: OWN, builtAt: BUILT, files: true }
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ status: 'ok', quiet_reload: true }) })))   // /api/health
    load = vi.fn(async () => {
      if (!server.files) throw new TypeError('Failed to fetch dynamically imported module')
      return quietReload
    })
    noteBoardSeeded(board, {})
    pageLoads(BUILT)
  }
  /** A page of the build stamped `builtAt` starts now: its age counts from here. */
  const pageLoads = (builtAt) => {
    const born = Date.now()
    vi.spyOn(performance, 'now').mockImplementation(() => Date.now() - born)
    watch(builtAt)
  }
  const watch = (builtAt = BUILT) => {
    release = acquireBuildWatch({
      clientBuiltAt: builtAt, loadQuiet: (...a) => load(...a),
      fetchHealth: async () => ({ build_id: server.id, source: 'build', built_at: server.builtAt }),
    })
  }
  /** The page is gone; what it wrote for the next one stays (sessionStorage). */
  const pageEnds = () => { release(); __resetBuildWatchForTests(); quietReload.armForBuild(null) }
  /** A release: the server names the new build and no longer has the earlier files. */
  const ship = (id = NEW, builtAt = LATER) => { server = { id, builtAt, files: false } }
  const run = (ms) => vi.advanceTimersByTimeAsync(ms)
  const press = () => window.dispatchEvent(new Event('keydown'))
  const show = (state) => {
    Object.defineProperty(document, 'visibilityState', { value: state, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  }

  beforeEach(() => { reloadNow.mockClear(); sessionStorage.clear() })
  afterEach(() => {
    releaseBoardSeeds(board)
    release?.()
    quietReload.armForBuild(null)
    vi.restoreAllMocks()
    delete document.visibilityState
    delete navigator.userActivation
    delete navigator.userAgentData
    sessionStorage.clear()
  })

  it('L1 the file is gone once the release is out: the hidden page still reloads, once, when it has been open two hours', async () => {
    open()
    await run(2 * MIN)
    expect(load).toHaveBeenCalledTimes(1)
    ship()
    show('hidden')
    await run(8 * MIN)                                                     // two polls: confirmed
    expect(quietReload.armedBuild()).toBe(NEW)
    await run(HOUR + 49 * MIN)                                             // open for 1 h 59 min, hidden and confirmed for long
    expect(reloadNow).not.toHaveBeenCalled()
    await run(MIN + 30_000)
    expect(reloadNow).toHaveBeenCalledTimes(1)
    await run(5 * HOUR)
    expect(reloadNow).toHaveBeenCalledTimes(1)
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('L2 visible during the session: never; once it is hidden: soon after', async () => {
    open(SESSION)
    await run(2 * MIN)
    ship()
    await run(3 * HOUR)
    expect(quietReload.armedBuild()).toBe(NEW)
    expect(reloadNow).not.toHaveBeenCalled()
    show('hidden')
    await run(MIN)
    expect(reloadNow).toHaveBeenCalledTimes(1)
  })

  it('L3 two servers going back and forth: never confirmed, never a reload', async () => {
    open()
    await run(3 * HOUR)
    for (let i = 0; i < 24; i++) {                                         // two hours, another answer at every poll
      if (i % 2) server = { id: OWN, builtAt: BUILT, files: true }
      else ship()
      await run(5 * MIN)
    }
    expect(quietReload.armedBuild()).toBe(null)
    expect(reloadNow).not.toHaveBeenCalled()
  })

  it('L3b one reload per build: a page that comes back on the old build does not go again toward the same one', async () => {
    open()
    await run(3 * HOUR)
    ship()
    await run(21 * MIN)
    expect(reloadNow).toHaveBeenCalledTimes(1)
    pageEnds()
    server = { ...server, files: true }
    watch()                                                                // an old copy of the page was served (its age is left as it was)
    await run(45 * MIN)
    expect(quietReload.armedBuild()).toBe(NEW)
    expect(reloadNow).toHaveBeenCalledTimes(1)
  })

  it('L4 the first fetches fail (offline): asked again every WARM_RETRY_MS, and the release then finds it here', async () => {
    open()
    server.files = false
    await run(WARM_AFTER_MS + 1)
    expect(load).toHaveBeenCalledTimes(1)
    await run(2 * WARM_RETRY_MS)
    expect(load).toHaveBeenCalledTimes(3)                                  // three failures
    server.files = true
    await run(WARM_RETRY_MS)
    expect(load).toHaveBeenCalledTimes(4)
    await run(3 * HOUR)
    ship()
    await run(26 * MIN)
    expect(load).toHaveBeenCalledTimes(4)
    expect(reloadNow).toHaveBeenCalledTimes(1)
  })

  it('L4b it always fails: WARM_TRIES times and no more, and once a release is confirmed it is tried again', async () => {
    open()
    server.files = false
    await run(6 * HOUR)
    expect(load).toHaveBeenCalledTimes(WARM_TRIES)
    ship()
    await run(11 * MIN)                                                    // confirmed: asked at once (its file is gone)...
    expect(load).toHaveBeenCalledTimes(WARM_TRIES + 1)
    server.files = true                                                    // ...and again, should an edge still have it
    await run(WARM_RETRY_MS)
    expect(quietReload.armedBuild()).toBe(NEW)
  })

  it('L4c a browser remembers an import() that failed by its address: each further try has a new one, of the same file', async () => {
    open()
    const FILE = 'https://site.test/assets/quietReload-Ab_12.js', dead = new Set()
    const words = ['Failed to fetch dynamically imported module: ', 'error loading dynamically imported module: ']      // Chrome's, Firefox's
    load = vi.fn(async (address) => {
      const at = address || FILE
      if (server.files && !dead.has(at)) return quietReload
      dead.add(at)
      throw new TypeError(`${words[dead.size % 2]}${at}`)
    })
    server.files = false
    await run(WARM_AFTER_MS + 1 + 2 * WARM_RETRY_MS)
    server.files = true
    await run(WARM_RETRY_MS)
    const asked = load.mock.calls.map(([address]) => address || FILE)
    expect(asked[0]).toBe(FILE)
    expect(new Set(asked).size).toBe(4)
    expect(asked.map((a) => a.split('#')[0])).toEqual([FILE, FILE, FILE, FILE])
    ship()
    await run(11 * MIN)
    expect(quietReload.armedBuild()).toBe(NEW)
    expect(load).toHaveBeenCalledTimes(4)
  })

  it('L4d in the browser\'s word of the failure the address ends with the file, whatever follows it', async () => {
    open()
    const FILE = 'https://site.test/assets/quietReload-Ab_12.js'
    load = vi.fn(async () => { throw new TypeError(`Failed to fetch dynamically imported module: ${FILE}?t=17, sorry`) })
    await run(WARM_AFTER_MS + 1 + WARM_RETRY_MS)
    expect(load.mock.calls.map(([address]) => address.split('#')[0])).toEqual(['', FILE])
  })

  it('L5 first open: nothing is asked for in the first minute; a page closed before never asks', async () => {
    open()
    await run(WARM_AFTER_MS - 1)
    expect(load).not.toHaveBeenCalled()
    await run(1)
    expect(load).toHaveBeenCalledTimes(1)
    pageEnds()
    open()
    await run(20_000)
    release()
    await run(30 * MIN)
    expect(load).not.toHaveBeenCalled()
  })

  it('L5b remounts and a second leaf are one page: one fetch', async () => {
    open()
    const first = release
    const second = acquireBuildWatch()
    first()
    await run(WARM_AFTER_MS)
    second()
    watch()
    await run(20 * MIN)
    release()                                                              // let go for good, and taken up again later
    await run(10 * MIN)
    watch()
    await run(20 * MIN)
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('L6 never within a press: looked at again WARM_PRESS_MS later', async () => {
    open()
    Object.defineProperty(navigator, 'userActivation', { value: { isActive: true }, configurable: true })
    await run(WARM_AFTER_MS + 3 * WARM_PRESS_MS)
    expect(load).not.toHaveBeenCalled()
    navigator.userActivation.isActive = false
    await run(WARM_PRESS_MS)
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('L6b at idle, and not when the page let go of the watch while it waited for that', async () => {
    const waiting = []
    vi.stubGlobal('requestIdleCallback', (fn) => { waiting.push(fn); return waiting.length })
    open()
    await run(WARM_AFTER_MS)
    expect(load).not.toHaveBeenCalled()
    waiting.shift()()
    expect(load).toHaveBeenCalledTimes(1)
    await run(0)
    pageEnds()
    open()
    await run(WARM_AFTER_MS)
    release()
    await run(5000)
    waiting.shift()()
    expect(load).not.toHaveBeenCalled()
  })

  it('L7 the release is confirmed before the file could be fetched: armed when it comes, for the newest build', async () => {
    open()
    server.files = false
    await run(2 * MIN)
    ship()
    await run(10 * MIN)
    expect(isUpdateAnnounced()).toBe(true)
    ship(NEWER, LATEST)
    await run(10 * MIN)
    expect(quietReload.armedBuild()).toBe(null)
    server.files = true
    await run(WARM_RETRY_MS)
    expect(quietReload.armedBuild()).toBe(NEWER)
  })

  it('L7b taken back before the file came: nothing is armed', async () => {
    open()
    server.files = false
    await run(2 * MIN)
    ship()
    await run(10 * MIN)
    server = { id: OWN, builtAt: BUILT, files: true }                      // a rollback: this page's build again
    await run(20 * MIN)
    expect(load.mock.calls.length).toBeGreaterThan(1)
    expect(quietReload.armedBuild()).toBe(null)
  })

  it('L7c one request at a time: a release confirmed while a slow fetch is under way does not start a second', async () => {
    open()
    let come
    load.mockImplementation(() => new Promise((r) => { come = () => r(quietReload) }))
    await run(2 * MIN)
    ship()
    await run(10 * MIN)
    expect(load).toHaveBeenCalledTimes(1)
    come()
    await run(0)
    expect(quietReload.armedBuild()).toBe(NEW)
  })

  it('L8 a page in use in the evening: touched two minutes before the release was confirmed, it is not reloaded within ten minutes', async () => {
    open()
    await run(3 * HOUR)
    ship()
    await run(8 * MIN)
    press()
    await run(2 * MIN)
    expect(quietReload.armedBuild()).toBe(NEW)                             // confirmed now; nothing is touched from here on
    await run(10 * MIN - 1)
    expect(reloadNow).not.toHaveBeenCalled()
    await run(31_000)
    expect(reloadNow).toHaveBeenCalledTimes(1)
  })

  it('L8b fetched a minute after opening, armed five hours later: the ten minutes begin at the arming', async () => {
    open()
    await run(5 * HOUR)
    expect(load).toHaveBeenCalledTimes(1)
    ship()
    await run(10 * MIN)
    expect(quietReload.armedBuild()).toBe(NEW)
    await run(9 * MIN)
    expect(reloadNow).not.toHaveBeenCalled()
    await run(2 * MIN)
    expect(reloadNow).toHaveBeenCalledTimes(1)
  })

  it('L9 release after release: a hidden page moves once in two hours, and each reload starts the count again', async () => {
    open(SESSION)
    show('hidden')
    await run(3 * HOUR)
    ship()
    await run(11 * MIN)
    expect(reloadNow).toHaveBeenCalledTimes(1)
    pageEnds()                                                             // the next page: the new build's
    script.setAttribute('src', `/${NEW}`)
    server = { id: NEW, builtAt: LATER, files: true }
    pageLoads(LATER)
    await run(10 * MIN)
    ship(NEWER, LATEST)
    await run(HOUR + 49 * MIN)
    expect(quietReload.armedBuild()).toBe(NEWER)
    expect(reloadNow).toHaveBeenCalledTimes(1)
    await run(2 * MIN)
    expect(reloadNow).toHaveBeenCalledTimes(2)
  })

  it('L10 Safari and Firefox, whose alerts might no longer ring after it: the note stands there, the page never moves by itself', async () => {
    open()
    delete navigator.userAgentData
    show('hidden')
    await run(3 * HOUR)
    ship()
    await run(30 * HOUR)                                                   // hidden all along, and past the cap
    expect(quietReload.armedBuild()).toBe(NEW)
    expect(isUpdateAnnounced()).toBe(true)
    expect(reloadNow).not.toHaveBeenCalled()
  })

  it('L11 on the Screener (no charts board in front) the note stands there and the page stays; back on Charts it goes', async () => {
    open()
    releaseBoardSeeds(board)
    show('hidden')
    await run(3 * HOUR)
    ship()
    await run(30 * HOUR)
    expect([quietReload.armedBuild(), isUpdateAnnounced(), reloadNow.mock.calls.length]).toEqual([NEW, true, 0])
    noteBoardSeeded(board, {})
    await run(6 * MIN)
    expect(reloadNow).toHaveBeenCalledTimes(1)
  })
})

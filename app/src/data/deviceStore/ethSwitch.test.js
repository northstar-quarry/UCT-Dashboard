// @vitest-environment node
// THE EXTENDED-HOURS PACKS' SWITCH, AS THE SERVER SETS IT (2026-12-28, ethSwitch.js). Until this change the packs went on for
// everyone only by flipping a constant in the bundle (ETH_PACKS_DEFAULT) and deploying, and came off the same way. Now web
// writes the cookie `uct_eth_packs=<share>` beside every sign-in answer (api/routers/auth.py, ETH_PACKS_ENABLED) and the
// switch reads it: 100 every browser, 1 to 99 a share by each browser's own kept draw, anything else off. This browser's
// own `uct.deviceStore.eth` ('1' / '0') still wins, and the constant stays false.
//
// What must hold, and the test that holds it:
//   - a typo or a foreign cookie never switches anything on (cookieEthShare; "a cookie that is not a share")
//   - one browser can still be forced off or on (the rig's --no-eth / --eth; "this browser set to 0")
//   - a share is stable: a browser never flips between page loads, and a growing share only adds browsers
//   - nothing is stored at 100, and the draw never leaves localStorage
//   - the server switch alone downloads nothing: the account must show extended hours, as before
//   - a browser the server switched on still waits its 0 to 10 minutes before its first download (ethFirst.js)
//   - (2026-12-30) the server's OFF said out loud (`uct_eth_packs=0`) takes the copies from a page that is open, once and for
//     good; nothing else does (the open page's rows: barStore/store.ethOff.test.js)
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ethSwitchOn, cookieEthShare, cookieEthOff, ethSwitchOffNow, ethOffSeen, onEthOff, _setEthSwitch, ETH_PACKS_DEFAULT, ETH_PACKS_KEY, ETH_PACKS_COOKIE, ETH_PACKS_BUCKET_KEY } from './ethSwitch'
import { ethPacksWanted, setAccountHours, deviceTfOf, _resetExtHours } from './extHours'
import { ethFirstWait, _resetEthFirst } from './ethFirst'
import { setViewShowExtended } from '../../utils/viewSession'
import { __resetRolloutBucketsForTests } from '../../lib/persistence/rolloutBucket'

const MIN = 60_000
const T0 = Date.UTC(2026, 11, 29, 14, 30)
let box            // this browser's localStorage
let jar            // ...and its cookie string
let setItem
/** A browser: its cookie string and what its localStorage holds. */
function browser({ cookie = '', store = {} } = {}) {
  box = new Map(Object.entries(store))
  jar = cookie
  setItem = vi.fn((k, v) => { box.set(k, String(v)) })
  vi.stubGlobal('localStorage', { getItem: (k) => (box.has(k) ? box.get(k) : null), setItem })
  vi.stubGlobal('document', { get cookie() { return jar } })
}
/** A new page load in the same browser: the switch is read again, and a draw the page kept only in memory is gone. */
function reload() { _setEthSwitch(null); __resetRolloutBucketsForTests() }
const on = (cookie) => `${ETH_PACKS_COOKIE}=${cookie}`

beforeEach(() => { _resetExtHours(); _resetEthFirst(); __resetRolloutBucketsForTests(); setViewShowExtended(false) })
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); _resetExtHours(); _resetEthFirst(); __resetRolloutBucketsForTests(); setViewShowExtended(false) })

describe('the cookie', () => {
  it('names are what the server writes and what the persistence manifest lists', () => {
    expect([ETH_PACKS_COOKIE, ETH_PACKS_KEY, ETH_PACKS_BUCKET_KEY]).toEqual(['uct_eth_packs', 'uct.deviceStore.eth', 'uct.deviceStore.ethBucket'])
  })

  it('is a whole number 1 to 100 of its own name', () => {
    expect(cookieEthShare('uct_eth_packs=100')).toBe(100)
    expect(cookieEthShare('uct_eth_packs=1')).toBe(1)
    expect(cookieEthShare('uct_eth_packs=37')).toBe(37)
    expect(cookieEthShare('uct_chart_speed=0; uct_eth_packs=25; uct_device_store=0')).toBe(25)
    expect(cookieEthShare('a=b;uct_eth_packs=10')).toBe(10)
    expect(cookieEthShare(' uct_eth_packs = 55 ')).toBe(55)
  })

  it('anything else is no share at all', () => {
    for (const j of [
      '', null, undefined, 'uct_eth_packs', 'uct_eth_packs=', 'uct_eth_packs=0', 'uct_eth_packs=000', 'uct_eth_packs=101', 'uct_eth_packs=999',
      'uct_eth_packs=1000', 'uct_eth_packs=-5', 'uct_eth_packs=1.5', 'uct_eth_packs=10%', 'uct_eth_packs=on', 'uct_eth_packs=true',
      'uct_eth_packs=1e2', 'uct_eth_packs=1 0', 'uct_eth_packs=0x10', 'not_uct_eth_packs=100', 'uct_eth_packs_x=100', 'uct_eth=100',
      'x=uct_eth_packs=100', 'UCT_ETH_PACKS=100', '=100',
    ]) expect(cookieEthShare(j), String(j)).toBe(0)
  })

  it('the first cookie of the name decides: a bad one is not passed over for a later one', () => {
    expect(cookieEthShare('uct_eth_packs=junk; uct_eth_packs=100')).toBe(0)
    expect(cookieEthShare('uct_eth_packs=20; uct_eth_packs=100')).toBe(20)
  })
})

describe('the switch', () => {
  it('is off with no key and no cookie: the constant stays false', () => {
    browser()
    expect(ETH_PACKS_DEFAULT).toBe(false)
    expect(ethSwitchOn()).toBe(false)
  })

  it('the cookie at 100 switches every browser on, and stores nothing', () => {
    browser({ cookie: `uct_chart_speed=0; ${on(100)}` })
    const draw = vi.spyOn(Math, 'random')
    expect(ethSwitchOn()).toBe(true)
    expect(setItem).not.toHaveBeenCalled()
    expect(draw).not.toHaveBeenCalled()
    expect(box.size).toBe(0)
  })

  it('a cookie that is not a share switches nothing on', () => {
    for (const v of ['0', '', '101', '1000', 'on', 'true', '10%', '-1', '1.5', '1e2']) {
      browser({ cookie: on(v), store: { [ETH_PACKS_BUCKET_KEY]: '0' } })      // (a browser any share would take in)
      reload()
      expect(ethSwitchOn(), v).toBe(false)
    }
    browser({ cookie: 'not_uct_eth_packs=100; uct_eth=100', store: { [ETH_PACKS_BUCKET_KEY]: '0' } })
    reload()
    expect(ethSwitchOn()).toBe(false)
  })

  it('this browser set to 0 stays off under the cookie, and set to 1 is on without it', () => {
    browser({ cookie: on(100), store: { [ETH_PACKS_KEY]: '0' } })
    expect(ethSwitchOn()).toBe(false)
    browser({ cookie: '', store: { [ETH_PACKS_KEY]: '1' } })
    reload()
    expect(ethSwitchOn()).toBe(true)
    browser({ cookie: on(10), store: { [ETH_PACKS_KEY]: '1', [ETH_PACKS_BUCKET_KEY]: '99' } })     // (outside the share, on by hand)
    reload()
    expect(ethSwitchOn()).toBe(true)
    browser({ cookie: on(100), store: { [ETH_PACKS_KEY]: 'yes' } })      // (not a choice: the server decides)
    reload()
    expect(ethSwitchOn()).toBe(true)
  })

  it('a share: on exactly when this browser drew a number under it', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.249)                       // this browser draws 24
    browser({ cookie: on(25) })
    expect(ethSwitchOn()).toBe(true)
    expect(box.get(ETH_PACKS_BUCKET_KEY)).toBe('24')
    browser({ cookie: on(24) })                                           // another browser, the same draw, a share of 24
    reload()
    expect(ethSwitchOn()).toBe(false)
    expect(box.get(ETH_PACKS_BUCKET_KEY)).toBe('24')
    browser({ cookie: on(1), store: { [ETH_PACKS_BUCKET_KEY]: '0' } })
    reload()
    expect(ethSwitchOn()).toBe(true)
    browser({ cookie: on(99), store: { [ETH_PACKS_BUCKET_KEY]: '99' } })
    reload()
    expect(ethSwitchOn()).toBe(false)
  })

  it('the draw is made once and kept: a browser never flips between page loads', () => {
    const draw = vi.spyOn(Math, 'random').mockReturnValueOnce(0.9).mockReturnValue(0.01)
    browser({ cookie: on(50) })
    expect(ethSwitchOn()).toBe(false)                                     // drew 90
    for (let i = 0; i < 3; i++) { reload(); expect(ethSwitchOn(), `load ${i}`).toBe(false) }
    expect(draw).toHaveBeenCalledTimes(1)
    expect(setItem.mock.calls).toEqual([[ETH_PACKS_BUCKET_KEY, '90']])    // (its own key, and nothing else is ever written)
    draw.mockReset().mockReturnValueOnce(0.05).mockReturnValue(0.99)
    browser({ cookie: on(50) })                                           // another browser: drew 5
    reload()
    expect(ethSwitchOn()).toBe(true)
    for (let i = 0; i < 3; i++) { reload(); expect(ethSwitchOn(), `load ${i}`).toBe(true) }
    expect(draw).toHaveBeenCalledTimes(1)
  })

  it('a growing share only adds browsers: in at 10 is in at 50 and at 100', () => {
    const at = (share, bucket) => { browser({ cookie: on(share), store: { [ETH_PACKS_BUCKET_KEY]: String(bucket) } }); reload(); return ethSwitchOn() }
    expect([10, 50, 100].map((s) => at(s, 7))).toEqual([true, true, true])
    expect([10, 50, 60, 61, 100].map((s) => at(s, 60))).toEqual([false, false, false, true, true])
    expect([1, 99, 100].map((s) => at(s, 99))).toEqual([false, false, true])
  })

  it('is read once per page load: the cookie changing under an open page moves nothing until the next load', () => {
    browser({ cookie: on(100) })
    expect(ethSwitchOn()).toBe(true)
    jar = ''                                                              // (the server switched it off; this tab is still open)
    expect(ethSwitchOn()).toBe(true)
    reload()
    expect(ethSwitchOn()).toBe(false)
    jar = on(100)                                                         // (...and on again)
    expect(ethSwitchOn()).toBe(false)
    reload()
    expect(ethSwitchOn()).toBe(true)
  })

  it('no document, or a cookie jar that throws, is off and never a throw', () => {
    browser()
    vi.stubGlobal('document', undefined)
    expect(ethSwitchOn()).toBe(false)
    vi.stubGlobal('document', { get cookie() { throw new Error('blocked') } })
    reload()
    expect(() => ethSwitchOn()).not.toThrow()
    expect(ethSwitchOn()).toBe(false)
  })

  it('storage that cannot be read: 100 is still on, and a share falls to the draw of this page, never a throw', () => {
    vi.stubGlobal('document', { get cookie() { return jar } })
    vi.stubGlobal('localStorage', { getItem() { throw new Error('blocked') }, setItem() { throw new Error('blocked') } })
    jar = on(100)
    expect(ethSwitchOn()).toBe(true)
    vi.spyOn(Math, 'random').mockReturnValue(0.1)                         // this page draws 10
    jar = on(50)
    reload()
    expect(ethSwitchOn()).toBe(true)
    jar = on(10)
    reload()
    expect(ethSwitchOn()).toBe(false)
  })
})

describe('what the server switch turns on', () => {
  it('alone it asks for nothing: the account must show extended hours, as before', () => {
    browser({ cookie: on(100) })
    setViewShowExtended(true)
    expect([ethSwitchOn(), ethPacksWanted()]).toEqual([true, false])
    expect(['1', '5', '15', '30', '60', '60e', 'D'].map((t) => deviceTfOf(t))).toEqual(['1', '5', '15', '30', '60', null, 'D'])
    setAccountHours(true)
    expect(ethPacksWanted()).toBe(true)
    expect(['1', '5', '15', '30', '60', '60e', 'D'].map((t) => deviceTfOf(t))).toEqual(['e1', 'e5', 'e15', 'e30', '60', 'e60', 'D'])
  })

  it('a browser outside the share asks and reads exactly what it did', () => {
    browser({ cookie: on(10), store: { [ETH_PACKS_BUCKET_KEY]: '50' } })
    setViewShowExtended(true)
    setAccountHours(true)
    expect([ethSwitchOn(), ethPacksWanted()]).toEqual([false, false])
    expect(['1', '5', '15', '30', '60', '60e', 'D'].map((t) => deviceTfOf(t))).toEqual(['1', '5', '15', '30', '60', null, 'D'])
  })

  it('a browser the server switched on waits its 0 to 10 minutes; one switched on by hand does not', () => {
    browser({ cookie: on(100) })
    expect(ethSwitchOn()).toBe(true)
    expect(ethFirstWait(T0, () => 0.5)).toBe(5 * MIN)
    browser({ cookie: on(100), store: { [ETH_PACKS_KEY]: '1' } })
    reload(); _resetEthFirst()
    expect(ethSwitchOn()).toBe(true)
    expect(ethFirstWait(T0, () => 0.5)).toBe(null)
  })
})

describe("the server's OFF on an open page (2026-12-30)", () => {
  it('is the cookie 0 and no other: not a missing cookie, not a share, not another word', () => {
    for (const j of ['uct_eth_packs=0', 'a=b; uct_eth_packs=0; c=d', ' uct_eth_packs = 0 ']) expect(cookieEthOff(j), j).toBe(true)
    for (const j of ['', null, undefined, 'uct_eth_packs', 'uct_eth_packs=', 'uct_eth_packs=00', 'uct_eth_packs=10', 'uct_eth_packs=100', 'uct_eth_packs=off',
      'not_uct_eth_packs=0', 'uct_eth_packs_x=0', 'uct_device_store=0', 'uct_eth_packs=100; uct_eth_packs=0']) expect(cookieEthOff(j), String(j)).toBe(false)
  })

  it('a page that had them on: off at the first look, once, and until it is reloaded', () => {
    browser({ cookie: on(100) })
    expect(ethSwitchOn()).toBe(true)
    const told = vi.fn(), gone = vi.fn()
    onEthOff(() => { throw new Error('one watcher never stops the rest') })
    onEthOff(told)
    onEthOff(gone)()
    expect([ethSwitchOffNow(), ethOffSeen()]).toEqual([false, false])
    jar = on(0)
    expect(ethSwitchOn(), 'nothing is read until the beat looks').toBe(true)
    expect(ethSwitchOffNow()).toBe(true)
    expect([ethSwitchOn(), ethOffSeen()]).toEqual([false, true])
    expect(told).toHaveBeenCalledTimes(1)
    expect(gone).not.toHaveBeenCalled()
    jar = on(100)                                       // back on: this page stays as it is...
    expect([ethSwitchOffNow(), ethSwitchOn(), ethOffSeen()]).toEqual([true, false, true])
    expect(told).toHaveBeenCalledTimes(1)
    reload()                                            // ...and the next page load has them
    expect([ethSwitchOn(), ethOffSeen()]).toEqual([true, false])
  })

  it('nothing else takes them back: a cleared jar, a smaller share, a jar that cannot be read', () => {
    browser({ cookie: on(50), store: { [ETH_PACKS_BUCKET_KEY]: '20' } })
    expect(ethSwitchOn()).toBe(true)
    for (const v of ['', on(10), on('junk'), on('')]) { jar = v; expect(ethSwitchOffNow(), v).toBe(false) }
    vi.stubGlobal('document', { get cookie() { throw new Error('blocked') } })
    expect(ethSwitchOffNow()).toBe(false)
    vi.stubGlobal('document', undefined)
    expect(ethSwitchOffNow()).toBe(false)
    expect(ethSwitchOn()).toBe(true)
  })

  it('a browser whose storage is blocked was switched on by the server, and the server can take them back', () => {
    browser({ cookie: on(100) })
    vi.stubGlobal('localStorage', { getItem() { throw new Error('blocked') }, setItem() { throw new Error('blocked') } })
    expect(ethSwitchOn()).toBe(true)
    jar = on(0)
    expect([ethSwitchOffNow(), ethSwitchOn()]).toEqual([true, false])
  })

  it("a page that never had them has nothing to take back; a browser's own 1 stands, as at a page load", () => {
    const told = vi.fn()
    onEthOff(told)
    browser({ cookie: on(0) })
    expect([ethSwitchOffNow(), ethOffSeen()]).toEqual([false, false])        // (not asked yet on this page)
    expect(ethSwitchOn()).toBe(false)
    expect([ethSwitchOffNow(), ethOffSeen()]).toEqual([false, false])
    browser({ cookie: on(0), store: { [ETH_PACKS_KEY]: '1' } })
    reload()
    expect(ethSwitchOn()).toBe(true)
    expect([ethSwitchOffNow(), ethSwitchOn()]).toEqual([false, true])
    expect(told).not.toHaveBeenCalled()
  })
})

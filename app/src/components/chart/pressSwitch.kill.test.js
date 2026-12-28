// (2026-12-28, the chart-speed sprint) ONE SERVER SETTING TURNS EVERY PRESS CHANGE OF THE SPRINT OFF, FOR EVERY MEMBER, WITH NO DEPLOY:
// CHART_SPEED_ENABLED=0 on web, which each browser learns from the cookie `uct_chart_speed=0` (lib/chartSpeed.js).
//   K1 killed: every one off, over the build's '1' and over a browser's '1'
//   K2 the kill is read once a page: lifted, the next page load has the browser's and the build's own choice back
//   K3 no press switch is left out: the settings manifest's `uct.press.*` keys are the ones held here
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { CHART_SPEED_COOKIE } from '../../lib/chartSpeed'
import MANIFEST from '../../lib/persistence/persistenceManifest.json'

const SWITCHES = {   // key: [build variable, how the page asks it]
  'uct.press.freshen': ['VITE_PRESS_FRESHEN', (m) => m.pressFreshenOn()],
  'uct.press.lateCatchUp': ['VITE_PRESS_LATE_CATCHUP', (m) => m.pressLateCatchUpOn()],
  'uct.press.earlyFit': ['VITE_PRESS_EARLY_FIT', (m) => m.pressEarlyFitOn()],
  'uct.press.afterPaint': ['VITE_PRESS_AFTER_PAINT', (m) => m.pressOn('afterPaint')],
  'uct.press.tfOnePass': ['VITE_PRESS_TF_ONE_PASS', (m) => m.pressOn('tfOnePass')],
  'uct.press.heldSpan': ['VITE_PRESS_HELD_SPAN', (m) => m.pressOn('heldSpan')],
  'uct.press.headerInRender': ['VITE_PRESS_HEADER_IN_RENDER', (m) => m.pressOn('headerInRender')],
  'uct.press.quietResets': ['VITE_PRESS_QUIET_RESETS', (m) => m.pressOn('quietResets')],
  'uct.press.tfUnsplit': ['VITE_PRESS_TF_UNSPLIT', (m) => m.pressOn('tfUnsplit')],
}
const KEYS = Object.keys(SWITCHES)
const kill = () => { document.cookie = `${CHART_SPEED_COOKIE}=0; path=/` }
const lift = () => { document.cookie = `${CHART_SPEED_COOKIE}=; max-age=0; path=/` }
/** The switches a new page load has on. */
const page = async () => {
  vi.resetModules()
  const m = await import('./pressSwitch')
  const ask = () => KEYS.filter((k) => SWITCHES[k][1](m))
  return { on: ask(), again: ask }
}
const clean = () => { lift(); localStorage.clear(); vi.unstubAllEnvs(); vi.resetModules() }
beforeEach(clean)
afterEach(clean)

describe("the server's chart-speed kill over the press switches", () => {
  it("K1 turns every one off, over the build's 1 and over a browser's 1", async () => {
    for (const k of KEYS) vi.stubEnv(SWITCHES[k][0], '1')
    expect((await page()).on, 'CONTROL: the build turned them all on').toEqual(KEYS)
    kill()
    expect((await page()).on, "the kill does not reach the build's choice").toEqual([])
    vi.unstubAllEnvs()
    for (const k of KEYS) localStorage.setItem(k, '1')
    expect((await page()).on, "the kill does not reach a browser's own choice").toEqual([])
    lift()
    expect((await page()).on, 'CONTROL: the browser turned them all on').toEqual(KEYS)
  })
  it('K2 is read once a page, and lifted it leaves each browser its own choice', async () => {
    localStorage.setItem('uct.press.freshen', '1')
    localStorage.setItem('uct.press.heldSpan', '1')
    const p = await page()
    kill()
    expect(p.again(), 'a kill that lands mid-page waits for the next load').toEqual(['uct.press.freshen', 'uct.press.heldSpan'])
    expect((await page()).on).toEqual([])
    lift()
    expect((await page()).on).toEqual(['uct.press.freshen', 'uct.press.heldSpan'])
  })
  it('K3 no press switch is left out', () => {
    const declared = MANIFEST.entries.map((e) => e.key).filter((k) => k.startsWith('uct.press.'))
    expect(declared.sort()).toEqual([...KEYS].sort())
  })
})

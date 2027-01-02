// A WINDOW OPENED FROM THE CREATE INDICATOR STUDIO, THEN CLOSED WITH THE MOUSE (2027-01-02, from the second reader of #7215). The studio stands in the
// pane beside the chart (`[data-studio-dock]`, after the region) and had the keyboard: it has it after, too. The real ChartPane, the real studio, the real
// windows; StockChart is stood in by what the toolbar mounts (the rig of ChartPane.studioDock.test.jsx). Each case without the rule at the pane's root, as
// before it, and with it.
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react'
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest'

const H = vi.hoisted(() => ({ prefs: { prefs: {}, setPref: () => {}, loading: false }, open: null, Panel: null, deps: null, rule: true, gate: null, typed: [] }))
vi.mock('../keysToChart', async (orig) => { const real = await orig(); return { ...real, keysAfterPress: (...a) => (H.rule ? real.keysAfterPress(...a) : undefined) } })
vi.mock('../../StockChart', async () => {
  const { useState: useS } = await import('react')
  return {
    default: function StockChartStandIn(props) {
      const [open, setOpen] = useS(false)
      H.open = setOpen
      const { Panel, deps } = H
      return (
        <div data-testid="chart-canvas">
          {open && (
            <Panel settings={deps.settings} onChange={() => {}} sym={props.sym} tf="D" onPreview={() => {}} onClose={() => setOpen(false)}
              converse={deps.converse} dockHost={props.studioDockHost} onDocked={props.onStudioDockChange} />
          )}
        </div>
      )
    },
  }
})
vi.mock('../SymbolSearch', async () => {
  const { forwardRef, useImperativeHandle } = await import('react')
  return { default: forwardRef(({ displayLabel }, ref) => { useImperativeHandle(ref, () => ({ openWith: (k) => { H.typed.push(k) } })); return <span>{displayLabel}</span> }) }
})
vi.mock('../supportLoop/supportApi', async (orig) => ({ ...(await orig()), reportsConfig: async () => ({ reportsEnabled: true, maxSourceBytes: 131072, maxNoteChars: 1000 }) }))
vi.mock('../builder/authoring/studioTelemetry', async (orig) => ({ ...(await orig()), logStudioAction: () => {} }))
vi.mock('../ChartSettingsModal', () => ({ default: () => null }))
vi.mock('../../../pages/charts/widgets/ChartMarketClock', () => ({ default: () => <span>clock</span> }))
vi.mock('../../../pages/charts/widgets/ChartDayGain', () => ({ default: () => <span>gain</span> }))
vi.mock('../../../pages/charts/widgets/TimeframeMenu', () => ({ default: () => <div /> }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))
vi.mock('../../../hooks/useFundamentalSnapshot', () => ({ default: () => ({ data: null, isLoading: false }) }))
vi.mock('../../../hooks/usePreferences', () => ({ default: () => H.prefs }))
vi.mock('../../../hooks/useThemeIndexBars', () => ({ default: () => ({ isIndex: false, bars: null, name: null, sector: null, loading: false }) }))
vi.mock('../../../hooks/useTickerMeta', () => ({ default: () => null }))
vi.mock('../../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: false, isPremarket: false, isExtended: false }) }))
vi.mock('../../../utils/extSession', () => ({ getExtSessionCached: () => ({ session: 'post' }) }))

import ChartPane from './ChartPane'
import * as registry from '../engine/nativeRegistry'
import CreateIndicatorPanel from '../builder/studio/IndicatorStudio'
import { mergeChartSettings } from '../chartDefaults'
import { scriptedConverse } from '../../../testing/createIndicator/scriptedConverse'

H.Panel = CreateIndicatorPanel
H.deps = { settings: mergeChartSettings({}), converse: (a) => (H.gate ? H.gate.then(() => scriptedConverse(a)) : scriptedConverse(a)) }

beforeEach(() => {
  H.gate = null; H.typed.length = 0; window.localStorage.clear(); window.sessionStorage.clear()
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ width: 1400, height: 700, top: 0, left: 0, right: 1400, bottom: 700, x: 0, y: 0, toJSON() {} }))
})
afterEach(() => { cleanup(); registry.clearUserDefinitions(); vi.restoreAllMocks() })

const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))
const id = (t) => screen.queryByTestId(t)
const region = () => document.querySelector('[role="region"][tabindex="0"]')
const host = () => document.querySelector('[data-studio-dock]')
const who = () => {
  const at = document.activeElement
  if (!at || at === document.body) return 'nowhere'
  if (at === region()) return 'the chart'
  if (at === id('create-indicator-input')) return 'the message box'
  return host().contains(at) ? 'the studio' : `<${at.tagName.toLowerCase()}>`
}
/** A press as Chrome makes it (the button takes the focus), as Safari does (it takes none), or Enter on the button (`detail` 0). */
const PRESS = {
  chrome: (el) => { act(() => { el.focus() }); act(() => { fireEvent.click(el, { detail: 1 }) }) },
  safari: (el) => { act(() => { document.activeElement?.blur?.() }); act(() => { fireEvent.click(el, { detail: 1 }) }) },
  enter: (el) => { act(() => { el.focus() }); act(() => { fireEvent.click(el, { detail: 0 }) }) },
}
async function say(text) {
  fireEvent.change(id('create-indicator-input'), { target: { value: text } })
  await act(async () => { fireEvent.click(id('create-indicator-send')) })
  await act(async () => {})
}
async function built() {
  render(<ChartPane sym="NVDA" tf="D" onSymbolChange={() => {}} onTfChange={() => {}} />)
  act(() => { H.open(true) })
  await say('Add a 20 EMA')
  await vi.waitFor(() => expect(id('create-indicator-settings-toggle')).toBeTruthy(), { timeout: 10000 })
  await wait(100)
  expect([host().dataset.studioDock, !!region(), !!(region().compareDocumentPosition(host()) & Node.DOCUMENT_POSITION_FOLLOWING)], 'NON-VACUITY: docked, after the chart').toEqual(['dock', true, true])
}
/** Open a window of the studio from its button and close it again, both with `press`. */
async function throughWindow(door, windowId, closer, press) {
  press(id(door))
  await vi.waitFor(() => expect(id(windowId)).toBeTruthy(), { timeout: 10000 })
  await wait(300)
  const panel = id(windowId).closest('[data-sheet-panel]')
  expect(panel.contains(document.activeElement), 'NON-VACUITY: the window has the keyboard').toBe(true)
  const x = [...panel.querySelectorAll('button')].find(closer)
  expect(x, 'NON-VACUITY: its closing button').toBeTruthy()
  press(x)
  await vi.waitFor(() => expect(id(windowId)).toBeNull())
  await wait(600)
}
const CROSS = (b) => b.getAttribute('aria-label') === 'Close', CANCEL = (b) => b.textContent.trim() === 'Cancel'
/** Who has the keyboard, what a letter does, what Esc does. */
async function now() {
  const keyboard = who()
  fireEvent.keyDown(document.activeElement, { key: 'N' })
  const search = H.typed.length > 0
  fireEvent.keyDown(document.activeElement, { key: 'Escape' })
  await wait(100)
  return { keyboard, 'a letter opens the ticker search': search, 'Esc closes the studio': !id('create-indicator') }
}
const KEPT = { keyboard: 'the studio', 'a letter opens the ticker search': false, 'Esc closes the studio': true }

describe.each([['without the rule at the root (as before it)', false], ['with the rule at the root', true]])('%s', (_, rule) => {
  beforeEach(() => { H.rule = rule })

  it('ST1 its Settings window, closed by the cross', async () => {
    await built()
    await throughWindow('create-indicator-settings-toggle', 'studio-settings-window', CROSS, PRESS.chrome)
    expect(await now()).toEqual(KEPT)
  }, 60000)

  it('ST2 "Send this conversation to UCT", closed by Cancel', async () => {
    await built()
    await vi.waitFor(() => expect(id('create-indicator-send-to-uct')).toBeTruthy(), { timeout: 10000 })
    await throughWindow('create-indicator-send-to-uct', 'send-conversation-dialog', CANCEL, PRESS.chrome)
    expect(await now()).toEqual(KEPT)
  }, 60000)

  it.each(['chrome', 'safari'])('ST3 closed while the UCT Agent works (%s): the answer puts the cursor back in the message box', async (browser) => {
    await built()
    let answer
    H.gate = new Promise((r) => { answer = r })
    await say('Make it 50')
    expect(id('create-indicator-send-to-uct'), 'NON-VACUITY: still working').toBeNull()
    await throughWindow('create-indicator-settings-toggle', 'studio-settings-window', CROSS, PRESS[browser])
    const closed = who()
    await act(async () => { answer() })
    await wait(600)
    expect(id('create-indicator-send-to-uct') || id('create-indicator-settings-toggle'), 'NON-VACUITY: answered').toBeTruthy()
    expect({ closed, answered: who() }).toEqual({ closed: browser === 'safari' ? 'nowhere' : 'the studio', answered: 'the message box' })
  }, 60000)

  it('ST4 CONTROL closed with the keyboard', async () => {
    await built()
    await throughWindow('create-indicator-settings-toggle', 'studio-settings-window', CROSS, PRESS.enter)
    expect(await now()).toEqual(KEPT)
  }, 60000)

  it("ST5 CONTROL a button of the studio's own", async () => {
    await built()
    PRESS.chrome(id('create-indicator-view-code'))
    await wait(600)
    expect(await now()).toEqual(KEPT)
  }, 60000)
})

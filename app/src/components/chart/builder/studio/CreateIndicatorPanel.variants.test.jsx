// H12 IN THE DOCK: "try 10 and 50" is answered with no request; the versions are compared side by side on this
// chart's bars; Keep makes the winner ONE step of the draft (Undo takes it back), and the original stays in the
// draft's history. The compute is the real `computeHeadless` (EMA n of a flat close of 5 is 5 on every bar it answers).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act, waitFor, within } from '@testing-library/react'
import * as registry from '../../engine/nativeRegistry'
import { mergeChartSettings } from '../../chartDefaults'
import { scriptedConverse } from '../../../../testing/createIndicator/scriptedConverse'
import { computeHeadless } from '../../engine/headlessCompute'

vi.mock('../authoring/studioTelemetry', async (orig) => ({ ...(await orig()), logStudioAction: vi.fn() }))
vi.mock('../inspect/markCompute', async (orig) => ({ ...(await orig()), loadMarkCompute: () => Promise.resolve(computeHeadless) }))
const H = vi.hoisted(() => ({ saves: [] }))
vi.mock('../../../../hooks/useUserDefinitions', async (orig) => ({
  ...(await orig()),
  saveUserDefinition: vi.fn(async (doc, defId) => {
    H.saves.push({ doc, defId })
    return { ok: true, row: { def_id: defId || 'u_aaaaaaaaaaaa', version: doc.version, rev: 1, semantics: 2 } }
  }),
}))

import CreateIndicatorPanel from './CreateIndicatorPanel'
import { applyPatch } from '../authoring'
import { editKey } from '../authoring/conversationSessions'

afterEach(() => { cleanup(); registry.clearUserDefinitions() })

const bars = Array.from({ length: 80 }, (_, i) => ({ t: 1700000000 + i * 86400, o: 5, h: 5, l: 5, c: 5, v: 100 }))

function mount() {
  const spy = vi.fn(scriptedConverse)
  render(<CreateIndicatorPanel settings={mergeChartSettings({})} onChange={() => {}} sym="AAPL" tf="D"
    onPreview={() => {}} onClose={() => {}} converse={spy} engineChart={{ ctx: {}, bars }} />)
  return spy
}
async function say(text) {
  fireEvent.change(screen.getByTestId('create-indicator-input'), { target: { value: text } })
  await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-send')) })
  await act(async () => {})
}
const lengthField = () => within(screen.getAllByTestId('studio-setting')[0]).getByRole('textbox')

describe('H12 branch and compare, in the dock', () => {
  it('"try 10 and 50" asks nothing of the assistant and compares the versions', async () => {
    const converse = mount()
    await say('Add a 20 EMA')
    const calls = converse.mock.calls.length
    await say('try 10 and 50')
    expect(converse.mock.calls.length, 'a "try" went to the assistant').toBe(calls)
    await waitFor(() => expect(document.querySelector('[data-variants-result]')).toBeTruthy())
    const rows = [...document.querySelectorAll('[data-variant]')]
    expect(rows.map((r) => [r.getAttribute('data-variant'), r.getAttribute('data-variant-status')]))
      .toEqual([['20', 'now'], ['10', 'ready'], ['50', 'ready']])
    expect([...document.querySelectorAll('[data-variants-line]')].map((g) => g.getAttribute('data-variants-line'))).toEqual(['20', '10', '50'])
    expect(lengthField().value).toBe('20')                                   // comparing changed nothing
  })

  it('Keep makes the winner one step; Undo brings the original back', async () => {
    mount()
    await say('Add a 20 EMA')
    await say('try 10 and 50')
    await waitFor(() => expect(document.querySelector('[data-variant-keep="10"]')).toBeTruthy())
    await act(async () => { fireEvent.click(document.querySelector('[data-variant-keep="10"]')) })
    expect(lengthField().value).toBe('10')
    expect(document.body.textContent).toContain('Kept length 10 after comparing 20, 10 and 50. Undo takes it back.')
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-undo')) })
    expect(lengthField().value).toBe('20')
  })

  it('a version compared before another change is not kept: it says why and the draft is left as it is', async () => {
    mount()
    await say('Add a 20 EMA')
    await say('try 10 and 50')
    await waitFor(() => expect(document.querySelector('[data-variant-keep="10"]')).toBeTruthy())
    // a change that leaves this number alone (a new name): the setting still reads 20, the draft is not the one compared
    await say('Call it Swing Line')
    expect(screen.getByTestId('create-indicator-name').textContent).toBe('Swing Line')
    expect(lengthField().value).toBe('20')
    await act(async () => { fireEvent.click(document.querySelector('[data-variant-keep="10"]')) })
    expect(lengthField().value).toBe('20')
    expect(document.querySelector('[data-variants-problem]').textContent)
      .toBe('The indicator changed after these were compared. Compare again before keeping one.')
  })

  it('on a member’s own saved indicator: the kept winner is saved as the next version of THE SAME indicator', async () => {
    const ID = 'u_0123456789ab'
    const r = applyPatch(null, { contract: 'uct.authoring.patch/1', baseRevision: 0, assumptions: [], ops: [{ op: 'create', name: 'x',
      outputs: [{ key: 'value', label: 'value', tree: { type: 'call', name: 'ema', args: [{ type: 'series', name: 'close' }, { type: 'num', value: 20 }] } }] }] },
    { gateCtx: { tf: 'D', symbol: 'AAPL' } })
    const def = { ...r.definition, id: ID, version: 3 }
    registry.installUserDefinitions([def])
    render(<CreateIndicatorPanel settings={mergeChartSettings({})} onChange={() => {}} sym="AAPL" tf="D"
      onPreview={() => {}} onClose={() => {}} converse={scriptedConverse} engineChart={{ ctx: {}, bars }}
      sessionKey={editKey(ID)} editRow={{ def_id: ID, version: 3, definition: def }}
      readHistory={async () => ({ ok: true, versions: [] })} />)
    await say('try 10 and 50')
    await waitFor(() => expect(document.querySelector('[data-variant-keep="50"]')).toBeTruthy())
    await act(async () => { fireEvent.click(document.querySelector('[data-variant-keep="50"]')) })
    expect(document.body.textContent).toContain('Kept length 50 after comparing 20, 10 and 50. Undo takes it back, and the saved version stays in History after you save.')
    H.saves.length = 0
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-save')) })
    await act(async () => {})
    expect(H.saves).toHaveLength(1)
    expect(H.saves[0].defId).toBe(ID)                                         // an edit of the same indicator, not a copy
    expect(H.saves[0].doc.compute.source).toBe('ema(close, 50)')
  })
})

// ⭐⭐ H5 — AN ASSISTANT TURN THAT BREAKS A MARKED BAR IS SHOWN BEFORE IT IS APPLIED.
//
// ASKED a change ("make it 13.5") to an indicator whose document carries a mark (2026-01-08 should fire,
// close 13) · CLAIMED (before H5) the turn applied and the mark broke silently · DID (now) the turn is
// held: the bar's date, what was expected, what the change gives and the condition's parts are named, and
// nothing is applied until the member presses "Apply anyway"; "Keep it as it was" changes nothing.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react'
import { parseFormula } from '../engine/ast/parse'
import { clearUserDefinitions } from '../engine/nativeRegistry'
import { applyPatch, compactView } from './authoring'
import { loadMarkCompute } from './inspect/markCompute'

vi.mock('./editor/PreviewPane', () => ({ default: () => null }))

import ConverseBox from './ConverseBox'

const P = (src) => parseFormula(src).ast
const C = 'uct.authoring.patch/1'
const closes = [10, 11, 12, 13, 14, 15, 14, 13, 16, 17]
const BARS = closes.map((c, i) => ({ t: `2026-01-${String(5 + i).padStart(2, '0')}`, o: c, h: c + 1, l: c - 1, c, v: 1000 }))

function priorWithMark() {
  const d = applyPatch(null, { contract: C, baseRevision: 0, ops: [{ op: 'create', name: 'Above 12', outputs: [{ tree: P('close > 12') }] }] }).definition
  const output = (d.plots && d.plots[0] && d.plots[0].key) || 'value'
  return { ...d, id: 'u_mmmmmmmmmmmm', version: 1,
    meta: { ...d.meta, expectations: [{ t: '2026-01-08', symbol: 'SPY', tf: 'D', output, expect: true }] } }
}
/** "make it 13.5": the threshold slot (12) set to 13.5, so close 13 on 2026-01-08 no longer fires. */
function raiseTurn() {
  return vi.fn(async ({ state }) => {
    const view = compactView(state.working, state)
    const slot = view.definition.outputs[0].slots.find((x) => x.value === 12)
    const envelope = { contract: C, baseRevision: state.revision, ops: [{ op: 'set_slot', slot: slot.id, value: 13.5 }], assumptions: [] }
    return { ok: true, disposition: 'change', reply: '', turn: 'patch', envelope, notUnderstood: [], unavailable: [] }
  })
}
const flush = async () => { await act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve() }) }
async function say(text) {
  fireEvent.change(screen.getByLabelText(/^Describe it$|^Change it$/), { target: { value: text } })
  fireEvent.click(screen.getByTestId('converse-send'))
  await flush()
}
const transcriptText = () => screen.getByTestId('converse-transcript').textContent
const revision = () => screen.getByTestId('converse-identity').dataset.revision

// the check runs behind the member-script gate (`markCompute.js`); these rails run with it on
beforeEach(async () => { vi.stubEnv('VITE_PINE_MEMBER_PANE_ENABLED', '1'); clearUserDefinitions(); await loadMarkCompute() })
afterEach(() => { cleanup(); clearUserDefinitions(); vi.unstubAllEnvs() })

function mountOpened() {
  const prior = priorWithMark()
  render(<ConverseBox sym="SPY" tf="D" bars={BARS} converse={raiseTurn()} editing={{ defId: prior.id, version: 1, prior }} />)
  fireEvent.click(screen.getByTestId('converse-open-editing'))
}

describe('H5 — the conversation holds a change that breaks a marked bar', () => {
  it('⭐⭐ held before apply, naming the bar, expected vs got and the parts; Apply anyway applies it', async () => {
    mountOpened()
    const before = revision()
    await say('make it 13.5')
    expect(screen.getByTestId('converse-marks-hold')).toBeTruthy()
    expect(revision()).toBe(before)                                          // nothing applied yet
    const text = transcriptText()
    expect(text).toContain('Not applied yet: this change breaks one of your marked bars.')
    expect(text).toContain('2026-01-08')
    expect(text).toContain('should fire here')
    expect(text).toContain('expected it to fire, and it does not')
    expect(text).toContain('was 13; it needed to be above')                 // H6's words for the part
    fireEvent.click(screen.getByTestId('converse-marks-apply'))
    await flush()
    expect(screen.queryByTestId('converse-marks-hold')).toBeNull()
    expect(Number(revision())).toBe(Number(before) + 1)                     // applied on purpose
    expect(transcriptText()).toContain('Updated preview.')
  })

  it('Keep it as it was changes nothing', async () => {
    mountOpened()
    const before = revision()
    await say('make it 13.5')
    fireEvent.click(screen.getByTestId('converse-marks-keep'))
    await flush()
    expect(screen.queryByTestId('converse-marks-hold')).toBeNull()
    expect(revision()).toBe(before)
    expect(transcriptText()).toContain('Nothing was changed.')
  })

  it('a mark on a bar this chart does not hold never holds a change (it is not checked here)', async () => {
    const prior = priorWithMark()
    prior.meta.expectations = [{ ...prior.meta.expectations[0], t: '2025-02-03' }]
    render(<ConverseBox sym="SPY" tf="D" bars={BARS} converse={raiseTurn()} editing={{ defId: prior.id, version: 1, prior }} />)
    fireEvent.click(screen.getByTestId('converse-open-editing'))
    const before = revision()
    await say('make it 13.5')
    expect(screen.queryByTestId('converse-marks-hold')).toBeNull()
    expect(Number(revision())).toBe(Number(before) + 1)
  })
})

// ⭐⭐ VISUAL STEP 6 (2026-12-08) — A PLAIN-WORDS LOOK GOES THROUGH THE DOOR, NOT THE MODEL. "make it neon", "minimal
// look" are the `set_style_preset` op, applied with no call, on every door: `localTurn` (the studio's
// `useIndicatorConversation` and the agent's `agentAuthoring` both start there) and `ConverseBox`. Words that only
// HAPPEN to hold a look word ("simple moving average") are never restyled.
// Mutants (ci/mutants/style-presets.json): SP-door-1 localTurn skips the look, SP-door-2 ConverseBox skips it,
// SP-door-3 the maths-words guard is dropped.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react'
import { parseFormula } from '../engine/ast/parse'
import { clearUserDefinitions } from '../engine/nativeRegistry'
import { _resetSessions, newKey } from './authoring/conversationSessions'
import { applyTurn, newAuthoringState } from './authoring/index'
import { localTurn, presetTurn } from './authoring/authoringSession'
import { presetAskOf, STYLE_PRESETS } from './authoring/stylePresets'

vi.mock('../../../hooks/useUserDefinitions', async (orig) => ({
  ...(await orig()),
  saveUserDefinition: vi.fn(async () => ({ ok: true, row: { def_id: 'u_aaaaaaaaaaaa', version: 1, rev: 1, semantics: 2 } })),
}))

import ConverseBox from './ConverseBox'

const C = 'uct.authoring.patch/1'
const P = (src) => { const r = parseFormula(src); if (!r.ok) throw new Error(`${src}: ${r.error}`); return r.ast }
const GATE = { tf: 'D', symbol: 'AAPL' }

function bench() {
  const out = applyTurn(newAuthoringState(), { contract: C, baseRevision: 0, assumptions: [], ops: [{ op: 'create',
    name: 'Two averages', placement: 'price', outputs: [
      { key: 'fast', label: 'EMA 10', tree: P('ema(close, 10)') },
      { key: 'slow', label: 'SMA 50', tree: P('sma(close, 50)') }] }] }, { gateCtx: GATE })
  expect(out.result.status, JSON.stringify(out.result.errors)).toBe('applied')
  return out.state
}
const colourOf = (def, key) => {
  const p = def.plots.find((x) => x.key === key)
  const v = p.color
  return typeof v === 'string' && v.startsWith('$') ? def.inputs.find((i) => i.key === v.slice(1)).default : v
}

describe('which words ask for a look', () => {
  it.each([
    ['make it neon', 'neon'], ['minimal look', 'minimal'], ['keep it minimal', 'minimal'], ['print friendly please', 'print'],
    ['colour-blind safe colours', 'colourblind'], ['give it a terminal look', 'terminal'],
  ])('"%s" is %s', (w, preset) => expect(presetAskOf(w)).toBe(preset))
  it.each([
    'simple moving average', 'a simple 20 period average', 'clean up the formula', 'make a simple RSI',
    'print a marker when close crosses above the average', 'make the line thicker', 'neon but minimal look', 'the subtle part is the slope',
  ])('⛔ "%s" asks for no look', (w) => expect(presetAskOf(w)).toBe(null))
})

describe('localTurn (the studio and the agent) applies the look with no call', () => {
  it('"make it neon" is one set_style_preset revision: both lines take the neon palette', () => {
    const before = bench()
    const out = localTurn(before, 'make it neon', { gateCtx: GATE })
    expect(out).not.toBeNull()
    expect(out.ok).toBe(true)
    expect(out.preset).toBe('neon')
    expect(out.state.revision).toBe(before.revision + 1)
    expect(out.changes.some((c) => c.kind === 'style-preset-set' && c.preset === 'neon')).toBe(true)
    expect(['fast', 'slow'].map((k) => colourOf(out.state.working, k))).toEqual(STYLE_PRESETS.neon.palette.slice(0, 2))
    expect(out.entries[0].lines.join(' ')).toMatch(/neon look/)
  })
  it('CONTROL: maths words go to the model (localTurn answers null)', () => {
    expect(localTurn(bench(), 'make it a simple moving average', { gateCtx: GATE })).toBeNull()
  })
  it('CONTROL: nothing on the bench, nothing to restyle: the model is asked', () => {
    expect(presetTurn(newAuthoringState(), 'make it neon', GATE)).toBeNull()
    expect(localTurn(newAuthoringState(), 'make it neon', { gateCtx: GATE })).toBeNull()
  })
})

const flush = async () => { await act(async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve() }) }
async function send(text) {
  fireEvent.change(screen.getByLabelText(/^Describe it$|^Change it$/), { target: { value: text } })
  fireEvent.click(screen.getByTestId('converse-send'))
  await flush()
}

beforeEach(() => { _resetSessions(); clearUserDefinitions() })
afterEach(() => { cleanup(); clearUserDefinitions() })

describe('ConverseBox applies the look with no call', () => {
  it('"make it neon" after a build: the model is asked once (the build), never for the look', async () => {
    const converse = vi.fn(async ({ state }) => ({ ok: true, disposition: 'change', reply: '', turn: 'patch',
      notUnderstood: [], unavailable: [], envelope: { contract: C, baseRevision: state.revision,
        ops: [{ op: 'create', name: 'Fast line', outputs: [{ tree: P('ema(close, 10)') }] }] } }))
    render(<ConverseBox converse={converse} sessionKey={newKey('look1')} />)
    await send('a 10 EMA')
    expect(converse).toHaveBeenCalledTimes(1)
    await send('make it neon')
    expect(converse).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('converse-transcript').textContent).toMatch(/neon look/)
  })
})

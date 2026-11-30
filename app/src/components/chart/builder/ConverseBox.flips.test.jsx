// G5 — every assumption of a change is one tap from its other reading, and the press itself changes nothing.
//
// A pressed flip re-issues the SAME request against the indicator as it was before that turn (with the flip's own
// words and readings), and the two readings are computed on the member's bars by the headless engine (stubbed here
// as `markCompute`): the same drawing says so and changes nothing; a different one shows both pictures, and only the
// member's pick applies. Keep as built changes nothing. A flip for an earlier version is refused by name.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react'
import { parseFormula } from '../engine/ast/parse'
import { clearUserDefinitions } from '../engine/nativeRegistry'
import { _resetSessions, newKey } from './authoring/conversationSessions'

const computed = { fn: null }
vi.mock('./inspect/markCompute', () => ({
  loadMarkCompute: () => Promise.resolve(computed.fn),
  markComputeNow: () => computed.fn,
  useMarkCompute: () => computed.fn,
}))

// the live chart preview is not what this file is about (it needs the app's providers)
vi.mock('./editor/PreviewPane', () => ({ default: () => null }))

import ConverseBox from './ConverseBox'

const C = 'uct.authoring.patch/1'
const BARS = [{ t: 1 }, { t: 2 }, { t: 3 }]
const FLIPS = [{ id: 'term:adr_percent', about: 'ADR %: yours, 20',
  choices: [{ label: "Use UCT's (21 bars)", message: 'plot the ADR', readings: { adr_percent: 'house' } }] }]

function adrTurn(n, flips = null) {
  return ({ state }) => ({
    ok: true, disposition: 'change', reply: '', turn: 'patch', notUnderstood: [], unavailable: [],
    envelope: { contract: C, baseRevision: state.revision, assumptions: [],
      ops: [{ op: 'create', name: `ADR ${n}`, outputs: [{ key: 'adr', tree: parseFormula(`sma((high - low) / close, ${n}) * 100`).ast }] }] },
    ...(flips ? { flips } : {}),
  })
}
/** The stub compute: a definition's values are its name's number on every bar. */
const byName = (def) => ({ outputs: [{ key: 'adr', values: BARS.map(() => Number(String(def.meta.name).split(' ')[1])) }] })
const flush = async () => { await act(async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve() }) }

async function build(converse) {
  render(<ConverseBox converse={converse} sessionKey={newKey('g5')} bars={BARS} sym="NVDA" tf="D" />)
  fireEvent.change(screen.getByLabelText(/^Describe it$/), { target: { value: 'plot the ADR' } })
  fireEvent.click(screen.getByTestId('converse-send'))
  await flush()
}
const identity = () => screen.getByTestId('converse-identity')

beforeEach(() => { _resetSessions(); clearUserDefinitions(); computed.fn = byName })
afterEach(() => { cleanup(); clearUserDefinitions() })

describe('G5 — an assumption is a one-tap change', () => {
  it('the change lists what was assumed, each with its other reading as a button', async () => {
    const converse = vi.fn(adrTurn(20, FLIPS))
    await build(converse)
    expect(screen.getByTestId('converse-flips').textContent).toContain('ADR %: yours, 20')
    expect(screen.getByTestId('converse-flip').textContent).toBe("Use UCT's (21 bars)")
  })

  it('pressing re-issues the turn on the indicator as it was, shows both pictures, and changes nothing until the pick', async () => {
    const converse = vi.fn(adrTurn(20, FLIPS))
    await build(converse)
    const revision = identity().dataset.revision
    converse.mockImplementationOnce(adrTurn(21))
    fireEvent.click(screen.getByTestId('converse-flip'))
    await flush()
    const sent = converse.mock.calls[1][0]
    expect(sent.message).toBe('plot the ADR')
    expect(sent.readings).toEqual({ adr_percent: 'house' })
    expect(sent.state.working).toBeNull()                           // re-issued on the indicator as it was before the turn
    // nothing changed yet: both pictures, and the pick
    expect(identity().dataset.revision).toBe(revision)
    expect(identity().textContent).toContain('ADR 20')
    expect(screen.getByTestId('converse-flip-pick').dataset.status).toBe('differ')
    expect(screen.getByTestId('converse-flip-picture-built')).toBeTruthy()
    expect(screen.getByTestId('converse-flip-picture-other').textContent).toContain("Use UCT's (21 bars)")
    fireEvent.click(screen.getByTestId('converse-flip-use'))
    await flush()
    expect(identity().textContent).toContain('ADR 21')
    expect(screen.queryByTestId('converse-flip-pick')).toBeNull()
  })

  it('Keep as built changes nothing', async () => {
    const converse = vi.fn(adrTurn(20, FLIPS))
    await build(converse)
    converse.mockImplementationOnce(adrTurn(21))
    fireEvent.click(screen.getByTestId('converse-flip'))
    await flush()
    fireEvent.click(screen.getByTestId('converse-flip-keep'))
    await flush()
    expect(identity().textContent).toContain('ADR 20')
    expect(screen.getByTestId('converse-transcript').textContent).toContain('Kept as built. Nothing was changed.')
  })

  it('two readings that draw the same on this chart are not asked about', async () => {
    computed.fn = () => ({ outputs: [{ key: 'adr', values: [1, 1, 1] }] })
    const converse = vi.fn(adrTurn(20, FLIPS))
    await build(converse)
    converse.mockImplementationOnce(adrTurn(21))
    fireEvent.click(screen.getByTestId('converse-flip'))
    await flush()
    expect(screen.queryByTestId('converse-flip-pick')).toBeNull()
    expect(identity().textContent).toContain('ADR 20')
    expect(screen.getByTestId('converse-transcript').textContent).toContain('Both readings draw the same on this chart')
  })

  it('with no engine to draw them, the member still picks, told why there are no pictures', async () => {
    computed.fn = () => ({ outputs: null, refusal: { message: 'the engine that runs member scripts is not switched on here' } })
    const converse = vi.fn(adrTurn(20, FLIPS))
    await build(converse)
    converse.mockImplementationOnce(adrTurn(21))
    fireEvent.click(screen.getByTestId('converse-flip'))
    await flush()
    expect(screen.getByTestId('converse-flip-pick').dataset.status).toBe('unavailable')
    expect(screen.queryByTestId('converse-flip-picture-built')).toBeNull()
    expect(screen.getByTestId('converse-transcript').textContent).toContain('No pictures here: the engine that runs member scripts is not switched on here.')
    expect(identity().textContent).toContain('ADR 20')
  })

  it('a re-issued turn the door refuses changes nothing', async () => {
    const converse = vi.fn(adrTurn(20, FLIPS))
    await build(converse)
    converse.mockImplementationOnce(async () => ({ ok: false, gate: 'envelope:house-number-unused', reason: 'the assistant did not use your own number', notUnderstood: [], unavailable: [] }))
    fireEvent.click(screen.getByTestId('converse-flip'))
    await flush()
    expect(screen.queryByTestId('converse-flip-pick')).toBeNull()
    expect(identity().textContent).toContain('ADR 20')
  })

  it('once the indicator moves on (Undo), the old flips are gone', async () => {
    const converse = vi.fn(adrTurn(20, FLIPS))
    await build(converse)
    fireEvent.click(screen.getByTestId('converse-undo'))
    await flush()
    expect(screen.queryByTestId('converse-flip')).toBeNull()
  })
})

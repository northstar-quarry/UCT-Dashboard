// PR-B (prose-only omission, design C:/w/DESIGN-PROSE-ONLY-OMISSION-1206.md): the model's DECLARED intent, behind the server
// flag UCT_AGENT_ASKED_FOR (OFF by default). The server reads `asked_for` / `changes` from the model's raw envelope and sends
// the browser booleans only (turn.mark_intent): `unplanned` (PR-A's path), `partial_planned`, `undeclared`. Here the envelopes
// are scripted AS THE SERVER SENDS THEM WITH THE FLAG ON (CAPABILITY scope, no model call): what the panel then says, and how
// the request's ledger step is accounted. The scorecard plan set's pl-d (a two-part request planned only partly) and pl-e
// (prose-only "Sure.") are replayed here through the real panel.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { cleanup, screen, fireEvent } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, ONE } from './testing/panelHarness'
import { _resetAgentConfig, FAILED } from './agentClient'
import { ledgerCensus, _resetLedger } from './ledger/ledger.js'
import { _clearAccountingSide } from './ledger/accountingRun.js'
import { _setLedgerTestMode } from './ledger/flag.js'
import { ENVELOPE_MAP, NOT_PLANNED_OUTCOME, NOT_PLANNED_CAUSE } from './ledger/outcomes'
import { CAUSES } from './ledger/types'
import { isDone } from './ledger/accounting'
import SCHEMA from './ledger/row.schema.json'
import { PARTIAL_PLANNED } from './useAgent'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
vi.mock('./ledger/flag', async (orig) => {
  const m = await orig()
  let forced = null
  return { ...m, ledgerMode: () => forced ?? m.ledgerMode(), _setLedgerTestMode: (x) => { forced = x } }
})
registerBuiltins()

const MODEL_ONLY = 'tidy up my setup for swing trading please'      // no instant reader claims it: the model path
const TWO_PART = 'tidy up my setup: line chart, and hide the volume too'
let p
beforeEach(() => { _resetAgentConfig(); p = setupPanel(); _resetLedger(); _clearAccountingSide(); _setLedgerTestMode('shadow') })
afterEach(() => { _setLedgerTestMode(null); vi.restoreAllMocks(); cleanup() })

const plain = (t) => String(t).replace(/\d{1,2}:\d{2}\s?[AP]M/g, '')
const count = (hay, needle) => plain(hay).split(needle).length - 1
const stepsOf = () => ledgerCensus().rows.flatMap(r => r.steps.map(s => [s.outcome?.outcome || null, s.outcome?.cause || null]))
const LINE = { action: 'chart.setType', target: 'c', args: { type: 'line' } }
const applyAll = async (p0) => { for (let k = 0; k < 3 && screen.queryAllByRole('button', { name: 'Apply' }).length; k++) { fireEvent.click(screen.queryAllByRole('button', { name: 'Apply' }).at(-1)); await p0.idle() } }

describe('PR-B: the declared intent, as the server marks it (flag on)', () => {
  it('pl-e (prose-only "Sure." declared a change): the reply, then UCT\u2019s fixed sentence once; accounted not-planned', async () => {
    const { say } = p.mount(...ONE())
    p.st.envelopes.push({ ...p.env('answer', [], 'Sure.'), unplanned: true })
    await say(MODEL_ONLY)
    expect(count(p.transcript(), FAILED)).toBe(1)
    expect(stepsOf()).toEqual([[NOT_PLANNED_OUTCOME, NOT_PLANNED_CAUSE]])
  })

  it('pl-d (two changes declared, one planned): the one runs, then the fixed "not every part" line once; never silent', async () => {
    const { say, board } = p.mount(...ONE())
    p.st.envelopes.push({ ...p.env('apply', [LINE]), partial_planned: true })
    await say(TWO_PART)
    await applyAll(p)
    const t = p.transcript()
    expect(board.state.widgets[0].opts.settings?.chartType).toBe('line')          // the planned part ran
    expect(count(t, PARTIAL_PLANNED)).toBe(1)
    expect(PARTIAL_PLANNED.startsWith('Not done:')).toBe(true)
    expect(stepsOf().some(([o]) => o === 'unsupported')).toBe(true)            // the missing part is its own not-done step
  })

  it('control: a full plan (no partial mark) says no extra line', async () => {
    const { say } = p.mount(...ONE())
    p.st.envelopes.push(p.env('apply', [LINE]))
    await say(TWO_PART)
    await applyAll(p)
    expect(count(p.transcript(), PARTIAL_PLANNED)).toBe(0)
  })

  it('undeclared (no or invalid asked_for): the answer only, no sentence; the step is done under its own cause `undeclared`', async () => {
    const { say } = p.mount(...ONE())
    p.st.envelopes.push({ ...p.env('answer', [], 'Bars draw the session range.'), undeclared: true })
    await say(MODEL_ONLY)
    const t = p.transcript()
    expect(count(t, FAILED)).toBe(0)
    expect(count(t, PARTIAL_PLANNED)).toBe(0)
    expect(stepsOf()).toEqual([['done', 'undeclared']])
    expect(isDone({ outcome: { outcome: 'done', cause: 'undeclared' } })).toBe(true)
  })

  it('undeclared on a PLAN changes nothing in its accounting (only a talk answer takes the undeclared cause)', async () => {
    const { say } = p.mount(...ONE())
    p.st.envelopes.push({ ...p.env('apply', [LINE]), undeclared: true })
    await say(TWO_PART)
    await applyAll(p)
    expect(stepsOf().some(([, c]) => c === 'undeclared')).toBe(false)
  })

  it('control: a declared information answer (no mark) is done/answered, as before', async () => {
    const { say } = p.mount(...ONE())
    p.st.envelopes.push(p.env('answer', [], 'Bars draw the session range.'))
    await say(MODEL_ONLY)
    expect(stepsOf()).toEqual([['done', 'answered']])
  })

  it('the ledger vocabulary: undeclared is a done cause everywhere it is listed', () => {
    expect(ENVELOPE_MAP.undeclared).toEqual({ outcome: 'done', cause: 'undeclared' })
    expect(CAUSES.done).toContain('undeclared')
    expect(SCHEMA.$defs.cause.enum).toContain('undeclared')
  })
})

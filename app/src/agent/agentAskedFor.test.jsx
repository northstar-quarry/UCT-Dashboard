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
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ENVELOPE_MAP, OUTCOME_MAP, NOT_PLANNED_OUTCOME, NOT_PLANNED_CAUSE, PARTIAL_PLANNED_OUTCOME, PARTIAL_PLANNED_CAUSE, PARTIAL_PLANNED_KIND } from './ledger/outcomes'
import { templateOf } from './ledger/accounting'
import { lineText } from './ledger/accountingView'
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
    // the missing part is its OWN step under its OWN cause (AUDIT-1): never the generic no-capability bucket
    expect(stepsOf().filter(([o, c]) => o === PARTIAL_PLANNED_OUTCOME && c === PARTIAL_PLANNED_CAUSE)).toHaveLength(1)
    expect(stepsOf().some(([, c]) => c === 'no-capability')).toBe(false)
  })

  it('a generic not-done line (a part no action can do) keeps its own cause, never partial-planned', async () => {
    const { say } = p.mount(...ONE())
    p.st.envelopes.push(p.env('apply', [LINE]))
    await say('make it a line chart and email me a screenshot of it')
    await applyAll(p)
    expect(stepsOf().some(([, c]) => c === 'no-capability')).toBe(true)
    expect(stepsOf().some(([, c]) => c === PARTIAL_PLANNED_CAUSE)).toBe(false)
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

  it('partial-planned is its own cause in every list that counts or renders a cause (no drift, client and server)', () => {
    expect([PARTIAL_PLANNED_OUTCOME, PARTIAL_PLANNED_CAUSE, PARTIAL_PLANNED_KIND]).toEqual(['unsupported', 'partial-planned', 'partial-planned'])
    expect(OUTCOME_MAP[PARTIAL_PLANNED_KIND]).toEqual({ outcome: PARTIAL_PLANNED_OUTCOME, cause: PARTIAL_PLANNED_CAUSE })
    expect(OUTCOME_MAP['not-done'].cause).not.toBe(PARTIAL_PLANNED_CAUSE)
    expect(CAUSES[PARTIAL_PLANNED_OUTCOME]).toContain(PARTIAL_PLANNED_CAUSE)
    expect(SCHEMA.$defs.cause.enum).toContain(PARTIAL_PLANNED_CAUSE)
    const here = path.dirname(fileURLToPath(import.meta.url))
    const stats = fs.readFileSync(path.join(here, '..', '..', '..', 'api', 'services', 'uct_agent', 'ledger_stats.py'), 'utf8')
    expect(stats.match(/\nCAUSES = \(([^)]*)\)/)[1]).toContain(`"${PARTIAL_PLANNED_CAUSE}"`)
    const turnPy = fs.readFileSync(path.join(here, '..', '..', '..', 'api', 'services', 'uct_agent', 'turn.py'), 'utf8')
    expect(turnPy.match(/ACTIONLESS_OUTCOME_KINDS = frozenset\(\{([\s\S]*?)\}\)/)[1]).toContain(`"${PARTIAL_PLANNED_KIND}"`)
    expect(templateOf({ outcome: { outcome: PARTIAL_PLANNED_OUTCOME, cause: PARTIAL_PLANNED_CAUSE } })).toBe('partial-planned')
    expect(lineText({ step: 's1', span: null, template: 'partial-planned' }, '', null, new Map([['s1', 'that request']])))
      .toBe('Not done: that request — not every part of it was planned.')
    // the shadow report prints its own count line, beside not-planned (never inside the unsupported bucket)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asked-for-'))
    const step = (o, c) => ({ spanSource: 'whole', outcome: { outcome: o, cause: c } })
    fs.writeFileSync(path.join(dir, 'f.json'), JSON.stringify({ file: 'f', tests: 1, orphans: 0, unmapped: 0, openAtEnd: 0, schemaProblems: 0,
      rows: [{ entry: 'send', final: { outcome: 'partial' }, census: { unattributed: 0, late: 0 }, paths: ['model'],
        steps: [step('done', 'applied'), step('unsupported', 'partial-planned'), step('unsupported', 'no-capability')] }] }))
    const out = execFileSync(process.execPath, [path.join(here, 'ledger', '__census__', 'shadowReport.mjs'), dir], { encoding: 'utf8' })
    fs.rmSync(dir, { recursive: true, force: true })
    expect(out).toMatch(/\n {2}partial-planned \(fewer changes planned than the planner declared; counted not done\) 1\n/)
  })

  it('the ledger vocabulary: undeclared is a done cause everywhere it is listed', () => {
    expect(ENVELOPE_MAP.undeclared).toEqual({ outcome: 'done', cause: 'undeclared' })
    expect(CAUSES.done).toContain('undeclared')
    expect(SCHEMA.$defs.cause.enum).toContain('undeclared')
  })
})

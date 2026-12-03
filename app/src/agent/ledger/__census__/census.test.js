// M1 PR1 — the AST censuses over the REAL sources (criterion B; S1 hook shape; S6 entries; S7 clone sites).
// The route census (runtime) is ledger/__census__/routeCensus.test.jsx; the whole-suite shadow run is shadowSetup.js.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { entryCensus, returnCensus, hookCensus, kindCensus, cloneSites, ENTRY_EXEMPT } from './census'
import { OUTCOME_MAP, ACCOUNTING_KINDS } from '../outcomes'
import { NOTE_KINDS } from '../types'

const AGENT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
// (CRLF-proof: a Windows checkout with core.autocrlf=true has CRLF; the mutations below use LF anchors)
const USE_AGENT = fs.readFileSync(path.join(AGENT, 'useAgent.js'), 'utf8').replace(/\r\n/g, '\n')

describe('entry census — every member action opens one row', () => {
  it('the real useAgent.js passes', () => expect(entryCensus(USE_AGENT)).toEqual([]))
  it('the exemptions are named, each with its reason', () => expect(Object.keys(ENTRY_EXEMPT).sort()).toEqual(['canUndo', 'newChat', 'openConversation']))
  it('a new unwrapped property fails', () => {
    const m = USE_AGENT.replace('    prompt: ledgerEntry(\'door\', prompt),', '    prompt: ledgerEntry(\'door\', prompt), sneak: (x) => approve(x),')
    expect(m).not.toBe(USE_AGENT)
    expect(entryCensus(m)).toEqual([expect.stringMatching(/^sneak: a member action that opens no ledger row/)])
  })
})

describe('return census — no early return skips the close', () => {
  it('the real send / exclusive pass', () => expect(returnCensus(USE_AGENT)).toEqual([]))
})

describe('hook census — every hook is a bare call on the ledger (S1)', () => {
  it('the real useAgent.js passes', () => expect(hookCensus(USE_AGENT)).toEqual([]))
  it('logic around a hook fails', () => {
    const m = USE_AGENT.replace('    L().onPush(item0)\n', '    if (L().current()) L().onPush(item0)\n')
    expect(hookCensus(m).some(v => /L\(\)\.current\(…\) inside logic/.test(v))).toBe(true)
  })
  it('a method that is not frozen fails', () => {
    expect(hookCensus(USE_AGENT.replace('    L().onRecord(body)\n', '    L().onRecordX(body)\n'))).toEqual([expect.stringMatching(/onRecordX: not a frozen ledger method/)])
  })
})

describe('kind census — every record() kind maps to one of the four outcomes', () => {
  const { kinds, violations } = kindCensus(USE_AGENT)
  it('no violation', () => expect(violations).toEqual([]))
  it('non-vacuity: the census reads every record() call, including the helper said(text, kind)', () => {
    expect(kinds.size).toBeGreaterThanOrEqual(55)
    expect(kinds.has('chart-already-open')).toBe(true)          // said(…, 'chart-already-open') in openChart
    expect(kinds.has('save-late')).toBe(true)                    // the late agentRecord
    expect([...kinds.values()].flat().length).toBeGreaterThanOrEqual(110)
  })
  it('every OUTCOME_MAP key is a record kind, a note kind or a reserved accounting kind (no dead key)', () => {
    const live = new Set([...kinds.keys(), ...NOTE_KINDS, ...ACCOUNTING_KINDS])
    expect(Object.keys(OUTCOME_MAP).filter(k => !live.has(k))).toEqual([])
  })
  it('steps.js and the executor-adjacent modules call no record()', () => {
    for (const f of ['steps.js', 'executor.js', 'runtime.js', 'policy.js']) {
      const p = path.join(AGENT, f)
      if (!fs.existsSync(p)) continue
      expect(kindCensus(fs.readFileSync(p, 'utf8')).kinds.size, f).toBe(0)
    }
  })
  it('a new unmapped kind fails', () => {
    const m = USE_AGENT.replace("outcomeData: { kind: 'dismissed' }", "outcomeData: { kind: 'dismissed-quietly' }")
    expect(kindCensus(m).violations).toEqual([expect.stringMatching(/"dismissed-quietly".*no OUTCOME_MAP key/)])
  })
})

// S7: every place the agent's sources clone through JSON or structuredClone (where a Symbol tag would be lost), reviewed.
// 'ops' sites must re-apply the tag; none clones an op today — each clones args / settings / a view, and an op's step is
// recovered after any such trip by the row-side signature map (ledger.stepOf; ledger.test.js S7).
export const CLONE_SITES = Object.freeze({
  'capabilities.js': { n: 2, about: 'args defaults (normalizeArgs): args only, the op object is rebuilt by spread' },
  'host.js': { n: 2, about: 'widget snapshots for the board fingerprint / raw read: board state, never an op' },
  'present.js': { n: 1, about: 'a presenter view: an answer, never an op' },
  'nlm1/stepPlans.js': { n: 1, about: 'a step plan op’s args; the op is rebuilt by spread ({ ...op, target, args }) and tagged by index at H22 (seed(…, ops))' },
  'capabilities/board.js': { n: 1, about: 'board layout state' },
  'capabilities/chart.js': { n: 1, about: 'CHART_DEFAULTS settings' },
  'capabilities/chartSetup.js': { n: 1, about: 'chart settings values' },
  'capabilities/drawingOps.js': { n: 1, about: 'a drawing body copied for drawing.duplicateTo (copyBody: the source drawing without its id; the copy gets a new id and locked: false): board drawing state, never an op' },
  'capabilities/newsLibrary.js': { n: 1, about: 'library entries' },
})
function sources(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) { if (!['__fixtures__', 'testing', 'qa', '__census__', '__gen__'].includes(e.name)) sources(p, out) } else if (/\.(js|jsx)$/.test(e.name) && !/\.test\./.test(e.name)) out.push(p)
  }
  return out
}
describe('clone census (S7) — every JSON round trip / structuredClone is a reviewed site', () => {
  it('matches the reviewed list exactly', () => {
    const found = {}
    for (const f of sources(AGENT)) {
      const sites = cloneSites(fs.readFileSync(f, 'utf8'))
      if (sites.length) found[path.relative(AGENT, f).split(path.sep).join('/')] = sites.length
    }
    expect(found).toEqual(Object.fromEntries(Object.entries(CLONE_SITES).map(([k, v]) => [k, v.n])))
  })
})

// M1 PR4 (AUDIT 11-29, condition a): terminalBoard is declared UNREAD (verifyLandedCensus: no reader). Its rows must say
// "done (not verified)": counted as not verified, never a silent pass and never "verified".
//   1. the pure re-read: a terminalBoard landing with no reader → checked false, template verify.unverified, not a mismatch
//   2. a real run on the TERMINAL board (the corpus's own terminal.runCommand intent and its scripted plan): the landing is
//      a terminalBoard one, unchecked, and every step of the row is verify.unverified — none verified, none a mismatch
import { it, expect, vi, afterEach, beforeEach } from 'vitest'
import { cleanup } from '@testing-library/react'
import { registerCatalog, kindsFor } from '../qa/capabilityRegression/testing/registry'
import { pinClock } from '../qa/capabilityRegression/testing/clock'
import { mountCase, faithful } from '../qa/capabilityRegression/testing/harness'
import { _setLedgerTestMode } from './flag'
import { _resetLedger, registerVerifier } from './ledger'
import { _lastVerify, _resetVerify, isMismatch, templateOf, verifyRow, VERIFIER } from './verify'
import { READERS } from './verifyReaders'

pinClock()
vi.mock('../../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
await registerCatalog()
beforeEach(() => { _resetLedger(); _resetVerify(); registerVerifier(VERIFIER); _setLedgerTestMode('shadow') })
afterEach(() => { _setLedgerTestMode(null); registerVerifier(VERIFIER); vi.restoreAllMocks(); cleanup() })

it('terminalBoard has no reader (it is declared unread)', () => {
  expect(READERS.terminalBoard).toBeUndefined()
})

it('the pure re-read: a terminalBoard landing is "done (not verified)", counted, never verified', () => {
  const row = { id: 'r-t', mode: 'shadow', steps: [{ id: 's1', outcome: { outcome: 'done', cause: 'applied', kinds: ['applied'] } }] }
  const landing = { seq: 1, kind: 'terminalBoard', ref: 'terminalBoard', group: 'terminalBoard', steps: ['s1'],
    patch: { serial: 'x2', groups: { A: 'NVDA' }, from: { serial: 'x1', groups: { A: 'SPY' } } }, effect: null, strays: 0, identityOk: true }
  const vs = verifyRow(row, {}, [landing])
  expect(vs).toEqual([{ step: 's1', checked: false, inPlace: true, onTarget: true, saved: 'yes' }])
  expect(templateOf(vs[0])).toBe('verify.unverified')
  expect(isMismatch(vs[0])).toBe(false)
})

it('a real Terminal run (the corpus terminal.runCommand intent) is "done (not verified)" on a terminalBoard landing', async () => {
  const m = mountCase('TERMINAL', { kinds: kindsFor({}) })
  m.p.st.envelopes.push(faithful(m.p, { ops: [{ action: 'terminal.runCommand', target: '$terminalBoard', args: { command: 'NVDA GEX', panel: 2 } }] }))
  await m.say('put NVDA GEX in panel 2')
  await m.p.idle()
  const run = _lastVerify()
  expect(run, 'the verifier ran for the row').toBeTruthy()
  const tb = run.landings.filter(l => l.kind === 'terminalBoard')
  expect(tb.length, 'the change landed on the Terminal board').toBeGreaterThan(0)
  expect(tb.every(l => l.checked === false), 'a terminalBoard landing is never checked').toBe(true)
  expect(run.vs.length).toBeGreaterThan(0)
  expect(run.vs.map(templateOf), 'every step reads "done (not verified)"').toEqual(run.vs.map(() => 'verify.unverified'))
  expect(run.vs.filter(isMismatch)).toEqual([])
}, 30000)

// M1 PR4 · AUDIT 11-29 review (2): `on` reads the CALLER's slot, never the default one (rev 6 owners): verify() enforces on its own
// panel's row, and only while that row is still the caller's; shadow is unchanged; late() reads no ledger state and records on
// its own row only. Two panels each.
import { it, expect, beforeEach, afterEach } from 'vitest'
import { _setLedgerTestMode } from './flag'
import { ledgerFor, ledgerCensus, _resetLedger, registerVerifier } from './ledger'
import { VERIFIER, _lastVerify, _resetVerify } from './verify'


beforeEach(() => { _resetLedger(); _resetVerify(); registerVerifier(VERIFIER); _setLedgerTestMode('shadow') })
afterEach(() => { registerVerifier(VERIFIER); _setLedgerTestMode(null); _resetLedger(); _resetVerify() })

const A = { name: 'panel A' }
const B = { name: 'panel B' }

function twoPanelsApplied() {
  const la = ledgerFor(null, A)
  la.open('send', 'first')
  const [a1] = la.seed([{ kind: 'write', span: { start: 0, end: 5 }, spanSource: 'whole' }])
  la.enter(a1)
  la.onRecord({ outcomeData: { kind: 'applied' } })                 // claimed done, nothing landed → a mismatch to enforce
  const lb = ledgerFor(null, B)
  lb.open('send', 'other')
  const [b1] = lb.seed([{ kind: 'write', span: { start: 0, end: 5 }, spanSource: 'whole' }])
  lb.enter(b1)
  lb.onRecord({ outcomeData: { kind: 'applied' } })
  let cap = null
  registerVerifier({ commitHooks: (row, self) => { cap = { row, self }; return undefined } })
  la.commitHooks()
  registerVerifier(VERIFIER)
  return { la, lb, a1, b1, cap }
}
const sendRows = () => ledgerCensus().rows.filter(r => r.entry === 'send')

it('(2) on: verify() enforces on the CALLER\'s row (two panels) — never the other panel\'s, never the default slot', async () => {
  const { la, lb, cap } = twoPanelsApplied()
  const got = VERIFIER.verify({ ...cap.row, mode: 'on' }, {}, cap.self)
  expect(typeof got.then).toBe('function')
  await got
  la.close(); lb.close()
  const [ra, rb] = sendRows()
  expect(ra.steps[0].outcome).toMatchObject({ outcome: 'refused', cause: 'verify-mismatch' })
  expect(rb.steps[0].outcome).toMatchObject({ outcome: 'done', cause: 'applied' })
})

it('(2) on: if the caller\'s row is no longer open when the frame passes, nothing is enforced anywhere', async () => {
  const { la, lb, cap } = twoPanelsApplied()
  const got = VERIFIER.verify({ ...cap.row, mode: 'on' }, {}, cap.self)
  la.close()                                                        // the caller's row closed during the frame
  await got
  lb.close()
  for (const r of sendRows()) expect(r.steps[0].outcome?.cause).toBe('applied')
})

it('(2) shadow: unchanged — verify() is synchronous and enforces nothing, whatever self says', () => {
  const { la, lb, cap } = twoPanelsApplied()
  const got = VERIFIER.verify(cap.row, {}, cap.self)
  expect(Array.isArray(got)).toBe(true)
  la.close(); lb.close()
  for (const r of sendRows()) expect(r.steps[0].outcome?.cause).toBe('applied')
})

it('(2) late(): records on its OWN closed row only (two panels), reading no ledger state', () => {
  const la = ledgerFor(null, A)
  la.open('send', 'first')
  const [a1] = la.seed([{ kind: 'write', span: { start: 0, end: 5 }, spanSource: 'whole' }])
  la.annotate(a1, { verify: { checked: true, inPlace: true, onTarget: true, saved: 'unknown' } })
  const aId = la.rowId()
  la.close()
  const lb = ledgerFor(null, B)
  lb.open('send', 'other')
  const [b1] = lb.seed([{ kind: 'write', span: { start: 0, end: 5 }, spanSource: 'whole' }])
  lb.annotate(b1, { verify: { checked: true, inPlace: true, onTarget: true, saved: 'unknown' } })
  ledgerFor(null, A).late(aId, { kind: 'save-late', ok: false })
  lb.close()
  const ra = ledgerCensus().rows.find(r => r.id === aId)
  const rb = ledgerCensus().rows.find(r => r.id !== aId && r.entry === 'send')
  expect(ra.steps[0].verify).toMatchObject({ saved: 'no', late: 'save' })
  expect(rb.steps[0].verify).toEqual({ checked: true, inPlace: true, onTarget: true, saved: 'unknown' })
})

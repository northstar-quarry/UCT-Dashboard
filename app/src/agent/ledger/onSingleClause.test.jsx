// CRITERION F (M1 `on` cutover, owner 11-30) — under `on` a SIMPLE request stays simple and fast: one part, no accounting
// block, no "Nothing to change" line for an implied part, no ask / card it would not have under shadow — while a genuine
// multi-step request keeps its block. Through the REAL panel with the capability-regression harness's faithful scripted
// model (no paid call). The corpus cases below failed under `on` and passed under `shadow` on c20b6c914b / 0dfbb29bf6.
import { describe, it, expect, vi, afterEach } from 'vitest'
import process from 'node:process'
import { cleanup, screen } from '@testing-library/react'
import { registerCatalog } from '../qa/capabilityRegression/testing/registry'
import { corpus, phrasingsOf } from '../qa/capabilityRegression/testing/corpus'
import { replay } from '../qa/capabilityRegression/testing/run'
import { chartsOf, refusals, receiptsNow, proposalsNow } from '../qa/capabilityRegression/testing/harness'
import { pinClock } from '../qa/capabilityRegression/testing/clock'
import { setupPanel, ONE, MODEL_SENTINEL } from '../testing/panelHarness'
import { ledgerCensus, _resetLedger } from './ledger.js'
import { accountingSide, _clearAccountingSide, heldNotesSaid } from './accountingRun.js'
import { requestParts } from './accounting.js'
import { _setLedgerTestMode } from './flag.js'
import { groundSpan, checkSteps } from './stepTargets'

pinClock()
vi.mock('../../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
await registerCatalog()
afterEach(() => { vi.restoreAllMocks(); cleanup(); _setLedgerTestMode(null) })

const intent = (id) => corpus.intents.find(i => i.id === id)
const fresh = (mode) => { _resetLedger(); _clearAccountingSide(); _setLedgerTestMode(mode) }
const blocks = () => screen.queryAllByTestId('agent-accounting')
const transcriptText = () => screen.getByTestId('agent-transcript').textContent
const rows = () => ledgerCensus().rows || []
const pushes = (role) => rows().reduce((a, r) => a + (r?.census?.pushes?.[role] || 0), 0)
// the member's ONE request as it was accounted: the block was not shown (the side table's view of the row)
const lastView = () => accountingSide(rows().at(-1)?.id)?.view || null

/** One corpus phrasing through the panel (its `before` steps first), under `mode`; returns the mounted case. */
async function sayCase(id, text, mode, { undo = false } = {}) {
  const it0 = intent(id)
  fresh(mode)
  const steps = [...(it0.before || []), { say: text, model: it0.model, expect: it0.expect, approve: it0.approve, afterApprove: it0.afterApprove }]
  if (undo && it0.undo) steps.push(it0.undo)
  return replay({ board: it0.board, seed: it0.seed, kinds: it0.kinds, steps }, `${id} "${text}" [${mode}]`)
}

// the simple-request assertions every case below shares (`receipt`: a receipt is expected; `card`: the corpus' own proposal)
function simple({ receipt = true, card = false } = {}) {
  expect(blocks(), 'no accounting block').toHaveLength(0)
  expect(transcriptText(), 'no "Nothing to change" line for an implied part').not.toMatch(/Nothing to change/)
  expect(refusals(), 'nothing said as a status / refusal').toHaveLength(0)
  if (receipt) expect(receiptsNow().length, 'the change has its receipt').toBeGreaterThan(0)
  expect(pushes('question'), 'no question asked').toBe(0)
  if (!card) { expect(pushes('proposal'), 'no approval card').toBe(0); expect(proposalsNow()).toHaveLength(0) }
  expect(lastView()?.shown ?? false, 'the row was accounted without a block').toBe(false)
}

describe.skipIf(!!process.env.UCT_TEST_LEDGER)('criterion F · `on` keeps a simple request simple (skipped under the shadow census: these tests set the ledger mode)', () => {
  it('(ii) "put NVDA on the weekly" — ONE typed clause NLM-1 reads as two steps: one part, no block, no "Nothing to change", Weekly applied', async () => {
    const m = await sayCase('timeframe.weekly', 'put NVDA on the weekly', 'on')
    simple()
    expect(chartsOf(m.board).map(w => m.h.charts.read(w.id)?.tf)).toEqual(['W'])
  }, 60000)

  // one test per phrasing (as the corpus suite runs them): the panel's module-level stores never carry one case into the next
  for (const ph of phrasingsOf(intent('timeframe.weekly'))) {
    it(`(ii) timeframe.weekly "${ph.text}" under on: no block, no ask, no card, Weekly applied`, async () => {
      const m = await sayCase('timeframe.weekly', ph.text, 'on')
      simple()
      expect(chartsOf(m.board).map(w => m.h.charts.read(w.id)?.tf)).toEqual(['W'])
    }, 60000)
  }
  for (const ph of phrasingsOf(intent('compound.change-then-undo'))) {
    it(`(ii) change-then-undo "${ph.text}" under on: the Undo of the step before it is that step's part — no block, board restored`, async () => {
      const m = await sayCase('compound.change-then-undo', ph.text, 'on')
      simple()
      expect(chartsOf(m.board).map(w => m.h.charts.read(w.id)?.tf)).toEqual(['D'])
    }, 60000)
  }
  // a single request UCT carries out with a follow-up: the 9 and 20 EMAs; create + add an indicator; a new chart + its SMA
  for (const [id, n] of [['indicator.ema-9-20', 8], ['indicator.draft-create', 4], ['indicator.create-human-name', 3], ['wrongtarget.new-chart-50sma', 1]]) {
    it(`(ii) ${id} has its ${n} phrasings`, () => { expect(phrasingsOf(intent(id))).toHaveLength(n) })
    for (const ph of phrasingsOf(intent(id))) {
      it(`(ii) ${id} "${ph.text}" under on: its follow-up is part of the one request — no block`, async () => {
        await sayCase(id, ph.text, 'on')
        simple()
      }, 60000)
    }
  }
  for (const ph of phrasingsOf(intent('newsLibrary.toNotebook'))) {
    it(`(ii) newsLibrary.toNotebook "${ph.text}": ONE step waiting on its own approval card — the card, no block`, async () => {
      await sayCase('newsLibrary.toNotebook', ph.text, 'on')
      simple({ receipt: false, card: true })
      expect(proposalsNow()).toHaveLength(1)
    }, 60000)
  }
  // (iv) the Undo cases: on keeps as many ledger rows as shadow — the change AND its Undo both ran (shadow first, then on)
  const shadowRows = new Map()
  for (const id of ['indicator.ema-9-20', 'indicator.draft-create', 'indicator.create-human-name', 'timeframe.weekly', 'indicator.followup-other-chart']) {
    for (const mode of ['shadow', 'on']) {
      it(`(iv) ${id} then its Undo under ${mode}: two rows (the change, the Undo)`, async () => {
        const first = phrasingsOf(intent(id))[0].text
        await sayCase(id, first, mode, { undo: true })
        if (mode === 'shadow') shadowRows.set(id, rows().length)
        else expect(rows().length).toBe(shadowRows.get(id))
        expect(rows().length - (intent(id).before || []).length).toBe(2)
      }, 60000)
    }
  }

  it('(b) "put it on the other chart too" under `on`: the copy is APPLIED to the other chart (no wrong-chart card); and its Undo', async () => {
    const m = await sayCase('indicator.followup-other-chart', 'put it on the other chart too', 'on', { undo: true })
    expect(blocks()).toHaveLength(0)
    expect(proposalsNow()).toHaveLength(0)
    expect(m.st.defs.size).toBe(1)
  }, 90000)

  // (AUDIT R2) FOUR charts: "the other chart" names no one chart, so the check judges the plan's pick as before the rule — a
  // card (or a question), never a copy written onto a chart the words did not settle
  it('(b) R2: "put it on the other chart too" on a board of FOUR under `on`: card or ask — nothing copied unchecked', async () => {
    const it0 = intent('indicator.followup-other-chart')
    const before = it0.before.map(s => ({ ...s, expect: undefined }))
    fresh('on')
    const m = await replay({ board: 'AUTHOR_FOUR', seed: it0.seed, kinds: it0.kinds, steps: [...before, { say: 'put it on the other chart too', model: it0.model }] }, 'R2 four')
    const own = (i) => m.p.instancesOn(m.board, chartsOf(m.board)[i]?.id).filter(x => /^u_/.test(String(x.defId))).length
    expect(own(0), 'the indicator is on the chart it was made on').toBe(1)
    expect([1, 2, 3].map(own), 'no other chart got a copy').toEqual([0, 0, 0])
    expect(proposalsNow().length + pushes('question'), 'a card or a question instead').toBeGreaterThan(0)
  }, 90000)

  // (AUDIT-2 M14, UPDATED owner 12-01 "remove unnecessary 'Nothing to change' messages for everyone") the hold is in EVERY
  // mode: off and shadow no longer say "Nothing to change — Already showing NVDA" for the implied part — the member asked for
  // NVDA on the weekly and got it (the Weekly receipt). Still no block off / shadow (the block is `on` only).
  for (const mode of ['off', 'shadow']) {
    it(`(M14) "put NVDA on the weekly" under ${mode}: no "Nothing to change" for the implied part, Weekly applied with its receipt`, async () => {
      fresh(mode)
      const m = await replay({ board: 'ONE', steps: [{ say: 'put NVDA on the weekly' }] }, `M14 ${mode}`)
      expect(transcriptText()).not.toMatch(/Nothing to change/)
      expect(transcriptText()).not.toMatch(/Already showing NVDA/)
      // (AUDIT-2 NIT 2, 12-01) one typed clause is one request: no aggregate "All 2 steps done." — its receipt says it
      expect(transcriptText()).not.toMatch(/steps done/)
      expect(blocks()).toHaveLength(0)
      expect(refusals()).toHaveLength(0)
      expect(receiptsNow().length, 'the change has its receipt').toBeGreaterThan(0)
      expect(chartsOf(m.board).map(w => m.h.charts.read(w.id)?.tf)).toEqual(['W'])
    }, 60000)
    // the timeframe corpus phrasings under off / shadow, as under `on` above (one test per phrasing)
    for (const ph of phrasingsOf(intent('timeframe.weekly'))) {
      it(`(M14) timeframe.weekly "${ph.text}" under ${mode}: no "Nothing to change", Weekly applied`, async () => {
        const m = await sayCase('timeframe.weekly', ph.text, mode)
        expect(transcriptText()).not.toMatch(/Nothing to change/)
        expect(refusals()).toHaveLength(0)
        expect(receiptsNow().length).toBeGreaterThan(0)
        expect(chartsOf(m.board).map(w => m.h.charts.read(w.id)?.tf)).toEqual(['W'])
      }, 60000)
    }
    // (Mi, every mode) ONE clause, NOTHING changes: the held notes are what the member is told — never silence
    it(`(Mi) "put NVDA on the weekly" when NVDA is ALREADY weekly, under ${mode}: the member is told nothing changed and why`, async () => {
      fresh(mode)
      const m = await replay({ board: 'ONE', steps: [{ say: 'switch to weekly' }, { say: 'put NVDA on the weekly' }] }, `Mi ${mode}`)
      const said = transcriptText().split('put NVDA on the weekly').at(-1)
      expect(said).toMatch(/Nothing to change/)
      expect(said).toMatch(/Already showing NVDA/)
      expect(said).toMatch(/Already Weekly/)
      expect(said, 'nothing changed: the aggregate is kept (the same decision as the notes)').toMatch(/All 2 steps done\./)
      expect(chartsOf(m.board).map(w => m.h.charts.read(w.id)?.tf)).toEqual(['W'])
    }, 60000)
    // (AUDIT-2 NIT 2 control) a genuine two-clause request, typed as two clauses, keeps its aggregate under off / shadow
    it(`(NIT2 control) "Put RSI under price and make it a little taller" under ${mode}: "All 2 steps done." is said`, async () => {
      fresh(mode)
      const p = setupPanel()
      const { say } = p.mount(...ONE())
      await say('Put RSI under price and make it a little taller')
      expect(transcriptText()).toMatch(/All 2 steps done\./)
      expect(blocks()).toHaveLength(0)
    }, 60000)
    // (R3, every mode) TWO typed clauses, one the member explicitly asked for already so: its note is SAID
    it(`(R3) "put NVDA on the weekly; add rsi" when NVDA is already weekly, under ${mode}: "Nothing to change" is said, rsi added`, async () => {
      fresh(mode)
      const m = await replay({ board: 'ONE', steps: [{ say: 'switch to weekly' }, { say: 'put NVDA on the weekly; add rsi' }] }, `R3 ${mode}`)
      const said = transcriptText().split('put NVDA on the weekly; add rsi').at(-1)
      expect(said).toMatch(/Nothing to change/)
      expect(said).toMatch(/Already Weekly/)
      expect(said, 'two typed clauses: the aggregate is kept').toMatch(/All \d+ steps done\./)
      expect(blocks()).toHaveLength(0)
      expect(m.p.brief(m.board, chartsOf(m.board)[0].id)).toContain('rsi(14)')
    }, 60000)
  }

  // (12-01) FALL-BACK as before the every-mode hold: a one-clause reading whose later step is not read here is handed to the
  // planner whole. Off / shadow say the held note before the planner, as master did; `on` says none (the base criterion F rule)
  for (const mode of ['off', 'shadow', 'on']) {
    it(`(fallback) "switch the right chart to AMD on the weekly" (TWO, right = AMD) under ${mode}: the planner is asked; the note ${mode === 'on' ? 'is not said' : 'is said first, as master'}`, async () => {
      fresh(mode)
      await replay({ board: 'TWO', steps: [{ say: 'switch the right chart to AMD on the weekly' }] }, `fallback ${mode}`)
      const said = [...screen.getByTestId('agent-transcript').children].map(n => n.textContent)
      const asked = said.findIndex(t => t.includes(MODEL_SENTINEL))
      const note = said.findIndex(t => /Nothing to change — Already showing AMD\./.test(t))
      expect(asked, 'the planner was asked').toBeGreaterThan(-1)
      if (mode === 'on') expect(note).toBe(-1)
      else { expect(note).toBeGreaterThan(-1); expect(note).toBeLessThan(asked) }
    }, 60000)
  }

  // (AUDIT R1 · Mi) ONE clause, NOTHING changes: the held notes are what the member is told — never silence
  it('(ii) "put NVDA on the weekly" when NVDA is ALREADY weekly, under `on`: the member is told nothing changed', async () => {
    fresh('on')
    const m = await replay({ board: 'ONE', steps: [{ say: 'switch to weekly' }, { say: 'put NVDA on the weekly' }] }, 'Mi')
    const said = transcriptText().split('put NVDA on the weekly').at(-1)
    expect(said).toMatch(/Nothing to change/)
    expect(said).toMatch(/Already showing NVDA/)
    expect(said).toMatch(/Already Weekly/)
    expect(blocks()).toHaveLength(0)
    expect(chartsOf(m.board).map(w => m.h.charts.read(w.id)?.tf)).toEqual(['W'])
  }, 60000)

  // (AUDIT R3) TWO typed clauses NLM-1 reads as steps, one of them already so: its note is SAID (the block's "Done:" line alone
  // would never say the clause was already so) — the hold is for one typed clause only
  it('(ii) "put NVDA on the weekly; add rsi" when NVDA is already weekly, under `on`: "Nothing to change" is said, and the block', async () => {
    fresh('on')
    const m = await replay({ board: 'ONE', steps: [{ say: 'switch to weekly' }, { say: 'put NVDA on the weekly; add rsi' }] }, 'R3')
    const said = transcriptText().split('put NVDA on the weekly; add rsi').at(-1)
    expect(said).toMatch(/Nothing to change/)
    expect(blocks()).toHaveLength(1)
    expect(m.p.brief(m.board, chartsOf(m.board)[0].id)).toContain('rsi(14)')
  }, 60000)

// ── (b) the grounding itself: "…on / to the other chart" is the chart that is NOT the anchor — never the anchor a pronoun names ──
describe('criterion F · groundSpan: "the other chart" as a destination', () => {
  const live = [{ ref: 'c1', symbol: 'QQQ' }, { ref: 'c2', symbol: 'SPY' }]
  const g = (message, ctx = {}) => groundSpan({ start: 0, end: message.length }, { message, live, ...ctx }).map(t => [t.ref, t.method])
  it.each([
    'put it on the other chart too',
    'copy it to my other chart',
    'add rsi to the other chart',
    'show that on the other chart as well',
    'apply the same to the other cell',
  ])('%s → the chart that is not the subject', (msg) => {
    expect(g(msg, { subject: 'c1' })).toEqual([['c2', 'named']])
    expect(g(msg, { subject: 'c2' })).toEqual([['c1', 'named']])
  })
  it('the click is the anchor when there is one (it outranks the subject)', () => {
    expect(g('put it on the other chart too', { subject: 'c1', sel: 'c2' })).toEqual([['c1', 'named']])
  })
  it('the step right before it is the anchor inside one message', () => {
    const before = new Map([['s1', [{ kind: 'chart', ref: 'c2', method: 'named' }]]])
    expect(g('put it on the other chart too', { subject: 'c1', before })).toEqual([['c1', 'named']])
  })
  // (AUDIT R2) when "the other chart" does not narrow to ONE chart, the rule steps aside: the chain it sat in front of decides,
  // exactly as before it — never `unresolved` (an unjudged write would loosen the wrong-chart check)
  it('2+ other charts → the existing chain (the pronoun\'s subject), so a write elsewhere is still judged (T1 card)', () => {
    const three = [...live, { ref: 'c3', symbol: 'NVDA' }]
    const msg = 'put it on the other chart too'
    expect(groundSpan({ start: 0, end: msg.length }, { message: msg, live: three, subject: 'c1' }).map(t => [t.ref, t.method])).toEqual([['c1', 'pronoun']])
    const writtenOf = (ops) => new Set(ops.map(o => o.target))
    const res = checkSteps([{ id: 's1', span: { start: 0, end: msg.length }, spanSource: 'whole', ops: [{ action: 'x', target: 'c3' }] }], { message: msg, live: three, subject: 'c1' }, { writtenOf })
    expect(res.hits.T1).toBe('card')
  })
  it('no anchor → the existing chain (here: the member\'s pick on UCT\'s question), and a write elsewhere is a T1 card', () => {
    const msg = 'put it on the other chart too'
    expect(g(msg, { pickedRefs: ['c2'] })).toEqual([['c2', 'answer']])
    expect(g(msg)).toEqual([[null, 'unresolved']])            // two charts, nothing to anchor on, no pick: as before this rule
    const writtenOf = (ops) => new Set(ops.map(o => o.target))
    const res = checkSteps([{ id: 's1', span: { start: 0, end: msg.length }, spanSource: 'whole', ops: [{ action: 'x', target: 'c1' }] }], { message: msg, live, pickedRefs: ['c2'] }, { writtenOf })
    expect(res.hits.T1).toBe('card')
  })
  it('(M9) ONE chart and no anchor: the rule steps aside — the chain’s own "only" grounding, never a pick of "every other"', () => {
    const one = [{ ref: 'c1', symbol: 'QQQ' }]
    const msg = 'put it on the other chart too'
    expect(groundSpan({ start: 0, end: msg.length }, { message: msg, live: one }).map(t => [t.ref, t.method])).toEqual([['c1', 'only']])
  })
  it('a SOURCE ("look like the other chart") and "the other one" are not this rule: the pronoun keeps the subject', () => {
    expect(g('make it look like the other chart', { subject: 'c1' })).toEqual([['c1', 'pronoun']])
    expect(g('make it green and the other one red', { subject: 'c1' })).toEqual([['c1', 'pronoun']])
  })
  it('the safeguard holds: a plan that writes the ANCHOR for "put it on the other chart" is still a T1 card', () => {
    const msg = 'put it on the other chart too'
    const steps = [{ id: 's1', span: { start: 0, end: msg.length }, spanSource: 'whole', ops: [{ action: 'x', target: 'c1' }] }]
    const writtenOf = (ops) => new Set(ops.map(o => o.target))
    const right = checkSteps([{ ...steps[0], ops: [{ action: 'x', target: 'c2' }] }], { message: msg, live, subject: 'c1' }, { writtenOf })
    expect(right.verdict.ok).toBe(true)
    const wrong = checkSteps(steps, { message: msg, live, subject: 'c1' }, { writtenOf })
    expect(wrong.hits.T1).toBe('card')
  })
})

// ── CONTROL: a genuine multi-step request (two clauses the member typed, each its own step) still shows its block under `on` ──
describe('criterion F · control: a genuine 2-clause request keeps its accounting block under `on`', () => {
  it('"Put RSI under price and make it a little taller" → "All 2 steps done." with a line per clause', async () => {
    fresh('on')
    const p = setupPanel()
    const { say } = p.mount(...ONE())
    await say('Put RSI under price and make it a little taller')
    const b = screen.queryAllByTestId('agent-accounting')
    expect(b).toHaveLength(1)
    const items = [...b[0].querySelectorAll('[data-testid="agent-accounting-summary"], li')].map(n => n.textContent)
    expect(items).toEqual(['All 2 steps done.', 'Done: “Put RSI under price”.', 'Done: “make it a little taller”.'])
  }, 60000)
})

// ── (AUDIT-2 M12 + R1) the held notes' one decision, and (AUDIT-1) the Undo fold's adjacency ──
describe('criterion F · the held notes and the Undo fold (pure)', () => {
  it('heldNotesSaid: dropped ONLY when the reading ran to its end AND changed the board; a stop / wait says them; a fallback says none', () => {
    expect(heldNotesSaid({ ranToEnd: true, changed: true, fellBack: false })).toBe(false)
    expect(heldNotesSaid({ ranToEnd: true, changed: false, fellBack: false })).toBe(true)      // Mi / M11: nothing changed
    expect(heldNotesSaid({ ranToEnd: false, changed: true, fellBack: false })).toBe(true)      // M12: stopped (or waits) after a change
    expect(heldNotesSaid({ ranToEnd: false, changed: false, fellBack: false })).toBe(true)
    expect(heldNotesSaid({ ranToEnd: false, changed: false, fellBack: true })).toBe(false)
  })
  const done = (cause) => ({ outcome: 'done', cause, kinds: [cause === 'undone' ? 'undo' : 'applied'] })
  const top = { steps: [
    { id: 's1', kind: 'write', spanSource: 'compound', span: { start: 0, end: 5 }, outcome: done('applied') },
    { id: 's2', kind: 'write', spanSource: 'compound', span: { start: 6, end: 10 }, outcome: done('applied') },
    { id: 's3', kind: 'undo', spanSource: 'compound', span: { start: 11, end: 15 }, outcome: done('undone') },
  ] }
  it('an Undo folds into the step RIGHT before it only when it took back THAT step', () => {
    expect(requestParts(top, { undid: new Map([['s3', 's2']]) }).map(s => s.id)).toEqual(['s1', 's2'])
  })
  it('an Undo of an EARLIER, non-adjacent step is a part of its own (not folded)', () => {
    expect(requestParts(top, { undid: new Map([['s3', 's1']]) }).map(s => s.id)).toEqual(['s1', 's2', 's3'])
    expect(requestParts(top, {}).map(s => s.id)).toEqual(['s1', 's2', 's3'])      // no record: never folded
  })
})
})

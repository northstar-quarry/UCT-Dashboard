// M1 PR2a — stepTargets.js: groundSpan (each grounding method), T1 (crossed swap / rotate / click-agree / explicit-revert /
// outside every step / unresolved), T2 (a claimed target its quote does not ground), T3 (unmapped multi-chart), the S4 remap
// rules, disposition (propose → card) and the instant decline. Pure: fixture boards, no panel.
import { describe, it, expect } from 'vitest'
import { groundSpan, checkSteps, deriveSteps, segmentSpans, readerItems } from './stepTargets'

const TWO = [{ ref: 'c0', label: 'Chart (NVDA)', symbol: 'NVDA', position: 'left' }, { ref: 'c1', label: 'Chart (AMD)', symbol: 'AMD', position: 'right' }]
const FOUR = [
  { ref: 'c0', label: 'Chart (SPY)', symbol: 'SPY', position: 'top-left' }, { ref: 'c1', label: 'Chart (QQQ)', symbol: 'QQQ', position: 'top-right' },
  { ref: 'c2', label: 'Chart (NVDA)', symbol: 'NVDA', position: 'bottom-left' }, { ref: 'c3', label: 'Chart (TSLA)', symbol: 'TSLA', position: 'bottom-right' },
]
const span = (msg, words) => { const i = msg.indexOf(words); if (i < 0) throw new Error(`no "${words}" in "${msg}"`); return { start: i, end: i + words.length } }
const tf = (target, timeframe) => ({ action: 'chart.setTimeframe', target, args: { timeframe } })
const writtenOf = (live) => (ops) => new Set((ops || []).map(o => o.target).filter(t => live.some(c => c.ref === t)))
const g = (msg, words, extra = {}) => groundSpan(span(msg, words), { message: msg, live: TWO, ...extra })
const refsOf = (ts) => ts.filter(t => t.ref).map(t => `${t.method}:${t.ref}`)

describe('groundSpan — each method, composed from the existing resolvers', () => {
  it('named by ticker and by place', () => {
    const m = 'make the NVDA chart weekly and the right chart monthly'
    expect(refsOf(g(m, 'make the NVDA chart weekly'))).toEqual(['named:c0'])
    expect(refsOf(g(m, 'the right chart monthly'))).toEqual(['named:c1'])
  })
  it('the click: a pointer at it, or a bare command naming no chart; a set word is no click', () => {
    expect(refsOf(g('make this one weekly', 'make this one weekly', { sel: 'c1' }))).toEqual(['click:c1'])
    expect(refsOf(g('switch to weekly', 'switch to weekly', { sel: 'c0' }))).toEqual(['click:c0'])
    expect(refsOf(g('switch both to weekly', 'switch both to weekly', { sel: 'c0' }))).toEqual(['set:c0', 'set:c1'])
  })
  it('a pronoun: the earlier step of this request first, then (no click) the conversation subject', () => {
    const m = 'make the AMD chart weekly and add RSI to it'
    const before = new Map([['s1', [{ kind: 'chart', ref: 'c1', method: 'named' }]]])
    expect(refsOf(groundSpan(span(m, 'add RSI to it'), { message: m, live: TWO, sel: 'c0', before }))).toEqual(['pronoun:c1'])
    expect(refsOf(g('add RSI to it', 'add RSI to it', { subject: 'c1' }))).toEqual(['pronoun:c1'])
    expect(refsOf(g('add RSI to it', 'add RSI to it', { subject: 'c1', sel: 'c0' }))).toEqual(['click:c0'])   // the click outranks memory
  })
  it('a set word minus the WHOLE message’s exclusions', () => {
    const m = 'make all charts weekly except the TSLA one'
    const r = groundSpan(span(m, 'make all charts weekly'), { message: m, live: FOUR })
    expect(r.map(t => t.ref).sort()).toEqual(['c0', 'c1', 'c2'])
    expect(r[0].method).toBe('set')
  })
  it('an answer pick, the only chart, and unresolved', () => {
    expect(refsOf(g('that one', 'that one', { pickedRefs: ['c1'] }))).toEqual(['answer:c1'])
    expect(refsOf(groundSpan(span('make it weekly', 'make it weekly'), { message: 'make it weekly', live: [TWO[0]] }))).toEqual(['only:c0'])
    expect(g('make it weekly', 'make it weekly')).toEqual([{ kind: 'chart', ref: null, quote: null, method: 'unresolved' }])
  })
  it('a click entry (span null) is the click', () => {
    expect(refsOf(groundSpan(null, { message: '', live: TWO, sel: 'c1' }))).toEqual(['click:c1'])
  })
})

const two = (m, a, b) => [{ id: 's1', span: span(m, a), spanSource: 'compound' }, { id: 's2', span: span(m, b), spanSource: 'compound' }]
const run = (steps, ctx, live = TWO, opts = {}) => checkSteps(steps, { live, disposition: 'apply', labelOf: (r) => live.find(c => c.ref === r)?.label, ...ctx }, { writtenOf: writtenOf(live), ...opts })

describe('T1 — every write on its own step’s chart', () => {
  const m = 'make the NVDA chart weekly and switch the AMD chart to monthly'
  const [A, B] = ['make the NVDA chart weekly', 'switch the AMD chart to monthly']
  it('ideal: ok, no ask', () => {
    const steps = two(m, A, B); steps[0].ops = [tf('c0', 'W')]; steps[1].ops = [tf('c1', 'M')]
    const r = run(steps, { message: m })
    expect(r.verdict).toEqual({ ok: true, methods: { s1: ['named'], s2: ['named'] } })
    expect(r.hits).toEqual({ T1: null, T2: null, T3: null })
  })
  it('crossed-swap: an ask "Apply as I read it" whose ops are re-aimed to each step’s own chart', () => {
    const steps = two(m, A, B); steps[0].ops = [tf('c1', 'W')]; steps[1].ops = [tf('c0', 'M')]
    const r = run(steps, { message: m })
    expect(r.hits.T1).toBe('ask')
    expect(r.verdict.rule).toBe('T1')
    expect(r.verdict.ask.choices[0]).toMatchObject({ label: 'Apply as I read it', ops: [tf('c0', 'W'), tf('c1', 'M')] })
    expect(r.verdict.ask.lines.map(l => l.label)).toEqual(['“make the NVDA chart weekly” → Chart (NVDA)', '“switch the AMD chart to monthly” → Chart (AMD)'])
  })
  it('crossed-rotate over three steps', () => {
    const m3 = 'make the SPY chart weekly, switch the QQQ chart to monthly, and make the NVDA chart daily'
    const steps = [['s1', 'make the SPY chart weekly', 'c1', 'W'], ['s2', 'switch the QQQ chart to monthly', 'c2', 'M'], ['s3', 'make the NVDA chart daily', 'c0', 'D']]
      .map(([id, w, t, x]) => ({ id, span: span(m3, w), spanSource: 'compound', ops: [tf(t, x)] }))
    const r = run(steps, { message: m3 }, FOUR)
    expect(r.hits.T1).toBe('ask')
    expect(r.verdict.ask.choices[0].ops).toEqual([tf('c0', 'W'), tf('c1', 'M'), tf('c2', 'D')])
  })
  it('click-agree crossed: the right SET of charts (the click and a named one), the ops swapped between them', () => {
    const mc = 'make this chart weekly and switch the AMD chart to monthly'
    const steps = two(mc, 'make this chart weekly', 'switch the AMD chart to monthly'); steps[0].ops = [tf('c1', 'W')]; steps[1].ops = [tf('c0', 'M')]
    const r = run(steps, { message: mc, sel: 'c0' })
    expect(r.grounded.get('s1')[0].method).toBe('click')
    expect(r.hits.T1).toBe('ask')
  })
  it('explicit-revert crossed: a revert on a chart other than the one its words name', () => {
    const mr = 'put the NVDA chart back to daily and make the AMD chart weekly'
    const steps = two(mr, 'put the NVDA chart back to daily', 'make the AMD chart weekly'); steps[0].ops = [tf('c1', 'D')]; steps[1].ops = [tf('c1', 'W')]
    expect(run(steps, { message: mr }).hits.T1).toBe('ask')
  })
  it('S8 (i): a write on a chart NO step grounds to is at least a card', () => {
    const steps = two(m, A, B); steps[0].ops = [tf('c0', 'W')]; steps[1].ops = [tf('c1', 'M'), tf('c2', 'D')]
    const r = run(steps, { message: m }, FOUR.map((c, i) => (i < 2 ? TWO[i] : c)))
    expect(r.hits.T1).toBe('card')
    expect(r.verdict.card).toBeTruthy()
  })
  it('S8 (ii)/(iii): unresolved steps are not judged; all unresolved → master’s behaviour (ok)', () => {
    const mu = 'make it weekly and switch it to bars'
    const steps = two(mu, 'make it weekly', 'switch it to bars'); steps[0].ops = [tf('c1', 'W')]; steps[1].ops = [{ action: 'chart.setType', target: 'c0', args: { type: 'bars' } }]
    const r = run(steps, { message: mu })
    expect(r.verdict.ok).toBe(true)
    expect(r.hits.T1).toBeNull()
  })
  it('S4: a chart-scoped id is never re-aimed (a card); a T0 objection on the remap is a card', () => {
    const steps = two(m, A, B); steps[0].ops = [{ action: 'indicator.remove', target: 'ixe:c1', args: { instance: 'i9' } }]; steps[1].ops = [tf('c0', 'M')]
    const wr = (ops) => new Set(ops.map(o => String(o.target).replace(/^ixe:/, '')))
    expect(checkSteps(steps, { message: m, live: TWO, disposition: 'apply' }, { writtenOf: wr }).hits.T1).toBe('card')
    const s2 = two(m, A, B); s2[0].ops = [tf('c1', 'W')]; s2[1].ops = [tf('c0', 'M')]
    expect(run(s2, { message: m }, TWO, { recheck: () => 'protected' }).hits.T1).toBe('card')
  })
  it('exactly ONE reading, else a card: a crossed step whose words ground to TWO charts has two re-aims — no "Apply as I read it"', () => {
    const m2 = 'make the SPY and QQQ charts weekly and switch the NVDA chart to monthly'
    const steps = two(m2, 'make the SPY and QQQ charts weekly', 'switch the NVDA chart to monthly')
    steps[0].ops = [tf('c2', 'W')]; steps[1].ops = [tf('c0', 'M')]          // crossed: each op on a chart the OTHER step names
    const r = run(steps, { message: m2 }, FOUR)
    expect(r.grounded.get('s1').map(t => t.ref)).toEqual(['c0', 'c1'])     // s1's weekly could go to SPY or to QQQ: two readings
    expect(r.hits.T1).toBe('card')
    expect(r.verdict.ask).toBeUndefined()
    expect(r.verdict.card).toBeTruthy()
  })
  it('propose: the ask becomes the card with per-step lines; an instant path declines (never a new question)', () => {
    const steps = two(m, A, B); steps[0].ops = [tf('c1', 'W')]; steps[1].ops = [tf('c0', 'M')]
    const p = run(steps, { message: m, disposition: 'propose' })
    expect(p.verdict.ask).toBeUndefined()                         // a propose verdict never offers steps:apply
    expect(p.verdict.card.note).toContain('“make the NVDA chart weekly” → Chart (NVDA)')
    expect(run(steps, { message: m, instant: true }).verdict).toEqual({ decline: 'step-target' })
  })
})

describe('T2 / T3', () => {
  const m = 'make the NVDA chart weekly and switch the AMD chart to monthly'
  it('T2: a claimed ref its quote grounds elsewhere is asked; a quote that grounds nothing is NOT judged (S8 ii)', () => {
    const steps = two(m, 'make the NVDA chart weekly', 'switch the AMD chart to monthly'); steps[0].ops = [tf('c0', 'W')]; steps[1].ops = [tf('c1', 'M')]
    steps[0].claimed = [{ quote: span(m, 'the NVDA chart'), ref: 'c1' }]
    expect(run(steps, { message: m }).hits.T2).toBe('ask')
    steps[0].claimed = [{ quote: span(m, 'weekly'), ref: 'c0' }]
    expect(run(steps, { message: m }).hits.T2).toBe(null)         // (NL corpus 11-29, finding 1: it used to card)
  })
  // (NL corpus 11-29, finding 1) a claim on a pronoun is grounded in its step's context: the antecedent, as the step's words were
  for (const [m2, first, second, pro] of [
    ['make the AMD chart weekly and add RSI to it', 'make the AMD chart weekly', 'add RSI to it', 'it'],
    ['switch AMD to monthly, then put MACD on that one', 'switch AMD to monthly', 'put MACD on that one', 'that one'],
    ['AMD to 1h; give it the RSI too', 'AMD to 1h', 'give it the RSI too', 'it'],
  ]) {
    it(`T2 on a pronoun claim: honest → no hit, wrong → ask — "${m2}"`, () => {
      const ind = (t) => ({ action: 'indicator.add', target: t, args: { defId: 'rsi', inputs: null } })
      const steps = two(m2, first, second); steps[0].ops = [tf('c1', 'W')]; steps[1].ops = [ind('c1')]
      steps[1].claimed = [{ quote: span(m2, pro), ref: 'c1' }]
      expect(run(steps, { message: m2 }).hits).toEqual({ T1: null, T2: null, T3: null })
      steps[1].claimed = [{ quote: span(m2, pro), ref: 'c0' }]
      expect(run(steps, { message: m2 }).hits.T2).toBe('ask')
    })
  }
  it('T3: a whole-message step writing two charts in a two-clause message is a card; one chart is never T3', () => {
    const whole = [{ id: 's1', span: { start: 0, end: m.length }, spanSource: 'whole', ops: [tf('c0', 'W'), tf('c1', 'M')] }]
    expect(run(whole, { message: m }).hits.T3).toBe('card')
    whole[0].ops = [tf('c0', 'W')]
    expect(run(whole, { message: m }).hits.T3).toBeNull()
  })
  it('a whole-message step in a multi-clause message is never judged by T1 (no false hit); T3 records it, shadow-only (S5)', () => {
    const mw = 'add a 20 EMA to all and switch NVDA to bars'
    const whole = [{ id: 's1', span: { start: 0, end: mw.length }, spanSource: 'rewrite', ops: [{ action: 'indicator.add', target: 'c0', args: {} }, { action: 'indicator.add', target: 'c1', args: {} }, { action: 'chart.setType', target: 'c0', args: {} }] }]
    const r = run(whole, { message: mw })
    expect(r.hits.T1).toBeNull()
    expect(r.hits.T3).toBe('card')
    expect(r.verdict.ok).toBe(true)                       // T3 is not part of the verdict before PR2b (S5)
    expect(run(whole, { message: mw, instant: true }).verdict.ok).toBe(true)   // so an instant reading is NOT declined for it
    expect(checkSteps(whole, { message: mw, live: TWO, disposition: 'apply' }, { writtenOf: writtenOf(TWO), enforceT3: true }).verdict.card).toBeTruthy()
  })
  it('never throws: a broken writtenOf is a card under on (recorded only in shadow)', () => {
    const steps = two(m, 'make the NVDA chart weekly', 'switch the AMD chart to monthly'); steps[0].ops = [tf('c0', 'W')]
    const r = checkSteps(steps, { message: m, live: TWO }, { writtenOf: () => { throw new Error('x') } })
    expect(r.failed).toBe(true); expect(r.verdict.card).toBeTruthy()
  })
})

describe('derived steps (source 5) and clause spans', () => {
  it('segmentSpans cuts at compound’s separator, offsets into the typed words', () => {
    const m = 'make NVDA weekly, then make AMD monthly; add RSI'
    expect(segmentSpans(m).map(s => m.slice(s.start, s.end))).toEqual(['make NVDA weekly', 'make AMD monthly', 'add RSI'])
  })
  it('each plan op goes to the clause whose own reading has its action (a target or args break a tie); a tie is unmapped', () => {
    const m = 'make the NVDA chart weekly and switch the AMD chart to monthly'
    const read = (t) => (/NVDA/.test(t) ? [tf('c0', 'W')] : /AMD/.test(t) ? [tf('c1', 'M')] : [])
    const d = deriveSteps(m, [tf('c1', 'M'), tf('c0', 'W'), { action: 'chart.setType', target: 'c0', args: {} }], read)
    expect(d.steps.map(s => s.ops)).toEqual([[tf('c0', 'W')], [tf('c1', 'M')]])
    expect(d.unmapped).toEqual([{ action: 'chart.setType', target: 'c0', args: {} }])
    const same = () => [tf('c9', 'W')]
    expect(deriveSteps(m, [tf('c0', 'W')], same).unmapped).toHaveLength(1)    // both clauses read it alike: never guessed
  })
  // (NL corpus 11-29, finding 2) the ONLY reader of the action disagrees on its args while another clause read nothing → unmapped
  for (const m of ['hey can you hour for MSFT; switch this to 1w', 'hey can you MSFT to weekly please and 1h on the left one', 'switch this to 1w; hey can you hour for MSFT']) {
    it(`an op only a disagreeing reader could own, beside an unread clause, is unmapped — "${m}"`, () => {
      const deictic = m.split(/; | and /).find(c => /this|left/.test(c))
      const tfRead = /1w|weekly/.test(deictic) ? 'W' : '60'
      const tfOther = tfRead === 'W' ? '60' : 'W'
      const read = (t) => (/this|left/.test(t) ? [tf('c0', tfRead)] : [])
      const d = deriveSteps(m, [tf('c1', tfOther), tf('c0', tfRead)], read, { live: TWO })
      expect(d.unmapped).toEqual([tf('c1', tfOther)])                       // not forced onto the clause that reads other args
      expect(d.steps.flatMap(s => s.ops)).toEqual([tf('c0', tfRead)])       // the agreeing op is still placed
      // with no clause unread, the disagreeing op still goes to its only reader (unchanged)
      const both = (t) => (/this|left/.test(t) ? [tf('c0', tfRead)] : [{ action: 'chart.setSymbol', target: 'c1', args: {} }])
      expect(deriveSteps(m, [tf('c1', tfOther)], both, { live: TWO }).unmapped).toEqual([])
    })
  }
})

// ── AUDIT's conditions on the antecedent-before-click deviation (11-29): GENERATED over boards × the clicked chart, the click
// always on a chart OTHER than the one the antecedent would give ──
describe('the in-message antecedent vs the click (AUDIT conditions a–e), generated', () => {
  const steps = (m, parts) => parts.map(([words, extra], i) => ({ id: `s${i + 1}`, span: span(m, words), spanSource: 'compound', ops: [], ...(extra || {}) }))
  const ground = (m, parts, live, sel) => checkSteps(steps(m, parts), { message: m, live, sel, disposition: 'apply' }, { writtenOf: () => new Set() }).grounded
  for (const [bname, live] of [['two', TWO], ['four', FOUR]]) {
    for (const sel of live.map(c => c.ref)) {
      it(`${bname} · click on ${sel}: (a) a single earlier create, then "it" → the created chart`, () => {
        const m = 'add a chart for MSFT and put RSI on it'
        const gr = ground(m, [['add a chart for MSFT', { creates: 'new1' }], ['put RSI on it']], live, sel)
        expect(gr.get('s2').map(t => `${t.method}:${t.ref}`)).toEqual(['pronoun:new1'])
      })
      it(`${bname} · click on ${sel}: (b) no earlier step, then "it" → the click`, () => {
        const m = 'put RSI on it'
        expect(ground(m, [['put RSI on it']], live, sel).get('s1').map(t => `${t.method}:${t.ref}`)).toEqual([`click:${sel}`])
      })
      it(`${bname} · click on ${sel}: (c) an earlier step naming TWO charts, then "it" → falls through (the click), never a pick`, () => {
        const others = live.filter(c => c.ref !== sel)
        if (others.length < 2) return
        const [x, y] = others
        const m = `make the ${x.symbol} and ${y.symbol} charts weekly and put RSI on it`
        const gr = ground(m, [[`make the ${x.symbol} and ${y.symbol} charts weekly`], ['put RSI on it']], live, sel)
        expect(gr.get('s1').map(t => t.ref).sort()).toEqual([x.ref, y.ref].sort())
        expect(gr.get('s2').map(t => `${t.method}:${t.ref}`)).toEqual([`click:${sel}`])
      })
      it(`${bname} · click on ${sel}: (d) a LATER step's chart is never an antecedent`, () => {
        const m = 'put RSI on it and add a chart for AMD'
        const gr = ground(m, [['put RSI on it'], ['add a chart for AMD', { creates: 'new1' }]], live, sel)
        expect(gr.get('s1').map(t => `${t.method}:${t.ref}`)).toEqual([`click:${sel}`])
      })
      for (const pointer of ['put RSI on this one', 'put RSI on the one I clicked']) {
        it(`${bname} · click on ${sel}: (e) "${pointer}" after a create → the click (pointsAtClick)`, () => {
          const m = `add a chart for MSFT and ${pointer}`
          const gr = ground(m, [['add a chart for MSFT', { creates: 'new1' }], [pointer]], live, sel)
          expect(gr.get('s2').map(t => `${t.method}:${t.ref}`)).toEqual([`click:${sel}`])
        })
      }
    }
  }
})

// (NL corpus 11-29, deixis#60) INSTANT COVERAGE: an instant reading of a multi-clause message that writes a chart while a clause
// POINTS at a chart (names it, or "this" with a click) it never writes declines to the model — and nothing else does
describe('instant coverage', () => {
  const whole = (m, ops) => [{ id: 's1', span: { start: 0, end: m.length }, spanSource: 'whole', ops }]
  const m = 'make TSLA 60m, also switch this to 1M'
  it('a clause pointing at the click the reading never writes → decline (instant), T1 uncovered', () => {
    const r = run(whole(m, [tf('c3', '1')]), { message: m, instant: true, sel: 'c2' }, FOUR)
    expect(r.hits.T1).toBe('uncovered')
    expect(r.verdict).toEqual({ decline: 'step-target' })
  })
  it('a clause NAMING a chart the reading never writes → decline', () => {
    const mn = 'make TSLA hourly and switch NVDA to monthly'
    expect(run(whole(mn, [tf('c3', '60')]), { message: mn, instant: true }, FOUR).hits.T1).toBe('uncovered')
  })
  it('every pointed chart written → no hit', () => {
    expect(run(whole(m, [tf('c3', '60'), tf('c2', '1')]), { message: m, instant: true, sel: 'c2' }, FOUR).verdict.ok).toBe(true)
  })
  // the excluded chart is dropped by changeWordsOf before naming (a regression there would decline every exclusion)
  for (const me of ['set QQQ to monthly, but leave TSLA alone', 'set QQQ to monthly, but not TSLA', 'QQQ monthly; skip TSLA', "set QQQ to monthly, don't touch TSLA", 'set QQQ to monthly, except TSLA']) {
    it(`a chart the message EXCLUDES is not pointed at — "${me}"`, () => {
      expect(run(whole(me, [tf('c1', 'M')]), { message: me, instant: true }, FOUR).hits.T1).toBeNull()
    })
  }
  it('never for ONE step of a multi-step reading (rewrite: runCompound checks each step with its own ops)', () => {
    const mr = 'give NVDA the weekly timeframe and give AMD the monthly timeframe'
    const step = (id, ops) => [{ id, span: { start: 0, end: mr.length }, spanSource: 'rewrite', ops }]
    expect(run(step('s1', [tf('c0', 'W')]), { message: mr, instant: true }).hits.T1).toBeNull()
    expect(run(step('s2', [tf('c1', 'M')]), { message: mr, instant: true }).hits.T1).toBeNull()
    expect(run(whole(mr, [tf('c0', 'W')]), { message: mr, instant: true }).hits.T1).toBe('uncovered')     // a single reading that drops AMD: declined
  })
  it('never on the model path, never for a reading that writes nothing, never in a one-clause message', () => {
    expect(run(whole(m, [tf('c3', '1')]), { message: m, sel: 'c2' }, FOUR).hits.T1).toBeNull()                // model path
    expect(run(whole(m, [{ action: 'chart.read', target: 'x', args: {} }]), { message: m, instant: true, sel: 'c2' }, FOUR).hits.T1).toBeNull()
    const m1 = 'switch this to 1M'
    expect(run(whole(m1, [tf('c3', '1')]), { message: m1, instant: true, sel: 'c2' }, FOUR).hits.T1).toBe('card')   // the existing T1 (one clause: judged), not this rule
  })
})

// fix A (11-30): the v2 instant reader's own per-clause items — the reader's clauses matched one to one, in order, to the typed
// clause spans; anything that does not line up is no items (the reading is checked whole, as before)
describe('readerItems — the instant reader\'s per-clause items (pure)', () => {
  const m = 'switch NVDA to bars and change AMD to 1h'
  const a = { action: 'chart.setType', target: 'c0', args: { type: 'bars' } }
  const b = tf('c1', '60')
  it('each reader clause → its typed span + exactly the ops the reader decided for it (never what was written)', () => {
    const items = readerItems(m, ['switch NVDA to bars', 'change AMD to 1h'], [[a], [b]], { live: TWO })
    expect(items).toEqual([{ span: span(m, 'switch NVDA to bars'), ops: [a] }, { span: span(m, 'change AMD to 1h'), ops: [b] }])
    expect(items[0].ops[0]).toBe(a)                                 // the reader's own op objects (identity: the check maps by it)
  })
  it('T1 then judges each clause on its own chart: a crossed reading is caught, the ideal one is not', () => {
    const steps = (ops) => readerItems(m, ['switch NVDA to bars', 'change AMD to 1h'], ops, { live: TWO }).map((it, i) => ({ id: `r${i + 1}`, spanSource: 'reader', ...it }))
    expect(run(steps([[a], [b]]), { message: m, instant: true }).verdict.ok).toBe(true)
    const crossed = run(steps([[{ ...a, target: 'c1' }], [tf('c0', '60')]]), { message: m, instant: true })
    expect(crossed.hits.T1).toBe('ask')
    expect(crossed.verdict).toEqual({ decline: 'step-target' })
    expect(crossed.hits.T3).toBeNull()
  })
  it('no items: one clause, a count that does not match the typed clauses, or a clause naming a ticker its span does not', () => {
    expect(readerItems('switch NVDA to bars', ['switch NVDA to bars'], [[a]], { live: TWO })).toBeNull()
    expect(readerItems(m, ['switch NVDA to bars', 'change AMD to 1h', 'add rsi'], [[a], [b], []], { live: TWO })).toBeNull()
    expect(readerItems(m, ['switch AMD to bars', 'change NVDA to 1h'], [[a], [b]], { live: TWO })).toBeNull()
  })
})

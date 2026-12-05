// EXCLUDE-SYMBOL reader (chartRail.symbolsSetAside), AUDIT-1 #3802 E9: a word that names a CHART ("AMD's chart", "the AMD charts",
// "the AMD one") is #988's excluded chart, never a symbol set aside; the same ticker as a bare item ("not AMD") IS set aside.
// Pure; made-up / plain tickers only.
import { describe, it, expect } from 'vitest'
import { symbolsSetAside, symbolsNearExclusion, exclusionTails, symbolToken } from './chartRail'
import { excludedSymbolPlan, excludedFromResolved } from './symbolExclusion'
import { registerBuiltins } from './builtins'

registerBuiltins()

const aside = (t) => [...symbolsSetAside(t)].sort()

describe('symbolsSetAside: a chart named by its ticker is not a symbol set aside (E9)', () => {
  it.each([
    ["not AMD's chart"],
    ['not AMD’s chart'],
    ['except AMD charts please'],
    ['every chart except AMD chart'],
    ['all but ZQD panels'],
  ])('%j sets no symbol aside', (t) => {
    expect(aside(t)).toEqual([])
  })
  it.each([
    ['not AMD', ['AMD']],
    ['chart all except ZQD, ZQF', ['ZQD', 'ZQF']],
    ['make it SPY, not ZQD', ['ZQD']],
  ])('control: %j sets %j aside', (t, want) => {
    expect(aside(t)).toEqual(want)
  })
})

// #3802 separators / articles / chart nouns / a cue that is the plan's own ticker (PL fix, 12-04). `plan`: the symbols the plan writes.
// A: a separator is never a token; B*: "NOR" typed in capitals is the plan's ticker, not the cue; C: "the AMD one" names a chart.
const near = (t, plan) => [...symbolsNearExclusion(t, plan)].sort()
const addCharts = (symbols) => [{ action: 'widget.addCharts', target: 'workspace', args: { symbols, timeframe: null, chart_type: null, exact: null } }]
describe('symbolsSetAside: never a separator, article or chart noun; a capitalised cue the plan writes is its ticker', () => {
  it.each([
    ['A', 'chart OR and ZQD but not ZQF or ZQG', ['OR', 'ZQD'], ['ZQF', 'ZQG']],
    ['B', 'neither ZQD nor ZQF, chart NOR and ZQA', ['NOR', 'ZQA'], ['ZQD', 'ZQF']],
    ['B2', 'chart NOR and ZQA, but neither ZQD nor ZQF', ['NOR', 'ZQA'], ['ZQD', 'ZQF']],
    ['B3', 'neither ZQD nor ZQF. chart NOR and ZQA', ['NOR', 'ZQA'], ['ZQD', 'ZQF']],
    ['pin: lowercase nor stays a cue', 'chart NOR, nor ZQF', ['NOR', 'ZQF'], ['ZQF']],
    ['caps NOT', 'CHART ZQA AND ZQC, NOT ZQD', ['ZQA', 'ZQC', 'ZQD'], ['ZQD']],
    ['caps EXCEPT', 'CHART ZQA AND ZQC EXCEPT ZQD', ['ZQA', 'ZQC', 'ZQD'], ['ZQD']],
    ['control', 'chart ZQA and ZQD but not ZQD', ['ZQA', 'ZQD'], ['ZQD']],
    ['a capitalised cue before a plain list', 'chart NOR ZQA but not ZQD', ['NOR', 'ZQA'], ['ZQD']],
  ])('%s: %j (plan %j) sets %j aside; nothing the plan keeps is near a cue', (_k, t, plan, want) => {
    expect([...symbolsSetAside(t, plan)].sort()).toEqual(want)
    const kept = plan.filter(s => !want.includes(s))
    expect(near(t, plan).filter(s => kept.includes(s))).toEqual([])
    for (const w of ['AND', 'OR', 'NOR', 'THE', 'A', 'AN', 'CHART', 'ONE']) expect(near(t, plan)).not.toContain(w)
    const sx = excludedSymbolPlan(addCharts(plan), [t])
    // (B, B3: the per-symbol rule — NOR and ZQA follow the cue "neither", are not set aside and not accounted for: ASKED)
    if (['B', 'B3'].includes(_k)) { expect(sx.unread.sort()).toEqual(kept.sort()); return }
    expect(sx.unread).toEqual([])
    expect(sx.dropped.sort()).toEqual(plan.filter(s => want.includes(s)).sort())
  })
  it('control: "chart ZQA except maybe ZQD" still ASKS about ZQD', () => {
    expect(excludedSymbolPlan(addCharts(['ZQA', 'ZQD']), ['chart ZQA except maybe ZQD']).unread).toEqual(['ZQD'])
  })
  it('the reader without a plan still reads (the deixis call site): "NOT ZQD" / "EXCEPT ZQD" set ZQD aside', () => {
    expect(aside('NOT ZQD')).toEqual(['ZQD'])
    expect(aside('EXCEPT ZQD')).toEqual(['ZQD'])
  })
  it('every separator, article and chart noun, as a list item, is never set aside nor near a cue', () => {
    const t = 'not ZQD, and, or, nor, the, a, an, chart, charts, panel, panels, graph, graphs, one, ones, ZQG'
    expect(aside(t)).toEqual(['ZQD'])                                                  // the list ends at "and": ZQG is past it
    expect(aside('not ORZQ or ZQAN')).toEqual(['ORZQ', 'ZQAN'])                       // a whole token only, never part of one
    expect(aside('not orzq or zqan')).toEqual(['ORZQ', 'ZQAN'])                       // … typed in lowercase too
    expect(near('NOT ZQF, CHART NOR', ['NOR'])).not.toContain('NOR')                  // a chart noun in capitals ends the window too
    for (const w of ['and', 'or', 'nor', 'the', 'a', 'an', 'chart', 'charts', 'panel', 'panels', 'graph', 'graphs', 'one', 'ones']) {
      expect(aside(`not ${w}`), w).toEqual([])
      expect(near(`not ${w}`), w).toEqual([])
    }
  })
  it('a resolved write reads the WHOLE plan: an unfed op writing NOR makes "NOR" its ticker for the fed op too', () => {
    const ops = [
      { action: 'widget.addCharts', target: 'workspace', args: { symbols: ['NOR'], timeframe: null, chart_type: null, exact: null } },
      { action: 'widget.addCharts', target: 'workspace', fed: true, args: { symbols: ['ZQA', 'ZQD'], timeframe: null, chart_type: null, exact: null } },
    ]
    for (const said of ['chart NOR and ZQA but neither ZQD nor ZQF', 'chart NOR ZQA, but not ZQD']) {
      const r = excludedFromResolved(ops, [said], (o) => !!o.fed)
      expect(r.unread, said).toEqual([])
      expect(r.dropped, said).toEqual(['ZQD'])
      expect(r.ops.map(o => o.args.symbols), said).toEqual([['NOR'], ['ZQA']])
    }
    // (B itself ASKS: ZQA, written by the fed op, follows the cue "neither" and is not set aside)
    expect(excludedFromResolved(ops, ['neither ZQD nor ZQF, chart NOR and ZQA'], (o) => !!o.fed).unread).toEqual(['ZQA'])
  })
})

// #3802 AUDIT-2 NO-GO on 6c919bd0c1: a real ticker that SPELLS a stop word (A, AN, OR, NOR, THE) typed in capitals and written by the
// plan IS that ticker — set aside in list position, ASKED in separator position ("not ZQF OR ZQG"), never charted silently. A lowercase
// stop word stays a separator / article. Without a plan (the deixis call site) a capitalised stop word is read as a ticker, as before.
describe('symbolsSetAside: a ticker that spells a stop word, typed in capitals, is the plan\'s ticker', () => {
  it.each([
    ['chart ZQD and A but not A', ['ZQD', 'A'], ['A']],
    ['chart ZQD and AN, but not AN', ['ZQD', 'AN'], ['AN']],
    ['chart ZQD and OR but not OR', ['ZQD', 'OR'], ['OR']],
    ['chart my list except A', ['ZQA', 'A'], ['A']],
    ['everything except AN', ['ZQA', 'AN'], ['AN']],
    ['not OR', ['ZQA', 'OR'], ['OR']],
    ['chart ZQD and NOR but not NOR', ['ZQD', 'NOR'], ['NOR']],
    ['chart ZQD and THE but not THE', ['ZQD', 'THE'], ['THE']],
    ['chart ZQA but not ZQF or OR', ['ZQA', 'OR'], ['OR', 'ZQF']],
  ])('%j (plan %j) sets %j aside and the gate drops it', (t, plan, want) => {
    expect([...symbolsSetAside(t, plan)].sort()).toEqual(want)
    const sx = excludedSymbolPlan(addCharts(plan), [t])
    expect(sx.unread).toEqual([])
    expect(sx.dropped.sort()).toEqual(plan.filter(s => want.includes(s)).sort())
  })
  it.each([
    ['chart OR and ZQD but not ZQF OR ZQG', ['OR', 'ZQD'], 'OR'],
    ['chart NOR and ZQD but not ZQF NOR ZQG', ['NOR', 'ZQD'], 'NOR'],
    ['chart AND and ZQD but not ZQF, ZQH, ZQJ AND ZQG', ['AND', 'ZQD'], 'AND'],
  ])('%j (plan %j): a capitalised separator the plan writes is ambiguous — near, not aside, the gate ASKS', (t, plan, w) => {
    expect([...symbolsSetAside(t, plan)]).not.toContain(w)
    expect(near(t, plan)).toContain(w)
    expect(excludedSymbolPlan(addCharts(plan), [t]).unread).toEqual([w])
  })
  it('a lowercase separator stays a separator whatever the plan writes: "not ZQF or ZQG" with OR in the plan charts OR', () => {
    expect([...symbolsSetAside('chart OR and ZQD but not ZQF or ZQG', ['OR', 'ZQD'])].sort()).toEqual(['ZQF', 'ZQG'])
    expect(near('chart OR and ZQD but not ZQF or ZQG', ['OR', 'ZQD'])).not.toContain('OR')
    const sx = excludedSymbolPlan(addCharts(['OR', 'ZQD']), ['chart OR and ZQD but not ZQF or ZQG'])
    expect(sx.unread).toEqual([]); expect(sx.dropped).toEqual([])
  })
  it('a capitalised stop word the plan does NOT write stays a separator / article: "NOT THE ZQA ONE", "NOT ZQF OR ZQG"', () => {
    expect([...symbolsSetAside('NOT ZQF OR ZQG', ['ZQA'])].sort()).toEqual(['ZQF', 'ZQG'])
    expect(near('NOT ZQF OR ZQG', ['ZQA'])).not.toContain('OR')
    expect([...symbolsSetAside('NOT A', ['ZQA'])]).toEqual([])
  })
  it('an article before a symbol still ASKS ("chart ZQA but not the ZQD"); a chart noun ends the near window ("nor ZQF, chart NOR")', () => {
    expect(excludedSymbolPlan(addCharts(['ZQA', 'ZQD']), ['chart ZQA but not the ZQD']).unread).toEqual(['ZQD'])
    expect(near('neither ZQD nor ZQF, chart NOR and ZQA', ['NOR', 'ZQA'])).not.toContain('NOR')
    expect(near('neither ZQD nor ZQF, add NOR and ZQA', ['NOR', 'ZQA'])).toContain('NOR')            // no chart noun: asked, never guessed
    for (const n of ['charts', 'panel', 'panels', 'graph', 'graphs']) expect(near(`neither ZQD nor ZQF, ${n} NOR`, ['NOR']), n).not.toContain('NOR')
    // a chart noun that IS the plan's ticker does not end the window: "except maybe CHART" still asks about CHART
    expect(excludedSymbolPlan(addCharts(['ZQA', 'CHART']), ['chart ZQA except maybe CHART']).unread).toEqual(['CHART'])
  })
  // AUDIT-2 NO-GO on c0db334753 / c4411460cb: a LOWERCASE stop word the PLAN writes, in ITEM position anywhere in the exclusion object
  // (anything but a lowercase separator between two items), is ambiguous: ASKED unless set aside, whatever follows it. Never set aside.
  it.each([
    ['chart zqd and a but not a, thanks', ['ZQD', 'A'], 'A'],
    ['chart zqd and a but not a please', ['ZQD', 'A'], 'A'],
    ['chart zqd and a but not a for now', ['ZQD', 'A'], 'A'],
    ['chart zqd and a but not a today', ['ZQD', 'A'], 'A'],
    ['chart ZQD and A except a few', ['ZQD', 'A'], 'A'],
    ['chart THE, not the AMD one', ['THE'], 'THE'],
    ['chart ZQD and THE, not the AMD one', ['ZQD', 'THE'], 'THE'],
    ['chart ZQD and A but not a ZQF', ['ZQD', 'A'], 'A'],
    ['chart zqd and or but not or zqf', ['ZQD', 'OR'], 'OR'],                            // first: nothing before it, so no separator
    ['chart zqd and or but not zqf or', ['ZQD', 'OR'], 'OR'],                            // last: nothing after it, so no separator
    ['chart zqd and a but not a', ['ZQD', 'A'], 'A'],
    ['chart zqd and or, but not or', ['ZQD', 'OR'], 'OR'],
    ['chart my list except an', ['ZQD', 'AN'], 'AN'],
    ['everything but the', ['ZQD', 'THE'], 'THE'],
    ['chart zqd and a but not zqf or a', ['ZQD', 'A'], 'A'],                       // last in the list: nothing follows, no article
    ['chart zqd and the, but not zqf, the', ['ZQD', 'THE'], 'THE'],
  ])('%j (plan %j): a lowercase stop word the plan writes, in item position, is ASKED', (t, plan, w) => {
    expect([...symbolsSetAside(t, plan)]).not.toContain(w)
    expect(near(t, plan)).toContain(w)
    expect(excludedSymbolPlan(addCharts(plan), [t]).unread).toEqual([w])
  })
  it('"chart zqd, zqf and a but not a and zqf" asks about A as well as ZQF — A is never charted silently', () => {
    expect(excludedSymbolPlan(addCharts(['ZQD', 'ZQF', 'A']), ['chart zqd, zqf and a but not a and zqf']).unread.sort()).toEqual(['A', 'ZQF'])
  })
  it.each([
    ['chart OR and ZQD but not ZQF or ZQG', ['OR', 'ZQD']],                              // pin 3: a lowercase separator between two items
    ['chart OR and ZQD but not zqf or zqg', ['OR', 'ZQD']],
    ['chart AND and ZQD but not ZQF and ZQG', ['AND', 'ZQD']],
    ['chart NOR and ZQD, but neither ZQF nor ZQG', ['NOR', 'ZQD']],
    ['chart ZQD but not a few', ['ZQD']],                                              // a plan that does not write A: no ask
    ['chart ZQD but not the AMD one, thanks', ['ZQD']],
  ])('%j (plan %j): a separator between two items, or a stop word the plan does not write, is not asked', (t, plan) => {
    const sx = excludedSymbolPlan(addCharts(plan), [t])
    expect(sx.unread).toEqual([]); expect(sx.dropped).toEqual([])
  })
  it('a $-marked stop word is a ticker in any case: "not $or" (plan OR)', () => {
    expect([...symbolsSetAside('chart ZQA but not $or', ['ZQA', 'OR'])]).toEqual(['OR'])
  })
  it('without a plan (the deixis call site) a capitalised stop word is a ticker, a lowercase one is not', () => {
    expect(aside('not A')).toEqual(['A'])
    expect(aside('not OR')).toEqual(['OR'])
    expect(aside('not a')).toEqual([])
  })
})

// #3802 AUDIT-2 NO-GO on 0260f2abc8: a symbol the PLAN WRITES, named by chart in the exclusion object ("the ZQF chart", "ZQF charts",
// "the ZQF one", "ZQF's chart"), is SET ASIDE — a create plan has no existing chart for #988's reader to keep. Without a plan (E9) and
// for a symbol the plan does not write ("not the AMD one"), nothing changes.
describe('symbolsSetAside: a symbol the plan writes, named by chart, is set aside', () => {
  it.each([
    ['chart ZQD and ZQF but not the ZQF chart', ['ZQD', 'ZQF'], 'ZQF'],
    ['chart ZQD and A but not the A chart', ['ZQD', 'A'], 'A'],
    ['chart ZQD and ZQF except ZQF charts', ['ZQD', 'ZQF'], 'ZQF'],
    ['chart my list except the ZQF chart', ['ZQD', 'ZQF'], 'ZQF'],
    ['everything but the ZQF one', ['ZQD', 'ZQF'], 'ZQF'],
    ['open all of them except ZQF’s chart', ['ZQD', 'ZQF'], 'ZQF'],
    ["open all of them except ZQF's chart", ['ZQD', 'ZQF'], 'ZQF'],
    ['chart ZQD and ZQF but not the ZQF panel', ['ZQD', 'ZQF'], 'ZQF'],
  ])('%j (plan %j) sets %j aside and the gate drops it', (t, plan, w) => {
    expect([...symbolsSetAside(t, plan)]).toContain(w)
    const sx = excludedSymbolPlan(addCharts(plan), [t])
    expect(sx.unread).toEqual([]); expect(sx.dropped).toEqual([w])
  })
  it('only the symbols the plan writes: "not the ZQF and AMD charts" (plan ZQD, ZQF) sets ZQF aside, never AMD', () => {
    expect([...symbolsSetAside('chart ZQD and ZQF but not the ZQF and AMD charts', ['ZQD', 'ZQF'])]).toEqual(['ZQF'])
  })
  it('a symbol the plan does not write, named by chart, sets nothing aside: "not the AMD one", "except AMD’s chart"', () => {
    expect([...symbolsSetAside('chart ZQD but not the AMD one', ['ZQD'])]).toEqual([])
    expect([...symbolsSetAside('chart ZQD except AMD’s chart', ['ZQD'])]).toEqual([])
  })
  // a cue right after a QUANTIFIED chart set leaves a CHART out of the set when its symbol is one the words ask for before it — never a
  // symbol set aside, never asked (ledger/accountingPanel excludedFollowUp / dependency); a symbol asked for nowhere before is set aside
  const QUANT = ['every chart', 'all charts', 'all the charts', 'each chart', 'all of them', 'every panel']
  it(`${QUANT.length * 2} quantified chart sets: a chart left out whose symbol was asked for before is kept (not set aside, not asked)`, () => {
    const bad = QUANT.flatMap(q => [`open ZQN and ZQM charts with the 9 ema on ${q} except the ZQM one`, `chart ZQN and ZQM, rsi on ${q} but not ZQM's chart`]).filter(t => {
      const sx = excludedSymbolPlan(addCharts(['ZQN', 'ZQM']), [t])
      return symbolsSetAside(t, ['ZQN', 'ZQM']).size || sx.unread.length || sx.dropped.length
    })
    expect(bad).toEqual([])
  })
  it('a quantified set whose left-out symbol was NOT asked for before still sets it aside: "chart ZQN on every chart except the ZQM one"', () => {
    expect([...symbolsSetAside('chart ZQN on every chart except the ZQM one', ['ZQN', 'ZQM'])]).toEqual(['ZQM'])
    expect([...symbolsSetAside('chart ZQN and ZQM except the ZQM chart', ['ZQN', 'ZQM'])]).toEqual(['ZQM'])
  })
  // the quantifier's noun is a CHART noun only (SYM_CHARTS): "every one" / "all the ones" are NOT a quantified chart set, so the
  // left-out symbol is set aside and dropped exactly as before the SYM_CHARTS split (it must never read as SYM_NOUNS, which has "ones?")
  it.each(['every one', 'all the ones'])('"%s" is not a quantified chart set: the left-out symbol is still set aside and dropped', (q) => {
    for (const t of [`open ZQN and ZQM charts with the 9 ema on ${q} except the ZQM one`, `chart ZQN and ZQM, rsi on ${q} but not ZQM's chart`]) {
      expect([...symbolsSetAside(t, ['ZQN', 'ZQM'])], t).toEqual(['ZQM'])
      expect(excludedSymbolPlan(addCharts(['ZQN', 'ZQM']), [t]), t).toMatchObject({ dropped: ['ZQM'], unread: [] })
    }
  })
  it('E9 without a plan is unchanged: a chart named by its ticker sets nothing aside', () => {
    for (const t of ["not AMD's chart", 'except AMD charts please', 'every chart except AMD chart', 'all but ZQD panels', 'not the AMD one']) expect(aside(t), t).toEqual([])
  })
})

// #3802 AUDIT-2 NO-GO on df4882a357: the WHOLE "a chart named by its symbol" class, GENERATED — any determiner (or none) × the symbol
// before the chart noun ("ZQF chart", "ZQF's chart") or after it ("chart for / of / with ZQF") × every chart noun × two cues. A symbol
// the PLAN writes is set aside (the gate drops it, no question); the same words on a plan that does NOT write it set nothing aside and
// ask nothing (E9-style).
const DETS = ['', 'the', 'a', 'an', 'my', 'your', 'our', 'this', 'that', 'these', 'those']
const NOUNS = ['chart', 'one', 'panel', 'graph', 'charts']
const FORMS = [(n) => `ZQF ${n}`, (n) => `ZQF's ${n}`, (n) => `ZQF’s ${n}`, (n) => `${n} for ZQF`, (n) => `${n} of ZQF`, (n) => `${n} with ZQF`]
const CUES = ['except', 'but not']
const NAMED = DETS.flatMap(d => FORMS.flatMap(f => NOUNS.flatMap(n => CUES.map(c => `chart ZQD and ZQF ${c} ${d ? `${d} ` : ''}${f(n)}`))))
describe('symbolsSetAside: the chart-named class, generated (determiner × form × noun × cue)', () => {
  it(`${NAMED.length} phrasings on a plan that writes ZQF: ZQF is set aside and the gate drops it, no question`, () => {
    const bad = NAMED.filter(t => {
      const sx = excludedSymbolPlan(addCharts(['ZQD', 'ZQF']), [t])
      return !symbolsSetAside(t, ['ZQD', 'ZQF']).has('ZQF') || sx.unread.length || sx.dropped.join() !== 'ZQF'
    })
    expect(bad).toEqual([])
  })
  it(`the same ${NAMED.length} phrasings on a plan that does NOT write ZQF: nothing set aside, no question`, () => {
    const bad = NAMED.filter(t => {
      const sx = excludedSymbolPlan(addCharts(['ZQD', 'ZQG']), [t])
      return symbolsSetAside(t, ['ZQD', 'ZQG']).has('ZQF') || sx.unread.length || sx.dropped.length
    })
    expect(bad).toEqual([])
  })
  it('without a plan (E9) the class sets nothing aside', () => {
    expect(NAMED.filter(t => aside(t).includes('ZQF'))).toEqual([])
  })
  it('"<noun> for" names a chart only at the head of the object: later in it, the list before it is read as usual', () => {
    const t = 'chart ZQD and ZQG but not zqg, keep the chart for ZQD', s = symbolsSetAside(t, ['ZQD', 'ZQG'])
    expect(s.has('ZQG') && !s.has('ZQD'), `${t}: ${[...s]}`).toBe(true)
    // (since AUDIT-2's chain rule on ffe47bee62, "zqg and the one for ZQD" chains a chart named by ZQD onto the list: both set aside)
    expect([...symbolsSetAside('chart ZQD and ZQG except zqg and the one for ZQD', ['ZQD', 'ZQG'])].sort()).toEqual(['ZQD', 'ZQG'])
  })
})

// #3802 AUDIT-2 NO-GO on ffe47bee62: (a) the determiner slot is OPEN — any lowercase word before the chart-named symbol is a modifier,
// never the item ("except his ZQF chart", "their", "some", a made-up word); (b) a CHAIN of charts named by symbol ("the chart for ZQF
// and the one for ZQG") sets each aside; (c) the gate's BACKSTOP: a symbol the plan writes, named anywhere in an exclusion's clause and
// not set aside, is ASKED — whatever the reader made of the words. The must-not sets (plan does not write it; no plan) ask nothing.
const seeded = (n) => { let s = 3802; return Array.from({ length: n }, () => Array.from({ length: 6 }, () => 'bcdfghjklmpqrstvwxz'[(s = (s * 1103515245 + 12345) % 2147483648) % 19]).join('')) }
const OPEN = ['his', 'her', 'its', 'their', 'some', 'each', ...seeded(3)]
const OPENED = OPEN.flatMap(d => FORMS.flatMap(f => NOUNS.flatMap(n => CUES.map(c => `chart ZQD and ZQF ${c} ${d} ${f(n)}`))))
describe('symbolsSetAside: the determiner slot is open (any lowercase word), generated', () => {
  it(`${OPENED.length} phrasings on a plan that writes ZQF: ZQF is set aside and the gate drops it, no question`, () => {
    const bad = OPENED.filter(t => {
      const sx = excludedSymbolPlan(addCharts(['ZQD', 'ZQF']), [t])
      return !symbolsSetAside(t, ['ZQD', 'ZQF']).has('ZQF') || sx.unread.length || sx.dropped.join() !== 'ZQF'
    })
    expect(bad).toEqual([])
  })
  it(`the same ${OPENED.length} phrasings on a plan that does NOT write ZQF, and without a plan: nothing set aside, no question`, () => {
    const bad = OPENED.filter(t => {
      const sx = excludedSymbolPlan(addCharts(['ZQD', 'ZQG']), [t])
      return symbolsSetAside(t, ['ZQD', 'ZQG']).has('ZQF') || sx.unread.length || sx.dropped.length || aside(t).includes('ZQF')
    })
    expect(bad).toEqual([])
  })
})
const G_FORMS = FORMS.map(f => (n) => f(n).replace('ZQF', 'ZQG'))
const LINKS = [' and ', ' or ', ', and ', ', ']
const CHAINS = FORMS.flatMap((f, i) => LINKS.map((l, j) => `chart ZQD, ZQF and ZQG except the ${f(NOUNS[i % 5])}${l}the ${G_FORMS[(i + j) % 6](NOUNS[(i + j + 1) % 5])}`))
describe('symbolsSetAside: a chain of charts named by symbol sets each aside', () => {
  it('AUDIT-2: "chart ZQD, ZQF and ZQG except the chart for ZQF and the one for ZQG" sets ZQF and ZQG aside; the gate drops both', () => {
    const t = 'chart ZQD, ZQF and ZQG except the chart for ZQF and the one for ZQG'
    expect([...symbolsSetAside(t, ['ZQD', 'ZQF', 'ZQG'])].sort()).toEqual(['ZQF', 'ZQG'])
    const sx = excludedSymbolPlan(addCharts(['ZQD', 'ZQF', 'ZQG']), [t])
    expect(sx.unread).toEqual([]); expect(sx.dropped.sort()).toEqual(['ZQF', 'ZQG'])
  })
  it(`${CHAINS.length} generated chains (form × link): both set aside, ZQD never`, () => {
    const bad = CHAINS.filter(t => { const s = symbolsSetAside(t, ['ZQD', 'ZQF', 'ZQG']); return !s.has('ZQF') || !s.has('ZQG') || s.has('ZQD') })
    expect(bad).toEqual([])
  })
  it('the reader\'s own near window (not the backstop): a ticker named CHART that the plan writes is near, never a window end', () => {
    expect(near('chart ZQD and CHART but not maybe CHART', ['ZQD', 'CHART'])).toContain('CHART')
  })
  it('the reader\'s own near window stays narrow: past its first words only a plan-written STOP word is near (the backstop asks the rest)', () => {
    expect(near('chart ZQD and ZQF except maybe later today zqf', ['ZQD', 'ZQF'])).not.toContain('ZQF')
    expect(excludedSymbolPlan(addCharts(['ZQD', 'ZQF']), ['chart ZQD and ZQF except maybe later today zqf']).unread).toEqual(['ZQF'])
  })
  it('a capitalised determiner is still a determiner: "except The ZQF chart", "but not THE ZQF one" set ZQF aside', () => {
    for (const t of ['chart ZQD and ZQF except The ZQF chart', 'CHART ZQD AND ZQF BUT NOT THE ZQF ONE']) expect([...symbolsSetAside(t, ['ZQD', 'ZQF'])], t).toEqual(['ZQF'])
  })
  it('a chain continues only with another chart named by symbol: "the ZQF chart and zqd" asks about ZQD, never guesses', () => {
    const t = 'chart ZQD and ZQF except the ZQF chart and zqd'
    expect([...symbolsSetAside(t, ['ZQD', 'ZQF'])]).toEqual(['ZQF'])
    expect(excludedSymbolPlan(addCharts(['ZQD', 'ZQF']), [t]).unread).toEqual(['ZQD'])
  })
  it('the chains on a plan that writes neither, and without a plan: nothing set aside, no question', () => {
    const bad = CHAINS.filter(t => { const sx = excludedSymbolPlan(addCharts(['ZQD', 'ZQA']), [t]); return sx.unread.length || sx.dropped.length || aside(t).some(s => /^ZQ[FG]$/.test(s)) })
    expect(bad).toEqual([])
  })
})
describe('excludedSymbolPlan BACKSTOP: a symbol the plan writes, named in an exclusion\'s clause and not set aside, is asked', () => {
  // phrasings the reader deliberately does not read (two modifiers, a word between the cue and the chart)
  const MISSED = ['chart ZQD and ZQF except the big old ZQF chart', 'chart ZQD and ZQF except for now the ZQF chart', 'chart ZQD and ZQF but not really the ZQF one', 'chart ZQD and ZQF except keep ZQF']
  it.each(MISSED)('%j: ZQF is asked, nothing written', (t) => {
    expect(symbolsSetAside(t, ['ZQD', 'ZQF']).has('ZQF')).toBe(false)
    const sx = excludedSymbolPlan(addCharts(['ZQD', 'ZQF']), [t])
    expect(sx.unread).toEqual(['ZQF']); expect(sx.dropped).toEqual([])
  })
  it.each(MISSED)('%j on a plan that does not write ZQF: no question', (t) => {
    const sx = excludedSymbolPlan(addCharts(['ZQD', 'ZQG']), [t])
    expect(sx.unread).toEqual([]); expect(sx.dropped).toEqual([])
  })
  // AUDIT-2 (both AUDITs) on 1aceb2083f — PER SYMBOL, not per cue: in a cue's whole tail every symbol the plan writes is ASKED unless the
  // reader set THAT symbol aside (dropped) or THAT occurrence is accounted for (the replacement after with / to / into of a chart-excluded
  // object; a chart left out of a quantified set)
  it('per symbol: a cue that set one symbol aside still asks every other plan symbol in its tail', () => {
    // (an asked plan writes nothing: what the reader set aside is reported by symbolsSetAside, and would be dropped once answered)
    expect(excludedSymbolPlan(addCharts(['NOR', 'ZQA', 'ZQD']), ['neither ZQD nor ZQF, chart NOR and ZQA']).unread).toEqual(['NOR', 'ZQA'])
    expect([...symbolsSetAside('neither ZQD nor ZQF, chart NOR and ZQA', ['NOR', 'ZQA', 'ZQD'])]).toContain('ZQD')
    expect(excludedSymbolPlan(addCharts(['ZQD', 'ZQG']), ['chart ZQD and ZQG but not zqg, keep the chart for ZQD']).unread).toEqual(['ZQD'])
    expect(excludedSymbolPlan(addCharts(['ZQA', 'ZQD']), ['chart zqa and zqd except zqf, and put zqd first']).unread).toEqual(['ZQD'])
    expect(excludedSymbolPlan(addCharts(['ZQD', 'ZQF', 'ZQG']), ['chart ZQD, ZQF and ZQG except the ZQF chart, and the big old ZQG one']).unread).toEqual(['ZQG'])
    expect(excludedSymbolPlan(addCharts(['ZQD', 'ZQF', 'ZQG']), ['chart ZQD, ZQF and ZQG except the ZQF chart and the ZQG one']).dropped.sort()).toEqual(['ZQF', 'ZQG'])
  })
  const PROBE = [
    ['chart ZQA, ZQD and ZQF except ZQD, um, and also ZQF', ['ZQD', 'ZQF']],
    ['chart ZQA, ZQD and ZQF except ZQD... oh and ZQF too', ['ZQD', 'ZQF']],
    ['chart ZQA, ZQD and ZQF but not ZQD. ZQF either', ['ZQD', 'ZQF']],
    ['chart ZQA, ZQD and ZQF except ZQD - actually ZQF as well', ['ZQD', 'ZQF']],
    ['chart ZQA ZQD ZQF except ZQD; well, ZQF too I guess', ['ZQD', 'ZQF']],
    ['chart ZQA, ZQD and ZQF except the ZQD chart and um ZQF', ['ZQD', 'ZQF']],
    ['chart ZQA, ZQD and ZQF except ZQD and, hmm, ZQF', ['ZQD', 'ZQF']],
    ['chart ZQA, ZQD and ZQF except ZQD and the big old ZQF chart', ['ZQD', 'ZQF']],
    ['chart ZQA, ZQD and ZQF except um... ZQF', ['ZQF']],
  ]
  // dropped, asked about, or — when the plan is asked and so writes nothing — set aside by the reader (dropped once answered)
  const safe = (sx, t, plan, S) => sx.dropped.includes(S) || sx.unread.includes(S) || (sx.unread.length > 0 && symbolsSetAside(t, plan).has(S))
  it.each(PROBE)('AUDIT-2 probe %j (plan ZQA, ZQD, ZQF): %j each dropped or asked, never charted silently; ZQA charted', (t, out) => {
    const sx = excludedSymbolPlan(addCharts(['ZQA', 'ZQD', 'ZQF']), [t])
    for (const S of out) expect(safe(sx, t, ['ZQA', 'ZQD', 'ZQF'], S), `${S} ${JSON.stringify(sx)}`).toBe(true)
    expect([...sx.dropped, ...sx.unread]).not.toContain('ZQA')
  })
  it('the other AUDIT\'s rows (plan ZQA, ZQD): "except ZQC; oh and ZQD too I guess" and "except the top-right one and ZQD" ASK ZQD', () => {
    for (const t of ['chart ZQA and ZQD except ZQC; oh and ZQD too I guess', 'chart ZQA except the top-right one and ZQD']) expect(excludedSymbolPlan(addCharts(['ZQA', 'ZQD']), [t]).unread, t).toEqual(['ZQD'])
    expect(excludedSymbolPlan(addCharts(['ZQA', 'ZQD']), ['chart ZQA and ZQD but not ZQB - zqd either']).unread).toEqual(['ZQD'])
    expect(excludedSymbolPlan(addCharts(['ZQA', 'ZQD']), ['chart ZQA and ZQD except ZQB, um, ZQD'])).toMatchObject({ dropped: ['ZQD'], unread: [] })
  })
  it('the two target cases hold: a position exclusion\'s replacement and a chart left out of a quantified set are accounted for', () => {
    expect(excludedSymbolPlan(addCharts(['ZQA', 'ZQD']), ['replace every chart except the top-right one with ZQD'])).toMatchObject({ dropped: [], unread: [] })
    expect(excludedSymbolPlan(addCharts(['ZQA', 'ZQD']), ['open ZQA and ZQD charts with the 9 ema on every chart except the ZQD one'])).toMatchObject({ dropped: [], unread: [] })
    expect(excludedSymbolPlan(addCharts(['ZQA', 'ZQD', 'ZQF']), ['open ZQA and ZQD on every chart except ZQF']).dropped).toEqual(['ZQF'])
  })
  // (AUDIT-1 P1: only THE replacement occurrence right after with / to / into is accounted for — a plan symbol later in the tail is asked)
  it('only the replacement itself is accounted for: "…with AMD … oh and ZQF too" still asks ZQF', () => {
    expect(excludedSymbolPlan(addCharts(['AMD', 'ZQF']), ['replace every chart except the top-right one with AMD … oh and ZQF too']).unread).toEqual(['ZQF'])
  })
  // (AUDIT-1 B3: a $-marked replacement is the same occurrence as the bare one)
  it('"…with $AMD" is accounted for like "…with AMD": nothing asked', () => {
    expect(excludedSymbolPlan(addCharts(['AMD']), ['replace every chart except the top-right one with $AMD'])).toMatchObject({ dropped: [], unread: [] })
  })
  // (AUDIT-1 Y7: in the reader's near window only and / or / nor between two items is a separator — a lowercase stop word the plan
  //  writes anywhere else in the object is asked)
  it('a lowercase "a" the plan writes between two items is ASKED; "or" there is a separator, not asked', () => {
    expect(near('chart ZQF and A but not zqf a zqg', ['A', 'ZQF'])).toContain('A')
    expect(excludedSymbolPlan(addCharts(['A', 'ZQF']), ['chart ZQF and A but not zqf a zqg']).unread).toContain('A')
    expect(near('chart OR and ZQD but not zqf or zqg', ['OR', 'ZQD'])).not.toContain('OR')
    expect(excludedSymbolPlan(addCharts(['OR', 'ZQD']), ['chart OR and ZQD but not zqf or zqg']).unread).not.toContain('OR')
  })
  // (AUDIT survivor on a600ebbea4: only the occurrence IN the cue's own object is accounted for — the same symbol named again past
  //  the object, in the same tail, is ASKED)
  it.each([
    'open ZQA and ZQD with the 9 ema on every chart except the ZQD one. Actually the ZQD chart I don\'t want at all',
    'open ZQA and ZQD with the 9 ema on every chart except the ZQD one; and ZQD itself, leave it out',
  ])('a quantified-set chart named AGAIN past the cue\'s object is asked: %j', (t) => {
    expect(excludedSymbolPlan(addCharts(['ZQA', 'ZQD']), [t]).unread).toEqual(['ZQD'])
  })
  it('the resolved-reference gate asks too', () => {
    const sx = excludedFromResolved(addCharts(['ZQD', 'ZQF']), ['chart ZQD and ZQF except the big old ZQF chart'], () => true)
    expect(sx.unread).toEqual(['ZQF'])
  })
  // AUDIT-2 NO-GO on ec42f738fa: a cue with NO object before its clause break ("except, honestly, …") reads on to the sentence end
  const EMPTY = ['chart ZQD and ZQF except, honestly, the ZQF chart', 'chart ZQD and ZQF but not, like, ZQF', 'chart ZQD and ZQF except - you know - ZQF', 'chart ZQD and ZQF except — honestly — ZQF chart', 'chart ZQD and ZQF except, honestly, zqf', 'chart ZQD and ZQF except—honestly—ZQF chart']
  it.each(EMPTY)('%j: an empty object before the break — ZQF set aside or asked, never written', (t) => {
    const sx = excludedSymbolPlan(addCharts(['ZQD', 'ZQF']), [t])
    expect(sx.unread.includes('ZQF') || sx.dropped.includes('ZQF'), JSON.stringify(sx)).toBe(true)
  })
  it.each(EMPTY)('%j on a plan that does not write ZQF, and without a plan: nothing asked, nothing set aside', (t) => {
    const sx = excludedSymbolPlan(addCharts(['ZQD', 'ZQG']), [t])
    expect(sx.unread).toEqual([]); expect(sx.dropped).toEqual([]); expect(aside(t)).not.toContain('ZQF')
  })
  it('B2 (the cue after the symbols) still asks nothing: "chart NOR and ZQA, but neither ZQD nor ZQF"', () => {
    expect(excludedSymbolPlan(addCharts(['NOR', 'ZQA']), ['chart NOR and ZQA, but neither ZQD nor ZQF'])).toMatchObject({ unread: [], dropped: [] })
  })
  // AUDIT-2 NO-GO on 4cab50315e: BREAK-INDEPENDENT — a cue whose object is empty at ANY break reads on to the end of the message
  const BREAKS = [';', '.', '...', '!', '?', '\n', ',', ':', ' -', '—', ')']
  const AT_BREAK = BREAKS.flatMap(b => ['except', 'but not'].flatMap(c => [`${c}${b} ZQF`, `${c} ${b} ZQF`, `${c}${b}ZQF`, `${c}${b} the ZQF chart`]))
    .map(o => `chart ZQD and ZQF ${o}`)
  it(`${AT_BREAK.length} empty objects at every break, spaced and unspaced: ZQF set aside or asked, never written`, () => {
    const bad = AT_BREAK.filter(t => { const sx = excludedSymbolPlan(addCharts(['ZQD', 'ZQF']), [t]); return !sx.unread.includes('ZQF') && !sx.dropped.includes('ZQF') })
    expect(bad).toEqual([])
  })
  it(`the same ${AT_BREAK.length} on a plan that does not write ZQF, and without a plan: nothing asked, nothing set aside`, () => {
    // (no plan: only "except<newline>ZQF" names ZQF as the cue's own item — whitespace, not a break — and sets it aside, as "except ZQF")
    const bad = AT_BREAK.filter(t => { const sx = excludedSymbolPlan(addCharts(['ZQD', 'ZQG']), [t]); return sx.unread.length || sx.dropped.length || (aside(t).includes('ZQF') && !/(?:except|not)\s+ZQF/.test(t)) })
    expect(bad).toEqual([])
  })
  it('an empty object reads to the END OF THE MESSAGE, past every later break', () => {
    expect(excludedSymbolPlan(addCharts(['ZQD', 'ZQF']), ['chart ZQD and ZQF except. Well. Hmm; ok!\nthe ZQF one']).unread).toEqual(['ZQF'])
  })
  it('a dotted ticker is not a break: "except BRK.B" still sets BRK.B aside', () => {
    expect(excludedSymbolPlan(addCharts(['ZQD', 'BRK.B']), ['chart ZQD and BRK.B except BRK.B'])).toMatchObject({ unread: [], dropped: ['BRK.B'] })
    // (and the backstop reads it whole: a phrasing the reader misses still asks about BRK.B)
    expect(excludedSymbolPlan(addCharts(['ZQD', 'BRK.B']), ['chart ZQD and BRK.B except the big old BRK.B chart']).unread).toEqual(['BRK.B'])
  })
  // AUDIT-2 FINAL RULE on 6225a58eb0: the backstop reads the WHOLE tail after EVERY cue, to the end of the message, in any case — a
  // filler before a break ("except um... ZQF") no longer hides the symbol; a dotted form right after a cue word ("except.FB") is the cue
  const FILLERS = ['um', 'uh', 'the', 'like', 'well']
  const FILLED = FILLERS.flatMap(f => BREAKS.flatMap(b => ['except', 'but not'].flatMap(c => [`${c} ${f}${b} ZQF`, `${c} ${f}${b}ZQF`, `${c} ${f}${b} zqf chart`])))
    .map(o => `chart ZQD and ZQF ${o}`)
  it(`${FILLED.length} fillers before every break: ZQF set aside or asked, never written`, () => {
    const bad = FILLED.filter(t => { const sx = excludedSymbolPlan(addCharts(['ZQD', 'ZQF']), [t]); return !sx.unread.includes('ZQF') && !sx.dropped.includes('ZQF') })
    expect(bad).toEqual([])
  })
  it(`the same ${FILLED.length} on a plan that does not write ZQF: silent; without a plan nothing is set aside`, () => {
    // (no plan: "except um, ZQF" is the precise reader's own comma list, as "except um, ZQF" always was — not a backstop reading)
    const bad = FILLED.filter(t => { const sx = excludedSymbolPlan(addCharts(['ZQD', 'ZQG']), [t]); return sx.unread.length || sx.dropped.length || (aside(t).includes('ZQF') && !/,/.test(t)) })
    expect(bad).toEqual([])
  })
  it('AUDIT-2 rows: "except um... ZQF", "except the... ZQF chart", "except uh; zqf" ask; "except.FB" is the cue (FB asked or set aside)', () => {
    for (const t of ['chart ZQD and ZQF except um... ZQF', 'chart ZQD and ZQF except the... ZQF chart', 'chart ZQD and ZQF except uh; zqf']) expect(excludedSymbolPlan(addCharts(['ZQD', 'ZQF']), [t]).unread, t).toEqual(['ZQF'])
    const fb = excludedSymbolPlan(addCharts(['ZQD', 'FB']), ['chart ZQD and FB except.FB'])
    expect(fb.unread.includes('FB') || fb.dropped.includes('FB'), JSON.stringify(fb)).toBe(true)
  })
  it('the cost is extra questions only: B, B3 and "except the weekly; ZQF on daily" ASK', () => {
    for (const t of ['neither ZQD nor ZQF, chart NOR and ZQA', 'neither ZQD nor ZQF. chart NOR and ZQA']) expect(excludedSymbolPlan(addCharts(['NOR', 'ZQA']), [t]).unread.sort(), t).toEqual(['NOR', 'ZQA'])
    expect(excludedSymbolPlan(addCharts(['ZQD', 'ZQF']), ['chart ZQD and ZQF except the weekly; ZQF on daily']).unread).toEqual(['ZQF'])
  })
  // a cue that EXCLUDES A CHART is resolved: its replacement symbol is never asked about — crossed with fillers and breaks after it
  const REPLACE = ['replace every chart except the top-right one with AMD', 'replace all of them except the top-right chart with AMD', 'replace every chart other than the top-right one with AMD']
  const AFTER = ['', '.', '; um, thanks', '... well', '! like that', '\nuh ok', ', the', ' - like, now']
  const REPLACED = REPLACE.flatMap(r => AFTER.map(a => `${r}${a}`))
  it(`${REPLACED.length} chart exclusions with a replacement symbol (× fillers / breaks after): the replacement is never asked about`, () => {
    const bad = REPLACED.filter(t => { const sx = excludedSymbolPlan(addCharts(['AMD']), [t]); return sx.unread.length || sx.dropped.length })
    expect(bad).toEqual([])
  })
  it('both hold in one message: the chart exclusion keeps AMD, an unresolved filler cue still asks about ZQF', () => {
    const sx = excludedSymbolPlan(addCharts(['AMD', 'ZQF']), ['replace every chart except the top-right one with AMD, but not um... ZQF'])
    expect(sx.unread).toEqual(['ZQF'])
  })
  // ⛔ THE INVARIANT, asserted directly on EVERY phrase fixture of this file: a symbol the plan writes, named anywhere in any cue's whole
  // tail, ends up DROPPED or ASKED — unless the fixture names that occurrence as accounted for (`ok`: a position exclusion's replacement,
  // a chart left out of a quantified set). The tails are read here with this test's own spacing and token rule.
  const spaced = (t) => t.replace(/(\w)(?=[^\w\s$'’-])/g, '$1 ')
  const inTails = (t, plan) => [...new Set(exclusionTails(spaced(t), plan).flatMap(c => [...c.tail.matchAll(/\$?[A-Za-z][A-Za-z0-9]*(?: ?\.[A-Za-z0-9]{1,2}(?![A-Za-z0-9]))?/g)]
    .map(w => symbolToken(w[0].replace(' ', ''), plan))))].filter(S => plan.includes(S))
  const Q_ROWS = ['every chart', 'all charts', 'all the charts', 'each chart', 'all of them', 'every panel'].flatMap(q => [`open ZQN and ZQM charts with the 9 ema on ${q} except the ZQM one`, `chart ZQN and ZQM, rsi on ${q} but not ZQM's chart`])
  const TABLE = [['chart OR and ZQD but not ZQF or ZQG', ['OR', 'ZQD', 'ZQF']], ['neither ZQD nor ZQF, chart NOR and ZQA', ['NOR', 'ZQA']], ['chart NOR and ZQA, but neither ZQD nor ZQF', ['NOR', 'ZQA', 'ZQD']],
    ['neither ZQD nor ZQF. chart NOR and ZQA', ['NOR', 'ZQA']], ['chart NOR, nor ZQF', ['NOR', 'ZQF']], ['CHART ZQA AND ZQC, NOT ZQD', ['ZQA', 'ZQC', 'ZQD']], ['chart ZQA except maybe ZQD', ['ZQA', 'ZQD']],
    ['chart ZQD and ZQG but not zqg, keep the chart for ZQD', ['ZQD', 'ZQG']], ['chart zqa and zqd except zqf, and put zqd first', ['ZQA', 'ZQD']], ['chart ZQD and ZQF except the weekly; ZQF on daily', ['ZQD', 'ZQF']],
    ['chart ZQD and ZQF except. Well. Hmm; ok!\nthe ZQF one', ['ZQD', 'ZQF']], ['chart ZQD and BRK.B except the big old BRK.B chart', ['ZQD', 'BRK.B']], ['chart ZQD and FB except.FB', ['ZQD', 'FB']],
    ['chart ZQA and ZQD except ZQC; oh and ZQD too I guess', ['ZQA', 'ZQD']], ['chart ZQA except the top-right one and ZQD', ['ZQA', 'ZQD']], ['chart ZQA and ZQD but not ZQB - zqd either', ['ZQA', 'ZQD']],
    ['chart ZQA and ZQD except ZQB, um, ZQD', ['ZQA', 'ZQD']], ['chart ZQD, ZQF and ZQG except the ZQF chart, and the big old ZQG one', ['ZQD', 'ZQF', 'ZQG']]]
  const R6 = ['chart ZQD and ZQF except um... ZQF', 'chart ZQD and ZQF except the... ZQF chart', 'chart ZQD and ZQF except uh; zqf']
  const FIXTURES = [
    ...[...NAMED, ...OPENED, ...MISSED, ...EMPTY, ...AT_BREAK, ...FILLED, ...R6].map(t => [t, ['ZQD', 'ZQF'], []]),
    ...CHAINS.map(t => [t, ['ZQD', 'ZQF', 'ZQG'], []]),
    ...TABLE.map(([t, plan]) => [t, plan, []]),
    ...PROBE.map(([t]) => [t, ['ZQA', 'ZQD', 'ZQF'], []]),
    ...REPLACED.map(t => [t, ['AMD'], ['AMD']]),
    ['replace every chart except the top-right one with AMD, but not um... ZQF', ['AMD', 'ZQF'], ['AMD']],
    ['replace every chart except the top-right one with ZQD', ['ZQA', 'ZQD'], ['ZQD']],
    ...Q_ROWS.map(t => [t, ['ZQN', 'ZQM'], ['ZQM']]),
  ]
  it(`INVARIANT over ${FIXTURES.length} fixtures: no plan symbol in a cue's tail is left neither dropped nor asked, unless accounted for`, () => {
    const bad = FIXTURES.flatMap(([t, plan, ok]) => { const sx = excludedSymbolPlan(addCharts(plan), [t]); return inTails(t, plan).filter(S => !ok.includes(S) && !safe(sx, t, plan, S)).map(S => `${S} in ${JSON.stringify(t)}`) })
    expect(bad).toEqual([])
    expect(FIXTURES.length).toBeGreaterThanOrEqual(1720)
  })
})

// r12 survivors (premutant on 53da172e2b / af662de811): each case pins one boundary of the quantified-set rule (chartRail symRead) or
// of the replacement accounting (symbolExclusion namedInExclusion / chartExcluded). Current behaviour, pinned as is.
describe('quantified set and replacement boundaries (r12)', () => {
  it.each([
    // symRead: only the words BEFORE the quantifier are asked for; the quantifier word itself, even a plan symbol, is not
    ['chart ZQN on ALL charts except the ALL one', ['ZQN', 'ALL'], ['ALL'], [], ['ALL']],
    ['chart ZQN on EACH chart except the EACH one', ['ZQN', 'EACH'], ['EACH'], [], ['EACH']],
    // SYM_QUANT is anchored right before the cue: a quantifier further back does not make the left-out symbol a chart
    ['chart ZQN and ZQM on every chart with the rsi except ZQM', ['ZQN', 'ZQM'], ['ZQM'], [], ['ZQM']],
    ['open ZQN and ZQM on every chart, add the rsi except ZQM', ['ZQN', 'ZQM'], ['ZQM'], [], ['ZQM']],
    // chartExcluded: an UNPLACED object head is no chart excluded, so its replacement is not accounted for (asked)
    ['replace every chart except the daily one with AMD', ['AMD'], [], ['AMD'], []],
    ['replace every chart except the candle one with AMD', ['AMD'], [], ['AMD'], []],
    // "to" and "into" introduce the replacement as "with" does
    ['change every chart except the top-right one to AMD', ['AMD'], [], [], []],
    ['switch every chart except the top-right one into AMD', ['AMD'], [], [], []],
    // the stand-in board is the full 3x3 GRID: positions that need more than one chart still place
    ['replace every chart except the second one with AMD', ['AMD'], [], [], []],
    ['replace every chart except the middle one with AMD', ['AMD'], [], [], []],
    ['replace every chart except the bottom-left one with AMD', ['AMD'], [], [], []],
    ['replace every chart except the left column with AMD', ['AMD'], [], [], []],
  ])('%j (plan %j): set aside %j, asked %j, dropped %j', (t, syms, aside, unread, dropped) => {
    const sx = excludedSymbolPlan(addCharts(syms), [t])
    expect([[...symbolsSetAside(t, syms)], sx.unread, sx.dropped]).toEqual([aside, unread, dropped])
  })
})

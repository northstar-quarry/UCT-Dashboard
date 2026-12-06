// UCT Agent — NL Intent N3, REVISED by backlog #3 option (c) (2026-12-06): the instant path reads ONLY the words as typed.
// A misspelled command is no longer corrected into an instant action: the corrector also rewrites real words it does not
// know ("make it lime" → line), so a guessed reading always goes to the model with full context. The corrector itself
// (nl/lexicon.js correctTypos) still reads typos — routing uses it to ADD groups (routing.js, #4078).
import { describe, it, expect } from 'vitest'
import { registerBuiltins } from './builtins'
import { fastParse } from './fastPath'
import { correctTypos, SHORT_FIXES, lexiconFor } from './nl/lexicon'
import { makeBoard } from './__fixtures__/board'
import corpus from './__fixtures__/nlIntent/corpus.json'

registerBuiltins()
const LISTS = [{ id: 'm1', name: 'Momentum', symbols: ['NVDA', 'AMD'] }, { id: 's1', name: 'Swing', symbols: ['TSLA'] }]
const LAYOUTS = [{ id: 1, name: 'Swing Board', scope: 'user' }, { id: 2, name: 'Day Trading', scope: 'user' }]
const host = () => makeBoard([{ id: 'c1', type: 'chart', x: 0, y: 0, w: 18, h: 20, opts: { tf: 'D' } }], { A: 'NVDA' }, { layouts: { entries: LAYOUTS, boards: {}, active: 1 }, watchlists: LISTS }).host
const parse = (t) => fastParse(t, { host: host() })
const ops = (t) => { const f = parse(t); return f?.kind === 'ops' ? f.ops.map(o => [o.action, o.args]) : f?.kind || null }

describe('a misspelled instant command goes to the model (no instant action on a guessed reading)', () => {
  it.each([
    ['weeky', 'weekly'],
    ['swtich to daily', 'switch to daily'],
    ['swithc to 5 minuts', 'switch to 5 minutes'],
    ['hide volumn', 'hide volume'],
    ['candels', 'candles'],
    ['logarithmic scael', 'logarithmic scale'],
    ['add bolinger bands', 'add bollinger bands'],
    ['what layuot am i on', 'what layout am i on'],
  ])('%s: not instant; the corrector still reads it (for routing)', (text, reads) => {
    expect(parse(text)).toBeNull()
    const lex = lexiconFor(host())
    expect((correctTypos(text, lex) || []).map(v => v.text.toLowerCase())).toContain(reads)
    expect(parse(reads)).not.toBeNull()                              // the words as meant are instant
  })
  it('undo with a typo is not an instant Undo (the model reads it)', () => {
    expect(parse('undo taht')).toBeNull()
    expect(parse('undo that')?.kind).toBe('undo')
  })
  it('an exact command is never "corrected"', () => {
    expect(parse('switch to weekly').corrected).toBeUndefined()
    expect(parse('hide volume').corrected).toBeUndefined()
  })
})

describe('never corrected into something unsafe or wrong', () => {
  it('destructive / confirm / irreversible results are left to the model (which proposes them)', () => {
    expect(parse('remvoe rsi')).toBeNull()                      // indicator.remove is a confirm action
    expect(parse('delte my swing list')).toBeNull()
    expect(parse('reaname swing board to X')).toBeNull()        // layout.rename is a confirm action
  })
  it('approvals are never typo-corrected (a mistyped "yes" never applies a proposal)', () => {
    expect(parse('yse')).toBeNull()
    expect(parse('do itt')).toBeNull()
    expect(parse('cancle')).toBeNull()                          // cancel | candle: two meanings → nothing
  })
  it('tickers are never corrected, and actions that take tickers from the text never run on a correction', () => {
    // (an exact parse may still carry an unknown ticker — the planner's ticker check refuses it; what
    // matters here is that no CORRECTION ever produced or changed a ticker)
    for (const t of ['pull up tsl', 'pull up TSLAA', 'add amdd to momentum', 'chart AMDD', 'add nvdaa to swing']) expect(parse(t)?.corrected).toBeUndefined()
  })
  it('two different readings → no correction (the parser disambiguates; nothing guesses)', () => {
    const lex = { words: new Set(['switch', 'swatch', 'weekly']), symbols: new Set() }
    expect(correctTypos('swotch to weekly', lex).map(v => v.text).sort()).toEqual(['swatch to weekly', 'switch to weekly'])
  })
  it('short words, numbers, pronouns and capitals are left alone', () => {
    const lex = { words: new Set(['add', 'weekly', 'that']), symbols: new Set(['nvda']) }
    expect(correctTypos('ab', lex)).toBeNull()                    // (a short word outside SHORT_FIXES)
    expect(correctTypos('add 2O', lex)).toBeNull()
    expect(correctTypos('add NVDB', lex)).toBeNull()
    expect(correctTypos('add nvda', lex)).toBeNull()
  })
  // ⭐ PHASE 2: the handful of short words traders mistype most ("ad teh 20 ema", "mak it green") — one meaning each;
  // (since option (c) the corrected sentence never runs instantly; the readings still feed routing)
  it('SHORT_FIXES: "ad teh 20 ema" → add the 20 ema; a capitalised AD (a ticker) is never touched', () => {
    const lex = { words: new Set(['add', 'the', 'make', 'green']), symbols: new Set() }
    expect(correctTypos('ad teh 20 ema', lex).map(v => v.text)).toEqual(['add the 20 ema'])
    expect(correctTypos('mak it green', lex).map(v => v.text)).toEqual(['make it green'])
    expect(correctTypos('add AD to Momentum', lex)).toBeNull()
    expect(Object.values(SHORT_FIXES).every(w => /^[a-z]+$/.test(w))).toBe(true)
    expect(parse('ad teh 20 ema')).toBeNull()                       // option (c): the model reads it, not the instant path
  })
  it('across the whole 192-case corpus, a correction never changes what an exactly-parsed request does, and never fires on a request meant for the model or a question', () => {
    const misfires = []
    for (const c of corpus.cases) {
      const f = parse(c.text)
      if (!f?.corrected) continue
      if (c.expect.ideal !== 'fast' || ['clarify', 'answer', 'unsupported', 'research'].includes(c.expect.kind) && !(c.expect.ops || []).length) misfires.push(`${c.id}: ${c.text}`)
    }
    expect(misfires).toEqual([])
  })
})

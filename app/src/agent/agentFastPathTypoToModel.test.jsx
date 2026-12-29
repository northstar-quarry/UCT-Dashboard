// BACKLOG #3 option (c), 2026-12-06: NO INSTANT ACTION ON A GUESSED READING. The typo corrector rewrites real words it
// does not know into command words ("make it lime" → line, "slow" → show, "chance" → change; 303 real-word pairs measured
// acting through the instant path, C:/w/TYPO-MEASURE-1206). The instant path now reads only the words as typed: a message
// that needed a correction goes to the model with full context (the model decides "make it lime"); an exact command stays
// instant with no model turn; a genuine misspelling is one model turn, and the model's plan runs.
// Real panel (panelHarness), scripted model.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { cleanup } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, ONE, MODEL_SENTINEL } from './testing/panelHarness'
import { _resetAgentConfig } from './agentClient'
import { fastParse } from './fastPath'
import { inflectionReadings } from './nl/lexicon'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()

let p
beforeEach(() => { _resetAgentConfig(); p = setupPanel() })
afterEach(() => { vi.restoreAllMocks(); cleanup() })
const opts = (board) => board.state.widgets.find(w => w.id === 'c')?.opts || {}

// a real word the corrector rewrote into a command word, in a sentence the instant path read as an action on master
const REAL_WORD_PAIRS = [
  ['lime → line', 'switch to a lime chart'],
  ['slow → show', 'slow volume'],
  ['chance → change', 'chance the timeframe to weekly'],
  ['weakly → weekly', 'switch to weakly'],
  ['bake → make', 'bake it candles'],
  ['stale → scale', 'logarithmic stale'],
]

describe('a reading that needed a typo correction is never an instant action', () => {
  for (const [pair, text] of REAL_WORD_PAIRS) {
    it(`${pair}: "${text}" goes to the model; nothing changes on its own`, async () => {
      const { say, board } = p.mount(...ONE())
      const before = JSON.stringify(opts(board))
      const out = await say(text)
      expect(p.turns()).toBeGreaterThanOrEqual(1)                      // the model was asked
      expect(out).toContain(MODEL_SENTINEL)
      expect(JSON.stringify(opts(board))).toBe(before)                  // no instant change (the scripted model only answered)
      expect(p.summaries()).toEqual([])
    }, 20000)
  }

  it('control: an exact instant command is still instant (0 model turns) and runs', async () => {
    const { say, board } = p.mount(...ONE())
    await say('switch to weekly')
    expect(p.turns()).toBe(0)
    expect(opts(board).tf).toBe('W')
  }, 20000)

  it('a genuine misspelling is one model turn, and the model\'s plan runs', async () => {
    const { say, board } = p.mount(...ONE())
    p.st.envelopes.push((b) => p.env('apply', [{ action: 'chart.setTimeframe', target: b.context.charts[0].ref, args: { timeframe: 'W' } }], ''))
    await say('swtich to weekly')
    expect(p.turns()).toBe(1)
    expect(p.lastTurnBody().message).toBe('swtich to weekly')             // the member's own words reach the model
    expect(opts(board).tf).toBe('W')
  }, 20000)

  it('an INFLECTION reading still acts instantly: "add the 9 and 20 EMAs" (no model turn)', async () => {
    const { say } = p.mount(...ONE())
    await say('add the 9 and 20 EMAs')
    expect(p.turns()).toBe(0)
    expect(p.summaries().length).toBeGreaterThan(0)
  }, 20000)

  // AUDIT Y5: the typed word must START with the corrected word — a misspelling inside a word that already ends in "s"
  // ("canddles" → candles, "bandds" → bands) leaves an "s" after the corrected word's length, and is no inflection
  it('a MISSPELLED plural ("switch to canddles", "add bollinger bandds") goes to the model; nothing changes on its own', async () => {
    const { say, board } = p.mount(...ONE())
    expect(fastParse('switch to canddles', { host: board.host })).toBeNull()
    expect(fastParse('add bollinger bandds', { host: board.host })).toBeNull()
    expect(fastParse('switch to candles', { host: board.host })?.kind).toBe('ops')      // control: the exact form is instant
    const before = JSON.stringify(opts(board))
    const out = await say('switch to canddles')
    expect(p.turns()).toBe(1)
    expect(out).toContain(MODEL_SENTINEL)
    expect(JSON.stringify(opts(board))).toBe(before)
    expect(p.summaries()).toEqual([])
    expect(inflectionReadings([{ text: '', changes: [{ from: 'canddles', to: 'candles' }] }])).toBeNull()
  }, 20000)

  it('a plural reads exactly as its singular would ("show volumes", "log scales"); "lines" is itself a known word (never corrected, as on master)', () => {
    const { board } = p.mount(...ONE())
    const read = (t) => fastParse(t, { host: board.host })
    for (const [plural, singular, from, to] of [['show volumes', 'show volume', 'volumes', 'volume'], ['log scales', 'log scale', 'scales', 'scale']]) {
      expect(read(singular)?.kind, singular).toBe('ops')
      expect(read(plural)?.ops, plural).toEqual(read(singular).ops)
      expect(read(plural).corrected).toEqual([{ from, to }])
    }
    expect(read('switch to line')?.kind).toBe('ops')
    expect(read('switch to lines')).toBeNull()                      // "lines" is in the lexicon: no correction, the model reads it
  })

  it('the existing safety guard still holds on the inflection path: a plural read into a confirm action is not instant', () => {
    const { board } = p.mount(...ONE())
    const read = (t) => fastParse(t, { host: board.host })
    expect(read('remove rsi')?.ops?.[0]?.action).toBe('indicator.remove')   // exact: read (a confirm action: proposed)
    expect(read('remove rsis')).toBeNull()                                    // via an inflection: a confirm action is never a guess
    expect(read('remove the volumes')?.ops?.[0]?.action).toBe('volume.setState')   // local + reversible: the plural reads
  })

  it('a plural is never read as its singular when the typed word is itself something UCT knows (word, board ticker, capitals)', () => {
    // the corrector only ever touches a token that is NOT a lexicon word, NOT a symbol on the board and NOT typed in capitals
    // in a lowercase sentence (nl/lexicon.js correctTypos); the inflection rule inherits all three
    const { board } = p.mount(...ONE())
    const read = (t) => fastParse(t, { host: board.host })
    expect(read('switch to lines')).toBeNull()                              // "lines" is a lexicon word: never "line"
    expect(read('add the 21 emas')?.corrected).toEqual([{ from: 'emas', to: 'ema' }])   // the control: lowercase plural reads
    expect(read('add the 21 EMAS')).toBeNull()                              // capitals in a lowercase sentence: a ticker
    cleanup()
    const onSym = setupPanel().mount(...ONE('EMAS'))                        // a board whose chart shows the symbol EMAS
    expect(fastParse('add the 21 emas', { host: onSym.board.host })).toBeNull()        // a symbol on the board: never "ema"
  })

  it('unit: inflectionReadings keeps only readings whose every change is word + s / es', () => {
    const v = (...changes) => ({ text: '', changes })
    expect(inflectionReadings([v({ from: 'EMAs', to: 'ema' })])).toHaveLength(1)
    expect(inflectionReadings([v({ from: 'statuses', to: 'status' })])).toHaveLength(1)
    expect(inflectionReadings([v({ from: 'lime', to: 'line' })])).toBeNull()
    expect(inflectionReadings([v({ from: 'weeky', to: 'weekly' })])).toBeNull()
    expect(inflectionReadings([v({ from: 'emas', to: 'ema' }, { from: 'slow', to: 'show' })])).toBeNull()   // every change
    expect(inflectionReadings([v({ from: 'emas', to: 'ema' }), v({ from: 'emas', to: 'emma' })])).toHaveLength(1)
    expect(inflectionReadings(null)).toBeNull()
  })
})

describe('the conversation reader follows the same rule (a follow-up on the indicator just added)', () => {
  const followUp = async () => {
    const m = p.mount(...ONE())
    await m.say('add the 21 ema')
    expect(p.turns()).toBe(0)
    return m
  }
  it('a real word rewritten into the follow-up verb ("bake it orange") goes to the model', async () => {
    const { say } = await followUp()
    const n = p.summaries().length
    const out = await say('bake it orange')
    expect(p.turns()).toBeGreaterThanOrEqual(1)
    expect(out).toContain(MODEL_SENTINEL)
    expect(p.summaries().length).toBe(n)
  }, 20000)
  it('a genuine misspelling ("maek it orange") goes to the model', async () => {
    const { say } = await followUp()
    await say('maek it orange')
    expect(p.turns()).toBeGreaterThanOrEqual(1)
  }, 20000)
  it('control: the exact follow-up ("make it orange") stays instant', async () => {
    const { say } = await followUp()
    const n = p.summaries().length
    await say('make it orange')
    expect(p.turns()).toBe(0)
    expect(p.summaries().length).toBeGreaterThan(n)
  }, 20000)
})

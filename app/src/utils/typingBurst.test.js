// @vitest-environment node
// (2026-12-19, switch lever A + lever 4) THE TYPING BURST (./typingBurst):
//   TB1 a burst starts with the first non-empty text, goes on with each text, ends TYPING_BURST_QUIET_MS after the last one
//   TB2 Enter / Escape / Tab / a pointer press end it; another key does not
//   TB3 a symbol's class: typed (the text can become it), prefix (told earlier, the text no longer starts it), other
//   TB4 what waits for the end runs after the end's paint, in order, every one of it; with no burst it runs at once
//   TB5 the counters: work counted only during a burst, by kind x class x lane; the burst that ended is `last`
//   TB6 the bound: a burst ends TYPING_BURST_MAX_MS after it started however long the member types
import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  noteTypingText, noteTypingName, endTypingBurst, typingBurstActive, typingBurstClassOf, typingBurstDefers, typingBurstSuperseded,
  whenTypingBurstOver, typingBurstOver, noteBurstWork, noteBurstDeferred, typingBurstStats, TYPING_BURST_QUIET_MS, TYPING_BURST_MAX_MS,
  __resetTypingBurstForTests,
} from './typingBurst'

let clock = 0
let timers = []
let paints = []
const setT = (fn, ms) => { const t = { fn, at: clock + ms, off: false }; timers.push(t); return t }
const clearT = (t) => { if (t) t.off = true }
const advance = (ms) => {
  const until = clock + ms
  for (;;) {
    const due = timers.filter((t) => !t.off && t.at <= until).sort((a, b) => a.at - b.at)[0]
    if (!due) break
    clock = due.at; due.off = true; due.fn()
  }
  clock = until
}
const paint = () => { for (const fn of paints.splice(0)) fn() }

beforeEach(() => {
  clock = 0; timers = []; paints = []
  __resetTypingBurstForTests({ now: () => clock, setT, clearT, afterPaint: (fn) => { paints.push(fn) } })
})

describe('the typing burst', () => {
  it('TB1 starts with the first text, goes on with each, ends the quiet after the last', () => {
    expect(TYPING_BURST_QUIET_MS).toBe(300)
    noteTypingText('')
    expect(typingBurstActive(), 'an empty search starts nothing').toBe(false)
    noteTypingText('g')
    expect(typingBurstActive()).toBe(true)
    advance(TYPING_BURST_QUIET_MS - 1); noteTypingText('gl')
    advance(TYPING_BURST_QUIET_MS - 1)
    expect(typingBurstActive(), 'each text renews the quiet').toBe(true)
    advance(1)
    expect(typingBurstActive()).toBe(false)
    expect(typingBurstStats().last).toMatchObject({ keys: 2, why: 'quiet' })
  })

  it('TB2 Enter, Escape, Tab and a pointer press end it; a letter does not', () => {
    const listeners = {}
    vi.stubGlobal('window', { addEventListener: (t, fn) => { listeners[t] = fn } })
    try {
      __resetTypingBurstForTests({ now: () => clock, setT, clearT, afterPaint: (fn) => { paints.push(fn) } })
      for (const [type, key, why] of [['keydown', 'Enter', 'enter'], ['keydown', 'Escape', 'escape'], ['keydown', 'Tab', 'tab'], ['pointerdown', null, 'pointer']]) {
        noteTypingText('aapl')
        listeners.keydown({ type: 'keydown', key: 'L' })
        expect(typingBurstActive(), 'a letter goes on').toBe(true)
        listeners[type]({ type, key })
        expect(typingBurstActive(), why).toBe(false)
        expect(typingBurstStats().last.why).toBe(why)
      }
    } finally { vi.unstubAllGlobals() }
  })

  it('TB3 typed / prefix / other, and null with no burst', () => {
    expect(typingBurstClassOf('GLD')).toBe(null)
    expect(typingBurstDefers('GLD'), 'no burst: nothing waits').toBe(false)
    noteTypingText('g'); noteTypingName('G')
    noteTypingText('gl'); noteTypingName('GL'); noteTypingName('GLD')
    noteTypingText('gld')
    expect(typingBurstClassOf('GLD')).toBe('typed')
    expect(typingBurstClassOf('GLDM'), 'the text can still become it').toBe('typed')
    expect(typingBurstClassOf('GL'), 'told, and GLD no longer starts it').toBe('prefix')
    expect(typingBurstSuperseded('G')).toBe(true)
    expect(typingBurstClassOf('MSFT')).toBe('other')
    expect(typingBurstDefers('GLD')).toBe(false)
    expect(typingBurstDefers('GL')).toBe(true)
    expect(typingBurstDefers('MSFT')).toBe(true)
    noteTypingText('gl')                                       // Backspace: GL is what the text can become again
    expect(typingBurstClassOf('GL')).toBe('typed')
  })

  it('TB4 what waits runs after the end\'s paint, in order, every one; with no burst at once', async () => {
    const log = []
    whenTypingBurstOver(() => log.push('none'))
    expect(log, 'no burst: at once').toEqual(['none'])
    noteTypingText('nv')
    whenTypingBurstOver(() => log.push(1))
    const cancel = whenTypingBurstOver(() => log.push('cancelled'))
    whenTypingBurstOver(() => { throw new Error('one waiter') })
    const p = typingBurstOver().then(() => log.push('promise'))
    whenTypingBurstOver(() => log.push(2))
    cancel()
    endTypingBurst('enter')
    expect(log, 'nothing before the paint').toEqual(['none'])
    paint()
    await p
    expect(log).toEqual(['none', 1, 2, 'promise'])
  })

  it('TB5 counted only during a burst, by kind x class x lane; the ended burst is `last`', () => {
    noteBurstWork('server', 'MSFT', 5)
    noteTypingText('gl'); noteTypingName('GL')
    noteTypingText('gld')
    noteBurstWork('server', 'MSFT', 5)
    noteBurstWork('server', 'MSFT', 2.25)
    noteBurstWork('device', 'GLD', 3)
    noteBurstWork('device', 'GL', 4)
    noteBurstWork('server', 'SPY', 6, true)
    noteBurstDeferred('answer'); noteBurstDeferred('read'); noteBurstDeferred('read'); noteBurstDeferred('copy')
    expect(typingBurstStats().last, 'nothing ended yet').toBe(null)
    endTypingBurst('enter')
    const last = typingBurstStats().last
    expect(last.ms).toEqual({ 'server:other:list': 7.3, 'device:typed:typing': 3, 'device:prefix:typing': 4, 'server:other:chart': 6 })
    expect(last.n['server:other:list']).toBe(2)
    expect(last).toMatchObject({ keys: 2, deferredAnswers: 1, heldReads: 2, skippedCopies: 1, why: 'enter' })
    noteBurstWork('server', 'MSFT', 9)
    expect(typingBurstStats().last.ms['server:other:list'], 'after the end: not counted').toBe(7.3)
  })

  it('TB6 a burst ends TYPING_BURST_MAX_MS after it started, however long the member types', () => {
    noteTypingText('a')
    for (let i = 0; i < 40; i++) { advance(200); noteTypingText('a'.repeat((i % 5) + 1)) }
    expect(clock).toBeGreaterThan(TYPING_BURST_MAX_MS)
    expect(typingBurstStats().last?.why).toBe('max')
  })
})

// ASK, the pure half: which stock an exchange is about, and the Terminal's own tools for the same question.
import { describe, expect, it } from 'vitest'
import { FUNCTIONS, isCode } from '../functions'
import { askedStock, toolsForQuestion } from './askModel'
import { toolGroups } from './toolsModel'

const groups = toolGroups({ auth: { loading: true } })
const commands = (q, answer = '') => toolsForQuestion(groups, { q, answer }).map((t) => t.command)

describe('askedStock', () => {
  it('reads the stock the question names, then the one the answer keeps coming back to', () => {
    expect(askedStock({ q: 'why is $AMD down', answer: '[Nvidia]($NVDA) and $NVDA' })).toBe('AMD')
    expect(askedStock({ q: 'How much does NVDA move on earnings', answer: '[Nvidia]($NVDA) moves 5%; $AMD, $AMD and $AMD follow' })).toBe('NVDA')
    expect(askedStock({ q: 'how is palantir doing', answer: '[Palantir]($PLTR) is up; $PLTR beat, unlike $SNOW' })).toBe('PLTR')
  })
  it('a list of stocks, an unmarked capital word and an empty exchange are about none', () => {
    expect(askedStock({ q: 'highest short interest', answer: '$WOLF, $ONDS, $BTDR and $SOUN' })).toBeNull()
    expect(askedStock({ q: 'what did the CPI do', answer: 'Inflation cooled.' })).toBeNull()
    expect(askedStock()).toBeNull()
  })
})

describe('toolsForQuestion', () => {
  it('names the tools that show the same thing, for the stock asked about', () => {
    expect(commands('How much does $NVDA usually move on earnings?')).toEqual(expect.arrayContaining(['NVDA ERX', 'NVDA EXMV']))
    expect(commands('What is the market cap of $PLTR today?')[0]).toBe('PLTR CAP')
    expect(commands('Which stocks have the highest short interest right now?')[0]).toBe('SHRTS')
    expect(commands('What was the market breadth like today?')[0]).toBe('BRD')
  })
  it('never offers a tool about one stock when no one stock was asked about, and says nothing rather than guess', () => {
    const one = new Set(FUNCTIONS.filter((f) => !f.market).map((f) => f.code))
    for (const q of ['short interest', 'analysts', 'market cap', 'margins and valuation']) expect(commands(q).filter((c) => one.has(c))).toEqual([])
    expect(commands('tell me a joke')).toEqual([])
    expect(toolsForQuestion([], { q: 'short interest' })).toEqual([])
  })
  it('every tool it can name is a real function, and never itself', () => {
    for (const q of ['why is $AMD down today', 'inflation and interest rates', 'dark pool gamma for $SPY', 'what moved the market today', 'bitcoin']) {
      const got = toolsForQuestion(groups, { q })
      expect(got.length, q).toBeGreaterThan(0)
      expect(got.length).toBeLessThanOrEqual(3)
      for (const t of got) { expect(isCode(t.code)).toBe(true); expect(t.code).not.toBe('ASK') }
    }
  })
})

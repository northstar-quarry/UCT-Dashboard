// app/src/components/chart/builder/authoring/codePaste.test.js
// ⭐ C (2026-11-25): the browser's mirror of the code-paste import door. It reads the SAME cases as the server's
// detector (tests/fixtures/authoring/code_paste_cases.json), so the composer's count and the server's door agree on
// what is pasted code; and pasted code is counted against the import cap, never cut.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { codeKindOf, foreignLanguageOf, pasteMaxChars, IMPORT_MAX_CHARS, JS_PASTE_MAX_CHARS, MIN_CODE_STATEMENTS, DEEPVUE, UCT_JS, PINE, FOREIGN } from './codePaste'
import { messageLengthNote, converseBody, jsScriptOf, CONVERSE_LIMITS } from './converseClient'
import { MAX_SOURCE_CHARS } from '../../engine/jsLane/jsRun.js'
import { newAuthoringState } from './authoringState'

const here = dirname(fileURLToPath(import.meta.url))
const CASES = JSON.parse(readFileSync(join(here, '../../../../../../tests/fixtures/authoring/code_paste_cases.json'), 'utf8')).cases

const paste = (chars) => {
  const head = "globalThis.indicator = {\n  name: 'Wide',\n  params: {},\n  outputs: { r: { type: 'line' } },\n  compute(bar) {\n"
  const tail = "    return { r: bar.ta.highest('high', 10) };\n  },\n};"
  const pad = '    const unused = 0;\n'
  let body = ''
  while (head.length + body.length + pad.length + tail.length <= chars) body += pad
  return (head + body + tail).padEnd(chars, ' ')
}

describe('the mirror reads the shared cases', () => {
  for (const c of CASES) {
    it(`${c.kind}: ${c.text.slice(0, 30).replace(/\n/g, ' ')}`, () => expect(codeKindOf(c.text)).toBe(c.kind))
  }
  it('CONTROL: the cases hold every kind and chat', () => {
    expect(new Set(CASES.map((c) => c.kind))).toEqual(new Set(['deepvue', 'uct-js', 'pine', 'foreign', null]))
  })
})

// ⭐⭐ (2026-12-22) a script written for another charting platform is code too (the server's `code_paste.FOREIGN`)
describe('a script of another charting platform is pasted code', () => {
  const foreign = CASES.filter((c) => c.kind === FOREIGN)
  it('each is read as its own language, two or more of each', () => {
    for (const c of foreign) expect(foreignLanguageOf(c.text), c.text.slice(0, 40)).toBe(c.language)
    const count = {}
    for (const c of foreign) count[c.language] = (count[c.language] || 0) + 1
    expect(Object.keys(count).sort()).toEqual(['afl', 'easylanguage', 'mql', 'ninjascript', 'probuilder', 'thinkscript'])
    expect(Math.min(...Object.values(count))).toBeGreaterThanOrEqual(2)
  })
  it('CONTROL: no other case is read as one, and the cases hold chat that names the platforms', () => {
    for (const c of CASES.filter((x) => x.kind !== FOREIGN)) expect(foreignLanguageOf(c.text), c.text.slice(0, 40)).toBeNull()
    expect(CASES.filter((c) => c.kind === null && /thinkorswim|TradeStation|AmiBroker/.test(c.text)).length).toBeGreaterThanOrEqual(4)
  })
  it('it is counted against the cap of a paste a writer rewrites, never the chat limit', () => {
    const long = `${foreign[0].text}\n${'def pad = close;\n'.repeat(140)}`
    expect(long.length).toBeGreaterThan(CONVERSE_LIMITS.maxMessage)
    expect(codeKindOf(long)).toBe(FOREIGN)
    expect(pasteMaxChars(FOREIGN)).toBe(IMPORT_MAX_CHARS)
    expect(messageLengthNote(long)).toEqual({ over: false, text: `${long.length.toLocaleString('en-US')} of 24,000 characters of pasted code` })
  })
  it('a 60,000 character message is read in under 50 ms, whatever its shape', () => {
    const n = JS_PASTE_MAX_CHARS
    const hard = [
      `input x = ${' '.repeat(n)}\ndef a = 1;\nplot b = 2;`, `def a = 1;\nplot b = 2;\n${'next bar at '.repeat(n / 12)}`,
      `a = 1;\nb = 2;\nPlot(${'color '.repeat(n / 6)}`, `a = 1;\nb = 2;\nreturn ${'as '.repeat(n / 3)}`,
      `a = 1;\nb = 2;\n${'Average[ '.repeat(n / 9)}`, `${'input a = 1;\n'.repeat(n / 13)}`, `a=1;\nb=2;\nc=3;${'\n'.repeat(n)}x=1;`,
    ]
    for (const text of hard) codeKindOf(text)
    for (const text of hard) {
      let best = Infinity
      for (let i = 0; i < 3; i += 1) {
        const started = performance.now()
        codeKindOf(text)
        best = Math.min(best, performance.now() - started)
      }
      expect(best, text.slice(0, 40)).toBeLessThan(50)
    }
  })
})

describe('pasted code is counted against the import cap, and sent whole', () => {
  it('a 3,262 character Deepvue paste is counted against the import cap, not the chat limit', () => {
    const p = paste(3262)
    expect(p.length).toBe(3262)
    expect(codeKindOf(p)).toBe(DEEPVUE)
    expect(messageLengthNote(p)).toEqual({ over: false, text: `3,262 of ${JS_PASTE_MAX_CHARS.toLocaleString('en-US')} characters of pasted code` })
  })
  it('over its cap a JavaScript paste is an alert in the member words', () => {
    const p = paste(JS_PASTE_MAX_CHARS + 10)
    expect(messageLengthNote(p)).toEqual({ over: true, text: '60,010 characters of pasted code: the limit for pasted code is 60,000. Shorten it by 10 to send it.' })
  })
  it('CONTROL: at its cap it is a count, and it may be sent', () => {
    expect(messageLengthNote(paste(JS_PASTE_MAX_CHARS)).over).toBe(false)
  })
  it('chat over the chat limit is still the chat alert', () => {
    const chat = 'Plot the 20 day average and color it green when it rises. '.repeat(50).slice(0, 2400)
    expect(chat.length).toBe(2400)
    expect(codeKindOf(chat)).toBeNull()
    expect(messageLengthNote(chat)).toEqual({ over: true, text: `2,400 characters: the limit is ${CONVERSE_LIMITS.maxMessage.toLocaleString('en-US')}. Shorten it by 400 to send it.` })
  })
  it('the paste goes out whole', () => {
    const p = paste(3262)
    expect(converseBody({ message: p, state: newAuthoringState() }).message).toBe(p)
  })
})

// ⭐⭐ (2026-12-22) ONE-LINE CODE IS CODE, AND A JAVASCRIPT PASTE MAY BE AS LONG AS THE JAVASCRIPT ENGINE RUNS
const minified = (chars, head = "indicator({name:'Long Sum',pane:'own',inputs:{},outputs:{s:{type:'line'}},compute(bar){let s=0;") => {
  const pad = 's+=bar.close-bar.open;'
  const tail = head.startsWith('globalThis') ? 'return{s:s}}};' : 'return{s:s}}})'
  let body = ''
  while (head.length + body.length + pad.length + tail.length + 4 <= chars) body += pad
  return `${head}${body}/*${'x'.repeat(chars - head.length - body.length - tail.length - 4)}*/${tail}`
}
const OTHER_HEAD = "globalThis.indicator={name:'Long Sum',panel:'pane',params:{},outputs:{s:{type:'line'}},compute(bar){let s=0;"
const pine = (n) => `//@version=5\nindicator("X")\n${'plot(close)\n'.repeat(Math.ceil(n / 12))}`.slice(0, n)

describe('one-line code is code', () => {
  it('a whole program minified onto one line is code at any length', () => {
    for (const n of [200, 2001, 17000, JS_PASTE_MAX_CHARS]) {
      expect(minified(n).length).toBe(n)
      expect(codeKindOf(minified(n))).toBe(UCT_JS)
      expect(codeKindOf(minified(n, OTHER_HEAD))).toBe(DEEPVUE)
    }
  })
  it('the cases hold one-line code of both kinds, and sentences that quote the registration', () => {
    const single = CASES.filter((c) => !c.text.includes('\n'))
    expect(new Set(single.map((c) => c.kind))).toEqual(new Set([DEEPVUE, UCT_JS, null]))
    expect(single.filter((c) => c.kind === null && c.text.includes('globalThis.indicator')).length).toBeGreaterThanOrEqual(3)
    expect(MIN_CODE_STATEMENTS).toBe(4)
  })
  it('the weaker marks keep the five-line rule', () => {
    expect(codeKindOf("const v = bar.ta.sma('close', 20); const w = bar.ta.ema('close', 9); if (v > w) { plot(v); } else { plot(w); }")).toBeNull()
    expect(codeKindOf('//@version=5 indicator("x") a = close b = open plot(a) plot(b)')).toBeNull()
  })
  it('a 60,000 character one-line message is read in under 50 ms, whatever its shape', () => {
    const n = JS_PASTE_MAX_CHARS
    const hard = [
      minified(n), minified(n, OTHER_HEAD), 'plot a moving average; '.repeat(3000).slice(0, n),
      `indicator({a:1};};};}; compute:${' '.repeat(n)}x`,
      `indicator({\na=1;\nb=2;\nc=3;\nd=4;\n compute:${' '.repeat(n)}x`,
      `a=1;\nb=2;\nc=3;\nd=4;\ne=5;${'\n'.repeat(n)}x=1;`,
      `;};};};} compute(${'\n'.repeat(n)}x`,
      `//@version=5\nindicator('x')\na=1\nb=2\nc=3\n${'\t'.repeat(n)}x`,
    ]
    for (const text of hard) codeKindOf(text)                       // (compiled once before it is timed)
    for (const text of hard) {
      let best = Infinity
      for (let i = 0; i < 3; i += 1) {
        const started = performance.now()
        codeKindOf(text)
        best = Math.min(best, performance.now() - started)
      }
      expect(best, text.slice(0, 40)).toBeLessThan(50)
    }
  })
})

describe('each kind of paste meets its own cap', () => {
  it('the JavaScript cap is the JavaScript engine\'s own limit, never a second number', () => {
    expect(JS_PASTE_MAX_CHARS).toBe(MAX_SOURCE_CHARS)
    expect([pasteMaxChars(DEEPVUE), pasteMaxChars(UCT_JS), pasteMaxChars(PINE), pasteMaxChars(null)]).toEqual([MAX_SOURCE_CHARS, MAX_SOURCE_CHARS, IMPORT_MAX_CHARS, IMPORT_MAX_CHARS])
    expect(IMPORT_MAX_CHARS).toBeLessThan(JS_PASTE_MAX_CHARS)
  })
  it('a JavaScript paste past the script limit is counted against the engine limit, and says it can only be opened as written', () => {
    expect(messageLengthNote(minified(IMPORT_MAX_CHARS))).toEqual({ over: false, text: '24,000 of 60,000 characters of pasted code' })
    expect(messageLengthNote(minified(32410))).toEqual({ over: false, text: '32,410 of 60,000 characters of pasted code. Over 24,000 it can only be opened exactly as written: paste it on its own, with no other words.' })
    expect(messageLengthNote(minified(59999, OTHER_HEAD)).over).toBe(false)
    expect(messageLengthNote(minified(60001, OTHER_HEAD))).toEqual({ over: true, text: '60,001 characters of pasted code: the limit for pasted code is 60,000. Shorten it by 1 to send it.' })
  })
  it('a Pine paste keeps the script limit', () => {
    expect(codeKindOf(pine(24001))).toBe(PINE)
    expect(messageLengthNote(pine(24000))).toEqual({ over: false, text: '24,000 of 24,000 characters of pasted code' })
    expect(messageLengthNote(pine(24001))).toEqual({ over: true, text: '24,001 characters of pasted code: the limit for pasted code is 24,000. Shorten it by 1 to send it.' })
  })
  it('a JavaScript answer as long as the engine runs is kept by the window; a longer one is not', () => {
    const answer = (n) => ({ turn: 'js', script: { source: minified(n), name: 'Long Sum' } })
    expect(jsScriptOf(answer(59999)).script.source.length).toBe(59999)
    expect(jsScriptOf(answer(IMPORT_MAX_CHARS + 1)).script.source.length).toBe(IMPORT_MAX_CHARS + 1)
    expect(jsScriptOf(answer(60000)).script.source.length).toBe(60000)
    expect(jsScriptOf(answer(60001))).toEqual({})
  })
  it('the words name no other product', () => {
    expect(`${messageLengthNote(minified(32410)).text} ${messageLengthNote(minified(60001)).text}`.toLowerCase()).not.toMatch(/deepvue|tradingview/)
  })
})

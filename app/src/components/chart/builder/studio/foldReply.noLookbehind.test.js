// (2026-12-22) foldReply's "what it leaves out" test was one pattern with a lookbehind: `(?<!\bnot )\bonly\b`. A
// lookbehind in a regex literal is a syntax error for the whole chunk on iOS before 16.4, and it turned the master
// deploy gate red (agent/agentNoLookbehindStrings.test.js). It is written out without one now; this holds the
// written-out form EQUAL to the pattern it replaced, on a corpus that walks every branch.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { leavesOut, isCaveat } from './foldReply'

// The pattern as it shipped, built from a string so THIS file carries no lookbehind literal either.
const ORIGINAL = new RegExp(
  "^[^,;:(]{0,70}?(?:\\b(?:(?:does|do|did|is|are|was|were|will|has|have) not|(?:does|do|did|is|are|was|were|wo|has|have)n['’]t|never|no longer)\\b|"
  + '(?' + '<!\\bnot )\\bonly\\b)', 'i')

const HEADS = ['', 'It ', 'This ', 'The line ', 'A wick alone ', 'It is drawn ', 'Not ', 'It is not ', 'We not ', 'knot ', 'NOT ', 'It does ',
  'x'.repeat(60) + ' ', 'x'.repeat(66) + ' ', 'x'.repeat(69) + ' ', 'x'.repeat(70) + ' ', 'x'.repeat(75) + ' ']
const WORDS = ['only', 'Only', 'ONLY', 'not only', 'Not only', 'not  only', 'not\nonly', 'lonely', 'onlyx', 'only.', 'does not', "doesn't", 'doesn’t',
  'won’t', "wasn't", 'never', 'no longer', 'will not', 'nevermore', 'has not only', 'only not', 'draws', 'is nothing']
const TAILS = ['', ' on daily charts.', ', only then.', '; it never counts.', ': only once.', ' (only on 5m)', ' and only here, never there']

describe('foldReply: "what it leaves out" without a lookbehind', () => {
  it('answers exactly as the pattern it replaced, on every combination of the corpus', () => {
    const differ = []
    let n = 0
    for (const h of HEADS) for (const w of WORDS) for (const t of TAILS) {
      const s = `${h}${w}${t}`
      n++
      if (leavesOut(s) !== ORIGINAL.test(s)) differ.push(s)
    }
    expect(n).toBeGreaterThan(2000)
    expect(differ, 'the written-out test and the original pattern disagree').toEqual([])
  })
  it('the corpus reaches both answers and the "not only" case (it can tell them apart)', () => {
    expect(leavesOut('It only draws on daily charts.')).toBe(true)
    expect(leavesOut('It not only draws lines.')).toBe(false)
    expect(leavesOut('It not only draws lines and only then.')).toBe(true)      // a later "only" still counts
    expect(leavesOut('It does not repaint.')).toBe(true)
    expect(leavesOut('It draws a line, and only then a label.')).toBe(false)     // after the first comma
    expect(leavesOut(`${'x'.repeat(75)} only`)).toBe(false)                      // past the first 70 characters
    expect(leavesOut('It draws lonely lines.')).toBe(false)
  })
  it('isCaveat still reads them (the one caller)', () => {
    expect(isCaveat('It only draws on daily charts.')).toBe(true)
    expect(isCaveat('It not only draws lines.')).toBe(false)
  })
  it('⛔ the module carries no lookbehind any more', () => {
    const here = path.dirname(fileURLToPath(import.meta.url))
    const src = fs.readFileSync(path.join(here, 'foldReply.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
    expect(src.includes('(?' + '<'), 'a lookbehind is back in foldReply.js').toBe(false)
  })
})

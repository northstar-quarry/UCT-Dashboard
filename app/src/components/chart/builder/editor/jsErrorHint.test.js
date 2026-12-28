// app/src/components/chart/builder/editor/jsErrorHint.test.js
import { describe, expect, it } from 'vitest'
import { unknownCallHint } from './jsErrorHint'

const src = (line) => ['indicator({', '  compute(bar) {', `    ${line}`, '  } })'].join('\n')
const err = (line = 3, message = 'TypeError: not a function, line 3') => ({ message, line })

describe('a call the lane does not have', () => {
  it('is named, with the nearest helper the lane does have', () => {
    expect(unknownCallHint(err(), src("const a = bar.ta.smaa('close', 20)"))).toBe('bar.ta.smaa is not something a program can call. Did you mean bar.ta.sma?')
    expect(unknownCallHint(err(), src("const a = bar.pasts('close', 1)"))).toBe('bar.pasts is not something a program can call. Did you mean bar.past?')
  })
  it('with nothing near it, the member is pointed at the list', () => {
    expect(unknownCallHint(err(), src('const a = bar.ta.qqqqqqqq(3)'))).toBe('bar.ta.qqqqqqqq is not something a program can call. Type bar.ta. to see what it can.')
  })
  it('the first unknown call on the line is the one named; a known call before it is passed over', () => {
    expect(unknownCallHint(err(), src("const a = bar.ta.sma('close', 5) + bar.ta.emaa('close', 5)"))).toContain('bar.ta.emaa')
  })
  it('a value of bar called as a function is named too', () => {
    expect(unknownCallHint(err(), src('const a = bar.close(1)'))).toContain('bar.close is not something a program can call')
  })
  it('⛔ no hint for another error, a line with only known calls, no line, or a line past the end', () => {
    expect(unknownCallHint(err(3, 'ReferenceError: x is not defined, line 3'), src('const a = bar.ta.smaa(1)'))).toBe('')
    expect(unknownCallHint(err(), src("const a = bar.ta.sma('close', 5); other()"))).toBe('')
    expect(unknownCallHint({ message: 'TypeError: not a function', line: null }, src('bar.ta.smaa(1)'))).toBe('')
    expect(unknownCallHint(err(99), src('bar.ta.smaa(1)'))).toBe('')
    expect(unknownCallHint(null, '')).toBe('')
  })
})

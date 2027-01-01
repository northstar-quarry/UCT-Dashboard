// (2026-12-31) What a trader reads beside a number: fast and slow, how far back, and no box for a unit conversion.
import { describe, expect, it } from 'vitest'
import { panelNumbers } from './panelNumbers.js'

const num = (value) => ({ type: 'num', value }), ser = (name) => ({ type: 'series', name })
const call = (name, ...args) => ({ type: 'call', name, args }), op = (name, ...args) => ({ type: 'op', name, args })
const ema = (n) => call('ema', ser('close'), num(n))
const def = (ast, inputs = []) => ({ schemaVersion: 1, id: 'u_aabbccddeeff', version: 1, compute: { kind: 'ast', fn: 'u_aabbccddeeff', rev: 1, ast },
  meta: { name: 'Names' }, placement: { target: 'price' }, inputs, plots: [{ key: 'v', label: '', style: 'line', role: 'primary' }] })
const names = (d) => Object.fromEntries(panelNumbers(d).map((x) => [x.value, x.name]))

describe('the names of an indicator\'s numbers', () => {
  it('two averages are the fast and the slow one, whichever is written first', () => {
    expect(names(def(call('crossOver', ema(12), ema(30))))).toMatchObject({ 12: 'Fast EMA length', 30: 'Slow EMA length' })
    expect(names(def(call('crossOver', ema(30), ema(12))))).toMatchObject({ 12: 'Fast EMA length', 30: 'Slow EMA length' })
  })
  it('three are fast, middle and slow', () => {
    expect(names(def(op('&&', op('>', ema(9), ema(18)), op('>', ema(18), ema(44)))))).toMatchObject({ 9: 'Fast EMA length', 18: 'Middle EMA length', 44: 'Slow EMA length' })
  })
  it('CONTROL: one average keeps its plain name', () => {
    expect(names(def(ema(12)))).toMatchObject({ 12: 'EMA length' })
  })
  it('a number that turns weeks into days is not a setting; any other factor is', () => {
    const weeks = [{ key: 'holdWeeks', type: 'int', default: 8, label: 'Weeks to hold' }]
    expect(names(def(op('*', num(5), ser('holdWeeks')), weeks))).not.toHaveProperty('5')
    expect(names(def(op('*', num(3), ser('holdWeeks')), weeks))).toHaveProperty('3')
  })
})

// Rules in the member's own words travel on a list's one scan filter, and come out of a plan one at a time.
import { describe, expect, test } from 'vitest'
import { countFilters, handlesOf, joinScans, ownOf, piecesOf, rulesIn, savedOf, scanOf, withoutScan } from '../ownRules'
import { afterCut, onNamed, partOf, planParts, planSpec } from '../createPlan'
import { scanChipText } from '../../ScanFilterChip'
import { whyItsHere } from '../../focus/whyItsHere'
import { evaluateRules } from '../../focus/whyNot'
import { dropOptions } from '../../focus/drawerFilters'

const rule = (n, name = `Rule ${n}`) => ({ handle: `sha256:${n}`, name, rule: `close > sma(${n})`, lines: [`Close above the ${n}-day average`] })
const A = rule(10), B = rule(20), C = rule(30), PRICE = { key: 'price', op: 'lte', max: 50 }
const META = { filters: [{ key: 'scan', type: 'enum', label: 'My Scans', presets: [], scans: [{ def_hash: 'sha256:s', name: 'Quiet names' }] }] }
const plan = (filters, more = {}) => ({ kind: 'screen', name: 'P', notes: [], columns: [], rules: [], lists: [], spec: { filters, logic: null, sort: null, rank: null }, ...more })
const words = p => planParts(p, META).map(x => [x.id, x.text, x.sub])

describe('one scan filter', () => {
  test('one handle alone, several as a list, none as nothing', () => {
    expect(scanOf([A])).toEqual({ key: 'scan', op: 'in', value: A.handle, label: 'Rule 10', own: [A] })
    expect(scanOf([A, B], ['sha256:s'])).toEqual({ key: 'scan', op: 'in', value: [A.handle, B.handle, 'sha256:s'], label: 'Rule 10 and Rule 20', own: [A, B] })
    expect(scanOf([], ['sha256:s'], 'Quiet names')).toEqual({ key: 'scan', op: 'in', value: 'sha256:s', label: 'Quiet names' })
    expect(scanOf([])).toBeNull()
  })
  test('two are one, each rule once, saved scans kept', () => {
    const both = joinScans(scanOf([A], ['sha256:s']), scanOf([A, B]))
    expect(handlesOf(both)).toEqual([A.handle, B.handle, 'sha256:s'])
    expect(savedOf(both)).toEqual(['sha256:s'])
    expect(handlesOf(withoutScan(both, A.handle))).toEqual([B.handle, 'sha256:s'])
  })
  test('it comes off a piece at a time: each rule of its own, then the saved scans', () => {
    const f = scanOf([A, B], ['sha256:s'])
    expect(piecesOf(f)).toEqual([{ id: A.handle, name: 'Rule 10', left: scanOf([B], ['sha256:s']) }, { id: B.handle, name: 'Rule 20', left: scanOf([A], ['sha256:s']) }, { id: 'saved', name: null, left: scanOf([A, B]) }])
    expect(piecesOf(scanOf([A]))).toEqual([{ id: A.handle, name: 'Rule 10', left: null }])
    expect(piecesOf(scanOf([], ['sha256:s'], 'Quiet names'))).toEqual([])
    // what is left never goes by the name of the rule that was taken off
    expect(withoutScan(scanOf([A], ['sha256:s']), A.handle)).toEqual({ key: 'scan', op: 'in', value: 'sha256:s' })
    expect(withoutScan(scanOf([], ['sha256:s', 'sha256:t'], 'Quiet names'), 'sha256:t').label).toBe('Quiet names')
  })
  test('each rule counts as a filter, a set of saved scans as one, a pool as none', () => {
    expect(countFilters({ universe: { value: 'uct' }, list: { value: 'x' }, price: PRICE, rsi: null, scan: scanOf([A, B], ['sha256:s']) })).toBe(4)
    expect(countFilters({ scan: scanOf([], ['sha256:s', 'sha256:t']) })).toBe(1)
    expect(countFilters(undefined)).toBe(0)
  })
  test('an empty list offers each rule by its own name, never the name of a saved scan with the same maths', () => {
    const meta = { filters: [{ ...META.filters[0], scans: [...META.filters[0].scans, { def_hash: A.handle, name: 'An older name' }], presets: [{ label: 'An older name', spec: { op: 'in', value: A.handle } }] }] }
    const one = scanOf([A]), three = scanOf([A, B], ['sha256:s'])
    expect(dropOptions({ filters: [one] }, meta).map(o => [o.label, o.key, o.left, o.spec.filters])).toEqual([['Rule 10', 'scan', null, []]])
    const got = dropOptions({ sort: 1, filters: [{ key: 'universe', value: 'uct' }, three] }, meta)
    expect(got.map(o => o.label)).toEqual(['Rule 10', 'Rule 20', 'My Scans: Quiet names'])
    expect(new Set(got.map(o => o.id)).size).toBe(3)
    expect(got[0].spec).toEqual({ sort: 1, filters: [{ key: 'universe', value: 'uct' }, scanOf([B], ['sha256:s'])] })
    expect(got[0].left).not.toHaveProperty('key')
  })
  test('looking up one stock names each rule and says it is not checked there', () => {
    expect(evaluateRules({ filters: { scan: scanOf([A, B], ['sha256:s']) } }).items.map(i => [i.kind, i.label])).toEqual([['unknown', 'Rule 10'], ['unknown', 'Rule 20'], ['unknown', 'In My Scan']])
    expect(evaluateRules({ filters: { scan: scanOf([A]) } }).items).toHaveLength(1)
    expect(evaluateRules({ filters: { scan: scanOf([], ['sha256:s'], 'Quiet names') } }).items[0].label).toBe('In My Scan Quiet names')
  })
  test('words without their handle in the filter are not a rule of it', () => {
    expect(ownOf({ value: B.handle, own: [A, B] })).toEqual([B])
    expect(rulesIn([PRICE, scanOf([A, B])], [scanOf([B, C])])).toEqual([A, B, C])
  })
})

describe('in a plan', () => {
  const two = plan([PRICE, scanOf([A, B], ['sha256:s'])])
  test('each rule is a line of its own, with what it was read as, and a saved scan goes by its name', () => {
    expect(words(two).slice(1)).toEqual([['f1r0', 'Rule 10', A.lines], ['f1r1', 'Rule 20', B.lines], ['f1s', 'Passes your scan Quiet names', []]])
    expect(words(plan([scanOf([rule(5, 'Close above the 5-day average')])]))[0]).toEqual(['f0r0', 'Close above the 5-day average', []])
  })
  test('taking one out leaves the others; taking all out leaves no scan', () => {
    expect(planSpec(two, new Set(['f1r0'])).filters).toEqual([PRICE, scanOf([B], ['sha256:s'])])
    expect(planSpec(two, new Set(['f1s'])).filters).toEqual([PRICE, scanOf([A, B])])
    expect(planSpec(two, new Set(['f1r0', 'f1r1', 'f1s'])).filters).toEqual([PRICE])
    expect(planSpec(two).filters).toEqual(two.spec.filters)
  })
  test('added to a named screen that has one, both are asked for', () => {
    const base = { id: 1, name: 'Mine', kind: 'saved', spec: { filters: [scanOf([A])] } }
    expect(onNamed(plan([scanOf([B])], { screens: ['Mine'] }), () => base).spec.filters).toEqual([scanOf([A, B])])
  })
  test('added to the best few, it picks from those few', () => {
    const rank = { top_n: 20, criteria: [{ key: 'rs_rank', weight: 1 }] }, open = { filters: [scanOf([A])], logic: null, sort: null, rank }
    const next = afterCut(plan([scanOf([A, B])], { from_open: true, spec: { filters: [scanOf([A, B])], logic: null, sort: null, rank } }), open)
    expect(next.spec.filters).toEqual([scanOf([A])])
    expect(next.only).toEqual([scanOf([B])])
    expect(words(next).at(-1)).toEqual(['o0', 'Of those, only: Rule 20', B.lines])
    expect(partOf(next, META).text).toBe('Rule 20')
    // Taking a rule out loosens the list, so its best are picked again.
    expect(afterCut(plan([scanOf([B])], { from_open: true, spec: { filters: [scanOf([B])], logic: null, sort: null, rank } }), open).only).toBeUndefined()
  })
})

describe('on a list', () => {
  const spec = { op: 'in', value: [A.handle, B.handle], label: 'Rule 10 and Rule 20', own: [A, B] }
  test('its chip says its own name, and that it is being checked', () => {
    expect(scanChipText({ scans: [], spec, hash: B.handle, scanJoins: [{ def_hash: B.handle, applied: false }] })).toBe('Rule 20 — being checked')
    expect(scanChipText({ scans: [], spec, hash: B.handle, scanJoins: [{ def_hash: B.handle, applied: true, as_of: 20261224 }] })).toBe('Rule 20 — swept 2026-12-24')
    expect(scanChipText({ scans: [{ def_hash: B.handle, name: 'An older name' }], spec, hash: B.handle, scanJoins: [] })).toMatch(/^Rule 20/)
  })
  test('each is a reason of its own', () => {
    expect(whyItsHere({ filters: { scan: spec }, row: {} }).items).toEqual([{ kind: 'check', label: 'Rule 10', own: A.handle }, { kind: 'check', label: 'Rule 20', own: B.handle }])
  })
})

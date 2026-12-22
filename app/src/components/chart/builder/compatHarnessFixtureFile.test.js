// app/src/components/chart/builder/compatHarnessFixtureFile.test.js
//
// The compatibility harness fixtures COMPARE with the committed record and write nothing (`compatHarnessFixtureFile.js`).
// Here, on files in a temp folder: a stale record is a failure that leaves the file as it was, and only the named
// environment switch writes.
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { holdJsonFile, holdCaseInFile, WRITE_ENV } from './testing/compatHarnessFixtureFile.js'

let dir
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compat-fixture-')); vi.stubEnv(WRITE_ENV, '') })
afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(dir, { recursive: true, force: true }) })
const put = (name, value) => { const p = path.join(dir, name); fs.writeFileSync(p, JSON.stringify(value, null, 2) + '\n', 'utf8'); return p }
const read = (p) => fs.readFileSync(p, 'utf8')

describe('holdJsonFile', () => {
  it('⭐ the committed record equal to what was built passes, and the file is not touched', () => {
    const p = put('r.json', { id: 'a', n: 1 })
    const before = read(p)
    holdJsonFile(p, { id: 'a', n: 1, gone: undefined })
    expect(read(p)).toBe(before)
  })
  it('⛔ a stale record FAILS, names the switch, and the file is left as it was', () => {
    const p = put('r.json', { id: 'a', n: 1 })
    const before = read(p)
    expect(() => holdJsonFile(p, { id: 'a', n: 2 })).toThrow(new RegExp(`${WRITE_ENV}=1`))
    expect(read(p)).toBe(before)
  })
  it('only the switch set to 1 writes', () => {
    const p = put('r.json', { id: 'a', n: 1 })
    vi.stubEnv(WRITE_ENV, 'true')
    expect(() => holdJsonFile(p, { id: 'a', n: 2 })).toThrow()
    vi.stubEnv(WRITE_ENV, '1')
    holdJsonFile(p, { id: 'a', n: 2 })
    expect(JSON.parse(read(p))).toEqual({ id: 'a', n: 2 })
  })
})

describe('holdCaseInFile', () => {
  const doc = () => ({ cases: [{ name: 'one', v: 1 }, { name: 'two', v: 2 }] })
  it('⭐ the named case equal to what was built passes; the other cases are not read against anything', () => {
    const p = put('c.json', doc())
    const before = read(p)
    holdCaseInFile(p, { name: 'two', v: 2 })
    expect(read(p)).toBe(before)
  })
  it('⛔ a stale case, and a case the file does not hold, FAIL and leave the file as it was', () => {
    const p = put('c.json', doc())
    const before = read(p)
    expect(() => holdCaseInFile(p, { name: 'two', v: 3 })).toThrow(new RegExp(`${WRITE_ENV}=1`))
    expect(() => holdCaseInFile(p, { name: 'three', v: 3 })).toThrow(/no case three/)
    expect(read(p)).toBe(before)
  })
  it('with the switch, the named case is replaced or added and the others kept; a bare list is a cases file too', () => {
    vi.stubEnv(WRITE_ENV, '1')
    const p = put('c.json', doc())
    holdCaseInFile(p, { name: 'two', v: 3 })
    holdCaseInFile(p, { name: 'three', v: 9 })
    expect(JSON.parse(read(p))).toEqual({ cases: [{ name: 'one', v: 1 }, { name: 'two', v: 3 }, { name: 'three', v: 9 }] })
    const q = put('l.json', [{ name: 'one', v: 1 }])
    holdCaseInFile(q, { name: 'one', v: 5 })
    expect(JSON.parse(read(q))).toEqual([{ name: 'one', v: 5 }])
  })
})

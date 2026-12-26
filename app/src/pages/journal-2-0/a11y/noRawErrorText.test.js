// No Journal page prints a caught error's own text: it is a status code ("Couldn't load calendar: 429") or a server
// detail. A failed read is components/LoadFailed.jsx, in words, with Try again.
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import process from 'node:process'

const ROOT = join(process.cwd(), 'src/pages/journal-2-0')
const RAW = /\{\s*String\(\s*\w*[eE]rr(?:or)?\.message\s*\|\|/

function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name)
    if (e.isDirectory()) return files(p)
    return e.name.endsWith('.jsx') && !e.name.includes('.test.') ? [p] : []
  })
}

describe('raw error text', () => {
  it('is on no Journal page', () => {
    const all = files(ROOT)
    expect(all.length).toBeGreaterThan(100)
    expect(all.filter((p) => RAW.test(readFileSync(p, 'utf8'))).map((p) => relative(ROOT, p))).toEqual([])
  })
  it('CONTROL: the check sees the shape it forbids', () => {
    expect(RAW.test("Couldn't load calendar: {String(error.message || error)}")).toBe(true)
    expect(RAW.test('{String(tradersError.message || tradersError)}')).toBe(true)
  })
})

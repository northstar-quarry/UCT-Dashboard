// Top-tier audit round 3, T-5 (App Store 2.1 "placeholder content"): a button a reviewer can tap must do something.
// Options Flow shipped four "Show all N" buttons wired to `onClick={() => {}}`. This census reads every shipped source
// file under app/src (tests and stories excluded) and fails on an empty click handler, in any spacing, with or without
// an unused event argument. A deliberate no-op belongs on a non-interactive element, not on a button.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SHIPPED = /\.(jsx?|tsx?)$/
const NOT_SHIPPED = /(\.test\.|\.spec\.|\.stories\.|[\\/]__tests__[\\/]|[\\/]__mocks__[\\/])/
// onClick={() => {}} · onClick={()=>{}} · onClick={(e) => {}} · onClick={_ => { }} · onClick={() => null} · onClick={() => undefined}
export const DEAD = /onClick=\{\s*(?:\(\s*\w*\s*\)|\w+)\s*=>\s*(?:\{\s*\}|null|undefined|void 0)\s*\}/

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p, out) }
    else if (SHIPPED.test(e.name) && !NOT_SHIPPED.test(p)) out.push(p)
  }
  return out
}

describe('no dead click handlers in shipped components', () => {
  it('the pattern catches the shapes that shipped (control: the census is not vacuous)', () => {
    for (const s of ['onClick={()=>{}}', 'onClick={() => {}}', 'onClick={(e) => { }}', 'onClick={_ => {}}',
      'onClick={() => null}']) expect(DEAD.test(s), s).toBe(true)
    for (const s of ['onClick={() => setOpen(true)}', 'onClick={() => { go() }}', 'onClick={onClose}'])
      expect(DEAD.test(s), s).toBe(false)
  })

  it('no shipped file under app/src wires a button to nothing', () => {
    const files = walk(SRC)
    expect(files.length).toBeGreaterThan(500)
    const hits = []
    for (const f of files) {
      const lines = fs.readFileSync(f, 'utf8').split(/\r?\n/)
      lines.forEach((line, i) => { if (DEAD.test(line)) hits.push(`${path.relative(SRC, f)}:${i + 1}`) })
    }
    expect(hits).toEqual([])
  })
})

// A button that names an icon the set does not have draws an EMPTY button, with no error (the Options Flow filter,
// found 2026-12-23: `name="filter"`). Every name written in the app's JSX has to exist.
import fs from 'node:fs'
import path from 'node:path'
import { it, expect } from 'vitest'
import { UICON_NAMES } from './UIcon'

const SRC = path.join(process.cwd(), 'src')
const files = fs.readdirSync(SRC, { recursive: true }).map(String).filter((f) => f.endsWith('.jsx') && !f.includes('.test.'))
const uses = files.flatMap((f) => [...fs.readFileSync(path.join(SRC, f), 'utf8').matchAll(/<UIcon\b[^>]*?\sname="([\w-]+)"/g)].map((m) => [m[1], f]))

it('CONTROL: the scan reads the app', () => { expect(uses.length).toBeGreaterThan(300) })
it('every icon the app names is in the set', () => {
  const have = new Set(UICON_NAMES)
  expect(uses.filter(([name]) => !have.has(name))).toEqual([])
})

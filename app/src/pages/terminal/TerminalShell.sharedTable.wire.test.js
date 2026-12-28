// The shell hands a shared board's table to its TABLE panel BEFORE the board opens: the panel takes it as it comes up.
import { expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

it('hands the table over first, then opens the board', () => {
  const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'TerminalShell.jsx'), 'utf8')
  const from = src.indexOf('const openShared = ')
  const body = src.slice(from, src.indexOf('[auth, openSnapshot]', from))
  expect(body.indexOf('handTable(tableLinkOf(got.table))')).toBeGreaterThan(0)
  expect(body.indexOf('handTable(')).toBeLessThan(body.indexOf('openSnapshot(got.board'))
})

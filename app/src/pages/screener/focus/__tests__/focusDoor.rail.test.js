// The Focus layout loads through its door (focus/door.js), never straight from pages/Screener.jsx: Vite writes a lazy
// import's preload list into the chunk that asks for it, and the Screener page's chunk is what every member who opens
// the Screener downloads (/screener in docs/test-data/phone-perf-budgets.json). Same rule as the boards' door
// (workspace/__tests__/workspaceLoad.rail.test.js).
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { expect, it } from 'vitest'

const SRC = path.join(process.cwd(), 'src')
const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8').replace(/\/\/[^\n]*/g, '')

it('Screener.jsx opens the Focus layout only through its door', () => {
  const text = read('pages/Screener.jsx')
  expect(text).toMatch(/lazy\(\(\) => import\('\.\/screener\/focus\/door'\)\.then\(m => m\.open\(\)\)\)/)
  expect(text).not.toContain('focus/FocusScreener')
  expect(read('pages/screener/focus/door.js')).toMatch(/export const open = \(\) => import\('\.\/FocusScreener'\)/)
})

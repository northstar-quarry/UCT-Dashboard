// ⛔ THE JOURNAL WRITES A DAY IN WORDS ("Dec 21"), never "12/21/26" (UCT Signature). `dateShort` stays for the Terminal and for
// the one line below that no member reads: what the trade drawer tells Compass about the trade.
import fs from 'node:fs'
import path from 'node:path'
import { it, expect } from 'vitest'

const ROOT = path.resolve(globalThis.process.cwd(), 'src/pages/journal-2-0')
const ALLOWED = { 'components/TradeDrawer.jsx': 2 }

it('no Journal screen prints a date with slashes', () => {
  const files = fs.readdirSync(ROOT, { recursive: true }).map((f) => String(f).replace(/\\/g, '/')).filter((f) => /\.jsx?$/.test(f) && !/\.test\.|__/.test(f))
  expect(files.length).toBeGreaterThan(300)
  const used = Object.fromEntries(files.map((f) => [f, (fs.readFileSync(path.join(ROOT, f), 'utf8').match(/\bdateShort\(/g) || []).length]).filter(([, n]) => n))
  expect(used).toEqual(ALLOWED)
})

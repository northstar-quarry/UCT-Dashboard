// app/src/lib/presentation/relativeTime.census.test.js
//
// ─── ONE AGE STYLE ("5m ago") AND ONE CLOCK LABEL ("ET") ON THE PHONE AND DESKTOP SCREENS ─────────────────────────
//
// ROUND-2 §1 (Lane CTX): the bell, Today and the news feed wrote "5m", Pick up and the older screens "5m ago", and
// utils/timeAgo's clock times "EDT"/"EST" where every other screen says "ET". This rail holds:
//   • every file in AGE_MIGRATED imports lib/presentation/relativeTime and builds NO age of its own: no template
//     literal whose text after a value is a unit ("m", "h ago", "d"...), read off the AST (comments and strings that
//     are not templates do not count);
//   • utils/timeAgo.js writes clock times through marketTime, with no `timeZoneName` (the source of "EDT"/"EST") and
//     no Intl.DateTimeFormat of its own.
// ⛔ To add a screen: migrate it, then add it here.

import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { Parser } from 'acorn'
import jsx from 'acorn-jsx'
import { ageDays, relativeTime, toMs } from './relativeTime'
import { formatET, formatETDate, formatETFull, formatETTime, timeAgo, timeAgoShort } from '../../utils/timeAgo'

const SRC = path.join(process.cwd(), 'src')
const read = (f) => fs.readFileSync(path.join(SRC, f), 'utf8')
const Jsx = Parser.extend(jsx())

export const AGE_MIGRATED = [
  'utils/timeAgo.js',
  'components/AlertBell.jsx',
  'pages/today/Today.jsx',
  'pages/today/PickUpCard.jsx',
  'pages/charts/widgets/newsFeedModel.js',
  'components/research/sections/NewsSection.jsx',
]

const UNIT = /^\s*(s|sec|m|min|h|hr|d|w)(\s+ago)?\b/

/** Template literals that write an age by hand: `${n}m`, `${h}h ago`. [{ text, line }] */
export function ageSites(src) {
  const ast = Jsx.parse(src, { ecmaVersion: 'latest', sourceType: 'module', locations: true, allowHashBang: true })
  const out = []
  const walk = (n) => {
    if (!n || typeof n !== 'object') return
    if (Array.isArray(n)) { n.forEach(walk); return }
    if (n.type === 'TemplateLiteral') {
      n.quasis.forEach((q, i) => {
        if (i > 0 && UNIT.test(q.value.cooked || '')) out.push({ text: q.value.cooked, line: q.loc.start.line })
      })
    }
    for (const v of Object.values(n)) if (v && typeof v === 'object') walk(v)
  }
  walk(ast)
  return out
}

describe('the age detector sees code', () => {
  it('a planted age is seen; prose and a timeframe label are not', () => {
    expect(ageSites('const a = `${n}m`\nconst b = `${h}h ago`\n').map((s) => s.text)).toEqual(['m', 'h ago'])
    expect(ageSites('// `${n}m`\nconst c = "5m"\nconst d = `${a}-${b}`\nconst e = `${n} more`\n')).toEqual([])
  })
  it('relativeTime itself is the positive control', () => {
    expect(ageSites(read('lib/presentation/relativeTime.js')).length).toBeGreaterThan(0)
  })
})

describe('⭐ migrated screens write ages through relativeTime', () => {
  for (const file of AGE_MIGRATED) {
    it(file, () => {
      const src = read(file)
      expect(src, `${file} no longer imports lib/presentation/relativeTime`).toMatch(/presentation\/relativeTime'/)
      const sites = ageSites(src)
      expect(sites, `${file}: a hand-rolled age came back: ${sites.map((s) => `"${s.text}"@${s.line}`).join(', ')}`).toEqual([])
    })
  }
  it('utils/timeAgo.js writes its clock times through marketTime, never "EDT"/"EST"', () => {
    const src = read('utils/timeAgo.js')
    expect(src).toMatch(/presentation\/marketTime'/)
    expect(src).not.toMatch(/timeZoneName|Intl\.DateTimeFormat/)
  })
  it('the bell imports relativeTime itself, not utils/timeAgo (marketTime stays off the first open)', () => {
    expect(read('components/AlertBell.jsx')).not.toMatch(/utils\/timeAgo'/)
  })
})

describe('relativeTime: one style', () => {
  const NOW = Date.parse('2026-12-23T15:00:00Z')
  it('just now / 5m ago / 2h ago / 3d ago, from ms, seconds, a Date or a string', () => {
    expect(relativeTime(NOW - 30e3, NOW)).toBe('just now')
    expect(relativeTime(NOW + 90e3, NOW)).toBe('just now')            // a clock a little ahead
    expect(relativeTime((NOW - 5 * 60e3) / 1000, NOW)).toBe('5m ago')  // epoch seconds
    expect(relativeTime(new Date(NOW - 2 * 3600e3), NOW)).toBe('2h ago')
    expect(relativeTime('2026-12-20T15:00:00Z', NOW)).toBe('3d ago')
    expect(relativeTime('', NOW)).toBe('')
    expect(relativeTime(null, NOW)).toBe('')
    expect(relativeTime('nope', NOW)).toBe('')
  })
  it('the FMP "YYYY-MM-DD HH:MM:SS" form parses', () => {
    expect(Number.isFinite(toMs('2026-08-09 18:00:00'))).toBe(true)
    expect(ageDays('2026-12-15T15:00:00Z', NOW)).toBe(8)
  })
})

describe('utils/timeAgo: the same age, and "ET" in every season', () => {
  afterEach(() => vi.useRealTimers())
  it('timeAgo and timeAgoShort are the one style', () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-23T15:00:00Z') })
    expect(timeAgo(Date.parse('2026-12-23T14:55:00Z'))).toBe('5m ago')
    expect(timeAgoShort(Date.parse('2026-12-23T14:55:00Z'))).toBe('5m ago')
    expect(timeAgoShort(Date.parse('2026-12-23T14:59:40Z'))).toBe('just now')
  })
  it('"ET" in July and in December, never EDT/EST', () => {
    vi.useFakeTimers({ now: Date.parse('2026-07-01T18:00:00Z') })
    expect(formatET(Date.parse('2026-07-01T13:32:00Z'))).toBe('9:32 AM ET')
    expect(formatETTime(Date.parse('2026-12-01T14:32:00Z'))).toBe('9:32 AM ET')
    expect(formatET(Date.parse('2026-05-25T13:32:00Z') / 1000)).toBe('May 25, 9:32 AM ET')
    expect(formatETFull('2026-12-01T14:32:00Z')).toBe('Dec 1, 2026, 9:32 AM ET')
    expect(formatETDate('2026-05-25T13:32:00Z')).toBe('May 25, 2026')
    expect(formatET('')).toBe('')
    expect(formatETFull(null)).toBe('')
  })
})

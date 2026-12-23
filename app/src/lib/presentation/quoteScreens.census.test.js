// app/src/lib/presentation/quoteScreens.census.test.js
//
// ─── THE PHONE SCREENS WRITE THEIR NUMBERS THROUGH quoteFormat, AND NOTHING BRINGS A HAND-ROLLED ONE BACK ─────────
//
// Top-tier audit round 2 §1 (Lane F) counted about eleven price, ten percent and four volume formatters on the phone
// and tablet screens; they disagreed on the same stock at the same moment. Those screens now format through
// `lib/presentation/quoteFormat.js`. This rail holds them there:
//
//   • every file in MIGRATED imports quoteFormat (so the migration is real, not a deleted call), and
//   • its count of hand-rolled NUMBER formatting (`toFixed`, `toPrecision`, `toLocaleString`, `Intl.NumberFormat`,
//     read off the AST, never grepped: comments and strings do not count) is at most its allowance. Almost every
//     allowance is 0. `pages/Watchlists.jsx` keeps the cells that are not quotes (DCR %, ATR %, ETF weight, the
//     ATR-multiple column, the range bar) and is held at that number, so a new hand-rolled price there fails by name.
//
// The same rail holds the DATES: the files in DATE_MIGRATED write a market date or time through
// `lib/presentation/marketTime.js` (en-US, America/New_York, "ET"), never the phone's region or zone.
//
// ⛔ A COUNT THAT FELL IS ALSO A FAILURE: lower the allowance in the same commit, so the slack cannot be spent later.
// ⛔ To add a screen: migrate it, then add it here at 0.

import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { Parser } from 'acorn'
import jsx from 'acorn-jsx'

const SRC = path.join(process.cwd(), 'src')

/** file (app/src-relative) -> the most hand-rolled number-format sites it may keep. */
export const MIGRATED = {
  'components/mobile/StockContext.jsx': 0,
  'components/mobile/stockPageModel.js': 0,
  'components/mobile/StockPage.jsx': 0,
  'components/mobile/TickerHubSheet.jsx': 0,
  'pages/charts/mobile/MobileSymbolStrip.jsx': 0,
  'pages/charts/mobile/MobileSymbolSheet.jsx': 0,
  'pages/charts/mobile/MobileAlertSheet.jsx': 0,
  'pages/today/Today.jsx': 0,
  'pages/watchlist/chgDisplay.js': 0,
  'pages/watchlist/rowSpokenLabel.js': 0,
  'pages/AlertsCenter.jsx': 0,
  'lib/offlineSnapshot.js': 0,
  'pages/Watchlists.jsx': 9,
}

/** file -> the most hand-rolled DATE sites it may keep (`toLocaleDateString`, `toLocaleTimeString`,
 *  `Intl.DateTimeFormat`, and the device-zone clock reads `getHours`/`setHours`/`getFullYear`): these screens write a
 *  market date or time through `lib/presentation/marketTime.js` (en-US, New York, "ET"). `lib/alertKinds.js` is at 0
 *  too: its "Ends today" expiry is the ET day's end (`marketTime.etEndOfDay`), never the phone's `setHours`. */
export const DATE_MIGRATED = {
  'components/mobile/StockContext.jsx': 0,
  'components/mobile/stockPageModel.js': 0,
  'components/research/sections/NewsSection.jsx': 0,
  'utils/timeAgo.js': 0,
  'pages/charts/mobile/MobileAlertSheet.jsx': 0,
  'pages/charts/widgets/newsFeedModel.js': 0,
  'pages/today/Today.jsx': 0,
  'pages/AlertsCenter.jsx': 0,
  'pages/watchlist/watchlistOrigin.js': 0,
  'lib/alertKinds.js': 0,
}

const NUMBER_KINDS = ['toFixed', 'toPrecision', 'toLocaleString']
const DATE_KINDS = ['toLocaleDateString', 'toLocaleTimeString', 'getHours', 'setHours', 'getFullYear']
const Jsx = Parser.extend(jsx())

/** The hand-rolled date sites in `src`: [{ kind, line }]. */
export function dateSites(src) {
  return sitesOf(src, DATE_KINDS, 'DateTimeFormat')
}

/** The hand-rolled number-format sites in `src`: [{ kind, line }]. */
export function numberSites(src) {
  return sitesOf(src, NUMBER_KINDS, 'NumberFormat')
}

function sitesOf(src, kinds, intlName) {
  const ast = Jsx.parse(src, { ecmaVersion: 'latest', sourceType: 'module', locations: true, allowHashBang: true })
  const out = []
  const walk = (n) => {
    if (!n || typeof n !== 'object') return
    if (Array.isArray(n)) { n.forEach(walk); return }
    if (n.type === 'MemberExpression' && !n.computed) {
      const p = n.property?.name
      if (kinds.includes(p)) out.push({ kind: p, line: n.loc.start.line })
      if (p === intlName && n.object?.type === 'Identifier' && n.object.name === 'Intl') out.push({ kind: `Intl.${intlName}`, line: n.loc.start.line })
    }
    for (const v of Object.values(n)) if (v && typeof v === 'object') walk(v)
  }
  walk(ast)
  return out
}

const read = (f) => fs.readFileSync(path.join(SRC, f), 'utf8')

describe('the detector sees code, not prose', () => {
  const TF = 'to' + 'Fixed'
  it('counts each kind, ignores comments and strings, and a planted site is seen', () => {
    const clean = `// n.${TF}(2)\nconst s = 'n.${TF}(2)'\n`
    expect(numberSites(clean)).toEqual([])
    const planted = `${clean}const a = n.${TF}(2)\nconst b = n.toLocale${'String'}('en-US')\nconst c = new Intl.Number${'Format'}('en-US')\n`
    expect(numberSites(planted).map((s) => s.kind)).toEqual([TF, 'toLocaleString', 'Intl.NumberFormat'])
  })
  it('the formatter itself is a positive control (it really does format numbers)', () => {
    expect(numberSites(read('lib/presentation/quoteCore.js')).length).toBeGreaterThan(0)
  })
  it('date kinds too, and the date helper is their positive control', () => {
    const planted = `const a = d.toLocale${'Date'}String()\nconst b = new Intl.DateTime${'Format'}('en-US')\nd.set${'Hours'}(0)\n`
    expect(dateSites(planted).map((s) => s.kind)).toEqual(['toLocaleDateString', 'Intl.DateTimeFormat', 'setHours'])
    expect(dateSites('const t = d.getUTCHours()').length).toBe(0)
    expect(dateSites(read('lib/presentation/marketTime.js')).length).toBeGreaterThan(0)
  })
})

describe('⭐ migrated phone screens write market dates and times through marketTime', () => {
  for (const [file, allowed] of Object.entries(DATE_MIGRATED)) {
    it(file, () => {
      const src = read(file)
      expect(src, `${file} no longer imports lib/presentation/marketTime`).toMatch(/presentation\/marketTime'/)
      const sites = dateSites(src)
      expect(sites.length, `${file}: a device-locale or device-zone date came back (allowed ${allowed}): `
        + `${sites.map((s) => `${s.kind}@${s.line}`).join(', ')}. Use lib/presentation/marketTime.`)
        .toBeLessThanOrEqual(allowed)
      expect(sites.length, `${file}: the count fell to ${sites.length}; lower its allowance in DATE_MIGRATED`).toBe(allowed)
    })
  }
})

describe('⭐ migrated phone screens format quotes through quoteFormat', () => {
  for (const [file, allowed] of Object.entries(MIGRATED)) {
    it(file, () => {
      const src = read(file)
      expect(src, `${file} no longer imports lib/presentation/quoteFormat (or quoteCore, its entry-chunk half)`).toMatch(/from '[./]*(?:lib\/)?presentation\/quote(?:Format|Core)'/)
      const sites = numberSites(src)
      expect(sites.length, `${file}: hand-rolled number formatting came back (allowed ${allowed}): `
        + `${sites.map((s) => `${s.kind}@${s.line}`).join(', ')}. Format through lib/presentation/quoteFormat.`)
        .toBeLessThanOrEqual(allowed)
      expect(sites.length, `${file}: the count fell to ${sites.length}; lower its allowance in MIGRATED to bank it`)
        .toBe(allowed)
    })
  }
})

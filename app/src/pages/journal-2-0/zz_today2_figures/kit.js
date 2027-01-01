// Throw-away: the true answers, worked out from the story of the prices alone, and every place that says "Today".
import fs from 'node:fs'
import path from 'node:path'
import * as now from '../../../lib/journal-2-0'
import { buildEquityRows } from '../lib/holdingsRows'
import { yourPositionModel } from '../lib/positionDetail'
import { accountHeadline } from '../lib/accountHeadline'
import { shareRow, buildBook } from '../../charts/widgets/portfolio/portfolioModel'
import { shownSessionET, expectedLatestDailySessionET } from '../../../utils/marketSession'
import { sessionState } from '../../../lib/marketClock/marketClock'
import * as oldC from './oldIndex.js'
import * as oldR from './oldHoldingsRows.js'
import * as oldD from './oldPositionDetail.js'
import * as oldH from './oldAccountHeadline.js'
import * as oldP from './oldPortfolioModel.js'
import * as midC from './midIndex.js'
import * as midR from './midHoldingsRows.js'
import * as midD from './midPositionDetail.js'
import * as midH from './midAccountHeadline.js'
import * as midP from './midPortfolioModel.js'

const HERE = path.resolve(process.cwd(), 'src/pages/journal-2-0/zz_today2_figures')
export const load = (name) => JSON.parse(fs.readFileSync(path.join(HERE, `rows_${name}.json`), 'utf8'))

export const NY = (day, hm) => new Date(`${day}T${hm}:00-05:00`)          // (no summer time in these weeks)
export const CODE = {
  new: { calc: now, rows: buildEquityRows, page: yourPositionModel, head: accountHeadline, share: shareRow, book: buildBook },
  old: { calc: oldC, rows: oldR.buildEquityRows, page: oldD.yourPositionModel, head: oldH.accountHeadline, share: oldP.shareRow, book: oldP.buildBook },
  mid: { calc: midC, rows: midR.buildEquityRows, page: midD.yourPositionModel, head: midH.accountHeadline, share: midP.shareRow, book: midP.buildBook },
}
/** The day each version is given: the session shown, before the change the calendar day in New York. */
export const dayFor = (code, stamp) => (code === 'old' ? stamp.slice(0, 10) : shownSessionET())
export const closedNow = () => { const s = sessionState(new Date()); return !s.isOpen && !s.isPremarket && !s.isExtended }
export const lastClosed = () => expectedLatestDailySessionET()

/** The session of a moment, from the list of sessions alone: one begins at 4:00 and lasts until the next one does. */
export const sessionAt = (sessions, ms) => sessions.filter((d) => NY(d, '04:00').getTime() <= ms).at(-1)
export const closeBefore = (closes, s) => { const d = Object.keys(closes).filter((x) => x < s).sort().at(-1); return closes[d] }
export const r2 = (n) => (n == null || !Number.isFinite(n) ? n : Math.round(n * 1000) / 1000)

// Notebook widgets Task 16: the ONE module the Notebook's / menu loads when a capture-kind command runs
// (lib/notebookWidgets.js CAPTURE_KINDS). Keyed by widget id; each answers `{ok, payload}` or
// `{ok: false, reason}` and never throws. A kind added here costs the Notebook's first open nothing.
export { slashCapture as calendar } from './calendarCapture'
export { slashCapture as news } from './newsCapture'
export { slashCapture as fundamentals } from './fundamentalsCapture'
export { slashCapture as breadth } from './breadthCapture'
export { slashCapture as indexes } from './indexesCapture'
export { slashCapture as marketcontext } from './marketcontextCapture'
export { slashCapture as alerts } from './alertsCapture'
export { slashCapture as scanner } from './scannerCapture'
export { slashCapture as watchlist } from './watchlistCapture'
export { slashCapture as themes } from './themesCapture'
// S13.6 remainder (audit 2026-11-05): two of the three embeds that lived only on their own pages.
export { slashCapture as cot } from './cotCapture'
export { slashCapture as modelbook } from './modelbookCapture'
// The rest of the Charts page (owner 2026-12-23): each inserts what the member's own widget of that kind is set to show.
export { slashCapture as nhnl } from './nhnlCapture'
export { slashCapture as nhnlPulse } from './nhnlPulseCapture'
export { slashCapture as volumescan } from './volumescanCapture'
export { slashCapture as scatter } from './scatterCapture'
export { slashCapture as profile } from './profileCapture'
export { slashCapture as optionsflow } from './optionsflowCapture'
export { slashCapture as periodsort } from './periodsortCapture'
// The picture cards (owner 2026-12-23): nine commands, one widget kind (`visual`).
export { breadthRibbon, breadthToday, marketTide, weekAhead } from './visualCapture'
export { cotHeatMap, whoIsCrowded, historyMap, similarDays, indexTiles } from './visualStudies'

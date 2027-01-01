// WHICH SESSION A SYMBOL'S CHART IS JUDGED BY. Its own file, for the chart and its store alone: the rule for a coin (lib/pairShape) is a file of the
// chart engine, and utils/marketSession is loaded by pages without a chart (the Journal, the dashboard), which must not reach that folder
// (2026-12-31; __tests__/entryExcludesChartEngine.test.js).
import { isPairShaped } from '../lib/pairShape'
import { pressOffHoursOn } from '../components/chart/pressSwitch'
import { ALL_DAY } from './marketSession'

/** The session a chart of `sym` is judged by: a coin's is the whole day (ALL_DAY, `uct.press.offHours`), every other symbol's is its view's
 *  (`ext`: the view shows extended hours). */
export const sessionFor = (sym, ext) => (isPairShaped(sym) && pressOffHoursOn() ? ALL_DAY : ext ? 'extended' : 'rth')

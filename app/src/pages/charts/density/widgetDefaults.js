// Widget settings window — what each widget type's ⚙ settings look like untouched, so the window can say
// which widgets were really changed (the gold dot), and which settings a "Copy look to…" can carry.
//
// A widget's settings blob is saved WHOLE on its first change (patch = {...merged, ...change}), so "has a
// saved blob" is not "was changed": a blob is a change only where a value differs from that type's
// defaults — for either app theme, since an uncustomized widget follows the theme.
import { alertsDefaultsForTheme } from '../widgets/alertsWidgetSettings'
import { basicDefaultsForTheme } from '../widgets/basicWidgetSettings'
import { breadthDefaultsForTheme } from '../widgets/breadthWidgetSettings'
import { calendarDefaultsForTheme } from '../widgets/calendarWidgetSettings'
import { fundamentalsDefaultsForTheme } from '../widgets/fundamentalsSettings'
import { newsDefaultsForTheme } from '../widgets/newsWidgetSettings'
import { nhnlDefaultsForTheme } from '../widgets/nhnlSettings'
import { notebookDefaultsForTheme } from '../widgets/notebookWidgetSettings'
import { optionsFlowDefaultsForTheme } from '../widgets/optionsFlowWidgetSettings'
import { profileDefaultsForTheme } from '../widgets/profileWidgetSettings'
import { txnDefaultsForTheme } from '../widgets/tradeExchangeNewsSettings'
import { themeTrackerDefaultsForTheme } from '../../theme-tracker/themeTrackerSettings'
import { watchlistDefaultsForTheme } from '../../watchlist/watchlistSettings'
import { resolveWidgetDensity } from './boardDensity'
import { readableInk, readableGrid } from '../../../components/chart/chartThemes'

const DEFAULTS_FOR = {
  alerts: alertsDefaultsForTheme,
  aisearch: basicDefaultsForTheme,
  breadth: breadthDefaultsForTheme,
  calendar: calendarDefaultsForTheme,
  fundamentals: fundamentalsDefaultsForTheme,
  news: newsDefaultsForTheme,
  nhnl: nhnlDefaultsForTheme,
  nhnlPulse: nhnlDefaultsForTheme,
  scatter: nhnlDefaultsForTheme,
  volumescan: nhnlDefaultsForTheme,
  indexes: nhnlDefaultsForTheme,         // density/BasicLookSettings
  marketcontext: nhnlDefaultsForTheme,
  indicators: nhnlDefaultsForTheme,
  portfolio: nhnlDefaultsForTheme,
  screenResults: nhnlDefaultsForTheme,   // the Screener boards' own (screener/workspace/widgetLook.js)
  screenWhy: nhnlDefaultsForTheme,
  screenList: nhnlDefaultsForTheme,
  screenNumber: nhnlDefaultsForTheme,
  screenGroups: nhnlDefaultsForTheme,
  screenSpread: nhnlDefaultsForTheme,
  screenPlot: nhnlDefaultsForTheme,
  screenHeat: nhnlDefaultsForTheme,
  screenDays: nhnlDefaultsForTheme,
  screenCompare: nhnlDefaultsForTheme,
  screenOptList: nhnlDefaultsForTheme,
  screenOptVolume: nhnlDefaultsForTheme,
  screenOptRank: nhnlDefaultsForTheme,
  screenOptInterest: nhnlDefaultsForTheme,
  screenOptContract: nhnlDefaultsForTheme,
  notebook: notebookDefaultsForTheme,
  optionsflow: optionsFlowDefaultsForTheme,
  profile: profileDefaultsForTheme,
  tradeExchangeNews: txnDefaultsForTheme,
  themes: themeTrackerDefaultsForTheme,
  watchlist: watchlistDefaultsForTheme,
  scanner: watchlistDefaultsForTheme,
  periodsort: watchlistDefaultsForTheme,
}

// Types whose settings are one shared preference, not this widget's opts.settings (so they can be
// neither the source nor a target of a per-widget copy).
const SHARED_PREF_TYPES = new Set(['aisearch', 'breadth', 'fundamentals', 'themes'])

/** True when this widget type keeps its look in its own opts.settings. */
export function settingsAreOwn(type) {
  return !!DEFAULTS_FOR[type] && !SHARED_PREF_TYPES.has(type)
}

/** The look a copy carries between different widget types: canvas, text and up/down colours. */
const LOOK_KEYS = ['bgMode', 'bg', 'bgGradient', 'textColor', 'upColor', 'downColor', 'fontSize']
export function lookKeysFor(type) {
  const d = DEFAULTS_FOR[type]?.('dark')
  return d ? LOOK_KEYS.filter(k => k in d) : []
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// A board theme ("Apply to all widgets", Match the chart, an app-theme seed) writes its canvas, a readable ink and
// its up / down colours into every widget (chartThemes.mapThemeToWidgetSettings). That is the BOARD dressing the
// widget, not the member changing it, so a blob whose only differences are exactly such a stamp is not a change.
const UPDOWN = new Set(['upColor', 'downColor', 'posColor', 'negColor'])
function isThemeStamp(s, diffKeys) {
  const top = s.bgMode === 'gradient' ? s.bgGradient?.top : s.bg
  if (!top) return false
  const ink = readableInk(top)
  return diffKeys.every(k => {
    if (k === 'bgMode' || k === 'bg' || k === 'bgGradient' || UPDOWN.has(k) || k === 'tintEnabled') return true
    if (k === 'gridColor') return s[k] === readableGrid(top)
    if (k === 'tintUp' || k === 'tintDown') return s[k] === `${s[k === 'tintUp' ? 'upColor' : 'downColor']}47`
    if (k.endsWith('Color')) return s[k] === ink
    return false
  })
}

/** Has the member changed this widget from what it gets by default (its look settings, or its own Layout)? */
export function isWidgetCustomized(widget) {
  if (Object.keys(resolveWidgetDensity(widget?.opts?.density)).length) return true
  const s = widget?.opts?.settings
  if (!s || typeof s !== 'object' || !settingsAreOwn(widget.type)) return false
  const fn = DEFAULTS_FOR[widget.type]
  const diffs = (d) => Object.keys(d).filter(k => k in s && !same(s[k], d[k]))
  const dark = diffs(fn('dark')), light = diffs(fn('light'))
  if (!dark.length || !light.length) return false
  return !isThemeStamp(s, dark) && !isThemeStamp(s, light)
}

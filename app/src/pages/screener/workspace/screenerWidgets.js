// The Screener's own widgets, handed to the Charts frame (charts/hostWidgets.js). One object for the
// life of the page.
import lazy from '../../../utils/lazyWithRetry'
import ResultsWidget from './ResultsWidget'
import { ScreensWidget, WhyWidget } from './ReadersWidgets'
import { MAX_TABS } from './boardModel'
import { COMPARE, CONTRACT, CONTRACTS, DAYS, GROUPS, HEAT, INTEREST, IV_RANK, MENU_TYPES, NUMBERS, PLOT, RESULTS, SCREENER_WIDGETS, SCREENS, SPREAD, VOLUME, WHY } from './widgetTypes'

// The ones that draw a list come together, when the first of them is on a board.
const drawn = name => lazy(() => import('./analysis/widgets').then(m => ({ default: m[name] })))
const about = name => ({ component: drawn(name), props: ({ colorKey, opts, onOptsChange, groupId }) => ({ id: groupId, color: colorKey, opts, onOptsChange }) })

// So do the ones about options.
const option = name => ({ component: lazy(() => import('./options/widgets').then(m => ({ default: m[name] }))), props: ({ colorKey, opts, onOptsChange }) => ({ color: colorKey, opts, onOptsChange }) })

const parts = {
  [RESULTS]: { component: ResultsWidget, props: ({ colorKey, opts, onOptsChange, groupId }) => ({ id: groupId, color: colorKey, opts, onOptsChange }) },
  [WHY]: { component: WhyWidget, props: ({ colorKey, opts, onOptsChange }) => ({ color: colorKey, opts, onOptsChange }) },
  [SCREENS]: { component: ScreensWidget, props: ({ colorKey, opts, onOptsChange }) => ({ color: colorKey, opts, onOptsChange }) },
  [NUMBERS]: about('Numbers'),
  [GROUPS]: about('Breakdown'),
  [SPREAD]: about('Spread'),
  [PLOT]: about('ListScatter'),
  [HEAT]: about('HeatMap'),
  [DAYS]: about('MatchDays'),
  [COMPARE]: about('CompareScreens'),
  [CONTRACTS]: option('OptionContracts'),
  [VOLUME]: option('UnusualVolume'),
  [IV_RANK]: option('IvRank'),
  [INTEREST]: option('InterestChange'),
  [CONTRACT]: option('ContractCard'),
}
export const SCREENER_HOST = Object.freeze({
  types: Object.freeze(Object.fromEntries(Object.entries(parts).map(([type, p]) => [type, Object.freeze({ ...p, label: SCREENER_WIDGETS[type].label, icon: SCREENER_WIDGETS[type].icon })]))),
  tabTypes: MENU_TYPES,
  maxTabs: MAX_TABS,
})

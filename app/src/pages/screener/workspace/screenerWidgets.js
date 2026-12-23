// The Screener's own widgets, handed to the Charts frame (charts/hostWidgets.js). One object for the
// life of the page.
import ResultsWidget from './ResultsWidget'
import { ScreensWidget, WhyWidget } from './ReadersWidgets'
import { MENU_TYPES, RESULTS, SCREENER_WIDGETS, SCREENS, WHY } from './widgetTypes'

const parts = {
  [RESULTS]: { component: ResultsWidget, props: ({ colorKey, opts, onOptsChange, groupId }) => ({ id: groupId, color: colorKey, opts, onOptsChange }) },
  [WHY]: { component: WhyWidget, props: ({ colorKey }) => ({ color: colorKey }) },
  [SCREENS]: { component: ScreensWidget, props: ({ colorKey }) => ({ color: colorKey }) },
}
export const SCREENER_HOST = Object.freeze({
  types: Object.freeze(Object.fromEntries(Object.entries(parts).map(([type, p]) => [type, Object.freeze({ ...p, label: SCREENER_WIDGETS[type].label, icon: SCREENER_WIDGETS[type].icon })]))),
  tabTypes: MENU_TYPES,
})

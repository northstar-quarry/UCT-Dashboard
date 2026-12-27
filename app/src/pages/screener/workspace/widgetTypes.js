// What a Screener board can hold: every widget the Charts board offers, and the Screener's own.
//
// METADATA ONLY, like the Charts registry (widgets/registry.js): names, sizes, which menu. The
// components are bound in screenerWidgets.jsx. The Screener's types live here and not in the Charts
// registry, because a Charts board, a phone chart and a journal note cannot draw them.
//
// ⛔ Every Screener type starts with `screen`, and none may be a Charts type's name: a board holds
// both, and one name must mean one widget (boardColors.test.js).
import { HIDDEN_WIDGETS, WIDGET_REGISTRY, WORKSPACE_PICKER_TYPES, catalogMeta } from '../../../widgets/registry'

export const RESULTS = 'screenResults'
export const WHY = 'screenWhy'
export const SCREENS = 'screenList'
// the ones that draw a list (analysis/)
export const NUMBERS = 'screenNumber'
export const GROUPS = 'screenGroups'
export const SPREAD = 'screenSpread'
export const PLOT = 'screenPlot'
export const COMPARE = 'screenCompare'
export const HEAT = 'screenHeat'
export const DAYS = 'screenDays'
// the ones about options (options/). ⛔ Every one starts with `screenOpt`, and nothing else does (`isOptionType`).
export const CONTRACTS = 'screenOptList'
export const VOLUME = 'screenOptVolume'
export const IV_RANK = 'screenOptRank'
export const INTEREST = 'screenOptInterest'
export const CONTRACT = 'screenOptContract'

export const SCREENER_WIDGETS = Object.freeze({
  [RESULTS]: { label: 'Results', icon: 'screener', blurb: 'A screen of your own and the stocks it finds.', defaults: { w: 7, h: 12, minW: 4, minH: 4 } },
  [WHY]: { label: "Why it's here", icon: 'scale', blurb: 'The setup, and the rules the selected stock passed.', defaults: { w: 7, h: 8, minW: 5, minH: 5 } },
  [SCREENS]: { label: 'Screens', icon: 'book', blurb: 'Every screen by group, one press to open.', defaults: { w: 4, h: 20, minW: 3, minH: 6 } },
  // Create reads these words to pick one, and names its fields in the order they are said here.
  [NUMBERS]: { label: 'Numbers', icon: 'dashboard', blurb: 'Up to six figures about a list, each next to the whole market: how many, an average, the share that are.', defaults: { w: 7, h: 4, minW: 3, minH: 3 } },
  [GROUPS]: { label: 'Breakdown', icon: 'rows', blurb: 'A list by sector, theme, setup or any other group: how many in each, or an average or share of a second field.', defaults: { w: 6, h: 9, minW: 4, minH: 4 } },
  [SPREAD]: { label: 'Spread', icon: 'breadth', blurb: 'How one number is spread over a list, where the middle is, and where the selected stock stands.', defaults: { w: 7, h: 7, minW: 4, minH: 5 } },
  [PLOT]: { label: 'List scatter', icon: 'graph', blurb: 'Every stock on a list by two numbers, across and up, with a third for size.', defaults: { w: 8, h: 10, minW: 5, minH: 6 } },
  [HEAT]: { label: 'Heat map', icon: 'board', blurb: 'The stocks of a list as tiles, by group, sized by one number and colored by another.', defaults: { w: 10, h: 10, minW: 5, minH: 6 } },
  [DAYS]: { label: 'Matches by day', icon: 'calendar', blurb: 'How many stocks a screen found on each past day, up to a year back, and which were new or gone.', defaults: { w: 8, h: 9, minW: 5, minH: 5 } },
  [COMPARE]: { label: 'Compare screens', icon: 'columns', blurb: 'Two screens side by side: the stocks in both, and the ones only one of them has.', defaults: { w: 6, h: 9, minW: 4, minH: 5 } },
  [CONTRACTS]: { label: 'Option contracts', icon: 'rows', blurb: 'Every listed option, narrowed by days left, distance, delta, implied volatility, price and open interest. Of the whole market, one stock or a list.', defaults: { w: 10, h: 12, minW: 5, minH: 5 } },
  [VOLUME]: { label: 'Unusual options volume', icon: 'chart', blurb: 'The stocks whose options traded the most against their own average, calls beside puts.', defaults: { w: 8, h: 12, minW: 4, minH: 5 } },
  [IV_RANK]: { label: 'IV rank', icon: 'breadth', blurb: 'Where implied volatility stands between its own low and high: the stocks at the top of their range, or at the bottom.', defaults: { w: 8, h: 12, minW: 4, minH: 5 } },
  [INTEREST]: { label: 'Open interest change', icon: 'scale', blurb: 'Where contracts were opened and closed since the day before, by stock or by contract, or for one stock.', defaults: { w: 8, h: 10, minW: 4, minH: 5 } },
  [CONTRACT]: { label: 'Contract', icon: 'flow', blurb: 'One option up close: what it costs, where it breaks even, and what a buyer makes or loses at expiry.', defaults: { w: 9, h: 8, minW: 4, minH: 5 } },
})
export const isOptionType = type => typeof type === 'string' && type.startsWith('screenOpt')
export const isScreenerType = type => Object.prototype.hasOwnProperty.call(SCREENER_WIDGETS, type)

// type -> { w, h, minW, minH }: what the board's rules (boardModel.js) and the shared drop rule read.
export const TYPES = Object.freeze({
  ...Object.fromEntries(Object.entries(WIDGET_REGISTRY).map(([id, w]) => [id, w.defaults])),
  ...Object.fromEntries(Object.entries(SCREENER_WIDGETS).map(([id, w]) => [id, w.defaults])),
})

// A phone draws the Screener's own widgets, one at a time (phone/PhoneWorkspace.jsx): Charts' have a phone page each. Why a
// stock is on the list is said with its chart, where the stock is.
const ROW = Object.freeze({ w: 24, h: 1, minW: 24, minH: 1 })
export const PHONE_TYPES = Object.freeze(Object.fromEntries(Object.keys(SCREENER_WIDGETS).filter(t => t !== WHY && !isOptionType(t)).map(t => [t, ROW])))
export const typesFor = tier => (tier === 'phone' ? PHONE_TYPES : TYPES)

export const typeName = type => SCREENER_WIDGETS[type]?.label || WIDGET_REGISTRY[type]?.labels?.header || 'Widget'
/** `label`: what the Add widget menu calls it, as the Charts board's menu does. Two widgets can share a header ("News"); no two
 *  share this. */
export const typeMeta = type => (isScreenerType(type) ? SCREENER_WIDGETS[type] : { ...catalogMeta(type), label: WIDGET_REGISTRY[type]?.labels?.menu || typeName(type) })

// The Add widget menu: the Screener's own first, then the Charts board's. ⛔ `scanner` is left out:
// it is the older scanner in a Charts widget, and here a Results widget is the scanner. The stock
// news widget Charts keeps off its own menu is offered: it follows the selected stock.
const OWN = Object.keys(SCREENER_WIDGETS)
export const MENU_TYPES = Object.freeze([...OWN, ...new Set([...WORKSPACE_PICKER_TYPES, 'news'].filter(t => t !== 'scanner' && WIDGET_REGISTRY[t]))])
// What the Charts board keeps off its menu, and so does this one: a member may still ask for one by name.
export const NOT_ON_MENU = Object.freeze(HIDDEN_WIDGETS.filter(t => WIDGET_REGISTRY[t] && !MENU_TYPES.includes(t)))

// What a Screener board can hold: every widget the Charts board offers, and the Screener's own.
//
// METADATA ONLY, like the Charts registry (widgets/registry.js): names, sizes, which menu. The
// components are bound in screenerWidgets.jsx. The Screener's types live here and not in the Charts
// registry, because a Charts board, a phone chart and a journal note cannot draw them.
//
// ⛔ Every Screener type starts with `screen`, and none may be a Charts type's name: a board holds
// both, and one name must mean one widget (widgetTypes.test.js).
import { WIDGET_REGISTRY, WORKSPACE_PICKER_TYPES, catalogMeta } from '../../../widgets/registry'

export const RESULTS = 'screenResults'
export const WHY = 'screenWhy'
export const SCREENS = 'screenList'

export const SCREENER_WIDGETS = Object.freeze({
  [RESULTS]: { label: 'Results', icon: 'screener', blurb: 'A screen of your own and the stocks it finds.', defaults: { w: 7, h: 12, minW: 4, minH: 4 } },
  [WHY]: { label: "Why it's here", icon: 'scale', blurb: 'The setup, and the rules the selected stock passed.', defaults: { w: 7, h: 8, minW: 5, minH: 5 } },
  [SCREENS]: { label: 'Screens', icon: 'book', blurb: 'Every screen by group, one click to open.', defaults: { w: 4, h: 20, minW: 3, minH: 6 } },
})
export const isScreenerType = type => Object.prototype.hasOwnProperty.call(SCREENER_WIDGETS, type)

// type -> { w, h, minW, minH }: what the board's rules (boardModel.js) and the shared drop rule read.
export const TYPES = Object.freeze({
  ...Object.fromEntries(Object.entries(WIDGET_REGISTRY).map(([id, w]) => [id, w.defaults])),
  ...Object.fromEntries(Object.entries(SCREENER_WIDGETS).map(([id, w]) => [id, w.defaults])),
})

export const typeName = type => SCREENER_WIDGETS[type]?.label || WIDGET_REGISTRY[type]?.labels?.header || 'Widget'
export const typeMeta = type => (isScreenerType(type) ? SCREENER_WIDGETS[type] : { label: typeName(type), ...catalogMeta(type) })

// The Add widget menu: the Screener's own first, then the Charts board's. ⛔ `scanner` is left out:
// it is the older scanner in a Charts widget, and here a Results widget is the scanner. The stock
// news widget Charts keeps off its own menu is offered: it follows the selected stock.
const OWN = Object.keys(SCREENER_WIDGETS)
export const MENU_TYPES = Object.freeze([...OWN, ...new Set([...WORKSPACE_PICKER_TYPES, 'news'].filter(t => t !== 'scanner' && WIDGET_REGISTRY[t]))])

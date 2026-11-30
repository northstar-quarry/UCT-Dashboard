// app/src/components/chart/house/traderTemplates.js
//
// ─── ⭐ H14 — TRADER TEMPLATES, CREDITED ────────────────────────────────────────────────────────────────────────────
//
// The templates a member starts from are the ones the repo already ships, each with the credit its own data carries:
//   * the HOUSE SET (`house/houseIndicators.json`): credited to UCT's house set and, where the entry carries
//     `starter`, to the starter ask it was built from (`starters.asks[]`: its id and theme);
//   * the FIRM'S SETUPS (`engine/ast/starterScans.json`, keyed by a setup name `constants/setupGroups.js` declares):
//     credited to the firm's setup by its own name and family, and to the screen its grounding cites.
//
// ⛔ NO SECOND REGISTRY AND NO INVENTED CREDIT. Nothing here holds a template: these read the two catalogues and the
//    taxonomy that already exist, and a credit is only ever a field one of them carries. A setup with no family in
//    the taxonomy, or a house entry with no ask, is credited to what is known and nothing more.

/** The credit line of one house indicator. `starters` is the set's `starters` block; without it, the theme the
 *  house tab already read off that block (`withStarterThemes`) is used. */
export function houseCredit(entry, starters = null) {
  const asks = starters && Array.isArray(starters.asks) ? starters.asks : []
  const found = entry && entry.starter ? asks.find((a) => a && a.id === entry.starter) : null
  const ask = found || (entry && entry.starter && entry.theme ? { id: entry.starter, theme: entry.theme } : null)
  return ask
    ? `UCT house set, built from starter ask ${ask.id} (${ask.theme})`
    : 'UCT house set'
}

/** The family a setup belongs to in the firm's taxonomy, or null. */
export function familyOf(setup, groups) {
  const g = (Array.isArray(groups) ? groups : []).find((x) => x && Array.isArray(x.setups) && x.setups.includes(setup))
  return g ? g.label : null
}

/** The credit line of one firm starter scan. */
export function starterCredit(setup, spec, groups) {
  const family = familyOf(setup, groups)
  const screens = (spec && Array.isArray(spec.grounding) ? spec.grounding : [])
    .map((g) => g && typeof g.screen === 'string' ? g.screen : null).filter(Boolean)
  const head = `The firm's ${family ? `${family} ` : ''}setup "${setup}"`
  return screens.length ? `${head}, grounded in the ${screens.join(', ')} screen` : head
}

/**
 * Every credited template, house set first: `[{id, kind, name, credit, def?, tree?}]`.
 * @param {{house?: object, catalog?: object, groups?: object[]}} src the two catalogues and the taxonomy, as shipped
 */
export function templatesOf({ house = null, catalog = null, groups = [] } = {}) {
  const out = []
  for (const h of (house && Array.isArray(house.indicators) ? house.indicators : [])) {
    if (!h || !h.definition) continue
    out.push({ id: `house:${h.slug}`, kind: 'house', name: h.name, credit: houseCredit(h, house.starters), def: h.definition })
  }
  const starters = (catalog && catalog.starters) || {}
  for (const g of (Array.isArray(groups) ? groups : [])) {
    for (const setup of g.setups || []) {
      const spec = starters[setup]
      if (!spec || !spec.ast) continue
      out.push({ id: `setup:${setup}`, kind: 'setup', name: setup, credit: starterCredit(setup, spec, groups), tree: spec.ast })
    }
  }
  return out
}

// CAPABILITY REGRESSION (Mission 2) — the canonical registry, as production builds it.
//
// Two configurations, both read from the REAL register functions (builtins.js), never from a hand list:
//   • PROD_KINDS — production's data kinds (web; armed 2026-11-24 by the integrator under the owner's delegation;
//     pinned by agentProdKinds.test.js): what the Agent registers in production. The corpus and the golden
//     workflows run under this one.
//   • ALL_KINDS  — every server-gated kind switched on: the WHOLE catalog, dark capabilities included. The
//     inventory and the "a new capability needs a regression entry" rail read this one, so a capability that
//     ships dark is caught the day it ships, not the day its flag flips.
import { vi } from 'vitest'
import { registerBuiltins, registerServerGatedBuiltins } from '../../../builtins'
import '../../../terminalWaves'  // the Terminal data waves: registerServerGatedBuiltins() runs them only once this module has loaded (terminalWavesHook.js)
import { allCapabilityNames } from '../../../capabilities'
import { loadAgentConfig, _resetAgentConfig } from '../../../agentClient'
import { ROUTING_59_ACTIONS } from '../../../routing59'

// ⚠ keep equal to agentProdKinds.test.js PROD_KINDS (inventory.test.js pins the two by reading that file's text)
// ⛔ (owner temporary disable 2026-11-28, until the #3066 follow-up GO) wave 13's six kinds are out of it, as in production; ALL_KINDS still holds them and wave 14's
export const PROD_KINDS = ['instrument.resolve', 'quote', 'quotes', 'bars.daily', 'fundamentals', 'earnings',
  'news.company', 'themes', 'screen.run', 'screen.count', 'screen.saved', 'cot.positioning', 'history.eventStudy',
  'breadth.current', 'ratings', 'rs.leadership', 'analyst.actions', 'highsLows.session', 'levels.darkpool',
  'highsLows.yearly', 'themes.rotation', 'confluence.board', 'earnings.expectedMove', 'levels.gamma',
  'flow.topPicks', 'flow.record', 'earnings.reactions', 'earnings.season', 'group.drill', 'short.interest',
  'short.list', 'seasonality.stock', 'seasonality.board', 'options.tideHistory', 'options.oiChange',
  'rates.treasury', 'market.regime', 'stock.setups', 'stock.eventsTimeline', 'uct20.list', 'options.ivHistory',
  'dilution.watch', 'stock.corporateActions', 'calendar.ipos', 'calendar.dividends', 'rates.auctions',
  'rates.realYields', 'stock.stats', 'stock.volumeFootprint', 'stock.factorExposure', 'stock.setupHistory',
  'company.publicRecords', 'ownership.funds', 'groups.rank', 'groups.crowding', 'earnings.seasonBySector',
  'estimates.revisionBreadth', 'options.ivRankLeaders', 'ipo.lockups', 'cot.byTrader', 'estimates.history',
  'analyst.ratings', 'company.segments', 'stock.failsToDeliver', 'company.deals']
// every kind once (since 2026-11-24 most of the dark kinds below are in PROD_KINDS too)
export const ALL_KINDS = [...new Set([...PROD_KINDS, 'history.eventStudy', 'research.company', 'knowledge.search', 'setup.playbook', 'setup.record',
  'index.quote', 'commodity.quote', 'crypto.quote', 'cot.positioning', 'rs.leadership', 'catalysts.board',
  // terminal data wave 1 (#1584, dark): the Agent half of the UPDG / HILO / SCTR / LEAD / LVL terminal panels
  'analyst.actions', 'highsLows.session', 'sectors.performance', 'leaders.longRun', 'levels.darkpool',
  // terminal data wave 2 (dark): the Agent half of the H52 / TROT / CONFL / EXMV / TSRC terminal panels
  'highsLows.yearly', 'themes.rotation', 'confluence.board', 'earnings.expectedMove', 'earnings.callSearch',
  // terminal data wave 3 (dark): the Agent half of the LVL panel's options levels, the TOPF panel, the Flow Record page and the EMOV panel
  'levels.gamma', 'flow.topPicks', 'flow.record', 'earnings.reactions',
  // terminal data wave 4 (dark): the Agent half of the ERNS / CEOS / GRP terminal panels
  'earnings.season', 'earnings.callThemes', 'group.drill',
  // terminal data wave 5 (dark): the Agent half of the SHINT / SHRTS terminal panels (FINRA short interest)
  'short.interest', 'short.list',
  // terminal data wave 6 (dark): the Agent half of the SEAS / SEASB / TIDEH / OIC / RATES terminal panels
  'seasonality.stock', 'seasonality.board', 'options.tideHistory', 'options.oiChange', 'rates.treasury',
  // terminal data wave 7 (dark): the Agent half of the REGM / TECH / EVTS / IVH / DILU terminal panels and the UCT 20 page
  'market.regime', 'stock.setups', 'stock.eventsTimeline', 'uct20.list', 'options.ivHistory', 'dilution.watch',
  // terminal data wave 8 (dark): the Agent half of the CACT / IPO / DVD terminal panels
  'stock.corporateActions', 'calendar.ipos', 'calendar.dividends',
  // terminal data wave 9 (dark): the Agent half of the AUCT panel, the real-yield block of RATES and the FED panel
  'rates.auctions', 'rates.realYields', 'fed.watch',
  // terminal data wave 10 (dark): the Agent half of the STAT / VFP / FCTX / SETH / PUBR panels and the OWN panel's N-PORT block
  'stock.stats', 'stock.volumeFootprint', 'stock.factorExposure', 'stock.setupHistory', 'company.publicRecords', 'ownership.funds',
  // terminal data wave 11 (dark): the Agent half of GRPS RANK, GRPS CROWDING, ERNSC, EEHSC, OSCR RICH / CHEAP, IPO LOCKUP and COT by trader type
  'groups.rank', 'groups.crowding', 'earnings.seasonBySector', 'estimates.revisionBreadth', 'options.ivRankLeaders', 'ipo.lockups', 'cot.byTrader',
  // terminal data wave 12 (dark): the Agent half of RTG, EEH, ANR, SEG, FTD and one stock's MNA / IDXC
  'ratings', 'estimates.history', 'analyst.ratings', 'company.segments', 'stock.failsToDeliver', 'company.deals',
  // terminal data wave 13 (dark): the Agent half of INS (with INS CLUSTER), MKTH, ECON, LIQ, OIL and ANLG
  'insider.market', 'market.history', 'econ.latest', 'market.liquidity', 'market.oil', 'market.analogs',
  // terminal data wave 14 (dark): the Agent half of OHIS, POS, FEED, CONG, the bare MNA / IDXC, SETH and PCHG
  'options.straddleHistory', 'options.positioning', 'filings.feed', 'congress.trades', 'market.deals', 'market.setupStudy', 'market.periodChange',
  // terminal data wave 15 (dark): the Agent half of the bare FTD, the bare OIC and PEER's licensed list
  'market.failsToDeliver', 'options.oiChangeMarket', 'peers.related',
  // terminal data wave 16 (dark): the Agent half of VOL with OVS, FSRC, FIL and FUND
  'options.volatility', 'filings.search', 'filings.blackline', 'fundamentals.history',
  // Research S4-3 (dark; /config `study` for a listed admin only): the study catalog and the isolated study run
  'catalog.describe', 'study.run',
  // SC-3 (dark): one stock against a screen's conditions (model-isolated; screener.explain is local-only)
  'screen.explain'])]

/** PKG2: the data kinds an entry runs under. `"kinds": "ALL"` marks an entry run only by corpus.dark.test.jsx with every
 *  gated kind on (written while its kind was not in production's list: the asset quotes, and before 2026-11-24
 *  history.eventStudy and the terminal data waves); every other entry runs under PROD_KINDS. */
export const kindsFor = (entry) => (entry?.kinds === 'ALL' ? ALL_KINDS : PROD_KINDS)
export const isDark = (entry) => entry?.kinds === 'ALL'
/** ROUTING BUDGET 59 (UCT_AGENT_ROUTING_59_ENABLED, routing59.js): an entry that NEEDS an action registered only behind that
 *  flag. Derived from `needs` (never a list of ids). A dark entry that needs one runs in corpus.dark59.test.jsx (the explicit
 *  flag-ON dark suite) and NOT in corpus.dark.test.jsx: the two sets partition the dark corpus (darkPartition.test.js). */
export const needsRouting59 = (entry) => (entry?.needs || []).some(a => ROUTING_59_ACTIONS.includes(a))
export const isDarkFlagOff = (entry) => isDark(entry) && !needsRouting59(entry)
export const isDarkFlagOn = (entry) => isDark(entry) && needsRouting59(entry)

/** The /api/agent/config answer for a kinds list (coach on only for the whole catalog). `routing59: true` (an EXPLICIT
 *  option, never a default) adds `routing_59: true` — UCT_AGENT_ROUTING_59_ENABLED on; without it the key is absent. */
export const configFor = (kinds, { routing59 = false } = {}) => ({ stream: false, nl1: false, data: true, scan: kinds.includes('screen.run'), data_kinds: kinds, news: true,
  planner: 'v1', coach: kinds === ALL_KINDS, ...(kinds === ALL_KINDS ? { study: true } : {}), ...(routing59 === true ? { routing_59: true } : {}) })

/** Registers the built-ins and the server-gated capabilities a server serving `kinds` would activate (`routing59: true`: with
 *  UCT_AGENT_ROUTING_59_ENABLED on, so its gated actions register too). */
export async function registerCatalog(kinds = PROD_KINDS, { routing59 = false } = {}) {
  registerBuiltins()
  const ungated = new Set(allCapabilityNames())
  _resetAgentConfig()
  const saved = globalThis.fetch
  globalThis.fetch = vi.fn(async (url) => new Response(JSON.stringify(String(url).endsWith('/api/agent/config') ? configFor(kinds, { routing59 }) : {}),
    { status: String(url).endsWith('/api/agent/config') ? 200 : 404, headers: { 'content-type': 'application/json' } }))
  await loadAgentConfig()
  registerServerGatedBuiltins()
  globalThis.fetch = saved
  const all = allCapabilityNames()
  return { all: [...all].sort(), ungated: [...ungated].sort(), gated: all.filter(n => !ungated.has(n)).sort() }
}

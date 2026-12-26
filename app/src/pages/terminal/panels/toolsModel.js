// TOOLS, the pure half: every tool in plain words, grouped by what a trader wants to find out.
//
// ⛔ THE REGISTRY IS THE LIST. This file only gives a code a home and plainer words. A code nobody placed here still shows, under
// "Everything else" with its own label, so a new function can never be missing from the page (toolsModel.test.js says so by name).
import { FUNCTIONS, flagOn } from '../functions'

export const TOOLS_CODE = 'TOOLS'
/** `CODE: plain name | one line`, a group at a time. An empty line = the name says it. */
const PLACED = [
  ['Find stocks', {
    TABLE: 'Build your own table|Your stocks, columns, filters and formulas', SCR: 'Stock screener|Filter the whole market', BRKO: 'Ready to break out|Tight, near a buy point, getting stronger',
    RSL: 'Strongest stocks|Top names by strength against the market', RSS: 'Strength screens|Leaders, new highs, exit warnings', LEAD: 'Long-run leaders|Biggest gainers, volume records, new listings',
    H52: 'New 52-week highs and lows|', HILO: 'Highs and lows of the day|Live', UNVOL: 'Unusual volume|Far above normal for the time of day', U20: 'UCT 20|Our leadership list',
    SHRTS: 'Most shorted stocks|', SCAT: 'Plot two numbers against each other|Any two, for a whole list', DLST: 'Delisted stocks|Charts of names that are gone', CONG: 'What Congress is trading|', INS: 'Insider buying and selling|Across the market',
  }],
  ['One stock', {
    PAGE: 'Everything on one page|Price, ratings, value, owners, peers', MOVE: 'Why is it moving|News, filings and flow behind the move', GRADE: 'Grade this stock|Buy, hold or skip, with reasons', GP: 'Price chart|',
    CIQ: 'What the chart is setting up|Levels, bases, buy points', TECH: 'Technical read|', METR: 'Any metric over time|P/E, short interest, strength and more', DES: 'What the company does|', CN: 'Company news|', UCN: 'News wire history|',
    CATS: 'Past catalysts|', PEER: 'Against its peers|', CMP: 'Compare two stocks|', REL: 'Relative performance|One stock against another', CORR: 'What it moves with|Correlation of daily returns', STAT: 'Volatility, beta and drawdowns|',
    SEAS: 'Best and worst months|', VFP: 'Volume footprint and gaps|Signs of buying and selling', FCTX: 'What drives it|Market, growth, value, momentum', EVTS: 'Timeline of events|', HIS: 'Everything UCT has said on it|', RES: 'Full research page|Opens its own page',
    ASK: 'Ask a question|In plain English, about any stock or the market', TWT: 'Posts about it on X|', ATTN: 'How much the room mentions it|', DPTH: 'All the research panels at once|', LEARN: 'Lessons on this stock|', MB: 'Model Book examples|',
  }],
  ['Company numbers', {
    FA: 'Financials|Income, balance sheet, cash flow', FUND: 'Company numbers over the years|From its own SEC filings', SEG: 'Where its sales come from|By product and region', CAP: 'What the company has been worth|', EE: 'Earnings estimates|',
    EEH: 'How estimates have changed|', ANR: 'What analysts say|', RTG: 'UCT rating|', OWN: 'Who owns it|', PPL: 'Who runs it|Pay and insider trades', SHINT: 'Short interest history|', FTD: 'Fails to deliver|', DILU: 'Is it selling more shares|Dilution watch',
    CACT: 'Splits and dividends|', ETF: 'Funds that hold or track it|', CF: 'SEC filings|', FEED: 'New filings as they land|', FIL: 'What changed in its filings|', FSRC: 'Search the text of filings|', PUBR: 'Government contracts and drug trials|',
  }],
  ['The market today', {
    FRONT: 'The market on one page|', MKTS: 'Index funds, rates and Bitcoin|', MOST: 'Movers|Gainers, losers, unusual volume', BRD: 'Market breadth|How many stocks are taking part', NHNL: 'New highs and lows through the day|', REGM: 'Our market call|And how much to have invested',
    SCTR: 'Sectors ranked|', THMS: 'Themes|Leaders and laggards by period', TROT: 'Theme rotation|What money is moving into', RRG: 'Rotation map|Which groups are improving', IMOV: 'Who is moving a theme or an index fund|', GRP: 'Inside a sector or theme|', GRPS: 'Every sector and industry compared|',
    PCHG: 'Performance between two dates|', NEWS: 'Every headline|', UNEWS: 'Live news wire|', IDAY: 'Market update|Written through the day', WIRE: 'Morning Wire|', SENT: 'How investors feel|Surveys, put/call, Fear and Greed', COINS: 'Crypto|', UPDG: 'Upgrades and downgrades|',
    CATH: 'Past days of catalysts|', MNA: 'Mergers|', IDXC: 'Joining or leaving an index|',
  }],
  ['Earnings and dates', {
    CAL: 'Calendar|Earnings and events', ERNS: 'Earnings season|Who reports, the priced move, the result', ERN: 'One earnings report|', EMOV: 'How each reporter moved|', EXMV: 'Priced move into earnings|Against past reports', ERX: 'How it reacts to earnings|',
    TRAN: 'Earnings calls|', TSRC: 'Search every call|', CEOS: 'What CEOs are saying|Phrases rising across calls', ERNSC: 'Earnings by sector|', EEHSC: 'Estimate changes by sector|', IPO: 'New listings|', DVD: 'Dividends and splits ahead|', MYST: 'My stocks this week|',
  }],
  ['Options and big money', {
    FLWL: "The day's largest options trades|", FLOW: 'Options flow|', TIDE: 'Options money through the day|', TIDEH: 'Options money by day|', TOPF: 'Our top flow picks|', CONFL: 'Dark pool and options agree|', ACCUM: 'Contracts bought again and again|', LIVE: 'Live options tape|', DP: 'Dark pool prints|',
    LVL: 'Key levels|Call wall, put wall, dark pool', GEX: 'Gamma by strike|', POS: 'Where options are piled up|', OMON: 'Option chain|', OSCR: 'Options screener|', STRS: 'Options strategy ideas|', OIC: 'Open interest change|', IVH: 'Are its options cheap or dear|', OVS: 'Volatility surface|',
    VOL: 'Volatility numbers|', OHIS: 'Past options moves|', OBT: 'Test an options trade|', FREC: 'How our flow calls did|', TAS: 'Live trades|Time and sales',
  }],
  ['The economy', {
    ECON: 'Economy dashboard|Inflation, jobs, growth, housing', ECOS: 'Chart any economic number|', RATES: 'Treasury yields|', AUCT: 'Treasury auctions|', FED: 'Fed watch|', LIQ: 'Money in the system|', OIL: 'Weekly oil report|', COT: 'How futures traders are positioned|',
  }],
  ['Looking back', {
    SETH: 'How setups have worked|In every correction and rally', EVST: 'What happened next|Build your own study', ANLG: 'Days like today|', MKTH: 'Every correction and bear market|', SEASB: 'Best months for each sector|',
  }],
  ['My trading', {
    SINCE: 'What changed on my names|', DROP: 'What if the market drops|What it would do to my positions', MON: 'My watchlists, live|', ALRT: 'Price alerts|', PLAN: 'Trade plan|Buy point, stop, alerts', SIZE: 'Position size|', CHK: 'Check before I trade|', PERF: 'My results|', MYH: 'My history on this stock|',
    RISK: 'Risk across my positions|', JRNL: 'Journal|', NB: 'Notebook|', RSCH: 'My notes on this stock|', DR: 'My decisions on this stock|',
  }],
  ['Around UCT', { HELP: 'Codes and keyboard shortcuts|', DASH: 'Dashboard|', CHRT: 'Charts|', DESK: 'The Desk|', COMM: 'Community|', FORM: 'Formula reference|' }],
]

/** Never on the page: the trader archive is not put in front of members (owner ruling 2026-10-17), and TOOLS is the page itself. */
export const LEFT_OFF = Object.freeze(['WHO', 'TOOLS'])

/** `[{ group, tools: [{ code, name, about, stock }] }]` for what this account can open. `stock` = it needs a ticker. */
export function toolGroups({ auth = null, functions = FUNCTIONS } = {}) {
  const known = !(auth?.loading || auth?.authTransient)
  const open = functions.filter((f) => {
    if (LEFT_OFF.includes(f.code)) return false
    const v = [f.market, f.ticker].filter(Boolean)
    return !(known && v.length && !v.some((x) => !x.flag || flagOn(auth, x.flag)))
  })
  const by = new Map(open.map((f) => [f.code, f]))
  const out = PLACED.map(([group, words]) => ({
    group,
    tools: Object.entries(words).filter(([code]) => by.has(code)).map(([code, text]) => {
      const f = by.get(code)
      by.delete(code)
      const [name, about] = text.split('|')
      return { code, name, about, stock: !f.market, takesStock: !!f.ticker, words: f.keywords || [] }
    }),
  }))
  const rest = [...by.values()].map((f) => ({ code: f.code, name: f.label, about: '', stock: !f.market, takesStock: !!f.ticker, words: f.keywords || [] }))
  if (rest.length) out.push({ group: 'Everything else', tools: rest })
  return out.filter((g) => g.tools.length)
}

export const PLACED_CODES = Object.freeze(PLACED.flatMap(([, w]) => Object.keys(w)))

/** The groups with only the tools whose name, line, code, registry words or group match every word typed. */
export function matchTools(groups, typed) {
  const words = String(typed || '').toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return groups
  return groups.map((g) => ({
    ...g,
    tools: g.tools.filter((t) => {
      const hay = [t.name, t.about, t.code, g.group, ...t.words].join(' ').toLowerCase()
      return words.every((w) => hay.includes(w))
    }),
  })).filter((g) => g.tools.length)
}

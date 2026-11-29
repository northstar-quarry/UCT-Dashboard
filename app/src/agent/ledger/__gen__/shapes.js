// ── M1 · THE GENERATED ROW SHAPES (design §5 "Generated rows"; PR1 uses the subset its census needs) ─────────────────
//
// Shapes, never AUDIT's private probe sentences. A row = a board × an ordered pair of clauses (each naming its own chart by
// ticker or by place) × a joiner × a model-plan variant. Every row runs on the real panel (routing and readers decide
// whether the model is asked at all; a scripted plan waits for it if it is).
//   variant  ideal          each clause's op on its own chart
//            crossed-swap   the two clauses' ops exchanged between their charts
//            one-dropped    the second clause's op missing from the plan
//            extra-write    the ideal plan plus a write on a chart no clause names
export const BOARDS = {
  two: { syms: ['NVDA', 'AMD'], places: ['left', 'right'] },
  four: { syms: ['SPY', 'QQQ', 'NVDA', 'TSLA'], places: ['top left', 'top right', 'bottom left', 'bottom right'] },
}
export const FAMILIES = [
  { say: (who) => `make ${who} weekly`, tf: 'W' },
  { say: (who) => `switch ${who} to monthly`, tf: 'M' },
]
export const JOINERS = [' and ', ', then ', '; ']
export const VARIANTS = ['ideal', 'crossed-swap', 'one-dropped', 'extra-write']
export const METHODS = ['ticker', 'place']
// 'reader': words the instant readers take (the compound path); 'model': words they leave to the model (its plan variants run)
export const PHRASINGS = {
  reader: (who, k) => (k === 0 ? `make ${who} weekly` : `switch ${who} to monthly`),
  model: (who, k) => (k === 0 ? `could you give ${who} a calmer weekly feel` : `let ${who} breathe on a monthly view`),
}

/** [{ id, board, text, plan(body) → env ops, charts: [i, j], variant }] */
export function generateRows() {
  const rows = []
  for (const [bname, b] of Object.entries(BOARDS)) {
    for (const [phrasing, say] of Object.entries(PHRASINGS)) for (const method of METHODS) {
      for (const [i, j] of [[0, 1], [1, 0]]) {
        for (const joiner of JOINERS) {
          for (const variant of VARIANTS) {
            const who = (k) => (method === 'ticker' ? `the ${b.syms[k]} chart` : `the ${b.places[k]} chart`)
            if (phrasing === 'reader' && variant !== 'ideal') continue        // the readers never see a plan: one row is enough
            const text = `${say(who(i), 0)}${joiner}${say(who(j), 1)}`
            rows.push({ id: `${bname}/${phrasing}/${method}/${i}${j}/${JSON.stringify(joiner)}/${variant}`, board: bname, text, variant, charts: [i, j], syms: b.syms })
          }
        }
      }
    }
  }
  return rows
}

/** The scripted model plan for a row (refs read from the turn body's context, by label). */
export function planFor(row) {
  return (body) => {
    const ref = (k) => body.context.charts.find(c => c.label === `Chart (${row.syms[k]})`)?.ref
    const op = (k, tf) => ({ action: 'chart.setTimeframe', target: ref(k), args: { timeframe: tf } })
    const [i, j] = row.charts
    const ideal = [op(i, 'W'), op(j, 'M')]
    if (row.variant === 'crossed-swap') return [op(j, 'W'), op(i, 'M')]
    if (row.variant === 'one-dropped') return [ideal[0]]
    if (row.variant === 'extra-write') {
      const other = row.syms.findIndex((_, k) => k !== i && k !== j)
      return other >= 0 ? [...ideal, op(other, 'D')] : ideal
    }
    return ideal
  }
}

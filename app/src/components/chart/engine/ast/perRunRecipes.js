// app/src/components/chart/engine/ast/perRunRecipes.js
//
// ENGINE 133: the built-ins that are SUMS OF OTHERS, where the code runs on some bars.
//
// `pineRuntimeFrontend.js::perRunCall` steps the primitives (`ta.sma`, `ta.ema`, `ta.change`, …) once per run of their
// call. These are written over those primitives, so each is answered by the states the captures settled, and each was
// itself read off TradingView: `hist-check-7` (Pine v4) and `hist-check-8` (v6), NYSE:RDDT 1D from its first bar, in a
// block of a function called every bar, in a root block and in an arm of `?:`, 0 misses.
//
// ⛔ EVERY STATEFUL CALL HERE RUNS UNCONDITIONALLY. A call inside an arm of `?:` would step only on the bars the arm is
// taken, which is not what a built-in's own body does; a condition is multiplied in as 1 or 0 instead.

/** Pine's own parameter names, so a call that names its arguments is read in order. */
export const PER_RUN_PARAMS = Object.freeze({
  'ta.sma': ['source', 'length'], 'ta.ema': ['source', 'length'], 'ta.rma': ['source', 'length'], 'ta.wma': ['source', 'length'],
  'ta.hma': ['source', 'length'], 'ta.vwma': ['source', 'length'], 'ta.swma': ['source'], 'ta.rsi': ['source', 'length'],
  'ta.stdev': ['source', 'length', 'biased'], 'ta.variance': ['source', 'length', 'biased'], 'ta.dev': ['source', 'length'],
  'ta.median': ['source', 'length'], 'ta.mode': ['source', 'length'], 'ta.range': ['source', 'length'], 'math.sum': ['source', 'length'],
  'ta.highest': ['source', 'length'], 'ta.lowest': ['source', 'length'], 'ta.highestbars': ['source', 'length'], 'ta.lowestbars': ['source', 'length'],
  'ta.change': ['source', 'length'], 'ta.mom': ['source', 'length'], 'ta.roc': ['source', 'length'], 'ta.rising': ['source', 'length'],
  'ta.falling': ['source', 'length'], 'ta.cum': ['source'], 'ta.barssince': ['condition'], 'ta.valuewhen': ['condition', 'source', 'occurrence'],
  'ta.crossover': ['source1', 'source2'], 'ta.crossunder': ['source1', 'source2'], 'ta.cross': ['source1', 'source2'],
  'ta.atr': ['length'], 'ta.cci': ['source', 'length'], 'ta.mfi': ['series', 'length'], 'ta.percentrank': ['source', 'length'],
  'ta.linreg': ['source', 'length', 'offset'], 'ta.alma': ['series', 'length', 'offset', 'sigma'], 'ta.cog': ['source', 'length'],
  'ta.stoch': ['source', 'high', 'low', 'length'], 'ta.wpr': ['length'], 'ta.correlation': ['source1', 'source2', 'length'],
  'ta.tsi': ['source', 'short_length', 'long_length'], 'ta.cmo': ['series', 'length'], 'ta.bbw': ['series', 'length', 'mult'],
  'ta.kcw': ['series', 'length', 'mult', 'useTrueRange'], 'ta.max': ['source'], 'ta.min': ['source'],
  'ta.percentile_linear_interpolation': ['source', 'length', 'percentage'], 'ta.percentile_nearest_rank': ['source', 'length', 'percentage'],
})

const maker = (tok) => {
  const c = (name, ...args) => ({ type: 'call', name, args: args.map((value) => ({ name: null, value, tok })), tok })
  const b = (op, left, right) => ({ type: 'binary', op, left, right, tok })
  const n = (value) => ({ type: 'number', value, tok })
  const nm = (name) => ({ type: 'name', name, tok })
  const one = (test) => ({ type: 'ternary', test, yes: n(1), no: n(0), tok })
  return { c, b, n, nm, one }
}

/** name -> (given, make, fold) => tree, or null. `fold(node)` is a number fixed before bar 0, or null. */
const RECIPES = Object.freeze({
  'ta.stoch': (a, { c, b, n }) => (a.length !== 4 ? null
    : b('/', b('*', n(100), b('-', a[0], c('ta.lowest', a[2], a[3]))), b('-', c('ta.highest', a[1], a[3]), c('ta.lowest', a[2], a[3])))),
  'ta.wpr': (a, { c, b, n, nm }) => (a.length !== 1 ? null
    : b('/', b('*', n(100), b('-', nm('close'), c('ta.highest', nm('high'), a[0]))),
      b('-', c('ta.highest', nm('high'), a[0]), c('ta.lowest', nm('low'), a[0])))),
  'ta.correlation': (a, { c, b }) => (a.length !== 3 ? null
    : b('/', b('-', c('ta.sma', b('*', a[0], a[1]), a[2]), b('*', c('ta.sma', a[0], a[2]), c('ta.sma', a[1], a[2]))),
      b('*', c('ta.stdev', a[0], a[2]), c('ta.stdev', a[1], a[2])))),
  'ta.variance': (a, { c, b, n }, fold) => {
    // ⭐ (2026-12-23) to the last digit (`hist-check-119` a3, a4, b1, b4, b8: every bar): the mean of the squares less the
    // square of the mean; over n - 1, each sum divided on its own
    const less = sample(a, fold)
    const sq = () => b('*', a[0], a[0])
    return less === null ? null : less === 0 ? b('-', c('ta.sma', sq(), a[1]), b('*', c('ta.sma', a[0], a[1]), c('ta.sma', a[0], a[1])))
      : b('-', b('/', c('math.sum', sq(), a[1]), n(less)), b('/', b('*', c('math.sum', a[0], a[1]), c('ta.sma', a[0], a[1])), n(less)))
  },
  'ta.stdev': (a, make, fold) => {
    const less = a.length === 3 ? sample(a, fold) : null
    return less === null ? null : less === 0 ? make.c('ta.stdev', a[0], a[1])
      : make.c('math.sqrt', make.c('math.max', RECIPES['ta.variance'](a, make, fold), make.n(0)))
  },
  'ta.tsi': (a, { c, b }) => {
    if (a.length !== 3) return null
    const twice = (x) => c('ta.ema', c('ta.ema', x, a[2]), a[1])
    return b('/', twice(c('ta.change', a[0])), twice(c('math.abs', c('ta.change', a[0]))))
  },
  'ta.cmo': (a, { c, b, n }) => {
    if (a.length !== 2) return null
    const gains = () => c('math.sum', c('math.max', c('ta.change', a[0]), n(0)), a[1])
    const losses = () => c('math.sum', c('math.max', b('-', n(0), c('ta.change', a[0])), n(0)), a[1])
    return b('/', b('*', n(100), b('-', gains(), losses())), b('+', gains(), losses()))
  },
  // (`hist-check-119` a8: the two bands made first, then their gap over the middle, times 100)
  'ta.bbw': (a, { c, b, n }) => {
    if (a.length !== 3) return null
    const mid = () => c('ta.sma', a[0], a[1])
    const band = (op) => b(op, mid(), b('*', a[2], c('ta.stdev', a[0], a[1])))
    return b('*', b('/', b('-', band('+'), band('-')), mid()), n(100))
  },
  'ta.kcw': (a, { c, b, n, nm }, fold) => {
    if (a.length !== 3 && a.length !== 4) return null
    const flag = a.length === 4 ? fold(a[3]) : 1
    if (flag !== 1 && flag !== 0) return null
    const range = flag === 1 ? nm('ta.tr') : b('-', nm('high'), nm('low'))
    return b('/', b('*', b('*', n(2), a[2]), c('ta.ema', range, a[1])), c('ta.ema', a[0], a[1]))
  },
  // (the internal name `PINE_TUPLE_BUILTINS.macd` gives the first value of `ta.macd`)
  macdlineleg: (a, { c, b }) => (a.length !== 3 ? null : b('-', c('ta.ema', a[0], a[1]), c('ta.ema', a[0], a[2]))),
})
/** n - 1 for `biased = false`, 0 for `biased = true` (Pine's default), or null. */
const sample = (a, fold) => {
  if (a.length !== 2 && a.length !== 3) return null
  const flag = a.length === 3 ? fold(a[2]) : 1
  if (flag === 1) return 0
  const n = fold(a[1])
  return flag === 0 && Number.isInteger(n) && n >= 2 ? n - 1 : null
}
export const hasPerRunRecipe = (name) => Object.prototype.hasOwnProperty.call(RECIPES, name)
export const perRunRecipe = (name, given, tok, fold) => (hasPerRunRecipe(name) ? RECIPES[name](given, maker(tok), fold) : null)

/** `[plus, minus, adx] = ta.dmi(n, smooth)`: `PINE_TUPLE_BUILTINS.dmi`'s body with `high - high[1]` as `ta.change(high)`, which
 *  counts the call's own runs, and each condition multiplied in. The other tuple built-ins need nothing here. */
export const perRunTupleParts = (name, given, tok) => {
  if (name !== 'ta.dmi' || given.length !== 2) return null
  const { c, b, n, nm, one } = maker(tok)
  const up = () => c('ta.change', nm('high'))
  const down = () => b('-', n(0), c('ta.change', nm('low')))
  const move = (x, y) => b('*', x(), b('*', one(b('>', x(), y())), one(b('>', x(), n(0)))))
  const line = (x, y) => c('fixnan', b('/', b('*', n(100), c('ta.rma', move(x, y), given[0])), c('ta.rma', nm('ta.tr'), given[0])))
  const plus = () => line(up, down)
  const minus = () => line(down, up)
  const sum = () => b('+', plus(), minus())
  const over = b('+', sum(), b('*', one(b('==', sum(), n(0))), b('-', n(1), sum())))
  return [plus(), minus(), b('*', n(100), c('ta.rma', b('/', c('math.abs', b('-', plus(), minus())), over), given[1]))]
}

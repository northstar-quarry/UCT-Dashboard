// app/src/components/chart/engine/lowerTfGate.js
//
// ─── ⛔⛔ THE GATE ON SERVING A READ BELOW THE CHART'S TIMEFRAME (C41) ────────────
//
// C41 proved the RULE of `request.security(syminfo.tickerid, "<5|15|60|240>", …)`
// on a daily or weekly chart — which intrabar, which session, when a chart bar
// is unknown — on TRADINGVIEW'S OWN intraday bars (`lowerTf.js`, committed
// captures). In the product the intraday bars come from OUR store
// (`/api/bars/{ticker}?tf=15`), and nobody has measured those against
// TradingView's. A value computed off bars that differ is a confident wrong
// number with a proven rule behind it — the worst kind.
//
// ⛔ SO IT ARRIVES OFF (integrator ruling, 2026-10-01). Off, a lower-timeframe
// request is refused by name — `lower-tf:store-unmeasured` — exactly where it was
// refused before C41: no `ltf` node is emitted, nothing is stamped, nothing is
// fetched. On, everything C41 built is served. What flips it is a measurement,
// not a decision: `engine/__tests__/storeIntradayAgreement.test.js` over a
// committed store payload.
//
// ⭐⭐ MEASURED 2026-12-22, AND NARROWED TO WHAT THE MEASUREMENT SUPPORTS ("closes only").
// The bar above (every price equal) is NOT met at any timeframe and stands as it is.
// What on serves now is `close`, and what is computed from it (`lowerTfProven.js`), at
// 15, 60 and 240 minutes (`lowerTfServing.js::lowerTfCodeUnproven`); 5 has its own switch below; 1 and 30 stay refused. The
// table and the bar closes were judged by: docs/pine/evidence/lower-tf-closes-only-2026-12-22.md.
// ⛔ THE FLIP TAKES AN ENGINE VERSION: number 137 is kept for it (`scriptEngineVersion.js`).
//
// ⭐ THE CONVENTION IS `runtimePaneGate.js`'S: default OFF means `=== '1'`, the
// read happens INSIDE a function (a test can flip it), the source is a late-bound
// parameter (so the fail-closed branch is provable), and it is read HERE ONLY.

import { registerLowerTfGate, registerLowerTf5Gate } from './lowerTfServing.js'

/** May a read below the chart's own timeframe be served?
 *
 *  ⛔ ONE READER, ON PURPOSE — `lowerTf.js`, whose `lowerTfRefusal` (the translate
 *  door and the bind) and `lowerTfWindowsOf` (the fetch) both ask it. A document
 *  stamped while it was on is therefore neither fetched for nor served once it is
 *  off: its `ltf` bars are unknown, never drawn.
 *
 *  @param {object} [env] injectable for tests; defaults to `import.meta.env`,
 *  bound LATE so a module-level stub is seen. */
export function lowerTfServingEnabled(env) {
  try {
    const source = env === undefined ? import.meta.env : env
    return !!source && source.VITE_PINE_LOWER_TF_ENABLED === '1'
  } catch {
    // A build with no `import.meta.env` may not quietly serve an unmeasured read.
    return false
  }
}

/** ⭐ May the 5-minute bars be served too, once the gate above is on? Off until the days of
 *  our 5-minute history that were rounded to a whole cent have been read again. */
export function lowerTf5ServingFlag(env) {
  try {
    const source = env === undefined ? import.meta.env : env
    return !!source && source.VITE_PINE_LOWER_TF_5_ENABLED === '1'
  } catch {
    return false
  }
}

// ⭐ W5-T2 — importing the gate is what hands it to the translator (`lowerTfServing.js`):
// the chart's registry imports this module, the compute closure never does. Bound with
// no argument, so the read stays late (a test's `vi.stubEnv` is still seen).
registerLowerTfGate(() => lowerTfServingEnabled())
registerLowerTf5Gate(() => lowerTf5ServingFlag())

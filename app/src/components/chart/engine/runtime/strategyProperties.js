// app/src/components/chart/engine/runtime/strategyProperties.js
//
// ⭐⭐⭐ (2027-01-01) WHAT A STRATEGY TRADES WITH IS A SETTING: its starting capital, its order size, how many entries it adds
// one way, its commission and its slippage, as TradingView's own Properties tab has them. They are written once in the
// `strategy(...)` line, so no `input` names them, and a member could only change one by asking for a new script.
//
// A load-time view like a timeframe setting (`runtimeInputs.withTimeframeInputs`): declared on a run document that holds
// orders, `fromStrategy: true`, never stored. Each default is what the declaration reads to (its own word, or its Pine
// version's), so an untouched setting hands the run nothing. A moved one is put over the declaration the broker reads,
// and the broker's own rules decide it: a size it has no rule for stops the trades by name, as one written in the script does.
import { lexPine, blockStatements, parseWholeExpression, isPunct } from '../ast/pine.js'
import { readStrategyDeclaration } from '../ast/strategyBroker.js'

const SIZE_TYPES = Object.freeze([['percent_of_equity', '% of equity'], ['cash', 'Cash amount'], ['fixed', 'Shares']])
const FEE_TYPES = Object.freeze([['percent', '% of each fill'], ['cash_per_contract', 'Per share'], ['cash_per_order', 'Per order']])
/** The settings, by what each one is in the broker's declaration. */
export const STRATEGY_KEYS = Object.freeze({
  capital: 'strategyCapital', size: 'strategyOrderSize', sizeType: 'strategyOrderSizeType', pyramiding: 'strategyPyramiding',
  fee: 'strategyCommission', feeType: 'strategyCommissionType', slippage: 'strategySlippage',
})

/** The declaration of `source` as the broker reads it, and whether an entry leaves its size to it; null for no strategy. */
function declarationOf(source) {
  let found = null
  let leaves = false
  let orders = false
  const names = new Set()
  const visit = (list, version) => {
    for (const st of list || []) {
      const toks = st.header || []
      toks.forEach((t, k) => {
        if (!t || t.kind !== 'ident') return
        names.add(t.value)
        if (!isPunct(toks[k + 1], '(')) return
        if (t.value === 'strategy' && k === 0 && !found) {
          try { found = readStrategyDeclaration(parseWholeExpression(toks), version, 'USD') } catch { found = null }
        }
        if (t.value !== 'strategy.entry' && t.value !== 'strategy.order') return
        orders = true
        let depth = 0
        let args = 1
        let sized = false
        for (let j = k + 1; j < toks.length; j++) {
          if (isPunct(toks[j], '(') || isPunct(toks[j], '[')) depth += 1
          else if (isPunct(toks[j], ')') || isPunct(toks[j], ']')) { depth -= 1; if (!depth) break }
          else if (depth === 1 && isPunct(toks[j], ',')) args += 1
          else if (depth === 1 && toks[j].value === 'qty' && isPunct(toks[j + 1], '=')) sized = true
          // the third argument by position is the size
          if (depth === 1 && args === 3 && isPunct(toks[j], ',') && !isPunct(toks[j + 2], '=')) sized = true
        }
        if (!sized) leaves = true
      })
      if (st.sub && st.sub.length) visit(st.sub, version)
    }
  }
  try {
    const lexed = lexPine(String(source || ''))
    visit(blockStatements(lexed.tokens, lexed.indents, 0), Number.isFinite(lexed.version) ? lexed.version : 1)
  } catch { return null }
  return found && orders ? { cfg: found, leaves, names } : null
}

const _specs = new Map()
/** The settings of a strategy's declaration, or []. */
export function strategySettingsOf(source) {
  if (typeof source !== 'string' || !/\bstrategy\s*\(/.test(source)) return []
  let out = _specs.get(source)
  if (out) return out
  out = []
  const d = declarationOf(source)
  if (d) {
    const { cfg } = d
    const K = STRATEGY_KEYS
    if (Number.isFinite(cfg.initialCapital)) {
      out.push({ key: K.capital, type: 'float', default: cfg.initialCapital, min: 1, label: 'Starting capital' })
    }
    if (d.leaves && Number.isFinite(cfg.qtyValue) && SIZE_TYPES.some(([t]) => t === cfg.qtyType)) {
      out.push({ key: K.size, type: 'float', default: cfg.qtyValue, min: 0.000001, label: 'Order size' })
      out.push({ key: K.sizeType, type: 'enum', default: cfg.qtyType, options: SIZE_TYPES, label: 'Order size in' })
    }
    out.push({ key: K.pyramiding, type: 'int', default: cfg.pyramiding, min: 0, max: 1000, label: 'Entries added one way (pyramiding)' })
    out.push({ key: K.fee, type: 'float', default: cfg.commission.value, min: 0, label: 'Commission' })
    out.push({ key: K.feeType, type: 'enum', default: cfg.commission.type || 'percent', options: FEE_TYPES, label: 'Commission as' })
    out.push({ key: K.slippage, type: 'int', default: cfg.slippage, min: 0, max: 10000, label: 'Slippage (ticks)' })
    // ⛔ a script that uses one of these names itself keeps it
    out = out.filter((s) => !d.names.has(s.key))
  }
  if (_specs.size >= 64) _specs.delete(_specs.keys().next().value)
  _specs.set(source, out)
  return out
}

/** A RUN document that places orders, with its declaration's settings declared. Idempotent; never stored. Asked only where the
 *  broker runs (`memberDocumentProjection.js`): without it there are no trades for them to change. */
export function withStrategySettings(def) {
  const compute = def && def.compute
  if (!compute || compute.kind !== 'runtime') return def
  const have = Array.isArray(def.inputs) ? def.inputs : []
  const taken = new Set(have.map((i) => i && i.key))
  const add = strategySettingsOf(compute.source).filter((s) => !taken.has(s.key))
    .map((s) => ({ ...s, ...(s.options ? { options: s.options.map((p) => [...p]) } : {}), fromStrategy: true }))
  return add.length ? { ...def, inputs: [...have, ...add] } : def
}

/** The broker's declaration with the member's own values over it: the declaration itself when none was moved. */
export function withStrategyValues(cfg, inputs) {
  const K = STRATEGY_KEYS
  const has = (k) => !!inputs && Object.prototype.hasOwnProperty.call(inputs, k)
  const number = (k, ok) => (has(k) && typeof inputs[k] === 'number' && Number.isFinite(inputs[k]) && ok(inputs[k]) ? inputs[k] : null)
  const oneOf = (k, types) => (has(k) && types.some(([t]) => t === inputs[k]) ? inputs[k] : null)
  const capital = number(K.capital, (v) => v > 0)
  const size = number(K.size, (v) => v > 0)
  const sizeType = oneOf(K.sizeType, SIZE_TYPES)
  const pyramiding = number(K.pyramiding, (v) => Number.isInteger(v) && v >= 0)
  const fee = number(K.fee, (v) => v >= 0)
  const feeType = oneOf(K.feeType, FEE_TYPES)
  const slippage = number(K.slippage, (v) => Number.isInteger(v) && v >= 0)
  if ([capital, size, sizeType, pyramiding, fee, feeType, slippage].every((v) => v === null)) return cfg
  const out = { ...cfg, commission: { ...cfg.commission }, defaulted: { ...cfg.defaulted } }
  if (capital !== null) { out.initialCapital = capital; out.defaulted.initialCapital = false }
  if (size !== null) out.qtyValue = size
  if (sizeType !== null) out.qtyType = sizeType
  if (size !== null || sizeType !== null) out.defaultQty = out.qtyType === 'fixed' && Number.isFinite(out.qtyValue) ? out.qtyValue : null
  if (pyramiding !== null) { out.pyramiding = pyramiding; out.defaulted.pyramiding = false }
  if (fee !== null) out.commission.value = fee
  // (a declaration with no fee may name a kind this broker does not read: it is the menu's first then)
  if (feeType !== null) { out.commission.type = feeType; out.commission.typeDefaulted = false }
  else if (out.commission.value > 0 && !out.commission.type) out.commission.type = 'percent'
  if (slippage !== null) out.slippage = slippage
  return out
}

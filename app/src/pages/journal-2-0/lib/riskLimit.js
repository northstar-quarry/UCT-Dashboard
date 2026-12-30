// What a trade risks against the member's own limit, one answer for both log forms (OverRiskNote.jsx).
import { computeImpliedRiskPct } from './disciplineGuards'

/** `risk`: percent of the account, or null when it cannot be worked out. `limit`: { cap, over, aPlus, raised, base, times }; the limit
 *  is higher for a setup the member rated A+, by the factor they set. */
export function riskLimit({ settings, setup, shares, entryPrice, stopPrice, side }) {
  const risk = computeImpliedRiskPct({ accountSize: settings?.accountSize, shares, entryPrice, stopPrice, side })
  const base = settings?.maxRiskPerTradePct
  const times = settings?.aPlusRiskMultiplier
  const aPlus = !!setup && (settings?.aPlusSetups || []).includes(setup)
  const raised = base != null && aPlus && times > 1
  const cap = raised ? base * times : base
  return { risk, limit: { cap, over: cap != null && risk != null && risk > cap, aPlus, raised, base, times } }
}

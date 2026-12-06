// ── NOT ENABLED: a plain answer for a server-gated capability whose kind this server does not serve ──────────────────
//
// 2026-12-05 live (owner tests a, j): "why is X in my scan" and a study question failed with no route at all. The browser
// registers screener.explain / study.run only while /api/agent/config serves their kinds (production listed neither), so
// the model's catalog had nothing for them and the member got whatever the model improvised ("couldn't find", a generic
// error) instead of the truth: the feature exists but is not switched on here.
//
// While the server's data gateway is ON (/config `data: true`) and such a kind is NOT served, the capability's name is
// registered as a DORMANT stand-in: the same name, target, surfaces and args (so a plan written for the real one still
// validates), a summary that says it is not enabled, and an answer that is ONE fixed sentence. It reads nothing, calls
// nothing, and makes no promise. When the kind is served later the real capability replaces it (the owner's register
// function removes the stand-in first). With the gateway OFF (or /config unread) nothing is registered: the manifest is
// exactly as before.
//
// ⛔ A stand-in is never a live capability: `dormant: true`, its own domain (`notEnabled`, so it is never an
// OUTSIDE_BUDGET domain and never arms a domain gate), and discovery's registry view leaves it out (discovery.js).
import { registerCapability, NOT_ENABLED_DOMAIN } from '../capabilities'

export { NOT_ENABLED_DOMAIN }

/** The member's sentence: `what` is the feature in trader words ("Checking why a stock is in a screen"). */
export const notEnabledLine = (what) => `${what} isn't enabled for UCT Agent here yet, so I can't do that right now.`

/**
 * Registers the dormant stand-in for `real` (the real capability's name, target, surfaces and args). `what` names the
 * feature; `when` is the one clause that tells the model when to pick it. Returns the unregister function.
 */
export function registerNotEnabled({ name, target, surfaces, args, absentAsNull, what, when }) {
  const line = notEnabledLine(what)
  return registerCapability({
    name, target, surfaces, args, ...(absentAsNull ? { absentAsNull } : {}),
    query: true,
    localOnly: true,                    // the real one is local-only; the stand-in shows nothing either way
    dormant: true,
    domain: NOT_ENABLED_DOMAIN,
    summary: `NOT ENABLED on this server: ${what}. Use it for ${when}, so the member hears that it is not switched on.`,
    hints: 'Any args. It answers one fixed sentence saying the feature is not enabled; it reads nothing. reply: nothing more.',
    answer: () => line,
  })
}

/** True for a dormant stand-in (never counted as something the Agent can do). */
export const isDormant = (cap) => cap?.dormant === true

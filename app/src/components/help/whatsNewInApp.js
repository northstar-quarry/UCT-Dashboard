// "What's new" inside the iPhone / iPad and Android apps: which of the weekly lines a member there is shown.
//
// The lines are written by staff for every member, and nothing stops one from naming another phone platform ("now on
// Android") or a price ("$20 off this week"). An app reviewer reads the same list inside the app, where an app must not
// name other mobile platforms (App Store guideline 2.3.10, and Google Play's rule the other way round) and where
// version 1.0 sells nothing, so nothing in it may be about buying (3.1.1). Inside a phone app a line is LEFT OUT when it
//   (a) names a platform other than the one the app runs on, or the desktop app or Windows; or
//   (b) is about buying: a currency amount, subscribing, upgrading a plan, a trial, a discount, checkout, billing.
// A group left with no line and a week left with no group are not drawn at all. A browser and the desktop app are
// shown every line, as before.
//
// ⛔ The bare word "price" is NOT about buying here: price alerts are the product. "Mac" and "Apple" are kept too.
// ⛔ A plain rule in code. Not a server setting and not a flag: what the app shows must not change by a switch after
//    review (App Store 2.3.1).
//
// Pure: no React, no DOM, no imports. The caller says where the page runs, in the words of lib/appPlatformCopy.js
// copyPlatform(): 'web' (a browser or the desktop app), 'ios', 'android', or 'app' (a phone app that does not say
// which it is, which therefore may name neither).

/** The other phone platform, by the words a line would use for it. */
const NAMES_ANDROID = /\bandroid\b|\bgoogle\s+play\b|\bplay\s+store\b/i
const NAMES_APPLE_PHONE = /\bi(?:phone|pad)(?:s|os)?\b|\bios\b|\bapp\s+store\b|\btest\s?flight\b/i
/** The desktop app, in either phone app. "Windows" with its capital only: a chart's windows are not a platform. */
const NAMES_DESKTOP = [/\bdesktop\s+app(?:lication)?s?\b/i, /\bWindows\b/]

/** About buying. Each is a phrase a line about money uses; none of them is the word "price". */
const ABOUT_BUYING = [
  /[$€£]\s?\d/,                                   // a currency amount: $20, € 9, £5.50
  /\b\d[\d,.]*\s?(?:usd|dollars?)\b/i,            // 20 dollars, 9.99 USD
  /\bsubscri(?:be[ds]?|bing|bers?|ptions?)\b/i,   // subscribe, subscription
  /\bupgrade\s+your\s+plan\b/i,
  /\bper\s+(?:month|year)\b/i,
  /\bfree\s+trials?\b/i,
  /\bdiscount(?:s|ed)?\b/i,
  /\bcheckout\b/i,
  /\bbilling\b/i,
]

const PHONE_APPS = new Set(['ios', 'android', 'app'])

/**
 * Why a member on `platform` is not shown this line: 'platform' (it names another platform), 'buying' (it is about
 * buying), or null when the line is shown. In a browser and the desktop app ('web', or anything that is not a phone
 * app) every line is shown.
 */
export function whyLeftOut(line, platform) {
  if (!PHONE_APPS.has(platform)) return null
  const text = typeof line === 'string' ? line : ''
  if (platform !== 'android' && NAMES_ANDROID.test(text)) return 'platform'
  if (platform !== 'ios' && NAMES_APPLE_PHONE.test(text)) return 'platform'
  if (NAMES_DESKTOP.some((re) => re.test(text))) return 'platform'
  if (ABOUT_BUYING.some((re) => re.test(text))) return 'buying'
  return null
}

/** True when a member on `platform` is shown this line. */
export const lineShownOn = (line, platform) => whyLeftOut(line, platform) === null

/**
 * The weeks as a member on `platform` is shown them ([{ week, label, groups: [{ key, label, items: [{ line }] }] }],
 * the shape of whatsNewCopy.js cleanWeeks): each line that is left out is gone, then each group with no line, then each
 * week with no group. In a browser and the desktop app the very list that came in is handed back.
 */
export function weeksShownOn(weeks, platform) {
  const list = Array.isArray(weeks) ? weeks : []
  if (!PHONE_APPS.has(platform)) return list
  const out = []
  for (const w of list) {
    const groups = []
    for (const g of Array.isArray(w?.groups) ? w.groups : []) {
      const items = (Array.isArray(g?.items) ? g.items : []).filter((it) => lineShownOn(it?.line, platform))
      if (items.length) groups.push({ ...g, items })
    }
    if (groups.length) out.push({ ...w, groups })
  }
  return out
}

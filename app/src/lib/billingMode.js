// The ONE gate over everything that sells: prices, trials, subscribe / checkout / billing-portal
// buttons, Stripe and Whop links. Inside the iOS / Android app none of that may show unless the
// server says so for that platform (App Store Guideline 3.1.1: v1.0 is a sign-in app with no
// purchases); in a browser and in the desktop app nothing changes, ever.
//
//   billingMode() === 'web'      a browser or the desktop app: today's site, untouched
//                    'none'     phone app default: no price, no trial, no buy button, no link to buy
//                    'iap'      reserved (v1.1, Apple / Google in-app purchase)
//                    'linkout'  reserved (v1.2, an external purchase link where the store allows it)
//
// The phone value comes from the server (`billing.app_modes` on every auth answer, knobs
// APP_BILLING_MODE_IOS / APP_BILLING_MODE_ANDROID) and FAILS CLOSED to 'none' before it arrives or
// when it is anything unknown. A shell can never opt itself in; its own `billingMode` only restricts.
//
// tests/test_billing_mode_surfaces.py fails by file name when a file that sells does not import this.
import { createElement, Fragment, useSyncExternalStore } from 'react'
import { isMobileApp, nativePlatform, shellBillingMode } from './nativeBridge'

export const BILLING_MODES = Object.freeze(['web', 'none', 'iap', 'linkout'])

let appModes = { ios: 'none', android: 'none' }
const listeners = new Set()

const clean = (m) => (BILLING_MODES.includes(m) ? m : 'none')

/** Called by AuthContext with the auth answer's `billing.app_modes` ({ ios, android }). */
export function setBillingModes(modes) {
  const next = { ios: clean(modes?.ios), android: clean(modes?.android) }
  if (next.ios === appModes.ios && next.android === appModes.android) return
  appModes = next
  listeners.forEach((fn) => { try { fn() } catch { /* a listener never breaks the auth path */ } })
}

/** 'web' | 'none' | 'iap' | 'linkout' for the client this page runs in. Never throws. */
export function billingMode() {
  try {
    if (!isMobileApp()) return 'web'
    // the shell's own word can only RESTRICT: a v1.0 binary that says 'none' sells nothing whatever the server says
    if (shellBillingMode() === 'none') return 'none'
    const p = nativePlatform()
    return p === 'ios' || p === 'android' ? clean(appModes[p]) : 'none'
  } catch {
    return 'none'
  }
}

/** True where the website may sell as it does today (a browser or the desktop app). */
export const canSellOnWeb = () => billingMode() === 'web'

// ⛔ Where the client may not sell (the phone apps) a LOCKED feature is not drawn at all: no row, no lock badge, no
// plan name, no "not included" line, no teaser (App Store 3.1.1 / 3.1.3(b): reviewers enforce 3.1.3(b) when they see
// locked content; owner decision 2026-12-22, superseding QA pass 2's neutral "not included" row).
// A route-level teaser sends the account to the upgrade path, which the app draws as its no-access screen. The web and the
// desktop app keep their locks and upgrade copy. tests/test_billing_mode_surfaces.py keeps the old phrase out.

function subscribe(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** The billing mode, re-rendering when the auth answer changes it. */
export function useBillingMode() {
  return useSyncExternalStore(subscribe, billingMode, () => 'web')
}

/**
 * Renders its children only where selling is allowed (`modes`, default web only); elsewhere renders
 * `fallback` (default nothing). Wrap EVERY price, trial, subscribe, checkout, billing-portal or
 * Whop surface in this.
 */
export function PurchaseSurface({ modes = ['web'], fallback = null, children }) {
  const mode = useBillingMode()
  return createElement(Fragment, null, modes.includes(mode) ? children : fallback)
}

/** Thrown by startCheckout / openPortal when the client may not buy (the second safety net). */
export class BillingUnavailableError extends Error {
  constructor() {
    super("Purchases aren't available in the app.")
    this.name = 'BillingUnavailableError'
  }
}

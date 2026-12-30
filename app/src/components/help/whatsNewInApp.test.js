// "What's new" inside the phone apps (whatsNewInApp.js): which lines a member there is shown, one table.
// A browser and the desktop app are the control: they are shown every line of it.
import { describe, expect, it } from 'vitest'
import { lineShownOn, weeksShownOn, whyLeftOut } from './whatsNewInApp'

const P = 'platform'
const B = 'buying'
// [the line, in the iPhone / iPad app, in the Android app]: null = shown, else why it is left out
const LINES = [
  // --- shown in both apps -------------------------------------------------------------------------------------
  ['Price alerts now fire in under a second.', null, null],
  ['The price column sorts by the last price.', null, null],
  ['Options chains show the mid price beside bid and ask.', null, null],
  ['New pricing data for thinly traded names.', null, null],
  ['Charts open faster on a Mac.', null, null],
  ['Sign in with Apple no longer asks twice.', null, null],
  ['Pop-out chart windows remember their size.', null, null],
  ['Upgraded the chart engine: fewer dropped frames.', null, null],
  ['The plan column shows your trade plan.', null, null],
  ['Typing $NVDA opens its chart.', null, null],
  ['A trial of the new Screener layout is on for everyone.', null, null],
  ['Check out the new Screener presets.', null, null],
  ['The Unsubscribe link in our emails works again.', null, null],
  ['The Morning Wire reads aloud in the background.', null, null],
  // --- an app may name itself, never the other one ------------------------------------------------------------
  ['The iPhone app has a Lock Screen widget.', null, P],
  ['Two columns on iPad, and iPadOS keyboard shortcuts.', null, P],
  ['Fixed a crash on iPhones with large text.', null, P],
  ['Updated for iOS 19.', null, P],
  ['Leave a rating in the App Store.', null, P],
  ['The TestFlight build has the new charts.', null, P],
  ['The Android app has a Home Screen widget.', P, null],
  ['Now on Google Play.', P, null],
  ['Find the update in the Play Store.', P, null],
  ['Alerts arrive on iPhone and Android alike.', P, P],
  // --- the desktop app and Windows, in both apps ---------------------------------------------------------------
  ['The desktop app opens in half the time.', P, P],
  ['Desktop apps now update themselves.', P, P],
  ['Fixed a crash on Windows 11.', P, P],
  // --- about buying, in both apps --------------------------------------------------------------------------------
  ['Save $20 on the annual plan.', B, B],
  ['The student plan is now € 9.', B, B],
  ['Gift a membership for £50.', B, B],
  ['A year is 99 dollars until Friday.', B, B],
  ['Prices are listed in 240 USD a year.', B, B],
  ['Subscribe to get the Morning Wire by email.', B, B],
  ['Subscribers get the new Screener first.', B, B],
  ['Manage your subscription in Settings.', B, B],
  ['Upgrade your plan to open Options Flow.', B, B],
  ['Options Flow is an add-on, charged per month.', B, B],
  ['Save two months when you pay per year.', B, B],
  ['Start a free trial of the Terminal.', B, B],
  ['A discount for members who joined in 2025.', B, B],
  ['Discounted renewals show the new total.', B, B],
  ['The checkout page loads faster.', B, B],
  ['Billing history is now in Settings.', B, B],
]

describe('a line of What\u2019s new inside a phone app', () => {
  it.each(LINES)('%s', (line, ios, android) => {
    expect(whyLeftOut(line, 'ios')).toBe(ios)
    expect(whyLeftOut(line, 'android')).toBe(android)
    expect(lineShownOn(line, 'ios')).toBe(ios === null)
    expect(lineShownOn(line, 'android')).toBe(android === null)
  })

  it('the table holds both kinds: lines that are shown and lines that are left out, for each app', () => {
    for (const col of [1, 2]) {
      expect(LINES.filter((r) => r[col] === null).length).toBeGreaterThan(10)
      expect(LINES.filter((r) => r[col] === P).length).toBeGreaterThan(5)
      expect(LINES.filter((r) => r[col] === B).length).toBeGreaterThan(10)
    }
  })

  it('a phone app that does not say which it is names neither platform', () => {
    for (const [line, ios, android] of LINES) {
      expect(whyLeftOut(line, 'app'), line).toBe(ios ?? android)
    }
  })

  it('the bare word "price" is never a reason: price alerts are the product', () => {
    for (const line of ['Price alerts for every list.', 'PRICE, volume and float in one row.', 'A price target line on the chart.', 'Prices update while the market is closed.']) {
      for (const app of ['ios', 'android', 'app']) expect(whyLeftOut(line, app), line).toBeNull()
    }
  })

  it('"Windows" is the platform only with its capital, and "Mac" and "Apple" are never a reason', () => {
    expect(whyLeftOut('Works on Windows.', 'ios')).toBe(P)
    expect(whyLeftOut('Two chart windows side by side.', 'ios')).toBeNull()
    expect(whyLeftOut('Faster on Apple silicon and every Mac.', 'android')).toBeNull()
  })

  it('CONTROL: a browser and the desktop app are shown every line of the table', () => {
    for (const [line] of LINES) {
      expect(whyLeftOut(line, 'web'), line).toBeNull()
      expect(lineShownOn(line, 'web'), line).toBe(true)
    }
  })

  it('anything that is not a phone app is treated as the web: nothing is left out by a slip', () => {
    for (const platform of [undefined, null, '', 'desktop', 'IOS', 0]) {
      expect(whyLeftOut('The Android app is $5 per month.', platform)).toBeNull()
    }
  })

  it('a line that is not text is shown as it was (there is nothing in it to judge)', () => {
    for (const line of [undefined, null, 7, {}]) expect(whyLeftOut(line, 'ios')).toBeNull()
  })
})

const item = (line, credit = false) => ({ line, credit })
const WEEKS = [
  { week: '2026-12-21', label: 'Week of December 21', groups: [
    { key: 'new', label: 'New', items: [item('The Android app has a Home Screen widget.')] },
    { key: 'fixed', label: 'Fixed', items: [item('The checkout page loads faster.')] },
  ] },
  { week: '2026-12-14', label: 'Week of December 14', groups: [
    { key: 'new', label: 'New', items: [item('Save $20 on the annual plan.'), item('Fixed a crash on Windows 11.')] },
    { key: 'improved', label: 'Improved', items: [item('Price alerts now fire in under a second.', true), item('The desktop app opens in half the time.')] },
  ] },
  { week: '2026-12-07', label: 'Week of December 7', groups: [
    { key: 'fixed', label: 'Fixed', items: [item('The watchlist keeps its order.')] },
  ] },
]
const shape = (weeks) => weeks.map((w) => [w.week, w.groups.map((g) => [g.key, g.items.map((it) => it.line)])])

describe('the weeks a member is shown', () => {
  it('inside the iPhone app: a line left out, then a group with no line, then a week with no group', () => {
    expect(shape(weeksShownOn(WEEKS, 'ios'))).toEqual([
      ['2026-12-14', [['improved', ['Price alerts now fire in under a second.']]]],
      ['2026-12-07', [['fixed', ['The watchlist keeps its order.']]]],
    ])
  })

  it('inside the Android app: its own platform stays', () => {
    expect(shape(weeksShownOn(WEEKS, 'android'))).toEqual([
      ['2026-12-21', [['new', ['The Android app has a Home Screen widget.']]]],
      ['2026-12-14', [['improved', ['Price alerts now fire in under a second.']]]],
      ['2026-12-07', [['fixed', ['The watchlist keeps its order.']]]],
    ])
  })

  it('what stays keeps everything it had: the label, the credit, the order', () => {
    const [week] = weeksShownOn(WEEKS, 'ios')
    expect(week.label).toBe('Week of December 14')
    expect(week.groups[0]).toEqual({ key: 'improved', label: 'Improved', items: [item('Price alerts now fire in under a second.', true)] })
  })

  it('every line left out: no weeks at all', () => {
    expect(weeksShownOn([WEEKS[0]], 'ios')).toEqual([])
  })

  it('CONTROL: a browser and the desktop app get the very list that came in', () => {
    expect(weeksShownOn(WEEKS, 'web')).toBe(WEEKS)
    expect(shape(weeksShownOn(WEEKS, 'web')).map((w) => w[0])).toEqual(['2026-12-21', '2026-12-14', '2026-12-07'])
  })

  it('the list that came in is never changed', () => {
    const before = JSON.stringify(WEEKS)
    weeksShownOn(WEEKS, 'ios'); weeksShownOn(WEEKS, 'android'); weeksShownOn(WEEKS, 'app')
    expect(JSON.stringify(WEEKS)).toBe(before)
  })

  it('anything that is not a list is no weeks', () => {
    expect(weeksShownOn(undefined, 'ios')).toEqual([])
    expect(weeksShownOn(null, 'web')).toEqual([])
  })
})

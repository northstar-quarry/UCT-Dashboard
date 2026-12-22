// Lane Y4 (D5, 2026-12-20): the pure parts of "Pick up where you left off".
import { describe, it, expect, afterEach } from 'vitest'
import {
  placeFor, placeTitle, pathLabel, ownPageTitle, tfLabel, shouldSend, placesToOffer, placeDeviceId, placeDeviceClass, setPlaceDetail, getPlaceDetail,
  wireSectionOnScreen, RESEND_SAME_MS, PLACE_DEVICE_KEY,
  stopPlaceRecording, resumePlaceRecording, placeRecordingStopped,
} from './places'

afterEach(() => { setPlaceDetail(null); resumePlaceRecording() })

const loc = (pathname, search = '', hash = '') => ({ pathname, search, hash })

describe('placeFor', () => {
  it('the chart on screen is its symbol and timeframe, from the published detail', () => {
    expect(placeFor(loc('/charts'), { path: '/charts', sym: 'nvda', tf: 'D' }, 'Charts · NVDA — UCT Intelligence'))
      .toEqual({ url: '/charts?sym=NVDA&tf=D', title: 'NVDA 1D chart' })
    expect(placeFor(loc('/charts'), { path: '/charts', sym: 'AMD', tf: '15' }).title).toBe('AMD 15m chart')
  })

  it('a detail published for another page is never used', () => {
    expect(placeFor(loc('/breadth'), { path: '/charts', sym: 'NVDA', tf: 'D', title: 'NVDA chart', anchor: 'x' },
      'Breadth — UCT Intelligence')).toEqual({ url: '/breadth', title: 'Breadth' })
  })

  it('any other page is its path, query and hash, titled from the document title without the brand', () => {
    expect(placeFor(loc('/research/NVDA', '?tab=news', '#x'), null, 'NVDA · Research · UCT Intelligence'))
      .toEqual({ url: '/research/NVDA?tab=news#x', title: 'NVDA · Research' })
    expect(placeFor(loc('/screener'), null, '')).toEqual({ url: '/screener', title: 'Screener' })
  })

  // QA pass 4 (2026-12-21): /calendar had no title of its own, so a cold open recorded index.html's, and Today on the
  // member's other device offered "UCT Intelligence: Coming soon" (seen on the App Review account, live).
  it('a document title no PAGE set is never a place name: the page is named from its path', () => {
    expect(placeFor(loc('/calendar'), null, 'UCT Intelligence: Coming soon'))
      .toEqual({ url: '/calendar', title: 'Calendar' })
    // the launch build's own title does not end with the product name either
    expect(placeFor(loc('/portfolio-heat'), null, 'UCT Intelligence — 10 subscriptions in 1. The complete trading desk.').title)
      .toBe('Portfolio heat')
    expect(placeFor(loc('/research/NVDA'), null, 'UCT Intelligence: Coming soon').title).toBe('NVDA')
    // CONTROL: a title a page set is used as before
    expect(placeFor(loc('/calendar'), null, 'UCT Terminal — UCT Intelligence').title).toBe('UCT Terminal')
    // the Wire's section keeps its page name without one
    expect(placeFor(loc('/morning-wire'), { path: '/morning-wire', anchor: 'top-picks', anchorLabel: 'TOP PICKS' },
      'UCT Intelligence: Coming soon').title).toBe('Morning Wire, Top picks')
  })

  it('the Wire is the section on screen, named in the title', () => {
    expect(placeFor(loc('/morning-wire', '?date=2026-12-18'),
      { path: '/morning-wire', anchor: 'top-picks', anchorLabel: 'TOP PICKS' }, 'Morning Wire — UCT Intelligence'))
      .toEqual({ url: '/morning-wire?date=2026-12-18#top-picks', title: 'Morning Wire, Top picks' })
  })

  it('no page, no place', () => {
    expect(placeFor(loc('/'))).toBe(null)
    expect(placeFor(null)).toBe(null)
  })
})

describe('placeTitle: what Today shows for a stored place', () => {
  const name = (p) => ({ '/calendar': 'UCT Terminal — UCT Intelligence' }[p] || null)
  it('a stored title is shown as it is', () => {
    expect(placeTitle({ url: '/charts?sym=NVDA&tf=D', title: 'NVDA 1D chart' }, name)).toBe('NVDA 1D chart')
    expect(placeTitle({ url: '/breadth', title: 'Breadth' })).toBe('Breadth')
  })
  it('a place stored under the site\'s own name reads as its page, never "Coming soon"', () => {
    expect(placeTitle({ url: '/calendar?view=week', title: 'UCT Intelligence: Coming soon' }, name)).toBe('UCT Terminal')
    expect(placeTitle({ url: '/portfolio-heat', title: 'UCT Intelligence: Coming soon' }, name)).toBe('Portfolio heat')
    expect(placeTitle({ url: '/portfolio-heat', title: 'UCT Intelligence — 10 subscriptions in 1.' })).toBe('Portfolio heat')
  })
  it('a place stored under its raw path reads as words', () => {
    expect(placeTitle({ url: '/screener', title: '/screener' })).toBe('Screener')
  })
  it('a naming function that throws costs nothing', () => {
    expect(placeTitle({ url: '/calendar', title: 'UCT Intelligence: Coming soon' }, () => { throw new Error('x') })).toBe('Calendar')
  })
})

it('pathLabel and ownPageTitle', () => {
  expect(['/portfolio-heat', '/formulas/library', '/research/NVDA?tab=news#x', '/a_b', '/', ''].map(pathLabel))
    .toEqual(['Portfolio heat', 'Library', 'NVDA', 'A b', '', ''])
  expect(['Breadth — UCT Intelligence', 'Settings · UCT Intelligence', 'UCT Intelligence: Coming soon', 'UCT Intelligence', ''].map(ownPageTitle))
    .toEqual(['Breadth', 'Settings', '', '', ''])
})

it('tfLabel', () => {
  expect(['D', 'W', 'M', '1', '5', '60', '240', '45', '', null].map(tfLabel))
    .toEqual(['1D', '1W', '1M', '1m', '5m', '1h', '4h', '45m', '', ''])
})

it('shouldSend: a new place at once; the same one only after RESEND_SAME_MS', () => {
  const p = { url: '/charts?sym=NVDA', title: 'x' }
  expect(shouldSend(p, null, 0)).toBe(true)
  expect(shouldSend(p, { url: '/breadth', at: 0 }, 1)).toBe(true)
  expect(shouldSend(p, { url: p.url, at: 0 }, RESEND_SAME_MS - 1)).toBe(false)
  expect(shouldSend(p, { url: p.url, at: 0 }, RESEND_SAME_MS)).toBe(true)
  expect(shouldSend(null, null, 0)).toBe(false)
})

it('placesToOffer: newer than the dismissal, at most three', () => {
  const ps = [1, 2, 3, 4, 5].map((i) => ({ url: `/r/${i}`, at: 100 + i }))
  expect(placesToOffer(ps, 0).map((p) => p.at)).toEqual([101, 102, 103])
  expect(placesToOffer(ps, 103).map((p) => p.at)).toEqual([104, 105])
  expect(placesToOffer(ps, 999)).toEqual([])
  expect(placesToOffer(null, 0)).toEqual([])
})

it('placeDeviceId: made once, then the same; null without storage', () => {
  const m = new Map()
  const st = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }
  const a = placeDeviceId(st)
  expect(a).toMatch(/^[A-Za-z0-9_-]{8,64}$/)
  expect(placeDeviceId(st)).toBe(a)
  expect(m.get(PLACE_DEVICE_KEY)).toBe(a)
  m.set(PLACE_DEVICE_KEY, 'bad id!')
  expect(placeDeviceId(st)).not.toBe('bad id!')
  expect(placeDeviceId(null)).toBe(null)
  expect(placeDeviceId({ getItem: () => { throw new Error('denied') } })).toBe(null)
})

it('placeDeviceClass: the device, not the window', () => {
  const win = (touch, w, h) => ({ matchMedia: () => ({ matches: touch }), screen: { width: w, height: h }, innerWidth: 300, innerHeight: 300 })
  expect(placeDeviceClass(win(false, 390, 844))).toBe('desktop')   // a narrow desktop window is still the desktop
  expect(placeDeviceClass(win(true, 390, 844))).toBe('phone')
  expect(placeDeviceClass(win(true, 844, 390))).toBe('phone')
  expect(placeDeviceClass(win(true, 1032, 1376))).toBe('tablet')
  expect(placeDeviceClass(null)).toBe('desktop')
})

it('the detail store: a same detail is not a change; null clears it', () => {
  let n = 0
  setPlaceDetail({ path: '/charts', sym: 'A' })
  const first = getPlaceDetail()
  setPlaceDetail({ path: '/charts', sym: 'A' })
  expect(getPlaceDetail()).toBe(first)
  setPlaceDetail({ path: '/charts', sym: 'B' })
  expect(getPlaceDetail().sym).toBe('B')
  setPlaceDetail({ nope: 1 })
  expect(getPlaceDetail()).toBe(null)
  expect(n).toBe(0)
})

it('recording on/off for the page', () => {
  expect(placeRecordingStopped()).toBe(false)
  stopPlaceRecording()
  expect(placeRecordingStopped()).toBe(true)
  resumePlaceRecording()
  expect(placeRecordingStopped()).toBe(false)
})

it('wireSectionOnScreen: the last heading above 35% of the view', () => {
  document.body.innerHTML = `
    <div id="wire-the-tape"><span>THE TAPE</span></div>
    <div id="wire-top-picks">TOP PICKS<span class="rd-fb"></span></div>
    <div id="wire-macro">MACRO</div>`
  const tops = { 'wire-the-tape': -400, 'wire-top-picks': 100, 'wire-macro': 600 }
  for (const el of document.querySelectorAll('[id^="wire-"]')) el.getBoundingClientRect = () => ({ top: tops[el.id] })
  expect(wireSectionOnScreen(document, 800)).toEqual({ anchor: 'top-picks', label: 'TOP PICKS' })
  tops['wire-the-tape'] = 500; tops['wire-top-picks'] = 600
  expect(wireSectionOnScreen(document, 800)).toBe(null)
  document.body.innerHTML = ''
})

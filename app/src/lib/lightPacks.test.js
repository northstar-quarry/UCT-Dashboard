// Which browsers go without the whole-universe bar packs (lib/lightPacks.js).
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { packsSkipped, LIGHT_PACKS_KEY, LIGHT_PACKS_DEFAULT_ON, __resetLightPacksForTests } from './lightPacks'
import { DEVICE_STORE_DESKTOP_QUERY, deviceStoreDefaultOn, desktopOnGoodLine, __setDeviceStoreDefaultSwitchForTests } from '../data/deviceStore/switch'

const realMatchMedia = window.matchMedia
const DESKTOP = true
const PHONE = false
const WIFI = { effectiveType: '4g', saveData: false }
const IOS = undefined   // Safari (and Firefox) report nothing
function browser(desktop, connection, { app = false, key = '1' } = {}) {
  window.matchMedia = (q) => ({ matches: desktop && q === DEVICE_STORE_DESKTOP_QUERY })
  Object.defineProperty(navigator, 'connection', { value: connection, configurable: true })
  if (app) window.uctDesktop = { bridgeVersion: 1, capabilities: [] }; else delete window.uctDesktop
  if (key === null) localStorage.removeItem(LIGHT_PACKS_KEY); else localStorage.setItem(LIGHT_PACKS_KEY, key)
  __resetLightPacksForTests()
  return packsSkipped()
}

beforeEach(() => localStorage.clear())
afterEach(() => {
  window.matchMedia = realMatchMedia
  Object.defineProperty(navigator, 'connection', { value: undefined, configurable: true })
  delete window.uctDesktop
  localStorage.clear()
  __setDeviceStoreDefaultSwitchForTests(null)
  __resetLightPacksForTests()
})

describe('packsSkipped', () => {
  it('is OFF in the code: with no key, and with anything but 1, every browser downloads the packs as before', () => {
    expect(LIGHT_PACKS_DEFAULT_ON).toBe(false)
    for (const key of [null, '0', '', 'true']) expect(browser(PHONE, IOS, { key }), String(key)).toBe(false)
  })

  it.each([
    ['an iPhone, which does not say what its connection is', PHONE, IOS, {}, true],
    ['an Android phone on Wi-Fi', PHONE, WIFI, {}, true],
    ['an Android phone on cellular', PHONE, { type: 'cellular', effectiveType: '4g' }, {}, true],
    ['a desktop that does not say (Safari, Firefox)', DESKTOP, IOS, {}, true],
    ['a desktop on a slow line', DESKTOP, { effectiveType: '3g' }, {}, true],
    ['a desktop asked to save data', DESKTOP, { effectiveType: '4g', saveData: true }, {}, true],
    ['the desktop app on a slow line', DESKTOP, { effectiveType: '3g' }, { app: true }, true],
    ['a desktop on a good line', DESKTOP, WIFI, {}, false],
    ['the desktop app, which is never a phone', PHONE, IOS, { app: true }, false],
  ])('%s', (_name, desktop, connection, opts, skipped) => {
    expect(browser(desktop, connection, opts)).toBe(skipped)
  })

  it('is one answer per page load', () => {
    expect(browser(PHONE, IOS)).toBe(true)
    localStorage.setItem(LIGHT_PACKS_KEY, '0')
    expect(packsSkipped()).toBe(true)
  })

  it('does not follow the device packs\' own rollback: a desktop left without those keeps these', () => {
    __setDeviceStoreDefaultSwitchForTests(false)
    expect(browser(DESKTOP, WIFI)).toBe(false)
    expect(desktopOnGoodLine()).toBe(true)
    expect(deviceStoreDefaultOn()).toBe(false)
  })
})

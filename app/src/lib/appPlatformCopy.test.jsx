// Top-tier audit round 2, R-3 (App Store 2.3.10): the public pages an app reviewer reads inside the app (/help from
// the sign-in screen, /delete-account, /privacy) name only the app they are read in. The website and the desktop app
// keep naming every app (Play's data-deletion URL is the public /delete-account page, read in a browser).
import { afterEach, describe, expect, it } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import Help from '../pages/Help'
import DeleteAccountInfo from '../pages/DeleteAccountInfo'
import Privacy from '../pages/Privacy'
import { copyPlatform, platformCopy } from './appPlatformCopy'

const shell = (platform) => ({ platform, bridgeVersion: 11, capabilities: [], billingMode: 'none' })
const PAGES = { Help, DeleteAccountInfo, Privacy }

function textOf(Page) {
  const { container } = render(<MemoryRouter><Page /></MemoryRouter>)
  const t = container.textContent.replace(/\s+/g, ' ')
  cleanup()
  return t
}

afterEach(() => { delete window.uctNative; cleanup() })

describe('which platform a page is read on', () => {
  it('a browser (and the desktop app) is web; the phone shells say which they are', () => {
    expect(copyPlatform()).toBe('web')
    window.uctNative = shell('ios')
    expect(copyPlatform()).toBe('ios')
    window.uctNative = shell('android')
    expect(copyPlatform()).toBe('android')
  })

  it('every platform has every phrase (no undefined in a sentence)', () => {
    const keys = Object.keys(platformCopy('web')).sort()
    for (const p of ['ios', 'android', 'app']) expect(Object.keys(platformCopy(p)).sort()).toEqual(keys)
  })
})

describe('the website keeps naming every app', () => {
  it('Help, Delete account and Privacy name iPhone, iPad and Android', () => {
    const help = textOf(Help)
    expect(help).toContain('on the web, iPhone, iPad and Android')
    expect(help).toContain('The iPhone, iPad and Android apps are for members')
    expect(help).toContain('Face ID, your fingerprint or your passcode')
    const del = textOf(DeleteAccountInfo)
    expect(del).toContain('the desktop app and the iPhone, iPad and Android apps, which all use the same account')
    expect(del).toContain('In the iPhone, iPad or Android app, go to')
    const privacy = textOf(Privacy)
    expect(privacy).toContain('The iPhone, iPad and Android Apps')
    expect(privacy).toContain('Apple (iPhone and iPad) or Google (Android) gives the app a device token')
    expect(privacy).toContain('the iOS Keychain or the Android Keystore')
    expect(privacy).toMatch(/Apple — delivers push notifications/)
    expect(privacy).toMatch(/Google — delivers push notifications/)
  })
})

describe('inside the iPhone / iPad app', () => {
  it('no page names Android or Google', () => {
    window.uctNative = shell('ios')
    for (const [name, Page] of Object.entries(PAGES)) {
      const t = textOf(Page)
      expect(t, name).not.toMatch(/Android|Google|Firebase|Keystore/)
      expect(t.length, name).toBeGreaterThan(1000)
    }
    expect(textOf(Help)).toContain('This app is for members')
    expect(textOf(Help)).toContain('In this app you can require Face ID, Touch ID or your passcode')
    expect(textOf(Privacy)).toContain('the iOS Keychain')
  })
})

describe('inside the Android app', () => {
  it('no page names iPhone, iPad, iOS, Apple or Face ID', () => {
    window.uctNative = shell('android')
    for (const [name, Page] of Object.entries(PAGES)) {
      const t = textOf(Page)
      expect(t, name).not.toMatch(/iPhone|iPad|\biOS\b|Apple|Face ID|Touch ID|Keychain/)
      expect(t.length, name).toBeGreaterThan(1000)
    }
    expect(textOf(DeleteAccountInfo)).toContain('In this app, go to')
    expect(textOf(Privacy)).toContain('Google gives the app a device token')
  })
})

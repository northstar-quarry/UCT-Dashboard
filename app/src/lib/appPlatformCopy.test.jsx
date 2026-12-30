// Top-tier audit round 2, R-3 (App Store 2.3.10): the public pages an app reviewer reads inside the app (/help from
// the sign-in screen, /delete-account, /privacy) name only the app they are read in. The website and the desktop app
// keep naming every app (Play's data-deletion URL is the public /delete-account page, read in a browser).
// 2026-12-29: the Support page's Quick answers too. The Help panel offers them on every page as a member types, and one
// of them told a member inside the iPhone app what to do "on an Android phone".
import { afterEach, describe, expect, it } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import Help from '../pages/Help'
import DeleteAccountInfo from '../pages/DeleteAccountInfo'
import Privacy from '../pages/Privacy'
import { FAQS } from '../pages/Support'
import { canSellOnWeb } from './billingMode'
import { copyPlatform, platformCopy } from './appPlatformCopy'

const shell = (platform) => ({ platform, bridgeVersion: 11, capabilities: [], billingMode: 'none' })
const PAGES = { Help, DeleteAccountInfo, Privacy }

function textOf(Page) {
  const { container } = render(<MemoryRouter><Page /></MemoryRouter>)
  const t = container.textContent.replace(/\s+/g, ' ')
  cleanup()
  return t
}

/** Every Quick answer this reader can be shown, question and answer, as one text: all of them but the ones that are
 *  never drawn where no plan is sold (inside a phone app). A feature's own switch is not read: an answer that is dark
 *  today is checked too. */
function answersText() {
  const shown = FAQS.filter((f) => f.when !== canSellOnWeb || canSellOnWeb())
  const { container } = render(
    <MemoryRouter>{shown.map((f) => <section key={f.id}><h3>{f.q}</h3><div>{f.a}</div></section>)}</MemoryRouter>,
  )
  const t = container.textContent.replace(/\s+/g, ' ')
  cleanup()
  return t
}

const ANDROID_SENTENCE = "On an Android phone, add the site to your home screen; it then appears in your phone's Share menu, and whatever you share lands in the Notebook."
const IN_APP_SENTENCE = 'On this device, open Share on a page or a post in any app and choose UCT Notebook; whatever you share lands in the Notebook.'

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

  it('the Support quick answer about saving from a phone keeps the sentence it always had', () => {
    const answers = answersText()
    expect(answers).toContain(`straight into your Notebook. ${ANDROID_SENTENCE}`)
    expect(answers).not.toContain('On this device')
    expect(answers).toContain('How do I manage my plan, billing, or cancel?')      // the whole list, the billing answer too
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

  it('no Support quick answer names Android or Google; saving from the phone is the Share menu entry', () => {
    window.uctNative = shell('ios')
    const answers = answersText()
    expect(answers).not.toMatch(/Android|Google|Firebase|Keystore|home screen/)
    expect(answers).toContain(`straight into your Notebook. ${IN_APP_SENTENCE}`)
    expect(answers).not.toContain('How do I manage my plan, billing, or cancel?')   // never drawn where no plan is sold
    expect(answers.length).toBeGreaterThan(5000)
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

  it('no Support quick answer names iPhone, iPad, iOS or Apple; saving from the phone is the Share menu entry', () => {
    window.uctNative = shell('android')
    const answers = answersText()
    expect(answers).not.toMatch(/iPhone|iPad|\biOS\b|Apple|Face ID|Touch ID|Keychain/)
    expect(answers).toContain(IN_APP_SENTENCE)
    expect(answers).not.toContain('add the site to your home screen')
  })
})

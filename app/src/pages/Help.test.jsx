import { afterEach, describe, expect, it } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import Help, { CONTACT } from './Help'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const read = (...p) => fs.readFileSync(path.join(HERE, ...p), 'utf8')

afterEach(cleanup)

describe('/help, the public Support URL (App Store guideline 1.5)', () => {
  it('shows the contact address, the operator, account deletion, reporting and the legal links', () => {
    render(<MemoryRouter><Help /></MemoryRouter>)
    expect(screen.getByRole('heading', { level: 1, name: 'Help and support' })).toBeTruthy()
    const mail = screen.getAllByRole('link', { name: CONTACT.email })
    expect(mail.length).toBeGreaterThan(0)
    for (const a of mail) expect(a.getAttribute('href')).toBe('mailto:patrick@uctintelligence.com')
    const text = document.body.textContent
    expect(text).toContain('Uncharted Territory LLC')
    expect(text).toContain('Settings > Account & security > Delete account')
    expect(text).toContain('within 30 days')
    expect(text).toContain('within 24 hours')
    expect(screen.getByRole('link', { name: 'Terms of Service' }).getAttribute('href')).toBe('/terms')
    for (const a of screen.getAllByRole('link', { name: 'Privacy Policy' })) expect(a.getAttribute('href')).toBe('/privacy')
  })

  // QA pass 1 (2026-12-20): the page also opens inside the Android app (the same /help), so it names Android with the
  // iPhone and iPad apps instead of reading as an iPhone-only product to a Play reviewer.
  it('names every app it can open in: iPhone, iPad and Android', () => {
    render(<MemoryRouter><Help /></MemoryRouter>)
    const text = document.body.textContent
    expect(text).toContain('on the web, iPhone, iPad and Android')
    expect(text).toContain('The iPhone, iPad and Android apps are for members')
    expect(text).toMatch(/Face ID, your fingerprint or your passcode/)
  })

  it('sells nothing (it renders inside the iOS app too): no price, trial or buy wording', () => {
    render(<MemoryRouter><Help /></MemoryRouter>)
    const shown = document.body.innerHTML
    expect(shown.length).toBeGreaterThan(1000)
    expect(shown).not.toMatch(/\$\d|\bprice|\btrial\b|subscribe|pricing|checkout|upgrade|whop/i)
  })

  it('is a public route: outside AuthGuard and NoSaleInApp, beside /terms and /privacy', () => {
    const app = read('..', 'App.jsx')
    expect(app).toMatch(/<Route path="\/help" element=\{<Help \/>\} \/>/)
    const helpAt = app.indexOf('<Route path="/help"')
    const guardAt = app.indexOf('<Route element={<AuthGuard />}>')
    expect(helpAt).toBeGreaterThan(0)
    expect(guardAt).toBeGreaterThan(helpAt)
    expect(app.indexOf('<Route path="/privacy"')).toBeLessThan(helpAt)
  })

  it('one contact address everywhere: Terms, Privacy and Support use the same one as /help', () => {
    for (const f of ['Terms.jsx', 'Privacy.jsx', 'Support.jsx']) {
      const src = read(f)
      expect(src, f).toContain(CONTACT.email)
      expect(src, f).not.toMatch(/(support|contact)@uctintelligence\.com/)
    }
  })

  it('the legal pages name the operator, not the old entity', () => {
    for (const f of ['Terms.jsx', 'Privacy.jsx']) {
      const src = read(f)
      expect(src, f).toContain('Uncharted Territory LLC')
      expect(src, f).not.toContain('UCT Intelligence LLC')
    }
    const privacy = read('Privacy.jsx')
    expect(privacy).toContain('{pc.Apps}')   // the web reads 'The iPhone, iPad and Android Apps' (appPlatformCopy.test.jsx)
    expect(privacy).toMatch(/deleted within 30 days/)
    expect(privacy).toMatch(/never signs you up for a mailing list/)
  })

  it('reachable signed out from the sign-in screen and listed for crawlers', () => {
    expect(read('..', 'components', 'auth', 'AuthShell.jsx')).toContain('<Link to="/help">Help</Link>')
    expect(read('..', '..', 'public', 'sitemap.xml')).toContain('<loc>https://uctintelligence.com/help</loc>')
  })

  it('links the public delete-account page (Play Console Data deletion URL), from the section and the legal list', () => {
    render(<MemoryRouter><Help /></MemoryRouter>)
    const links = screen.getAllByRole('link').filter((a) => a.getAttribute('href') === '/delete-account')
    expect(links.length).toBe(2)
  })
})

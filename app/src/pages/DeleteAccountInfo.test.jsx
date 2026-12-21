// /delete-account: the public page Google Play's account-deletion policy asks for (Play Console > App content >
// Data deletion URL). It must render signed out, name the app and the developer, give the steps, the email path,
// and what is deleted and kept with the retention periods. Its numbers are held equal to the server's.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, cleanup, waitFor } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { Suspense, lazy } from 'react'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import DeleteAccountInfo, { DELETION } from './DeleteAccountInfo'
import { CONTACT } from './Help'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const read = (...p) => fs.readFileSync(path.join(HERE, ...p), 'utf8')
const repo = (...p) => read('..', '..', '..', ...p)
const shown = () => document.body.textContent.replace(/\s+/g, ' ')

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('/delete-account, the public account-deletion page (Google Play Data deletion URL)', () => {
  it('names the app and the developer, and gives the in-app and web steps', () => {
    render(<MemoryRouter><DeleteAccountInfo /></MemoryRouter>)
    expect(screen.getByRole('heading', { level: 1, name: 'Delete your UCT Intelligence account' })).toBeTruthy()
    const t = shown()
    expect(t).toContain('UCT Intelligence, by Uncharted Territory LLC')
    expect(t).toContain('operated by Uncharted Territory LLC')
    expect(t).toContain('Settings > Account & security > Delete account')
    expect(t).toContain('More > Settings > Delete account')
    expect(t).toContain('You do not need the app installed')
    expect(t).toContain('press Delete my account')
    expect(t).toContain('press Cancel deletion')
    const form = screen.getAllByRole('link').filter((a) => a.getAttribute('href') === '/account/delete')
    expect(form.length).toBe(1)
  })

  it('gives the email path for someone who cannot sign in, at the address the legal pages use', () => {
    render(<MemoryRouter><DeleteAccountInfo /></MemoryRouter>)
    const mail = screen.getAllByRole('link', { name: CONTACT.email })
    expect(mail.length).toBeGreaterThan(0)
    for (const a of mail) expect(a.getAttribute('href')).toMatch(/^mailto:patrick@uctintelligence\.com\?subject=/)
    expect(shown()).toContain('from the email address on your account')
    expect(screen.getByRole('link', { name: 'Reset it' }).getAttribute('href')).toBe('/forgot-password')
    for (const f of ['Privacy.jsx', 'Terms.jsx']) expect(read(f)).toContain(CONTACT.email)
  })

  it('says what is deleted, what is kept, and for how long', () => {
    render(<MemoryRouter><DeleteAccountInfo /></MemoryRouter>)
    expect(screen.getByRole('heading', { level: 2, name: 'What is deleted' })).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2, name: 'What is kept, and for how long' })).toBeTruthy()
    const t = shown()
    expect(t).toContain('permanently deleted 30 days after your request')
    expect(t).toContain('shown as from a "Former member"')
    expect(t).toContain('They are overwritten within 14 days')
    expect(t).toContain('the connection is revoked at SnapTrade')
    expect(t).toContain('Not yet removed automatically')
  })

  // The numbers on the page are the server's. A changed wait or backup window turns this red until the page
  // (and the Privacy Policy, which it is held equal to below) says the new number.
  it('its numbers are the code\'s: the 30-day wait, the typed sentence and the 14-day backups', () => {
    const deletion = repo('api', 'services', 'account_deletion.py')
    expect(deletion).toMatch(new RegExp(`^DEFAULT_GRACE_DAYS = ${DELETION.graceDays}$`, 'm'))
    expect(deletion).toMatch(new RegExp(`^MAX_GRACE_DAYS = ${DELETION.graceDays}$`, 'm'))
    expect(deletion).toContain(`CONFIRMATION = "${DELETION.sentence}"`)
    expect(repo('api', 'j2_attachments_backup.py'))
      .toContain(`os.environ.get("J2_ATTACHMENT_BACKUP_RETAIN_DAYS", "${DELETION.backupDays}")`)
    expect(repo('api', 'services', 'store_backup.py'))
      .toContain(`RETAIN = int(os.environ.get("STORE_BACKUP_KEEP", "${DELETION.backupDays}"))`)
    const privacy = read('Privacy.jsx').replace(/\s+/g, ' ')
    expect(privacy).toContain(`for up to ${DELETION.backupDays} days before it is overwritten`)
    expect(privacy).toContain(`overwritten within ${DELETION.backupDays} days after that`)
    expect(privacy).toMatch(/deleted within 30 days of the request/)
  })

  it('sells nothing and names no payment service (it renders inside the phone apps too)', () => {
    render(<MemoryRouter><DeleteAccountInfo /></MemoryRouter>)
    const html = document.body.innerHTML
    expect(html.length).toBeGreaterThan(3000)
    // ("price" alone is allowed: "price and scan alerts" is a feature, not a price)
    expect(html).not.toMatch(/\$\d|\btrial\b|subscri|pricing|checkout|upgrade|whop|stripe|per month|a month/i)
  })

  it('is a bare public route: outside AuthGuard, PreLaunchGate and NoSaleInApp, beside /help', () => {
    const app = read('..', 'App.jsx')
    const lines = app.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.includes('<Route path="/delete-account"'))
    expect(lines).toEqual(['<Route path="/delete-account" element={<DeleteAccountInfo />} />'])
    const at = app.indexOf('<Route path="/delete-account"')
    expect(at).toBeGreaterThan(app.indexOf('<Route path="/help"'))
    expect(app.indexOf('<Route element={<AuthGuard />}>')).toBeGreaterThan(at)
    // the cinematic intro never covers it (a signed-out visitor must see the text at once)
    expect(app).toMatch(/'\/privacy', '\/help', '\/delete-account',/)
  })

  // Signed out for real: the route renders with every request refused (no session), and it asks the server
  // for nothing. A page that needed a member would fetch, redirect to /login, or render nothing.
  it('renders signed out without calling the server or redirecting', async () => {
    const fetchSpy = vi.fn(() => Promise.resolve(new Response('{"detail":"Not authenticated"}', { status: 401 })))
    vi.stubGlobal('fetch', fetchSpy)
    const Lazy = lazy(() => import('./DeleteAccountInfo'))
    render(
      <MemoryRouter initialEntries={['/delete-account']}>
        <Suspense fallback={null}>
          <Routes>
            <Route path="/delete-account" element={<Lazy />} />
            <Route path="/login" element={<div>SIGN IN SCREEN</div>} />
          </Routes>
        </Suspense>
      </MemoryRouter>,
    )
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toBeTruthy())
    expect(screen.queryByText('SIGN IN SCREEN')).toBeNull()
    expect(fetchSpy).not.toHaveBeenCalled()
    // and the page itself reads no session: no auth hook, no fetch, no SWR
    const src = read('DeleteAccountInfo.jsx')
    expect(src).not.toMatch(/useAuth|AuthContext|fetch\(|useSWR|Navigate/)
  })

  it('reachable from the public help page, the Privacy Policy and the sitemap', () => {
    expect(read('Help.jsx')).toContain('<Link to="/delete-account">')
    expect(read('Privacy.jsx').match(/<Link to="\/delete-account">/g).length).toBe(2)
    expect(read('..', '..', 'public', 'sitemap.xml')).toContain('<loc>https://uctintelligence.com/delete-account</loc>')
    expect(repo('api', 'services', 'public_page_head.py')).toContain('"/delete-account": (')
  })
})

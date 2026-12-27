// S1 CP2 — SNAPSHOT IDENTITY on the shell's key handling of the CP1 manifest.
//
// The signed scope is *"the shell reads the manifest for one property only
// (kind), with snapshot-identity on every rendered route."* Snapshot identity
// here means: for EVERY route the CP1 manifest actually declares, the resolved
// title is the SAME every time (pure, deterministic) and matches exactly what
// the manifest's `kind` + `NAV_ITEMS`'s own label say it should be -- not just
// on the handful of routes someone thought to try.
import { describe, it, test, expect } from 'vitest'
import { MANIFEST } from './manifest.js'
import { NAV_ITEMS } from '../components/NavBar.jsx'
import { titleForPath, APP_BRAND, SURFACE_PATHS, noteDocumentTitle, EXPLICIT_TITLES, MEMBER_PAGE_TITLES, ADMIN_TITLE } from './pageTitle.js'
import { NAV_SECTIONS } from '../components/mobile/MoreSheet.jsx'

const NAV_LABEL_BY_PATH = new Map(NAV_ITEMS.map((i) => [i.to, i.label]))

describe('S1 CP2 — the title is derived from the manifest + NAV_ITEMS, never guessed', () => {
  it('NON-VACUITY: the manifest actually has surface-kind literal paths to test', () => {
    const surfaces = MANIFEST.filter((m) => m.kind === 'surface' && m.pathKind === 'literal')
    expect(surfaces.length).toBeGreaterThan(10)
    // and at least some of them are covered by NAV_ITEMS, or every case below is vacuous
    const covered = surfaces.filter((m) => NAV_LABEL_BY_PATH.has(m.path))
    expect(covered.length).toBeGreaterThan(5)
    expect(covered.length).toBeLessThan(surfaces.length) // and some are NOT covered — both branches real
  })

  it('every surface-kind path with a NAV_ITEMS label resolves to "{label} — UCT Intelligence"', () => {
    const disagreements = []
    for (const m of MANIFEST) {
      if (m.kind !== 'surface' || m.pathKind !== 'literal') continue
      const label = NAV_LABEL_BY_PATH.get(m.path)
      if (!label) continue
      const got = titleForPath(m.path)
      const want = `${label} — ${APP_BRAND}`
      if (got !== want) disagreements.push({ path: m.path, got, want })
    }
    expect(disagreements, JSON.stringify(disagreements)).toEqual([])
  })

  it('a surface-kind path NOT in NAV_ITEMS returns null — never a generic guess', () => {
    // (S5/B11: Settings and the Notebook are NAMED on purpose -- EXPLICIT_TITLES -- and are railed below.)
    // (QA pass 4: a page UNDER a named one carries its name, as the matcher has always worked: /calendar/mystocks
    // is the Terminal's own page, so it is "named" here by prefix, the same test the second case below uses.)
    const named = EXPLICIT_TITLES.map(([p]) => p)
    const uncovered = MANIFEST.filter(
      (m) => m.kind === 'surface' && m.pathKind === 'literal' && !NAV_LABEL_BY_PATH.has(m.path)
        && !named.some((p) => m.path === p || m.path.startsWith(`${p}/`))
    )
    expect(uncovered.length).toBeGreaterThan(0) // non-vacuity
    for (const m of uncovered) expect(titleForPath(m.path), m.path).toBeNull()
  })

  it('a non-surface path with NO surface ancestor returns null (child/redirect/admin)', () => {
    // (QA pass 3: /alerts and /research/:sym are NAMED on purpose -- EXPLICIT_TITLES -- and are railed below.)
    const named = EXPLICIT_TITLES.map(([p]) => p)
    // Excludes 'detail' rows nested under a real surface path (/desk/article/:slug
    // under /desk) — those correctly inherit the parent surface's title, tested
    // separately below. A 'child' row is a relative route SEGMENT (e.g. "trades"),
    // never a real pathname, so it can never share a surface's prefix either way.
    const other = MANIFEST.filter((m) => {
      if (m.kind === 'surface') return false
      const parent = SURFACE_PATHS.find((p) => m.path === p || m.path.startsWith(`${p}/`))
      return !parent && !named.some((p) => m.path === p || m.path.startsWith(`${p}/`))
    })
    expect(other.length).toBeGreaterThan(0) // non-vacuity
    for (const m of other) expect(titleForPath(m.path), `${m.path} (${m.kind})`).toBeNull()
  })

  it('a detail path nested under a real surface INHERITS that surface\'s title', () => {
    const nested = MANIFEST.filter(
      (m) => m.kind === 'detail' && SURFACE_PATHS.some((p) => m.path.startsWith(`${p}/`))
    )
    expect(nested.length).toBeGreaterThan(0) // non-vacuity
    for (const m of nested) {
      const parent = SURFACE_PATHS.find((p) => m.path.startsWith(`${p}/`))
      const label = NAV_LABEL_BY_PATH.get(parent)
      const want = label ? `${label} — ${APP_BRAND}` : null
      expect(titleForPath(m.path), m.path).toBe(want)
    }
  })

  it('a nested child path under a real surface still resolves to the SURFACE title (longest-prefix)', () => {
    expect(titleForPath('/journal/anything-not-declared')).toBe(`Journal — ${APP_BRAND}`)
    expect(titleForPath('/charts/whatever')).toBe(`Charts — ${APP_BRAND}`)
  })

  it('an entirely unknown pathname resolves to null', () => {
    expect(titleForPath('/this-route-does-not-exist')).toBeNull()
  })

  it('is a PURE function — the same input always produces the identical output', () => {
    // `/charts`, the home and the first nav entry (a5ff5e1df3, 2026-11-11). This case read
    // `/dashboard`, which is now hidden from the nav and redirects to /charts, so it has no title.
    const path = '/charts'
    const a = titleForPath(path)
    const b = titleForPath(path)
    expect(a).toBe(b)
    expect(a).toBe(`Charts — ${APP_BRAND}`)
  })
})

test('CONTROL: the matcher does not fire on a path that merely starts with the same letters', () => {
  // '/dashboards-are-fun' must NOT match '/dashboard' — this is a real route
  // boundary check, not a substring scan.
  expect(titleForPath('/dashboards-are-fun')).toBeNull()
})

// ⛔ Audit 2026-11-05, spec S5 (B11): Settings kept index.html's "UCT Intelligence: Coming soon",
// and the Notebook read "Journal" on its home and on every note.
describe('S5 (B11): Settings and the Notebook are named', () => {
  it('Settings, and every Settings section', () => {
    expect(titleForPath('/settings')).toBe('Settings · UCT Intelligence')
    expect(titleForPath('/settings/connections')).toBe('Settings · UCT Intelligence')
  })
  it('the Notebook home, never the Journal', () => {
    expect(titleForPath('/journal/notebook')).toBe('Notebook · UCT Intelligence')
    expect(titleForPath('/journal')).toBe(`Journal — ${APP_BRAND}`)        // control
  })
  it('an open note is "{title} · Notebook · UCT Intelligence"', () => {
    expect(noteDocumentTitle('NVDA swing plan')).toBe('NVDA swing plan · Notebook · UCT Intelligence')
    expect(noteDocumentTitle('  ')).toBe('Untitled · Notebook · UCT Intelligence')
  })
})

// 2026-12-27: the Admin page (manifest kind `admin`) had no title of its own, so a cold open or a reload showed
// index.html's build title in the browser tab ("UCT Intelligence: Coming soon"), seen on the live site.
describe('the Admin page is named', () => {
  it('Admin, and every Admin section', () => {
    expect(ADMIN_TITLE).toBe(`Admin — ${APP_BRAND}`)
    expect(titleForPath('/admin')).toBe(ADMIN_TITLE)
    expect(titleForPath('/admin', '?section=support')).toBe(ADMIN_TITLE)
    expect(titleForPath('/admin')).not.toMatch(/coming soon/i)
  })
  it('CONTROL: a path that only starts with the same letters is not named', () => {
    expect(titleForPath('/administrator')).toBeNull()
  })
})

describe('fix round 1: an open note owns the tab', () => {
  it('the Notebook with ?note= is left to the editor; without it, the home title', () => {
    expect(titleForPath('/journal/notebook', '?note=n1')).toBeNull()
    expect(titleForPath('/journal/notebook', '?view=all&note=n1')).toBeNull()
    expect(titleForPath('/journal/notebook', '?view=all')).toBe('Notebook · UCT Intelligence')
  })
})

// ⛔ QA pass 3 (2026-12-21): Today kept index.html's "UCT Intelligence: Coming soon" and /alerts, /research/NVDA,
// /setup-library and /formulas/library kept the previous page's title. The place recorder reads document.title, so
// "Pick up where you left off" showed those words on the member's other devices (App Review reads "Coming soon").
describe('QA pass 3: every member page the phone app opens names itself', () => {
  it.each([
    ['/today', 'Today'],
    ['/alerts', 'Price alerts'],
    ['/setup-library', 'Setup Library'],
    ['/formulas/library', 'Formula library'],
    ['/research/NVDA', 'Research'],
    ['/account/delete', 'Delete account'],
    // QA pass 4: where the menu's "UCT Terminal" lands for a member the Terminal does not admit
    ['/calendar', 'UCT Terminal'],
    ['/calendar/mystocks', 'UCT Terminal'],
  ])('%s is "%s — UCT Intelligence"', (path, label) => {
    expect(titleForPath(path)).toBe(`${label} — ${APP_BRAND}`)
  })
  it('no member page title is the pre-launch build title', () => {
    for (const [p] of MEMBER_PAGE_TITLES) expect(titleForPath(p), p).not.toMatch(/coming soon/i)
  })
  it('CONTROL: a path that only starts with the same letters is not named', () => {
    expect(titleForPath('/todayx')).toBeNull()
    expect(titleForPath('/researcher')).toBeNull()
  })
})

// ⛔ QA pass 4 (2026-12-21): the table above was typed page by page, and the one the menu's own "UCT Terminal" row lands
// on for the App Review account (/calendar) was not in it. So the menu itself is asked: a destination with no title of
// its own keeps index.html's on a cold open, and the place recorder used to hand that to the member's other devices.
describe('QA pass 4: every destination in the phone menu names itself', () => {
  const tos = NAV_SECTIONS.flatMap((s) => s.items || []).map((i) => i.to).filter(Boolean)
  it('the menu has its destinations (the probe reads something)', () => {
    expect(tos.length).toBeGreaterThan(15)
    expect(tos).toContain('/terminal')
  })
  it('each one has a document title, and none is the pre-launch build title', () => {
    expect(tos.filter((to) => !titleForPath(to)), 'menu destinations with no title of their own').toEqual([])
    for (const to of tos) expect(titleForPath(to), to).not.toMatch(/coming soon/i)
  })
  it('…and so does /calendar, where a member the Terminal does not admit is sent from /terminal', () => {
    expect(titleForPath('/calendar')).toBe(`UCT Terminal — ${APP_BRAND}`)
  })
})

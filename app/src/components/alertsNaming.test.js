// ONE word per thing (UX audit 2026-12-27, finding 3). "Alerts" used to mean three things: the bell's feed was headed
// "ALERTS", More -> Alerts opened a page titled "Price alerts", and Today's "My alerts" card linked to that page as
// "All alerts". Now: what the member SET is "My alerts" everywhere it is named (phone, tablet, desktop); what reached
// them is "Notifications" (the bell).
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ALERTS_RAIL_ITEM } from './NavBar'
import { TODAY_WIDGETS } from '../pages/today/todayLayout'

const src = (p) => readFileSync(join(process.cwd(), 'src', p), 'utf8')

describe('alerts naming: "My alerts" is what you set, "Notifications" is what reached you', () => {
  it('desktop rail, phone More row, phone top bar, tab title, page heading and Today card all say "My alerts"', () => {
    expect(ALERTS_RAIL_ITEM.label).toBe('My alerts')
    // the More menu's rows live in moreNav.js (the full sheet and the instant menu both read them)
    expect(src('components/mobile/moreNav.js')).toMatch(/to: '\/alerts', label: 'My alerts'/)
    expect(src('components/MobileNav.jsx')).toMatch(/'\/alerts': 'My alerts'/)
    expect(src('surfaces/pageTitle.js')).toMatch(/\['\/alerts', brandedTitle\('My alerts'\)\]/)
    expect(src('pages/AlertsCenter.jsx')).toMatch(/<h1 className=\{styles\.title\}>My alerts<\/h1>/)
    const card = (TODAY_WIDGETS || []).find((w) => w.id === 'alerts')
    expect(card && card.title).toBe('My alerts')
    expect(card && card.to).toBe('/alerts')
  })
  it('the bell panel is headed "Notifications" and its door to the page says "My alerts"', () => {
    const bell = src('components/AlertBell.jsx')
    expect(bell).toMatch(/<span className=\{styles\.headerTitle\}>Notifications<\/span>/)
    expect(bell).not.toMatch(/headerTitle\}>Alerts</)
    expect(bell).toMatch(/navigate\(ALERTS_PATH\) \}\}>\s*My alerts\s*</)
  })
})

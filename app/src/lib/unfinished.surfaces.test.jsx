// QA pass 1 (2026-12-20): inside the iOS / Android app nothing says "coming soon" (App Store 2.1, Play minimum
// functionality). Each surface that carried a teaser asks lib/unfinished.js; browsers and the desktop app keep them.
import { afterEach, describe, it, expect, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import ColumnPicker from '../pages/watchlist/ColumnPicker'
import ScannerPicker from '../pages/charts/widgets/ScannerPicker'
import { volumeMenuItems } from '../components/chart/legend/volumeChip'
import { mergeChartSettings } from '../components/chart/chartDefaults'
import { showUnfinished } from './unfinished'

const inApp = () => { window.uctNative = { platform: 'ios', bridgeVersion: 3, capabilities: [], billingMode: 'none' } }
afterEach(() => { cleanup(); delete window.uctNative })
const soonText = () => document.body.textContent.match(/coming soon|Soon/i)

describe('unfinished features in the phone apps', () => {
  it('the rule: shown in a browser, hidden in the app', () => {
    expect(showUnfinished()).toBe(true)
    inApp()
    expect(showUnfinished()).toBe(false)
  })

  it('watchlist column picker: the Soon columns are listed on the web and absent in the app', () => {
    render(<ColumnPicker visibleKeys={['flag', 'sym']} onToggle={() => {}} onClose={() => {}} />)
    expect(screen.queryAllByText('Soon').length).toBeGreaterThan(0)
    cleanup()
    inApp()
    render(<ColumnPicker visibleKeys={['flag', 'sym']} onToggle={() => {}} onClose={() => {}} />)
    expect(screen.queryAllByText('Soon')).toHaveLength(0)
    expect(screen.queryByRole('menuitemcheckbox', { name: /Mini Chart/ })).toBeNull()
  })

  it('volume menu: the not-yet rows are left out in the app', () => {
    const cs = mergeChartSettings(JSON.stringify({}))
    const keys = () => volumeMenuItems(cs, {}).filter((r) => r && r.key).map((r) => r.key)
    expect(keys()).toEqual(expect.arrayContaining(['info-value', 'alerts']))
    inApp()
    expect(keys()).not.toContain('info-value')
    expect(keys()).not.toContain('alerts')
    expect(keys()).toContain('about')
  })

  it('scanner picker: only the built Prebuilt tab and no disabled builder button in the app', () => {
    inApp()
    render(<ScannerPicker onPick={() => {}} />)
    expect(screen.queryByRole('tab', { name: 'Community' }) || screen.queryByText('Community')).toBeNull()
    expect(screen.queryByText('My Scans')).toBeNull()
    expect(screen.queryByRole('button', { name: /coming soon/i })).toBeNull()
    expect(soonText()).toBeNull()
  })

  it('scanner picker on the web keeps its tabs', () => {
    render(<ScannerPicker onPick={() => {}} />)
    fireEvent.click(screen.getByText('Community'))
    expect(soonText()).not.toBeNull()
  })
})

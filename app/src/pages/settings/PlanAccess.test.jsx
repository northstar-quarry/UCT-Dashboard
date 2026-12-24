// X-17 (U-COPY-01) — the Settings billing card never claims a free tier (D-010 / TERM-081).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import fs from 'node:fs'
import path from 'node:path'
import PlanAccess, { ProPlan, planAccessState } from './PlanAccess'
import { FREE_PAGES, UPGRADE_PATH } from '../../constants/freePages'

afterEach(() => cleanup())

const card = () => screen.getByTestId('settings-plan-access')

describe('PlanAccess: the honest state for a non-Pro account', () => {
  it('the premise: there are no free pages, and a non-paid member is sent to the upgrade screen', () => {
    expect(FREE_PAGES).toEqual([])
    expect(UPGRADE_PATH).toBe('/subscribe')
  })

  it('a trial member is told the days left, that there is no free tier, and can subscribe', () => {
    const onSubscribe = vi.fn()
    render(<PlanAccess user={{ role: 'member' }} plan="free" trial={{ active: true, days_left: 3 }} onSubscribe={onSubscribe} />)
    expect(card().dataset.state).toBe('trial')
    expect(card()).toHaveTextContent('Full-access trial')
    expect(card()).toHaveTextContent('3 days left')
    expect(card()).toHaveTextContent('no free tier')
    fireEvent.click(screen.getByRole('button', { name: 'Subscribe to Pro ($200/mo)' }))
    expect(onSubscribe).toHaveBeenCalledTimes(1)
  })

  it('one day left reads in the singular', () => {
    render(<PlanAccess plan="free" trial={{ active: true, days_left: 1 }} />)
    expect(card()).toHaveTextContent('1 day left')
  })

  it('admin, premium and lifetime are named for what they are, with no upgrade pitch', () => {
    for (const [props, state, title] of [
      [{ user: { role: 'admin' }, plan: 'free' }, 'admin', 'Admin access'],
      [{ plan: 'premium' }, 'premium', 'Premium plan'],
      [{ plan: 'lifetime' }, 'lifetime', 'Lifetime plan'],
    ]) {
      render(<PlanAccess {...props} />)
      expect(card().dataset.state).toBe(state)
      expect(card()).toHaveTextContent(title)
      expect(screen.queryByRole('button')).toBeNull()
      cleanup()
    }
  })

  it('no access at all still says the paid-only truth, never "Free Plan"', () => {
    render(<PlanAccess user={{ role: 'member' }} plan="free" trial={null} />)
    expect(card().dataset.state).toBe('none')
    expect(card()).toHaveTextContent('No active plan')
    expect(card()).toHaveTextContent('no free tier')
  })

  it('no state claims a free plan or lists pages "you have"', () => {
    for (const props of [
      { plan: 'free', trial: { active: true, days_left: 5 } }, { user: { role: 'admin' } },
      { plan: 'premium' }, { plan: 'lifetime' }, { plan: 'free' },
    ]) {
      render(<PlanAccess {...props} />)
      expect(card().textContent).not.toMatch(/free plan/i)
      expect(card().textContent).not.toMatch(/you have/i)
      cleanup()
    }
  })

  it('the state precedence: an active trial wins, then the plan, then the admin role', () => {
    expect(planAccessState({ user: { role: 'admin' }, plan: 'lifetime', trial: { active: true } })).toBe('trial')
    expect(planAccessState({ user: { role: 'admin' }, plan: 'premium' })).toBe('premium')
    expect(planAccessState({ user: { role: 'admin' }, plan: 'free' })).toBe('admin')
    expect(planAccessState({})).toBe('none')
  })

  // Owner decision 2026-12-22 (App Store 3.1.1 / 3.1.3(b)): in the phone apps no state pitches Pro or a price.
  it('in the phone apps the admin and no-access states name no plan and offer nothing', () => {
    window.uctNative = { platform: 'ios', bridgeVersion: 3, capabilities: [], billingMode: 'none' }
    try {
      for (const [props, line] of [
        [{ user: { role: 'admin' }, plan: 'free' }, 'Admins see every page.'],
        [{ user: { role: 'member' }, plan: 'free', trial: null }, 'This account has no access to UCT Intelligence yet.'],
      ]) {
        render(<PlanAccess {...props} />)
        expect(card()).toHaveTextContent(line)
        expect(card().textContent).not.toMatch(/\bPro\b|\$|free tier|subscri/i)
        expect(screen.queryByRole('button')).toBeNull()
        cleanup()
      }
    } finally {
      delete window.uctNative
    }
  })

  it('Settings.jsx renders PlanAccess for the non-Pro branch and no longer prints "Free Plan"', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'src/pages/Settings.jsx'), 'utf8')
      .replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(src).toMatch(/<PlanAccess user=\{user\} plan=\{plan\} trial=\{trial\}/)
    expect(src).not.toMatch(/Free Plan/)
  })
})

// Owner decision 2026-12-22 (made for the owner by the coordinator, Lane E2): inside the iOS / Android apps the
// "Your plan" card may show the plan's name and its status / renewal date as account information, and NOTHING that
// sells: no price, no Manage billing / change plan / upgrade control, no link at all (App Store 3.1.1 / 3.1.3).
// The website and the desktop app keep today's card.
describe('ProPlan: the Pro plan card', () => {
  const renewing = { renewsOn: 'January 22, 2027', renewalDays: 30 }
  const SELLS = /\$|\b\d+\s*(a|per|\/)\s*mo|billing|billed|invoice|payment|stripe|upgrade|subscri|change (your )?plan|plan change|cancel (it|your|the|any)/i

  function inApp(platform, fn) {
    window.uctNative = { platform, bridgeVersion: 3, capabilities: [], billingMode: 'none' }
    try { fn() } finally { delete window.uctNative; cleanup() }
  }

  it('on the web: the price, the renewal date and the Stripe billing button (CONTROL)', () => {
    const onManage = vi.fn()
    render(<ProPlan {...renewing} onManageBilling={onManage} />)
    const c = screen.getByTestId('settings-pro-plan')
    expect(c).toHaveTextContent('$200 a month')
    expect(c).toHaveTextContent('Billed monthly.')
    expect(c.textContent).toMatch(SELLS)
    fireEvent.click(screen.getByRole('button', { name: /Manage billing/ }))
    expect(onManage).toHaveBeenCalledTimes(1)
  })

  for (const platform of ['ios', 'android']) {
    it(`in the ${platform} app: plan name, status and renewal date, and nothing that sells`, () => {
      inApp(platform, () => {
        const onManage = vi.fn()
        render(<ProPlan {...renewing} onManageBilling={onManage} />)
        const c = screen.getByTestId('settings-pro-plan')
        expect(c).toHaveTextContent('Pro')
        expect(c).toHaveTextContent('Active')
        expect(c).toHaveTextContent('Renews')
        expect(c).toHaveTextContent('January 22, 2027')
        expect(c).toHaveTextContent('in 30 days')
        expect(c.textContent).not.toMatch(SELLS)
        expect(c.querySelectorAll('button, a, [role="button"], [role="link"]')).toHaveLength(0)
        expect(onManage).not.toHaveBeenCalled()
      })
    })
  }

  it('in the app a canceling plan says when access ends, and a comped one says so, with nothing to buy', () => {
    inApp('ios', () => {
      render(<ProPlan isCanceling renewsOn="January 22, 2027" renewalDays={3} />)
      const c = screen.getByTestId('settings-pro-plan')
      expect(c).toHaveTextContent('Canceling')
      expect(c).toHaveTextContent('Access ends')
      expect(c).toHaveTextContent('You keep everything until then.')
      expect(c.textContent).not.toMatch(SELLS)
      expect(c.querySelectorAll('button, a')).toHaveLength(0)
    })
    inApp('android', () => {
      render(<ProPlan isComped />)
      const c = screen.getByTestId('settings-pro-plan')
      expect(c).toHaveTextContent('Pro, complimentary')
      expect(c).toHaveTextContent('Comped')
      expect(c.textContent).not.toMatch(SELLS)
      expect(c.querySelectorAll('button, a')).toHaveLength(0)
    })
  })

  it('Settings.jsx draws the Pro branch with ProPlan, and keeps no plan markup of its own', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'src/pages/Settings.jsx'), 'utf8')
      .replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(src).toMatch(/<ProPlan\b/)
    expect(src).not.toMatch(/\$200 a month|Manage billing|Payment and invoices/)
  })
})

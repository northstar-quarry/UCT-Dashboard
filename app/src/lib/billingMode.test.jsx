import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { BillingUnavailableError, PurchaseSurface, billingMode, canSellOnWeb, setBillingModes } from './billingMode'
import { describeLoadError } from '../pages/breadth/chartLoadError'

// a shell that does not restrict on its own (the server knob decides), and the v1.0 shell, which says 'none'
const IOS = { platform: 'ios', bridgeVersion: 1, shellVersion: '0.1.0', capabilities: ['billing-mode'] }
const IOS_V1 = { ...IOS, billingMode: 'none' }

afterEach(() => {
  delete window.uctNative
  delete window.uctDesktop
  act(() => setBillingModes(undefined))
})

describe('billingMode', () => {
  it('is web in a browser and in the desktop app, whatever the server says for phones', () => {
    setBillingModes({ ios: 'none', android: 'none' })
    expect(billingMode()).toBe('web')
    window.uctDesktop = { bridgeVersion: 1, capabilities: [] }
    expect(billingMode()).toBe('web')
    expect(canSellOnWeb()).toBe(true)
  })

  it('fails closed to none in the iOS app before the auth answer arrives and on junk', () => {
    window.uctNative = IOS
    setBillingModes(undefined)
    expect(billingMode()).toBe('none')
    setBillingModes({ ios: 'free-for-all' })
    expect(billingMode()).toBe('none')
    setBillingModes({ ios: 'iap', android: 'none' })
    expect(billingMode()).toBe('iap')
    window.uctNative = { ...IOS, platform: 'android' }
    expect(billingMode()).toBe('none')
  })

  it('a shell can never opt itself in: its own billingMode only restricts', () => {
    window.uctNative = { ...IOS, billingMode: 'web' }
    setBillingModes({ ios: 'none' })
    expect(billingMode()).toBe('none')
    window.uctNative = IOS_V1
    setBillingModes({ ios: 'web' })
    expect(billingMode()).toBe('none')
    window.uctNative = { ...IOS, billingMode: 'web' }
    expect(billingMode()).toBe('web')
  })
})

describe('PurchaseSurface', () => {
  it('shows children on the web and the fallback in the app, and follows the auth answer', () => {
    const { rerender } = render(<PurchaseSurface fallback={<span>no sale</span>}><span>Subscribe $200/mo</span></PurchaseSurface>)
    expect(screen.getByText('Subscribe $200/mo')).toBeTruthy()
    window.uctNative = IOS
    rerender(<PurchaseSurface fallback={<span>no sale</span>}><span>Subscribe $200/mo</span></PurchaseSurface>)
    expect(screen.queryByText('Subscribe $200/mo')).toBeNull()
    expect(screen.getByText('no sale')).toBeTruthy()
    act(() => setBillingModes({ ios: 'web' }))
    expect(screen.getByText('Subscribe $200/mo')).toBeTruthy()
  })
})

describe('surfaces without a component', () => {
  it('breadth: a 402 in the app never points to pricing', () => {
    expect(describeLoadError({ status: 402 }).action.href).toBe('/pricing')
    window.uctNative = IOS
    const d = describeLoadError({ status: 402 })
    expect(d.action.href).toBe('/charts')
    expect(JSON.stringify(d)).not.toMatch(/plan to chart|pricing|\$/)
  })

  it('BillingUnavailableError says nothing about where to buy', () => {
    const e = new BillingUnavailableError()
    expect(e.message).toBe("Purchases aren't available in the app.")
    expect(vi.isMockFunction(e)).toBe(false)
  })
})

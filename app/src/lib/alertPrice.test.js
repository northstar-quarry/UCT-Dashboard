import { describe, expect, it } from 'vitest'
import { alertPriceText } from './alertPrice'
import { alertSetText, parseAlertPrice } from '../pages/terminal/alertModel'
import { describeAlert } from '../pages/charts/AlertSpotlightCard'
import { alertPhrase } from '../agent/capabilities/alert'

describe('an alert level is written for its symbol', () => {
  it.each([
    ['BTCUSD', 49037.7, '$49,037.70'], ['XRPUSD', 2.14356, '$2.1436'], ['PEPEUSD', 0.000003612, '$0.000003612'],
    ['NVDA', 189, '$189.00'], ['NVDA', 1234.5, '$1,234.50'], ['BTCUSD/ETHUSD', 25.1234, '25.12'],
  ])('%s at %s reads %s', (sym, v, text) => expect(alertPriceText(sym, v)).toBe(text))

  it('no surface reads a small coin as zero', () => {
    const row = { id: 'a', sym: 'PEPEUSD', target_price: 0.0000036, direction: 'above', is_active: 1 }
    expect(describeAlert(row).line).toContain('$0.0000036')
    expect(alertPhrase({ sym: 'PEPEUSD', price: 0.0000036, direction: 'above' })).toContain('$0.0000036')
    expect(alertSetText({ sym: 'PEPEUSD', price: 0.0000036, direction: 'above', current: 0.0000035 })).toContain('$0.0000036')
    expect(parseAlertPrice('0.0000036')).toEqual({ price: 0.0000036, direction: null })
  })
})

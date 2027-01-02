// An alert asked for on a mark the program already draws is one press away (`alertOffer.js`).
import { describe, it, expect } from 'vitest'
import { alertAsked, alertOffer, alertSignal } from './alertOffer'

const mark = (key, label, more = {}) => ({ key, label, style: 'markers', marker: { shape: 'triangleUp' }, ...more })
const program = (...plots) => ({ compute: { kind: 'script', source: '' }, plots: [{ key: 'mid', label: 'Middle', style: 'line' }, ...plots] })
const TWO = program(mark('up', 'Failed breakout high'), mark('dn', 'Failed breakout low'))

describe('alertAsked', () => {
  it.each(['Add an alert for the high one', 'notify me on a cross', 'let me know when it turns'])('%s', (w) => expect(alertAsked(w)).toBe(true))
  it.each(['remove the alert', 'no alerts please', "I don't want an alert on it", 'make the arrows bigger', '', null])('CONTROL: %s', (w) => expect(alertAsked(w)).toBe(false))
})

describe('alertSignal', () => {
  it('is the one mark the program draws', () => expect(alertSignal(program(mark('up', 'Pop')), 'alert me')).toEqual({ plotKey: 'up', name: 'Pop' }))
  it('is the one the member names, over the one the reply names', () => {
    expect(alertSignal(TWO, 'alert on the low one', 'Both the high is marked').plotKey).toBe('dn')
  })
  it('is the one the reply singles out when the member used other words', () => {
    expect(alertSignal(TWO, 'an alert for the top side', 'The Failed breakout high mark can carry it.').plotKey).toBe('up')
  })
  it('CONTROL: neither or both named is no guess', () => {
    expect(alertSignal(TWO, 'add an alert', 'Both are marked.')).toBeNull()
    expect(alertSignal(TWO, 'alert on the high and the low')).toBeNull()
  })
  it('CONTROL: a hidden mark, a dotted line and a pasted script are not signals', () => {
    expect(alertSignal(program(mark('up', 'Pop', { hidden: true }), mark('sar', 'SAR', { marker: undefined })), 'alert me')).toBeNull()
    expect(alertSignal({ ...TWO, compute: { kind: 'runtime' } }, 'alert on the low one')).toBeNull()
  })
})

describe('alertOffer', () => {
  it('names the signal, or only the alert when several could be meant', () => {
    expect(alertOffer(TWO, 'alert on the low one', '')).toEqual({ label: 'Add to chart and set an alert on Failed breakout low', plotKey: 'dn' })
    expect(alertOffer(TWO, 'add an alert', '')).toEqual({ label: 'Add to chart and set an alert', plotKey: null })
  })
  it('⭐ a formula: its mark by name, and with no mark its line', () => {
    const formula = (...plots) => ({ ...TWO, compute: { kind: 'ast' }, plots })
    expect(alertOffer({ ...TWO, compute: { kind: 'ast' } }, 'alert on the low one', '').plotKey).toBe('dn')
    expect(alertOffer(formula({ key: 'rsi', label: 'RSI 14', style: 'line' }), 'alert me when it crosses 70', '')).toEqual({ label: 'Add to chart and set an alert', plotKey: null })
    expect(alertOffer(formula({ key: 'rsi', label: 'RSI 14', style: 'line', hidden: true }), 'alert me', '')).toBeNull()
  })
  it('⭐ on a saved indicator the press saves its changes', () => {
    expect(alertOffer(TWO, 'alert on the low one', '', { editing: true }).label).toBe('Save changes and set an alert on Failed breakout low')
  })
  it('CONTROL: nothing for another request, or a program with no marks', () => {
    expect(alertOffer(TWO, 'make the low one red', '')).toBeNull()
    expect(alertOffer(program(), 'alert me', '')).toBeNull()
  })
})

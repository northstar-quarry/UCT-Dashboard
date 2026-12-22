// On a phone a legend chip is a small dot. What a plain tap on it opens, and what a screen reader calls it
// (member-experience audit 2026-12-21, item 11). The rule as a table, then the real chip.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, cleanup, fireEvent } from '@testing-library/react'
import IndicatorChip from './IndicatorChip'
import { phoneTapOpensMenu } from './phoneChipTap'

afterEach(cleanup)

const formula = { id: 'u_0123456789ab', compute: { kind: 'ast' } }
const jsBuild = { id: 'u_0123456789ac', compute: { kind: 'script' } }
const pineBuild = { id: 'u_0123456789ad', compute: { kind: 'runtime' } }
const installed = { id: 'u_0123456789ae', compute: { kind: 'script' }, origin: { def_id: 'u_ffffffffffff' } }
const builtIn = { id: 'rsi', compute: { kind: 'native' } }
const readout = { id: 'rsLine', compute: { kind: 'native' }, readout: true }
const declares = (d) => d.readout === true

describe('which chips open their menu on a plain tap, in the phone shell', () => {
  it.each([
    ['a formula the member built', formula],
    ['a JavaScript build of theirs', jsBuild],
    ['a Pine script of theirs', pineBuild],
    ['a chip that prints a readout (decision C5, as before)', readout],
  ])('%s: the menu', (_n, def) => { expect(phoneTapOpensMenu(def, declares)).toBe(true) })
  it.each([
    ['a built-in', builtIn],
    ['a script installed from someone else\'s share', installed],
    ['a chip whose definition is not known', null],
  ])('CONTROL %s: the study editor, as before', (_n, def) => { expect(phoneTapOpensMenu(def, declares)).toBe(false) })
  it('the readout question is optional: without it the member\'s own still open the menu and a built-in does not', () => {
    expect(phoneTapOpensMenu(formula)).toBe(true)
    expect(phoneTapOpensMenu(readout)).toBe(false)
  })
})

const CHIP = { instanceId: 'i1', defId: 'u_0123456789ab', plotKey: 'p', label: 'My breakout', text: 'My breakout 12.50', value: 12.5, decimals: 2, hidden: false, color: '#22aa66' }

describe('the chip itself', () => {
  it('with no editor of its own to open (the member\'s indicator): one tap opens the menu, and it is named a menu button', () => {
    const onMenu = vi.fn()
    const { container } = render(<IndicatorChip chip={CHIP} onMenu={onMenu} />)
    const chip = container.querySelector('[data-instance-id="i1"]')
    fireEvent.click(chip)
    expect(onMenu).toHaveBeenCalledTimes(1)
    expect(onMenu.mock.calls[0][0]).toBe(CHIP)
    expect(chip.getAttribute('role')).toBe('button')
    expect(chip.getAttribute('aria-label')).toBe('My breakout options')
    expect(chip.getAttribute('aria-haspopup')).toBe('menu')
  })
  it('with the phone\'s study editor (a built-in): the dot is a named button a keyboard can press; the tap still opens the editor', () => {
    const onMenu = vi.fn()
    const onBodyTap = vi.fn()
    const { container } = render(<IndicatorChip chip={CHIP} onMenu={onMenu} onBodyTap={onBodyTap} />)
    const chip = container.querySelector('[data-instance-id="i1"]')
    expect(chip.getAttribute('role')).toBe('button')
    expect(chip.getAttribute('tabindex')).toBe('0')
    // the name is the label, never the number beside it, which moves with the bar
    expect(chip.getAttribute('aria-label')).toBe('My breakout settings')
    expect(chip.getAttribute('aria-haspopup')).toBeNull()
    fireEvent.click(chip)
    fireEvent.keyDown(chip, { key: 'Enter' })
    fireEvent.keyDown(chip, { key: ' ' })
    fireEvent.keyDown(chip, { key: 'a' })
    expect(onBodyTap).toHaveBeenCalledTimes(3)
    expect(onMenu).not.toHaveBeenCalled()
  })
  it('CONTROL: a read-only chip (no menu to open) is still plain text: no role, no name, not a tab stop', () => {
    const { container } = render(<IndicatorChip chip={CHIP} />)
    const chip = container.querySelector('[data-instance-id="i1"]')
    expect(chip.getAttribute('role')).toBeNull()
    expect(chip.getAttribute('aria-label')).toBeNull()
    expect(chip.hasAttribute('tabindex')).toBe(false)
  })
})

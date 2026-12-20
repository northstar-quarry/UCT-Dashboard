// @vitest-environment jsdom
import { afterEach, expect, test } from 'vitest'
import { installHardwareKeyboardDetect, hasHardwareKeyboard, isHardwareKeyEvent, __resetHardwareKeyboardForTest } from './hardwareKeyboard'

afterEach(() => { __resetHardwareKeyboardForTest(); document.body.innerHTML = '' })

const key = (target, init) => target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init }))

test('typing into a text field (what an on-screen keyboard does) is NOT a hardware keyboard', () => {
  installHardwareKeyboardDetect()
  const input = document.createElement('input'); document.body.appendChild(input)
  key(input, { key: 'a' })
  expect(hasHardwareKeyboard()).toBe(false)
  expect(document.documentElement.hasAttribute('data-hw-keyboard')).toBe(false)
})

test('a key with nothing editable focused sets html[data-hw-keyboard]', () => {
  installHardwareKeyboardDetect()
  key(document.body, { key: 'k' })
  expect(hasHardwareKeyboard()).toBe(true)
  expect(document.documentElement.hasAttribute('data-hw-keyboard')).toBe(true)
})

test('Cmd/Ctrl combinations and Tab/arrows count even inside a text field', () => {
  const input = document.createElement('input'); document.body.appendChild(input)
  expect(isHardwareKeyEvent({ key: 'Enter', metaKey: true, target: input })).toBe(true)
  expect(isHardwareKeyEvent({ key: 'Tab', target: input })).toBe(true)
  expect(isHardwareKeyEvent({ key: 'ArrowDown', target: input })).toBe(true)
  expect(isHardwareKeyEvent({ key: 'x', target: input })).toBe(false)
})

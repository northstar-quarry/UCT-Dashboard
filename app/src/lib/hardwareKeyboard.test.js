// @vitest-environment jsdom
import { afterEach, expect, test } from 'vitest'
import { installHardwareKeyboardDetect, hasHardwareKeyboard, subscribeHardwareKeyboard, __resetHardwareKeyboardForTest } from './hardwareKeyboard'

afterEach(() => { __resetHardwareKeyboardForTest(); document.body.innerHTML = '' })

const key = (target, init) => target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init }))

test('typing into a focused text field (what an on-screen keyboard does) is NOT a hardware keyboard', () => {
  installHardwareKeyboardDetect()
  const input = document.createElement('input'); document.body.appendChild(input); input.focus()
  key(input, { key: 'a' })
  const area = document.createElement('div'); area.setAttribute('contenteditable', 'true'); document.body.appendChild(area); area.focus()
  key(area, { key: 'b' })
  expect(hasHardwareKeyboard()).toBe(false)
  expect(document.documentElement.hasAttribute('data-hw-keyboard')).toBe(false)
})

test('a key with nothing editable focused sets html[data-hw-keyboard] and tells subscribers, once', () => {
  const heard = []
  subscribeHardwareKeyboard((v) => heard.push(v))
  installHardwareKeyboardDetect()
  key(document.body, { key: 'k' })
  key(document.body, { key: 'j' })
  expect(hasHardwareKeyboard()).toBe(true)
  expect(document.documentElement.hasAttribute('data-hw-keyboard')).toBe(true)
  expect(heard).toEqual([true])
})

test('install is idempotent: a second install does not throw a registry conflict', () => {
  installHardwareKeyboardDetect()
  expect(() => installHardwareKeyboardDetect()).not.toThrow()
})

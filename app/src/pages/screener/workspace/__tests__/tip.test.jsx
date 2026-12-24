// What the pointer is on is never cut by the bottom of its picture, however many lines it has.
import { render } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { Tip } from '../analysis/marks'

afterEach(() => vi.restoreAllMocks())
const at = (y, tall, room) => {
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(tall)
  vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockReturnValue(room == null ? null : { clientHeight: room })
  return render(<Tip x={10} y={y} width={300}>Dec 16</Tip>).container.firstChild.style.top
}
test('it sits where it was put while there is room', () => expect(at(40, 60, 200)).toBe('40px'))
test('it moves up by its own height at the bottom', () => expect(at(40, 112, 130)).toBe('18px'))
test('it never starts above its picture', () => { expect(at(-9, 60, 200)).toBe('0px'); expect(at(40, 160, 130)).toBe('0px') })
test('a picture not laid out yet leaves it where it was put', () => expect(at(40, 112, null)).toBe('40px'))

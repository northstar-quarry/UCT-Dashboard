// Which list leads a colour, and what a second drawing of a widget may do (nothing).
import { expect, it, vi } from 'vitest'
import { createScreenBus, readOnlyBus } from '../screenBus'

const two = () => {
  const bus = createScreenBus()
  bus.say('b', { color: 'A', name: 'second' }); bus.say('a', { color: 'A', name: 'first' }); bus.say('c', { color: 'B', name: 'other' })
  bus.arrange(['a', 'b', 'c'], ['A'])
  return bus
}
it('the first list in reading order leads its colour until the member uses another', () => {
  const bus = two()
  expect([bus.lead('A'), bus.lead('B'), bus.lead('C'), bus.main()]).toEqual(['a', 'c', null, 'a'])
  bus.use('b')
  expect([bus.lead('A'), bus.lead('B'), bus.main()]).toEqual(['b', 'c', 'b'])
  bus.use('c')
  expect([bus.lead('A'), bus.main()]).toEqual(['b', 'c'])
})
it('a list that goes, or changes colour, stops leading', () => {
  const bus = two()
  bus.use('b')
  bus.say('b', { color: 'B', name: 'second' })
  expect([bus.lead('A'), bus.lead('B')]).toEqual(['a', 'b']) // b is before c in reading order
  bus.use('b'); bus.drop('b')
  expect([bus.lead('B'), bus.main(), bus.get('b')]).toEqual(['c', 'a', null])
})
it('only the leading list of a colour that has a chart is fetched ahead', () => {
  const bus = two()
  expect(['a', 'b', 'c'].map(bus.drives)).toEqual([true, false, false])
  bus.use('b')
  expect(['a', 'b', 'c'].map(bus.drives)).toEqual([false, true, false])
  bus.arrange(['a', 'b', 'c'], ['A', 'B'])
  expect(bus.drives('c')).toBe(true)
})
it('saying the same thing again tells nobody; a change, a use and a removal do', () => {
  const bus = two(), heard = vi.fn(), acts = {}
  bus.say('a', { color: 'A', acts })
  const stop = bus.subscribe(heard)
  bus.say('a', { color: 'A', acts }); expect(heard).toHaveBeenCalledTimes(0)
  bus.say('a', { color: 'A', acts: {} }); expect(heard).toHaveBeenCalledTimes(1)
  bus.say('a', { color: 'A' }); expect(heard).toHaveBeenCalledTimes(2)
  bus.use('a'); bus.use('a'); expect(heard).toHaveBeenCalledTimes(3)
  bus.drop('nobody'); expect(heard).toHaveBeenCalledTimes(3)
  bus.drop('a'); expect(heard).toHaveBeenCalledTimes(4)
  stop(); bus.drop('b'); expect(heard).toHaveBeenCalledTimes(4)
})
it('a read-only bus reads what the real one holds and changes nothing on it', () => {
  const bus = two(), quiet = readOnlyBus(bus), heard = vi.fn()
  bus.subscribe(heard)
  quiet.say('a', { color: 'A', name: 'copy' }); quiet.use('b'); quiet.arrange([], []); quiet.drop('a')
  expect(heard).not.toHaveBeenCalled()
  expect([bus.get('a').name, bus.lead('A'), quiet.get('a').name, quiet.lead('A')]).toEqual(['first', 'a', 'first', 'a'])
  bus.use('b')
  expect(quiet.lead('A')).toBe('b')
})

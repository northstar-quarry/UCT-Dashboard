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
it('a list behind another tab still leads its colour when no list there is in front, and no screen is opened in it', () => {
  const bus = two()
  bus.use('b'); bus.hide('b')
  expect([bus.lead('A'), bus.main(), bus.get('b').name]).toEqual(['a', 'a', 'second'])
  bus.hide('c')
  expect([bus.lead('B'), bus.get(bus.lead('B')).name, bus.drives('c')]).toEqual(['c', 'other', false])
  bus.hide('a')
  expect([bus.lead('A'), bus.main()]).toEqual(['b', null])
  bus.say('a', { color: 'A', name: 'first' }) // in front again
  expect([bus.lead('A'), bus.main()]).toEqual(['a', 'a'])
})
it('a list that left the board is forgotten; one whose tab was never opened is known to be there', () => {
  const bus = two()
  bus.arrange(['a', 'c', 'd'], ['A'], ['a', 'c', 'd'], { a: 'A', c: 'B', d: 'D' })
  expect([bus.get('b'), bus.lead('A'), bus.unopened('D'), bus.unopened('A'), bus.unopened('E')]).toEqual([null, 'a', 'd', null, null])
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

// ── only part of a list on show ──
const tech = { text: 'Technology', filters: [{ key: 'sector' }], mark: ['Technology'] }, high = { text: 'RS 90 and up', filters: [{ key: 'rs_rank' }], mark: [90, 99] }
it('each widget has one part of a list; another press there takes its place, and a press without one ends it', () => {
  const bus = two(), heard = vi.fn()
  bus.show('a', 'w-1', tech); bus.show('a', 'w-2', high)
  expect(bus.parts('a')).toEqual([{ ...tech, by: 'w-1' }, { ...high, by: 'w-2' }])
  bus.show('a', 'w-1', high)
  expect(bus.parts('a').map(p => [p.by, p.text])).toEqual([['w-2', high.text], ['w-1', high.text]])
  expect(bus.parts('b')).toEqual([])
  bus.show('a', 'w-1')
  expect(bus.parts('a').map(p => p.by)).toEqual(['w-2'])
  bus.subscribe(heard)
  bus.show('a')
  expect([bus.parts('a').length, heard.mock.calls.length]).toEqual([0, 1])
  bus.show('a') // nothing was left out: nobody is told
  expect(heard).toHaveBeenCalledTimes(1)
})
it('the parts of a list are the same array until one changes, and a new one when it does', () => {
  const bus = two()
  expect(bus.parts('a')).toBe(bus.parts('b'))
  bus.show('a', 'w-1', tech)
  const was = bus.parts('a')
  bus.say('a', { color: 'A', name: 'renamed' })
  expect(bus.parts('a')).toBe(was)
  bus.show('a', 'w-2', high)
  expect(bus.parts('a')).not.toBe(was)
})
it('a part goes with the widget it was pressed in', () => {
  const bus = two()
  bus.show('a', 'w-1', tech); bus.show('a', 'w-2', high); bus.show('b', 'w-1', tech)
  bus.arrange(['a', 'b', 'c'], ['A']) // a board that names no widgets takes nothing away
  expect(bus.parts('a')).toHaveLength(2)
  bus.arrange(['a', 'b', 'c'], ['A'], ['a', 'b', 'c', 'w-2'])
  expect([bus.parts('a').map(p => p.by), bus.parts('b')]).toEqual([['w-2'], []])
})
it('a second drawing of a widget reads the parts and shows none', () => {
  const bus = two(), copy = readOnlyBus(bus)
  bus.show('a', 'w-1', tech)
  copy.show('a')
  expect(copy.parts('a')).toHaveLength(1)
})

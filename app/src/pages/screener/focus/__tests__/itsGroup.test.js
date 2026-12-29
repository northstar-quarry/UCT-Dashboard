import { expect, test } from 'vitest'
import { groupDay, groupOf, groupSpec, headOf, inGroups } from '../itsGroup'
import { sortOf } from '../rsScreens'

const row = { group_name: 'Shipping', group_chg_1d: 1.46, group_n: 22, group_up: 20, group_down: 1 }
test('a group says which way it moves, and how many of its stocks go that way', () => {
  expect(groupOf(row)).toEqual({ name: 'Shipping', chg: 1.46, said: '20 of 22 up' })
  expect(groupOf({ ...row, group_chg_1d: -2, group_up: 3, group_down: 18 }).said).toBe('18 of 22 down')
  expect(groupOf({ ...row, group_chg_1d: 0, group_up: 9, group_down: 9 }).said).toBe('9 of 22 up')
})
test('a stock without one, or a list that did not ask, says nothing', () => {
  for (const r of [null, undefined, {}, { ...row, group_name: null }, { ...row, group_chg_1d: null }, { ...row, group_n: 0 }, { group_name: 'Shipping' }]) expect(groupOf(r)).toBeNull()
})
test('two orders put the stocks of a group together, in a ranked list once it is sorted so', () => {
  expect(['group_chg_1d', 'group_place_1d', 'group_up_pct', 'vs_group_1d', 'chg_pct_1d'].map(key => inGroups(sortOf({ sort: { key, dir: 'desc' } })))).toEqual(['group_chg_1d', 'group_place_1d', null, null, null])
  const rank = { criteria: [{ key: 'rs_rank' }] }, sort = { key: 'group_place_1d', dir: 'asc' }
  expect(inGroups(sortOf({ sort, rank }))).toBeNull() // the ranking orders it
  expect(inGroups(sortOf({ sort: { ...sort, in_rank: true }, rank }))).toBe('group_place_1d')
  expect(inGroups(sortOf())).toBeNull()
})
test('there a stock stands under its group, and the ones at the end under one heading that says why', () => {
  const up = { ...row, group_place_1d: 3 }, flat = { ...row, group_place_1d: null }, none = { group_name: null, group_chg_1d: null, group_place_1d: null }
  expect([up, flat, none].map(r => headOf(r, 'group_place_1d').name)).toEqual(['Shipping', 'Not in a rising group', 'Not in a rising group'])
  expect([up, flat, none].map(r => headOf(r, 'group_chg_1d').name)).toEqual(['Shipping', 'Shipping', 'No group'])
  expect(headOf(up, 'group_place_1d').group).toEqual(groupOf(up))
  expect(headOf(flat, 'group_place_1d').group, 'one group does not speak for the rest').toBeNull()
})
test('before the open the numbers are the last session\'s, and that has a name', () => {
  const answer = (state, day = '2026-12-29') => ({ snapshot_date: day, snapshot: { live: { state } } })
  expect(groupDay(answer('nightly'))).toBe('Mon')
  expect(groupDay(answer('live'))).toBeNull()
  for (const a of [null, undefined, {}, { snapshot_date: '2026-12-29' }, answer('live_unnamed'), answer('nightly', null)]) expect(groupDay(a), JSON.stringify(a)).toBeNull()
})
test('two groups opened one after the other are two screens', () => {
  expect(groupSpec('Shipping').filters[0]).toEqual({ key: 'group_name', op: 'in', values: ['Shipping'] })
  expect(groupSpec('Shipping')).not.toEqual(groupSpec('Solar'))
})

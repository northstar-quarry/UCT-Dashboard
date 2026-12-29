import { expect, test } from 'vitest'
import { APART, groupOf, groupSpec, headOf, inGroups } from '../itsGroup'

const row = { group_name: 'Shipping', group_chg_1d: 1.46, group_n: 22, group_up: 20, group_down: 1 }
test('a group says which way it moves, and how many of its stocks go that way', () => {
  expect(groupOf(row)).toEqual({ name: 'Shipping', chg: 1.46, said: '20 of 22 up' })
  expect(groupOf({ ...row, group_chg_1d: -2, group_up: 3, group_down: 18 }).said).toBe('18 of 22 down')
  expect(groupOf({ ...row, group_chg_1d: 0, group_up: 9, group_down: 9 }).said).toBe('9 of 22 up')
})
test('a stock without one, or a list that did not ask, says nothing', () => {
  for (const r of [null, undefined, {}, { ...row, group_name: null }, { ...row, group_chg_1d: null }, { ...row, group_n: 0 }, { group_name: 'Shipping' }]) expect(groupOf(r)).toBeNull()
})
test('only the order of the groups puts their stocks together, and a ranked list has an order of its own', () => {
  expect(inGroups({ key: 'group_place_1d', dir: 'asc' }, null)).toBe(true)
  expect(inGroups({ key: 'group_chg_1d', dir: 'desc' }, null)).toBe(false) // two groups can move the same
  expect(inGroups({ key: 'group_place_1d', dir: 'asc' }, { criteria: [{ key: 'rs_rank' }] })).toBe(false)
  expect(inGroups(undefined, undefined)).toBe(false)
})
test('in that order a stock stands under its group while that has a place, and under one heading with the others when not', () => {
  expect(headOf({ ...row, group_place_1d: 3 })).toBe('Shipping')
  expect([{ ...row, group_place_1d: null }, { ...row, group_name: null, group_place_1d: null }, {}].map(headOf)).toEqual([APART, APART, APART])
})
test('two groups opened one after the other are two screens', () => {
  expect(groupSpec('Shipping').filters[0]).toEqual({ key: 'group_name', op: 'in', values: ['Shipping'] })
  expect(groupSpec('Shipping')).not.toEqual(groupSpec('Solar'))
})

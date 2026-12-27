// Stocks and Options: one saved list of boards, two sets of them. Which set a board is in is said by its id, so what the
// server stores and checks is as it was, and a board made before there were two is a Stocks board.
import { isOptionType, isScreenerType } from './widgetTypes'

export const STOCKS = 'stocks'
export const OPTIONS = 'options'
export const leadOf = side => (side === OPTIONS ? 'b-opt-' : 'b-')
export const sideOf = board => (board?.id?.startsWith(leadOf(OPTIONS)) ? OPTIONS : STOCKS)
export const onSide = (boards, side) => boards.filter(b => sideOf(b) === side)

/** Where a board made from `preset` goes: with its own kind of list, wherever it was asked for. One with both kinds, or with
 *  neither (a chart and its news), goes where the member is. */
export function sideFor(preset, here) {
  const types = (preset?.widgets || []).flatMap(w => [w, ...(w.wtabs || [])]).map(w => w.type)
  const options = types.some(isOptionType), stocks = types.some(t => isScreenerType(t) && !isOptionType(t))
  return options === stocks ? here : options ? OPTIONS : STOCKS
}

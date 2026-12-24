// app/src/components/chart/legend/phoneChipTap.js
//
// WHAT A PLAIN TAP ON A LEGEND CHIP OPENS IN THE PHONE CHART SHELL (member-experience audit 2026-12-21, item 11).
//
// On the phone a tap on a chip opens that study's editor, and the chip's menu (Hide, Add alert, Change it with the
// UCT Agent, Delete) needs a held press that nothing on screen mentions. For an indicator the member made, the menu IS
// where their next step lives: changing it by asking, sharing it, setting an alert on it. So its tap opens the menu,
// the same sheet a held press opens, with Settings one row down (the row opens the editor the tap used to).
//
// This is the rule decision C5 (2026-11-07) already applies to a chip that prints a readout; it is extended here to
// the member's own indicators and to nothing else. ⛔ A built-in keeps tap -> its editor: that sheet has its own hide
// switch and "Remove from chart", and it is the phone's settled behaviour.
// ⛔ The chip's look is not touched (the dot-or-name layout on a phone is the owner's open decision).

import { kindOf } from '../builder/definitionActions'

/**
 * @param {object|null} def             the chip's definition (registry)
 * @param {(def: object) => boolean} [declaresReadout] `engine/readout.declaresReadout` (decision C5)
 * @returns {boolean} true: a tap opens the chip's menu; false: it opens the study editor
 */
export function phoneTapOpensMenu(def, declaresReadout = null) {
  if (!def) return false
  if (typeof declaresReadout === 'function' && declaresReadout(def)) return true
  return kindOf(def) === 'user'
}

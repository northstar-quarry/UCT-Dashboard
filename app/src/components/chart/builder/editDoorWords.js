// app/src/components/chart/builder/editDoorWords.js
//
// What each surface calls the hand-edit door of a member's own indicator (`definitionActions.editDoorOf`: 'formula' |
// 'script' | 'code'): `menu` is the legend's row and the list's button, `window` the Indicators window's row. ONE table,
// so the three surfaces cannot name one door three ways. A leaf (no imports): the legend's menu builder reads it too.
export const EDIT_DOOR_WORDS = Object.freeze({
  formula: Object.freeze({ menu: 'Edit formula', window: 'Open in formula builder' }),
  script: Object.freeze({ menu: 'Edit script', window: 'Open in script editor' }),
  code: Object.freeze({ menu: 'Edit code', window: 'Open in code editor' }),
})

/** The words of a door; a door this table does not name reads as the formula's (the callers' default). */
export const editDoorWords = (door) => EDIT_DOOR_WORDS[door] || EDIT_DOOR_WORDS.formula

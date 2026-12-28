// app/src/components/chart/builder/scriptDoors.js
//
// ⭐⭐ (2026-12-02; review of #3762) WHERE A SCRIPT OPENS, decided apart from the toolbar so it is tested as behaviour
// (`ChartToolbar` holds only the state it sets).

/**
 * A script written in Create Indicator, opened in the builder: as the NEXT VERSION of the saved Pine script the studio
 * was changing (`editRow`, the store row; the builder's `openForEdit` puts `editedScript` in the box and saves a revision
 * of the same id), or as a new script.
 * @returns {{kind: 'edit', row: object} | {kind: 'new', pine: string}}
 */
export function scriptOpenTarget({ pine, editRow = null } = {}) {
  if (editRow && editRow.def_id) return { kind: 'edit', row: { ...editRow, editedScript: pine } }
  return { kind: 'new', pine }
}

/** The edit door of a saved JAVASCRIPT indicator opens Create Indicator on it (it has no formula): for a member who can
 *  ask there (`canModify`), or, (2026-12-28), for any member where the build has the Code tab (`codeTab`), since
 *  changing the program by hand asks nobody. Anything else opens the builder as before. */
export function formulaEditorOpensStudio(row, { canModify = false, hasStudio = false, codeTab = false } = {}) {
  const compute = row && row.definition && row.definition.compute
  return !!(compute && compute.kind === 'script' && hasStudio && (canModify || codeTab))
}

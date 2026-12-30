/**
 * Escape pressed on a choice whose list is open, or in that list, closes the list and nothing else
 * (components/chart/ChoiceMenu.jsx answers it). A window that goes back a level on Escape hears the key before the
 * choice does, so it asks here first; components/mobile/Sheet.jsx keeps the same rule for closing.
 */
export const inOpenList = (target) =>
  !!target?.closest?.('[data-choice-menu], button[aria-haspopup="listbox"][aria-expanded="true"]')

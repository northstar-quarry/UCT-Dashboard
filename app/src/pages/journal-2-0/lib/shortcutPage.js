// Which group of keyboard shortcuts works on the page the member is on, so the window that lists them
// (components/ShortcutCheatSheet.jsx, a chunk of its own) can put it FIRST. Kept apart from the window: the Journal's shell reads it
// on every render, and importing the window for it would pull the window into the first open.

/** 'notebook', or null for a page whose keys are the ones that work everywhere. */
export function pageSection(pathname = '') {
  return pathname.startsWith('/journal/notebook') ? 'notebook' : null
}

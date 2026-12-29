// What the shared Sheet is given for every window that opens in the Journal (components/mobile/sheetSkin.js): one look, and the
// page's theme in the menus that open from it. JournalLayout provides it for the pages; a form of the Journal that opens
// elsewhere (Log open position from a chart) provides it itself.
import w from './window.module.css'

export const JOURNAL_WINDOW = Object.freeze({ className: w.window, 'data-menus': 'theme', 'data-journal-window': '' })

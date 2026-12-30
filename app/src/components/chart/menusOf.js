// A pop-up is dark on every theme (styles/tokens.css, --menu-*), except on a page that asks for its theme with
// data-menus="theme" (styles/signature.css). A list that hangs on <body> is no longer inside that page, so it carries
// the mark over from the control that opened it.
export const menusOf = el => el?.closest?.('[data-menus]')?.getAttribute('data-menus') || menusOfPage()

// A window that no control of the page opened by itself (Chart settings: a chart's gear, its menu, a key) asks the page. Every
// window of the Journal wears the member's theme; the Journal marks <html> while it is on screen (JournalLayout.jsx).
export const menusOfPage = () => (globalThis.document?.documentElement.hasAttribute('data-journal-page') ? 'theme' : undefined)

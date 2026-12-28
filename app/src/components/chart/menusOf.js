// A pop-up is dark on every theme (styles/tokens.css, --menu-*), except on a page that asks for its theme with
// data-menus="theme" (styles/signature.css). A list that hangs on <body> is no longer inside that page, so it carries
// the mark over from the control that opened it.
export const menusOf = el => el?.closest?.('[data-menus]')?.getAttribute('data-menus') || undefined

// The look a page gives to every Sheet that opens from it. A sheet hangs on <body>, where the page's own stylesheet cannot
// reach it; a context goes through the portal with it. The value is what the sheet's outermost element is given:
// { className, 'data-...': ... }. With nothing provided a sheet keeps the app's own look.
import { createContext } from 'react'

export const SheetSkin = createContext(null)

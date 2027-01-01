// app/src/pages/journal-2-0/components/notebook/widgets/builtViews/usePrivatePayload.js
//
// A built widget's payload as it may be SHOWN, off a board: in a note, in the builder's preview, on an example. A board's card does the same
// for itself (board/EngineWidget.jsx). In privacy mode the member's dollars are out of its words before any view sees them (`withoutMoney`),
// and `masked` says that they are: then a drawn view (`DRAWN`) is blurred, and a gain's green goes. (Until 2026-12-31 a note and the
// builder showed every amount.)
//
// ⛔ Only for what is drawn. What a note keeps, what is run again and what is asked for behind a figure is the payload itself.
import { useMemo } from 'react'
import usePrivacyOn from '../../../../../../components/a11y/usePrivacyOn'
import { withoutMoney } from './builtModel'

/** `open`: a page its author published, where the figures stand for visitors. */
export default function usePrivatePayload(payload, open = false) {
  const hide = usePrivacyOn() && !open
  return useMemo(() => {
    const shown = hide ? withoutMoney(payload) : payload
    return { shown, masked: shown !== payload }
  }, [payload, hide])
}

// app/src/components/chart/useOwnFrame.js
//
// ⭐ (2026-12-31, the chart-speed sprint, lane 5 "Every chart screen"; SCREENS1231) A SCREEN WITH ONE CHART OF ITS OWN SHOWS ITS HIDDEN CHART IN THE
// PRESS'S OWN FRAME: the research page, the screener's Review charts, the Terminal's price panels. Their hidden chart held the ticker drawn, and the
// press still showed it one or two frames later: the switch decides after React's first render, and its answer is a second render in a task of its own
// (hooks/useSymbolHandoff swapInPress, which a cell of the Multi Chart grid asks for since the same day). Here that same swap is asked for in the
// commit that brings the new ticker, which for a key or a click is still the press's own task, before the browser paints.
//
// ⛔ ASKED BY THE CHART, NOT BY THE PRESS. Which Terminal charts follow a pick is for the shell's groups to say, and a ticker is on a page's chart by an
// address, a list, Back or the command line. A chart that has the new ticker as its own is the one that was meant, and a ticker its page refused
// never reaches it: nothing is ever shown that the page does not name.
//
// Any refusal (nothing drawn ahead, bars behind, another timeframe) touches nothing: the ordinary switch runs, as before.
import { useLayoutEffect, useRef, useState } from 'react'
import { chartSpeedKilled } from '../../lib/chartSpeed'

/** ON for everyone; '0' turns it off for this browser, the server's chart speed kill for all (and `uct.grid.ownFrame` = '0' too: it is that swap). */
export const SOLO_OWN_FRAME_KEY = 'uct.solo.ownFrame'

let _on = null
export function soloOwnFrameOn() {
  if (chartSpeedKilled()) return false
  if (_on === null) { try { _on = globalThis.localStorage?.getItem(SOLO_OWN_FRAME_KEY) !== '0' } catch { _on = true /* (storage refused) */ } }
  return _on
}
/** Tests: force the switch (null re-reads it); the kill still wins. */
export function __setSoloOwnFrameForTests(v) { _on = v === null || v === undefined ? null : !!v }

/**
 * @param {{ sym: string|null, showNow: (sym: string) => boolean }} own  the host's useSoloSwitch
 * @param {string|null} asked  the ticker the host asked it for
 * @param {string} tf          the chart's timeframe: a ticker that comes with another one is an ordinary switch
 * ⛔ Called after the host's useSoloLayers: the double buffer's own effects of the commit come first.
 */
export default function useOwnFrame(own, asked, tf) {
  const { sym, showNow } = own
  const [, take] = useState(0)
  const tfWas = useRef(tf)
  useLayoutEffect(() => {
    const same = tfWas.current === tf
    tfWas.current = tf
    if (!same || !asked || asked === sym || !soloOwnFrameOn() || !showNow(asked)) return
    // on screen: the host renders again before the paint, and takes its name with it (useSymbolHandoff `swapped`)
    // eslint-disable-next-line react-hooks/set-state-in-effect
    take((n) => n + 1)
  }, [asked, tf])   // eslint-disable-line react-hooks/exhaustive-deps -- once per ticker asked for
}

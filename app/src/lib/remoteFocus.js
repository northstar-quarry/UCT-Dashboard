// The linked symbol changed on another of the member's devices (Lane X2, owner decision D1). lib/memberSync.js
// dispatches REMOTE_FOCUS_EVENT on window with { sym, src }; ChartsWorkspace answers with the chip
// "On your iPhone: AAPL · Switch" and never moves the chart by itself. Kept apart from memberSync so the board's
// chunk carries two constants, not the probe.
export const REMOTE_FOCUS_EVENT = 'uct:remote-focus'

// src: api/services/member_sync.client_class
const PLACE = { iphone: 'On your iPhone', ipad: 'On your iPad', android: 'On your Android phone', desktop: 'In the desktop app', browser: 'In another browser' }
/** The chip's words for the device that changed the symbol. */
export const remoteFocusLabel = (src) => PLACE[src] || 'On another device'

// Why Compass did not write or answer, where trying again would not help: the server's refusal in a sentence.
export const OFF = 'Compass is turned off for this account.'
export const SWITCH = 'Turn it on in the menu at the top, under Account settings.'
export const OFF_WHERE = `${OFF} ${SWITCH}`
export const NO_MORE_TODAY = 'You have used today’s rewrites. There are more after midnight, New York time.'

/** `e.status` is the server's answer; anything it does not explain is `other`. Nothing at all after the member's own "Not now" (sendJson.js). */
export const whyNot = (e, other) => (e?.notNow ? null : e?.status === 403 ? OFF_WHERE : e?.status === 429 ? NO_MORE_TODAY : other)

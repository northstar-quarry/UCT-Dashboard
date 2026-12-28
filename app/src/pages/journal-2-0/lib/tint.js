// A wash of one of the app's colours, for an inline style: tint('set-bad', 10) is a tenth of the error red over whatever is
// behind it. A stylesheet writes the color-mix itself. The names are styles/signature.css and styles/tokens.css.
export const tint = (name, percent) => `color-mix(in srgb, var(--${name}) ${percent}%, transparent)`

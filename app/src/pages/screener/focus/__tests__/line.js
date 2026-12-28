// A line of short facts is drawn in parts (Facts.jsx), so a test finds it by the whole text of the smallest element that says it:
// `screen.getByText(line('Micron · Semiconductors'))`. `want`: the words, or a pattern.
export const line = want => {
  const says = el => (want instanceof RegExp ? want.test(el.textContent) : el.textContent === want)
  return (_, el) => says(el) && ![...el.children].some(says)
}

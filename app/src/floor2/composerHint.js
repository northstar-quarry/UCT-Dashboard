// The Details hint. A keyboard's paste key is named only where there is one: on a touch screen (QA pass 4, the phone
// app said "paste an image with Ctrl+V") it names the Image button under the field instead.
export const detailsPlaceholder = (touch) => (
  `Add detail, context, your levels, or your thinking. Use $TICKER to tag symbols, or ${touch ? 'add an image with the Image button below' : 'paste an image with Ctrl+V'}. Leave a blank line between paragraphs.`
)

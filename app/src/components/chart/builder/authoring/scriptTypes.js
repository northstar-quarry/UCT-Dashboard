// app/src/components/chart/builder/authoring/scriptTypes.js
//
// The types a JavaScript indicator declares, as ONE list each: the Code tab's reference prints them
// (`editor/jsReference.js`) and its check reads them (`handEdit.declarationNotes`).
// ⛔ `editor/jsReference.test.js` holds OUTPUT_TYPES equal to the engine's own list, and runs a program declaring one of
// every output and setting type in the real sandbox.

/** What an output can be. Any other `type` is drawn as a plain line. */
export const OUTPUT_TYPES = Object.freeze(['line', 'step', 'area', 'histogram', 'marker', 'value', 'hline', 'fill', 'background', 'barcolor', 'candles', 'arrow'])
/** What a setting can be, as a member writes it. A setting of any other `type` never reaches the settings panel. */
export const SETTING_TYPES = Object.freeze(['int', 'float', 'bool', 'color', 'choice', 'source', 'symbol', 'session', 'date', 'price', 'text'])

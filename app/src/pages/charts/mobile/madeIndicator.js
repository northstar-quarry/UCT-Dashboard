// app/src/pages/charts/mobile/madeIndicator.js
/** Is this the id of an indicator a member made (Create Indicator, an imported script), not one of UCT's own? */
export const isMadeIndicator = (defId) => typeof defId === 'string' && defId.startsWith('u_')

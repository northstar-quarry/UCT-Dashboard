// EMPTY ON PURPOSE. `import()` of this module fetches every file ChartPane.jsx needs and runs none of them: the build hands it ChartPane's list
// (scripts/leanPreload.mjs FILES_ONLY names the two). Used by ReadyChartPane.jsx prepareChartPane, through lib/fetchOnly.js.
export default true

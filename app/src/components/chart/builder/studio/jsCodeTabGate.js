// app/src/components/chart/builder/studio/jsCodeTabGate.js
//
// Is the dock's Code tab for a JavaScript indicator (`ScriptCodeView.jsx`: edit the program by hand) in this build?
//
// ⛔ ONE READER. ON unless the build says '0' (`VITE_JS_CODE_TAB`, declared in Dockerfile.web and
// docs/feature_flags.json): '0' is the kill switch, and with it a JavaScript indicator is changed by asking only, as
// before. A build with no `import.meta.env` answers ON, the default.
export function jsCodeTabEnabled() {
  try {
    return import.meta.env.VITE_JS_CODE_TAB !== '0'
  } catch {
    return true
  }
}

// The ONE rule for unfinished features ("Coming soon" cards, placeholder screens, teaser rows) inside the iOS and
// Android apps: they are not drawn there. App review rejects an app that shows placeholder or incomplete features
// (App Store Guideline 2.1 "App Completeness", Google Play's equivalent minimum-functionality policy), and a member on
// a phone gets nothing from a door that opens onto "Coming soon". Browsers and the desktop app keep the teasers.
//
// QA pass 1 (2026-12-20). Branch on THIS, never on a platform string, so every surface answers the same way.
// The rule itself lives in nativeBridge.js (byte budget: a module of its own became a shared chunk that ~80 lazy
// chunks import, +160 B on the first-open bundle). This re-export is the name every surface imports.
export { showUnfinished } from './nativeBridge'

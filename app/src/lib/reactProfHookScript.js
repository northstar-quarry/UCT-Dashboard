// The React profile capture's DevTools-hook stand-in, as the text of a CLASSIC script: vite.config.js writes it into
// index.html's <head> only when VITE_REACT_PROFILING=1, so it runs before any module (react-dom included). It records
// nothing itself: each commit's root goes to `window.__uctReactProf.onCommit`, which lib/reactProfHook.js sets.
// Plain JS with no imports and no import.meta: vite.config.js (Node) imports this file.
export const REACT_PROF_HOOK_SCRIPT = 'window.__REACT_DEVTOOLS_GLOBAL_HOOK__||(window.__REACT_DEVTOOLS_GLOBAL_HOOK__={supportsFiber:true,isDisabled:false,'
  + 'renderers:new Map(),inject:function(i){var n=this.renderers.size+1;this.renderers.set(n,i);return n},checkDCE:function(){},'
  + 'onScheduleFiberRoot:function(){},onCommitFiberUnmount:function(){},onPostCommitFiberRoot:function(){},'
  + 'onCommitFiberRoot:function(id,root){var P=window.__uctReactProf;if(P&&P.onCommit)P.onCommit(root)}})'

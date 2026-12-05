# Sign-in screens in UCT Signature Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restyle every member-facing sign-in screen as the owner's pick D5: a Signature window with the compass mark huge and alive behind it.

**Architecture:** One shell component owns the page, the mark and the once-per-visit intro; one stylesheet (`AuthForm.module.css`) is rewritten to Signature values that it defines itself (always dark). Pages keep their own logic and swap their outer markup for the shell.

**Tech Stack:** React 18, CSS Modules, Vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-05-auth-signature-design.md`

## Global Constraints
- No gold on these screens. Primary action: solid `#f8f7f3` with `#111214` ink.
- Sentence case for every title, label and button.
- Idle motion only animates `transform` / `opacity`; blur and brightness only inside the one intro.
- `prefers-reduced-motion: reduce`: no intro, no idle motion, success does not delay navigation.
- Session key for the intro: `sessionStorage['uct.authIntro'] = '1'`.
- Side layout only at `(min-width: 1100px) and (orientation: landscape)`; otherwise centred.
- Touch tier (`max-width: 1024px`): `.submit` and `.forgotLink` keep `min-height: var(--tap-min)`.

## Review Focus
1. sessionStorage throws (Safari private mode, blocked storage): the page must still render; treat as "intro not played".
2. `window.matchMedia` missing (jsdom, old browsers): treat as no reduced-motion preference, never crash.
3. Browser autofill paints inputs light/yellow: inputs keep the dark well (`color-scheme: dark` + autofill override).
4. A two-factor error that expires the challenge: still returns to the password step (existing behaviour unchanged).
5. Pre-launch: Login footer still says "Join the launch list" and links to `/`.

---

### Task 1: AuthShell + AuthMark

**Files:**
- Create: `app/src/components/auth/AuthShell.jsx`, `app/src/components/auth/AuthMark.jsx`, `app/src/components/auth/AuthShell.module.css`
- Test: `app/src/components/auth/AuthShell.test.jsx`

**Interfaces:**
- Produces: `export default function AuthShell({ children, celebrating = false })` — renders `.page` (from AuthForm.module.css? no: own module) with `<AuthMark intro={bool} celebrating={bool} />`, the window `<div data-testid="auth-window">` holding the lockup link to `/` and `children`, and a Terms · Privacy line.
- Produces: `export function prefersReducedMotion(): boolean` (safe without matchMedia) and `export function takeIntro(): boolean` (true the first time per session, then false; false when reduced motion; never throws).

- [ ] Step 1: tests — `takeIntro()` returns true then false; returns false (no throw) when `sessionStorage.getItem` throws; `prefersReducedMotion()` false when `window.matchMedia` is undefined; rendering `<AuthShell>` twice in one session gives the mark `data-intro="true"` then `"false"`; the window contains children and a link named "Uncharted Territory" to `/`.
- [ ] Step 2: run `npx vitest run src/components/auth/AuthShell.test.jsx` → FAIL (module missing).
- [ ] Step 3: implement. AuthMark: three stacked absolutely-positioned SVG layers in one breathing wrapper — ring (four arcs, its own layer, CSS rotate 120 s), points + candle (static) — geometry copied from `components/brand/UTMark.jsx`. Intro class runs `focus` (1.8 s blur→sharp) on the wrapper and an opacity flare per arc; idle classes start after it (`animation-delay` 2.8 s when intro, 0 otherwise). `celebrating` adds a class that scales to 1.08 and full strength over 0.35 s.
- [ ] Step 4: tests PASS.
- [ ] Step 5: commit `feat(auth): AuthShell with the living compass mark`.

### Task 2: Signature stylesheet + contrast rail

**Files:**
- Modify: `app/src/pages/AuthForm.module.css` (rewrite; keep class names `page card brand title subtitle error warning success info forgotLink form label optional input submit submitPro switchText switchLink` so SmokeLogin/Subscribe keep working; add `field rowline inwrap reveal hint hintOk tick spin legal`)
- Modify: `app/src/pages/AuthForm.contrast.test.js` (rewrite)

- [ ] Step 1: rewrite the rail: read the module's own custom properties from `.page`; assert ≥ 4.5:1 for `.submit` ink on its background (rest, hover, disabled — disabled keeps opacity 1), `.switchLink`, `.forgotLink` at rest and hover, `.label` and `.subtitle` on the window colour; keep the two touch-tier tests and their CONTROL verbatim; assert no declaration in the file uses `--ut-gold`, `--accent`, `--ut-green` or `#dcbb5e`.
- [ ] Step 2: run → FAIL on the old file.
- [ ] Step 3: rewrite the CSS with the spec's Signature values as custom properties on `.page`, `color-scheme: dark`, autofill override.
- [ ] Step 4: PASS. Step 5: commit `feat(auth): the sign-in stylesheet in UCT Signature`.

### Task 3: Pages on the shell

**Files:**
- Modify: `app/src/pages/{Login,Signup,ForgotPassword,ResetPassword,VerifyEmail,VerifyPending,Subscribe}.jsx`
- Create: `app/src/pages/PasswordField.jsx` (`export default function PasswordField({ id, label, value, onChange, autoComplete, autoFocus, minLength, aside })` — label row with optional `aside` (e.g. Forgot link), input, Show/Hide button with `aria-pressed`)
- Test: `app/src/pages/AuthPages.test.jsx`; existing `Login.test.jsx`, `Login.totp.test.jsx` must pass unchanged.

- [ ] Step 1: tests — Show/Hide flips the input type and its label; Signup shows "At least 8 characters" and marks it done at 8 characters; Signup subtitle text "It takes a minute. You'll choose your plan next."; Login button named "Log in"; with `COMING_SOON` mocked true the Login footer links "Join the launch list" to `/`; Login celebrates then navigates (navigate called, within 1 s).
- [ ] Step 2: FAIL. Step 3: implement — each page renders `<AuthShell>` instead of `.page/.card/.brand`; copy per spec; Login sets `celebrating` then navigates after 350 ms (0 with reduced motion).
- [ ] Step 4: run `npx vitest run src/pages src/components/auth` → PASS. Step 5: commit `feat(auth): every sign-in screen on the Signature shell`.

### Task 4: Verify in a real browser and ship
- [ ] `npm run build` in `app/`; serve locally; Playwright screenshots of /login, /signup, /forgot-password, /reset-password?token=x at 1440x900, 1024x768, 390x844 with 0 horizontal overflow; check the intro plays on first load only.
- [ ] Whole-branch review by one fresh reviewer; fix findings.
- [ ] PR to master, wait for checks + merge queue, confirm on uctintelligence.com/login.

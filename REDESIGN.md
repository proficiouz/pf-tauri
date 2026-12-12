# Proficio Exam desktop — website redesign (v0.6.0)

Desktop-only review + redesign pass. The website (`proficio/frontend`) is a
light-only system; the desktop previously shipped an unrelated dark-navy
theme whose stylesheet *claimed* to mirror the web. This pass ports the
website design 1:1 and removes the dead weight found in review.

## Design port (`src/styles.css`)

- Exact website `:root` tokens: periwinkle `#6b8aff`, surface white,
  ink `#0a1030`, brand `#2438c8`, highlight yellow `#ffe44d`
  (token name `orange`), semantic success/danger/warning/info pairs.
- Radii: controls `999px` (pills), cards `24px`. Borders 2px.
- `.btn-brand` = website primary (yellow pill, 2px ink border,
  `3px 3px 0` hard shadow on hover). `.btn-ghost/.btn-outline` = website
  outline button. `.field` = website input (16px radius, brand focus ring).
  `.card` = website Card.
- Inter self-hosted (`public/fonts/inter-latin.woff2`,
  `inter-latin-ext.woff2`, variable 100–900) — `--font-inter` was
  referenced but never defined before; CSP blocks Google Fonts and the
  app must work offline.
- Brand marks copied from the website (`public/brand/proficio-mark-*.svg`,
  4.8 kB) replacing the 626 kB `proficio-icon.png` in chrome.

## Shell & screens

- **Sidebar** mirrors `AppSidebar`: periwinkle field, `border-r-2` ink,
  active nav = ink pill with yellow icon, persisted collapse
  (`pf-sidebar-collapsed`, same key as the website).
- **Topbar** mirrors `AppTopbar`: `h-16`, periwinkle, page title left,
  online status pill right. Main content sits on the website's `#f4f4f9`.
- **Login** mirrors the website auth shell: periwinkle field, wordmark
  header/footer, story panel (eyebrow, “Small steps. Bigger
  possibilities.”, A1→C1 rising steps, benefit checks) on wide windows,
  and the editorial sign-in card (paper, 2px ink border,
  `7px 7px 0` hard shadow). OAuth-first flow and manual form unchanged;
  inputs gained real `<label>`s.
- **Boot splash** is now pure CSS in the same language (mark card,
  wordmark with yellow dot, slogan, A1→C1 steps). Intro shortened
  2.5s → 1.45s. `index.html` instant paint matches.
- Every page swept from hard-coded dark utilities (`text-white/xx`,
  `bg-black/xx`, `red-300`…) to AA-safe tokens
  (`text-fg/fg-muted/fg-subtle`, `bg-bg-subtle`, `*-bg/*-border` pairs).
- Exam runners keep their scoped paper theme; accent aligned to brand
  `#2438c8`, primary/ghost/part/number buttons became pills.

## Improvements bundled with the redesign

- Deleted the WebGL stack: `three`, `@react-three/fiber`, `ogl`
  (splash chunk 932 kB → 0.9 kB), `ProficioLogo3D`, `Particles`,
  `ClickSpark` (perpetual rAF). Deleted dead modules: `useLockdown`,
  `useBattery`, `lib/cheat`, `lib/heartbeat`, `lib/tray`,
  `lib/exam-sessions`, `Locked` page/route. ~600 lines of dead boot CSS gone.
- `ErrorBoundary` + skeleton Suspense fallbacks (was `fallback={null}` —
  a render throw meant a blank window).
- Native `confirm()` for logout replaced with `ConfirmModal`;
  “Confirm before submitting” preference is now actually read by the
  exam runner. Window minimum size 1024×640 (was unconstrained).
- Version drift fixed: `APP_VERSION` reads `package.json` (one source);
  `0.5.0 → 0.6.0` in package.json/tauri.conf/Cargo.toml.
- CSP tightened (`connect/img/media` to the Proficio API hosts +
  loopback; boot-style sha256 recomputed) and the opener capability
  scoped from `https://**` to Proficio/GitHub-releases hosts.
- `zod` → `^4.6.6` (clears the 1 high audit advisory; `npm audit` now 0).
- Shared `Toggle` and `lib/errors.friendlyError` (were duplicated ×2/×5);
  QueryClient defaults (30s staleTime, mutation retry 1); ScoreRing
  respects `prefers-reduced-motion`; Settings connection test no longer
  prints a user-id slice.

## Review findings deliberately NOT changed here

These need product/backend decisions, not a visual pass. Do not ship
claiming otherwise:

1. **Exam lockdown is never engaged** (P0): `set_locked` (Rust kiosk)
   has no JS caller; `useLockdown`/`reportCheat`/`startHeartbeat` were
   dead code (now deleted). Either wire kiosk+heartbeat+cheat reporting
   on runner mount, or remove “lockdown” claims. Closing the window
   mid-exam still hides to tray (`src-tauri/src/main.rs`).
2. **Refresh token reaches webview JS** (P0): `session_get` returns the
   full `SessionData`. Split it so only access token + profile cross
   the IPC boundary; keep refresh Rust-only.
3. **Rust `auth_refresh/auth_logout` accept a JS-supplied `base_url`**
   (P0): pin the allowed origin(s) in Rust and disable redirects.
4. **Plaintext token fallback / temp-dir session file** (P0/P1):
   `session.rs` seeds from `std::env::temp_dir()`; Windows file
   fallback has default ACLs. Default to no dir until `setup`.
5. **Browser-fallback encryption is co-located-key obfuscation**
   (deviceId in plaintext localStorage) and OAuth state has plaintext
   fallbacks. Treat browser mode as dev-only; remove plaintext paths.
6. Legacy tests flow is unvalidated (no zod) and its deadline is
   client-clock based; speaking upload bypasses the API client
   (no timeout/401-retry); logout does not wipe plaintext answer
   queues/recordings on shared lab PCs; no i18n (copy is English,
   dates use system locale); divider/selection tools are mouse-only.
7. Full-test Multilevel result “More sections” returns to the section
   picker although full-test deliberately bypasses it.

## Verification

- `npm run build` (tsc strict + vite) — clean.
- `npm test` — 80/80 pass (9 files).
- `npm audit --omit=dev` — 0 vulnerabilities.
- Splash JS chunk: 932 kB → 0.89 kB. No dark-theme utilities remain
  outside the exam dark variant.

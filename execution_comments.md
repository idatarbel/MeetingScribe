### Phase 0 — OAuth Console Setup
- Google, Azure, and Dropbox developer apps all created and configured in one session
- Key gotcha: Azure's new "Authentication (Preview)" blade has a simpler UI than documented — no "Add a platform" button, just "Add Redirect URI" which auto-creates the SPA platform
- Google's OAuth consent screen "Test users" only accepts Google accounts — Microsoft-only users like `sarah.khan@blacknile.ai` can't be added (and don't need to be)
- Extension ID from first unpacked build: `fcjkeemghkfclpogdoblpoghakfagabk`

### Phase 1 — Scaffold
- crxjs 2.0.0-beta.28 initially installed but a stable 2.4.0 exists — upgraded immediately
- Dropbox sync causes intermittent EBUSY errors when Vite tries to clear `dist/` — retrying the build always works. Consider adding `dist/` to Dropbox's selective sync exclusions if this becomes annoying
- Notes page required manual rollupOptions.input since crxjs only auto-discovers pages referenced in manifest.json
- `import.meta.env` requires a `vite-env.d.ts` with `/// <reference types="vite/client" />` for TypeScript to understand Vite's env variables
- `__dirname` doesn't exist in ESM — used `dirname(fileURLToPath(import.meta.url))` pattern in vite.config.ts and vitest.config.ts

### Phase 2 — Types + Routing Engine
- Types are the single source of truth in `src/types/index.ts` — every module imports from there
- Routing engine uses AND logic for match conditions and priority-sorted evaluation
- 17 routing tests cover all match fields, priority ordering, disabled rules, default fallthrough

### Phase 3 — Auth Layer
- All three providers use `chrome.identity.launchWebAuthFlow()` + PKCE — unified pattern
- Google requires `prompt: 'consent'` + `access_type: 'offline'` to get a refresh_token
- Microsoft may rotate refresh tokens on each refresh — `updateTokens` handles optional refreshToken update
- Dropbox revocation uses a POST to `/2/auth/token/revoke` with Bearer auth (not URL param)
- Microsoft has no simple token revocation endpoint for public clients — we just remove from storage

### Phase 4 — Calendar API
- Google Calendar uses `singleEvents: true` to expand recurring events
- Microsoft Graph uses `/me/calendarView` (not `/me/events`) for expanded recurring events
- Microsoft Graph returns dateTime strings without trailing Z when timezone is separate — `ensureIso()` handles this
- Both providers extract structured conferencing data (Google's `conferenceData`, Microsoft's `onlineMeeting`) before falling back to text parsing

### Phase 5 — Content Scripts
- Content scripts are inherently fragile (both Google Calendar and Outlook are SPAs that change DOM frequently)
- Used multiple fallback selectors ordered by specificity for each target element
- MutationObserver is debounced to 500ms to avoid excessive DOM scanning
- URL change detection via MutationObserver (comparing `location.href`) handles SPA navigation
- Inline styles on the injected button to avoid CSS conflicts with the host page

### Phase 6 — Background Service Worker
- Message types: OPEN_NOTES, GET_UPCOMING_EVENTS, REFRESH_CALENDAR, UPLOAD_NOTE
- Calendar events cached in chrome.storage.local for 5 minutes
- Per-event alarms scheduled on each calendar poll, with configurable reminder offset
- Notification click opens the notes window for that event

### Phase 7 — Notes Window
- Tiptap editor wired with StarterKit, Link, CodeBlock, Placeholder extensions
- Note template auto-generated from CalendarEvent metadata (title, date, attendees, conferencing link, Agenda/Notes/Action Items sections)
- Auto-save drafts to chrome.storage.local every 30s
- Save button shows destination picker with all connected accounts
- Turndown converts HTML → Markdown at save time

### Phase 8 — Upload Modules
- Google Drive uses multipart upload (metadata + content in single request)
- Google Drive folder resolution walks the path and creates missing folders
- OneDrive uses simple PUT to `/me/drive/root:/{path}:/content` (works for files under 4MB)
- Dropbox uses `/2/files/upload` with `Dropbox-API-Arg` header containing metadata as JSON

### Phase 9 — Options Page
- Tab-based layout: Accounts, Routing Rules, General Settings
- ConnectedAccounts shows per-provider account lists with Add/Disconnect
- RoutingRules has full CRUD with a modal editor, priority reorder (up/down arrows), enable/disable toggle
- Initial data load uses `chrome.storage.local.get().then()` with cancellation flag to satisfy React hooks lint rules

### Phase 11 — CWS Prep
- `scripts/package-extension.sh` creates a .zip from dist/ excluding .map files
- `PERMISSIONS.md` justifies every manifest permission
- `privacy-policy.html` is a standalone HTML page ready to be hosted
- `store-assets/README.md` lists required Chrome Web Store images and listing text

### #4. Repo Migration Out of Dropbox (C:\GitHub\MeetingScribe)
- The move itself did NOT break git — `.git/config` stores only the remote URL, no absolute worktree paths. Repo works from any directory.
- Node's `node_modules/.bin` shims are relative (`$basedir/../vite/bin/vite.js`), so they survive a folder move. The reinstall was still worth doing for the native deps (`sharp`, `esbuild`, `rollup`) and to purge `node_modules/.vite`.
- **The one genuine landmine:** Vite writes `vitest.config.ts.timestamp-*.mjs` scratch files that hard-code `file:///` absolute imports. Three were left over from the Dropbox path. They're gitignored (`vitest.config.ts.timestamp-*`) so they never travel with the repo, but they persist through a folder move and will fail resolution. Deleted; Vite regenerates them on demand.
- `vite.config.ts` is path-portable by construction — it computes `__dirname` from `fileURLToPath(import.meta.url)` rather than hard-coding. Keep it that way.
- `dist/` sourcemaps embedded the old Dropbox path. Fixed simply by rebuilding — verified 0 remaining references.
- No Python anywhere in this project, so no venv `pyvenv.cfg` rewrite and no `__pycache__` purge was applicable.
- Verified push credentials with `git push --dry-run origin main` — proves write auth without side effects. Preferred over an actual push when you only want to test connectivity.

### #5. Stale Test + Lint Cleanup
- The `note-template` test was rewritten, not deleted. Test #2 already covered "`<ul><li></li></ul>` appears somewhere", so a bare deletion would have left the Notes-specific behavior from `330d4f7` untested. The new assertion is `<h2>Notes</h2><ul><li></li></ul>` — it pins the bullet list to the Notes heading specifically.
- **The hooks warnings were not cosmetic.** `attendees` and `attachments` were `JSON.parse`d inline in the component body, so they got a brand-new array identity on every single render. Adding them to `handleSave`'s dep array without memoizing first would have given `handleSave` a new identity every render, defeating its `useCallback` entirely and re-rendering `SaveButton` constantly. `useMemo` had to come first — this is why "just add the missing deps" is the wrong reflex for this rule.
- Same reasoning for `draftKey` and `meetingBaseName`: both are pure derivations of `eventId`/`title`/`startTime`, now memoized on exactly those inputs.
- Dropped `saveFormat` from `handleSave`'s deps — it is never read inside the callback (only passed as a prop to `SaveButton` in JSX). Confirmed by grep before removing; leaving it in caused a needless callback identity change every time the format toggled.
- The `driveId!`/`itemId!` non-null assertions in `folder-listing.ts` were masking a genuine edge case: `parentId.split(':')` on a malformed value like `"abc:"` yields an empty `itemId`, and the assertion would have shoved `undefined`/`""` straight into a Graph API URL. The new guard falls through to Mode 4 instead.
- Result: `npm run lint` is now clean of BOTH errors and warnings, so future regressions are visible instead of buried in existing noise.

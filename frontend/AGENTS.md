# Frontend

## Purpose

- Provide the Vite React dashboard served under `/serve-monitor`.
- Own login, visitor analytics, infrastructure, services, settings, monitoring widgets, and static visual assets.

## Ownership

- `PageInsights.jsx` opens a page drill-down beside rankings on desktop and a focus-trapped, full-screen dialog with inert background on mobile; `analyticsLabels.js` owns plain-Hebrew measurement hints and portfolio page names. `TrackingStatus.jsx` exposes recurring check failures; `LoadBoundary.jsx` provides recovery for failed page chunks.

- `src/pages/ClientGrowth.jsx` and `client-growth.css` own the internal client workspace: prioritization, goals, leads, tasks, campaigns, activity and editable manual-share drafts, composed from AnalyticsParts.

- `src/App.jsx` owns client routing and session-level app shell behavior.
- `src/theme.css` owns the fleet-console palette, surfaces, controls and density; `src/index.css` owns the base layout and component geometry. `src/workspace.css` is the final shared Heebo and shell layer. Load the theme after the base stylesheet in `src/main.jsx`; route styles use shared tokens.
- `src/components/AppShell.jsx` owns the collapsible desktop rail, mobile header/bottom navigation, and visitor/infrastructure visual-mode boundary.
- `src/components/AnalyticsParts.jsx` owns the shared UI kit every screen composes from: `PageHead`, `Stat`/`StatRow`, `Panel`, `Tabs`, `RangePicker`, `RankedList`, `Hint`, `Empty`, `DataState`.
- `src/components/ProductAnalytics.jsx` owns reusable engagement heatmaps, named click/visibility zones, and scroll reach, plus PDF Studio usage totals and per-tool outcomes.
- `BrowserVisitors.jsx` owns the site's visible `מבקרים` tab, anonymous-browser rows, URL-persisted `visitor` selection and native-modal visit history. Show returning/first retained, first/last seen, ordered pages and exactly linked actions; keep 90-day/history-truncation limits and identity caveats explicit. Request cancellation prevents stale lists and histories; errors, empty history and loading are distinct. `ConnectionHistory` exposes retained server-IP history separately, with page activity first and optional raw requests.
- `AlenuJourney.jsx` shows measured milestones and the furthest milestone per visit in Alenu's overview, using the selected period. Anonymous history labels the last observed form stage and action without inferring why someone stopped.
- `TrafficChart.jsx` owns one selected browser metric with a dashed preceding-period series; `SiteSwitcher.jsx` owns searchable date-preserving site navigation. `lib/dailyCheck.js` owns small-sample comparison language, equal-period range math and sparse bucket alignment. Reuse existing read-only APIs.
- `src/lib/useRange.js` owns the analytics time range shared across screens.
- `lib/calendarRange.js` validates custom calendar periods before loading, using complete Israel days and DST boundaries; missing, reversed, future and over-90-day selections get an inline error. Reopening the picker uses the active dates; Escape restores its trigger.
- `lib/useVisiblePolling.js` pauses overview, services and availability reads in hidden tabs, prevents overlapping scheduled reads, and refreshes on return. Service refresh preserves filters and makes pending work explicit.
- `src/pages/` owns route-level screens.
- `GameLog.jsx` (labels in `lib/gameLabels.js`, styles in `game-log.css`) is SHAY's default tab: totals, players, waves reached, the game log with each wave, and breakdowns. `player=<id>` in the address opens one player's whole history. Keep the game's own English names for maps, heroes and robots, isolated with `bdi`.
- `DailyBrief.jsx` keeps yesterday's measured visits, contact clicks, action links and seven-day slow-page coverage in one disclosure. Links use the exact evidence window. `SiteInsights.jsx` shows per-metric sample counts, last measurement, screen filters and per-page loading times. Keep unavailable results distinct from empty ones. Previous-period charts request the browser projection.
- `DeploymentHistory.jsx` in Availability shows active jobs, known revisions, GitHub changes when available, nearby outages and response times. Keep restarts separate. The panel is read-only and distinguishes unavailable queue data from an empty queue.
- `src/components/` owns reusable dashboard widgets and app templates.
- `public/` and `src/assets/` own static browser assets.
- `dist/` is generated build output and should only change through frontend builds.

## Local Contracts

- `SiteLink` (with `lib/siteLinks.js`) is the only way to link a public site: a clean href for copying and an ordinary click that opens it with `?monitor_internal=1`. `InternalVisits` lists monitored domains in Settings with mark/clear actions.
- Page drill-downs release inert backgrounds and restore their originating row during the layout phase before paint, including when switching from the overview to the pages tab. Their public-page action uses `SiteLink` too.
- `PageInsights` lists individual page views inside the same panel: full Israel-local date/time, device, and first-recorded/returning visit when known. Its browser/server toggles keep sources separate, paginate 20 rows and preserve panel focus during reads. Server-only views explicitly show unknown visit type, never a claimed new/returning person.
- Chart notes show the latest two events by default with an accessible expander for the complete returned list; chart markers retain all events. Storage failures show unmeasured values and retry guidance, never zero totals.
- `RangePicker` binds keys 1–4 and R outside fields and dialogs; `AppShell` binds `/` to the page search and polls `/apps` every minute while visible for the tab-title count and the server-destination badge.
- `QuickSwitch.jsx` owns global Ctrl/Cmd+K navigation, keyboard selection, app/domain matching and explicit-date preservation. Fetch only the monitoring catalog; never search decrypted vault content. Reuse the native modal and keep the shortcut inactive while another dialog is open.
- The site ledger supports all/activity/attention filters and distinct detail versus direct-public-site links; opening a site never supplies stored credentials. Every repeated external link has a contextual accessible label and 44px target.
- `OperationalStatus.jsx` owns server attention and source-check timestamps from `/apps/operational-health`. Keep these issues in infrastructure/services. A running messaging process and an actual connection are separate states; missing/stale sources stay unverified.
- `lib/serviceState.js` aligns service availability counts, filters and row labels; put issues first. Failed operational checks keep connection readiness unverified and offer recovery. Service action confirmations use native `Modal` with cancellation focused first and focus restored to the trigger.
- Legacy `/app/:id` opens website analytics or service operations according to the catalog, retaining query context. `/dashboard` and `/sites` alias `/visitors`; `/server` and `/system-stats` alias infrastructure. Authentication allowlists these internal destinations.


- `pages/Vault.jsx` owns encrypted list/detail orchestration, on-demand secrets, 15-second reveal, worker termination, five-minute idle lock and one-minute hidden lock. Opening the page opens the vault with the session's `/vault/unlock` secret; after a lock, `פתיחת הכספת` reopens it with one click. There is no vault passphrase. Never persist plaintext, unlock secrets, keys or decrypted search indexes.
- `lib/session.js` holds CSRF/profile state in memory; human credentials use HttpOnly cookies. Remove legacy localStorage tokens without reusing them. `SecurityStep` owns MFA enrollment/verification and one-use code saving; `Modal` owns native modal focus containment.
- `SecurityStep` and `security-step.css` guide Google Authenticator setup with a browser-generated QR, same-phone manual key, six-digit phone-code input and a separate backup-code flow. Keep setup/QR only in memory, clear them after enrollment, offer failure recovery and explicit backup saving/download. The bundled QR encoder is functional; never use a remote QR service or put the secret in a link.
- Human sessions expire after two idle hours or 12 hours; logout broadcasts to other tabs. The idle timeout posts `/auth/logout` with `idle: true`, then resumes quietly on a remembered device (other tabs refresh their CSRF) and shows login only when that fails. `SecurityStep` offers `לזכור את המכשיר הזה ל־30 יום` only at sign-in (the last choice is kept in localStorage); `apiFetch` retries a 401 once after a quiet `/auth/session` resume before sending the person to login. `TrustedDevices` in Settings → אבטחה lists remembered devices with removal; `?tab=` opens a Settings tab. UI permissions mirror server checks and cannot replace them.


- Keep `מבקרים משוערים` explicit; compact labels `ביקורים` and `צפיות` mean measured visits and recorded page opens, with full meaning in accessible labels and shared hints. Mobile comparison tables retain aligned numeric columns with one subdued text header; omit repeated row icons. Keep low samples visible with a named warning icon and missing measurement with `לא נמדד`.
- Shared `Change` renders neutral signed absolute changes with accessible full explanations. Zero baselines show `אין קודמים`; unavailable comparisons stay an em dash. Client objectives/coverage remain in detail views rather than repeating in overview rows. Page limitations live in a disclosure, with low samples still flagged outside it.
- Client overview uses one aligned header for period inquiries, all open inquiries and open tasks; row metric names remain available to assistive technology. A named attention icon links into the detailed work queue. Insight evidence opens in a disclosure. Shared `IconAction` requires a contextual accessible label and title; retain labels for primary creation, destructive and sharing actions.
- The full page row is one keyboard-operable button with a friendly name, count and chevron; do not repeat continuation prompts. Store the selected exact page in `page` and the view in the URL. Back, refresh and shared links preserve context; closing returns focus to the originating row. Drill-downs show observed next pages, later contact actions and low-sample guidance; do not equate no recorded continuation with an exit or a click with a lead.
- API requests time out after 20 seconds with recovery text, validate JSON responses, and preserve cancellation. Lazy-load failures offer reload; the loader offers recovery if a chunk stalls. Never disguise a failed request as no traffic.
- Report links preserve the requested internal app route through login/session expiry. Only allow-listed local destinations are accepted. Valid `from`/`to` query dates initialize the analytics range (maximum 90 days); manual range changes replace the email range through React Router. When a page detail is selected, write its exact current dates to the URL so shared links work on any browser. Site switching and comparison-row links carry the exact displayed dates. Every new visit opens on 24 hours: `useRange.js` keeps a chosen period in `sessionStorage` for that tab only and clears the old `localStorage` key.

- The client period uses the shared period segment group (7/30/90 days) with a refresh control; client rows open internally with a chevron.
- `/clients` and `/clients/:id` are internal-only. Keep Search Console and customer portals absent. Email/WhatsApp controls open editable drafts; opening is not proof of sending. Summaries remain reviewable before the user shares.
- Show source-confirmed, manual and observed browser actions separately. Expose collection start and source-sync gaps, independent goal periods, low-sample comparisons, and the absence of confirmed session-to-lead attribution. Source PII is not copied into forms.

- Keep API calls aligned with the deployed `/serve-monitor/api` backend prefix.
- The dev server proxies `/serve-monitor/api` to `VITE_API_TARGET`, defaulting to `http://localhost:4010`. `npm run dev:live` loads `.env.remote` and targets the production API instead; keep credentials out of both files.
- Preserve React 19 and Vite module patterns already in use.
- Keep dashboard UI practical for live operations: empty states should distinguish no configured apps from failed loading.
- `/visitors` is the default cross-site visitor overview and `/visitors/:id` is the deep per-site view. Visitor pages must not mix in CPU, RAM, disk, PM2, or host-process metrics.
- `/infrastructure` owns server resources and app runtime health. `/services` owns configuration and operational actions.
- `/infrastructure` must default to complete memory ownership by service, with in-panel toggles for project storage and raw process rankings. Show resident RAM and per-service Swap separately, and keep dependency, rollback, backup, and cache visibility concise.
- Keep visible visitor terminology honest: unique candidates are distinct IPs not identified as bots in the selected range, active candidates are from the last five minutes, and IP-derived locations are approximate. Never label candidates as confirmed people or human traffic.
- Present first-party browser signals separately from IP candidates. Label them as anonymous JavaScript execution signals and keep the caveat that they do not prove a person or customer.
- Present PDF Studio product events as anonymous usage estimates: disclose bot filtering, keep file names/content absent, and label heatmaps as coarse viewport positions rather than recordings or proof of people.
- Keep Miryam Zelig and Seder engagement panels visible before their first measurements, omit PDF-specific tool metrics there, and label sessions, heatmaps, zones, dwell, and scroll reach as anonymous browser signals rather than people.
- Alenu and Alenu Miluim show the engagement panel before their first measurements, with `כמה זמן נשארו` (time bands) and `זמן וגלילה לפי עמוד` (per page, friendly Alenu page names) for page-visit sites. Browser histories show each visit's active time and deepest scroll and each page's own. Settings → `ביקורים פנימיים` lists the PC networks whose visits are not counted; site diagnostics state how many signals they marked.
- Present successful page views as the primary activity metric. Do not label asset, script, font, API, or failed requests as visitor engagement.
- `TrackingStatus` on a site page shows only that site's browser-check failures (fleet-wide portfolio checks belong to LA webs); the overview shows them all labelled by site, `מסך במוניטור` or `הבודק`, with the availability list first and no healthy line while sites are down. An `incomplete` result (checker fault only) is an attention banner saying the sites were not checked, never a site failure.
- The site ledger folds sites with no visits in either period and a healthy check behind one `עוד N אתרים ללא פעילות` row when unfiltered and not sorted by name. Zero in both periods shows the last measured visit (`ביקור אחרון …`), `ללא ביקורים שנמדדו` when only automated checks reached the tracker, or `לא נמדד` when no signal ever arrived.
- Status words are `זמין`, `לא זמין` and `לא נבדק` everywhere. Infrastructure lists only unavailable services and links to `/services`; its memory rows rank and show the RAM+Swap footprint with RAM and Swap beneath. Hidden tabs pause polling.
- Service configuration supports full health-check URLs plus separate visitor-analytics and client-report toggles; operational services must not link into visitor analytics.
- Preserve RTL Hebrew presentation, `he-IL` formatting, and `Asia/Jerusalem` timestamps.

- PM2 and systemd applications share managed-service labels and start/stop/restart controls. Show the actual runtime identifier in infrastructure; static sites have no runtime actions.

- The website comparison list precedes the chart; support search and local sort retention by activity, absolute change or name. Lead with browser visitor estimates, measured sessions and recorded page opens. Diagnostics stay expandable. Zero or absent measurements are never proof of no visitors.
- The visits column includes an equivalent visual bar scaled to the maximum measured sessions across all sites in the selected period. Search/sort must not change that denominator. The count remains visible and accessible; zero activity has zero fill, and bars do not imply business success or people.
- Small samples use absolute change; zero baselines say no previous activity. A failed comparison stays unavailable, never a fabricated zero. Show real data-generation/check timestamps, never unconditional connected badges.
- Client overview prioritizes overdue follow-up, open inquiries and upcoming tasks; goals/campaigns/history/sharing are secondary. Browser clicks, source records and manual outcomes remain separate.
- Service actions live in a separate administration disclosure, retaining confirmation. Mobile navigation labels are `אתרים`, `לקוחות`, `כספת`, `שרת`, `עוד`; More opens `מחשב` (owners) and settings in a native modal, with safe-area spacing and 44px targets.
- `pages/Remote.jsx` (`/remote`, `מחשב`) is owner-only in navigation, Ctrl+K and the screen itself. With more than one connected PC it shows a computer picker (host name with an online dot); the choice is kept in localStorage `monitor.remote-pc` and every request, job and screenshot names that PC. It polls `/remote/state` every 3 seconds (every second while a job runs, paused while hidden), refreshes a stale session list automatically, shows the newest connect/disconnect/launch result above the searchable session list, and opens the PC screenshot in the native `Modal`. A connected session offers `פתיחה ב־Claude`, link copy and turning Remote Control off; failures offer retry and the PC screen. The manifest exposes `/remote` as an app shortcut.
- `OpsTabs` joins `/infrastructure`, `/services`, `/operations/availability` and `/operations/backups` into one graphite operations workspace behind one navigation destination. Services group into a pinned `דורש בדיקה` group, then sites, systems, background processes and infrastructure. Resource rankings show the top eight with an expander.
- The site page adds `SpeedPanel` (p75 Core Web Vitals with Google's thresholds), `NotFoundPanel` and `ChartNotes` (notes plus runtime starts, drawn as `TrafficChart` reference lines); per-connection diagnostics live on `/visitors/:id/diagnostics`, link from the site header and load only there. Connection rows have an explicit `פרטים והיסטוריה` control; browser histories remain directly reachable through the site's `מבקרים` tab.
- The site page `מקורות` tab shows `SourcesPanel` (channels, campaigns, referring sites; WhatsApp and many apps send no referrer, so they appear as direct unless a tracked link is used) and `LinksPanel` (create per-channel short links with a suggested code, copy, QR download, clicks and measured visits; editors and owners create and delete). `LinkGuide` sits under the links as a poster (the opening frame with the title over it) and plays an HTML walkthrough in the native `Modal` with channel tabs (WhatsApp, Facebook, story, TikTok, QR); phones zoom and follow the action, reduced motion steps manually, and it never calls the API.
- `Availability` adds a `מבחוץ` column (fresh outside result: time to first byte, `לא נפתח` with source and since-time, `לא עדכני`, or a dash) and a `נבדק מבחוץ` stat with the latest run and its source; an inconclusive run is shown as the checker's connection problem. `Infrastructure` shows pending and security package updates under `Swap, זמן פעילות ועדכונים`, the disk-full estimate in the disk stat and an attention line for steadily growing service memory. `ScriptErrorsPanel` on the site page lists the most frequent browser script errors after the 404 panel. Wrap long URLs and script messages within their rows. On narrow screens give the path its own line above count and time. Distinguish unavailable 404 results from an empty period and label visitors as estimates.
- `PushSettings` also edits the device's categories, quiet hours and daily cap, lists recent insights, and offers app installation from the `beforeinstallprompt` event captured in `main.jsx`.
- `PushSettings` subscribes a device through `public/sw.js` (push and notification clicks only, never fetch caching) and the installable `manifest.webmanifest`; iOS requires adding to the home screen first.

- Keep BestPresent English visible on Websites even before its first visitor. Clients supports a visits goal. The Sources link creator offers Reddit and uses rd as its local fallback code. The לחיצות tab (?view=clicks) uses BestPresentClicks.jsx to filter by page and section, showing control clicks separately from surrounding taps. BrowserVisitors exposes each visit's grouped counts. The גלילה tab (?view=scroll) shows reach, active time and per-page depth, without heatmaps. Distinguish an unmeasured period from a visit at 0%. The page selector scopes only the maximum-depth distribution. Each page visit falls into exactly one band. Link to the separate seven-day service report.
- AppDetails shows seven-day opt-in journey totals, draft, publication and open counts and a source breakdown for BestPresent English. Keep a missing report distinct from an empty cohort.

## Work Guidance

- Compose screens from `AnalyticsParts` primitives instead of adding per-page layout classes; extend the kit when a genuinely new pattern appears.
- Use existing component structure and CSS files before introducing new UI libraries.
- Prefer lucide-react icons already installed when adding icon controls.
- Follow `../DESIGN.md`: porcelain canvas, white summaries/data/plots, slate navigation, petrol actions, and graphite infrastructure. Use self-hosted Heebo throughout, green health, amber attention and red failure/destruction.
- Navigation separates `סביבת עבודה` from `תפעול`; its destinations retain accessible names when collapsed. Use one subtle boundary per surface, 12px section corners and 8px controls. Content tabs use underlines; navigation and period selections stay explicit. Shared tokens carry all light/dark control, status and overlay colors.
- Favour density over prose: one short screen title, no marketing copy, and explanatory caveats behind a `Hint` icon rather than repeated paragraphs.
- Group related breakdowns behind `Tabs` in a single `Panel` instead of stacking one panel per dimension.
- Keep desktop tables paired with purpose-built mobile cards and maintain 44px touch targets (see the `pointer: coarse` block in `index.css`), visible focus states, and reduced-motion support.
- Infrastructure dark mode works by re-declaring the colour tokens on `.page--infrastructure`; style shared components once against the tokens rather than adding dark-mode variants.
- Isolate byte values and complete RAM/Swap/PID/CPU fragments with explicit LTR `bdi`; label RAM and Swap separately in resource summaries.
- Absolutely positioned overlays such as `Hint` bubbles must be `display: none` when hidden — `visibility: hidden` still widens the document scroll area and breaks RTL mobile layout.
- Avoid editing `dist/` manually; rebuild it from source when production assets need updating.

## Verification

- Run `npm run build` from `frontend/` after frontend source changes.
- Run `npm run lint` when changes affect React logic or component structure, unless existing lint failures are unrelated and reported.
- `node ops/ui-review.cjs` from the root checks live read-only UI flows and locally mocked loading/empty/failed/stale/long-name states; it requires local Vite remote mode and key-only SSH, keeps its five-minute token in process memory, and writes ignored `.impeccable/review` artifacts.
- Browser-check visitor overview, visitor depth, infrastructure, services, settings, and login at desktop plus 390px and 320px mobile widths after meaningful UI changes; confirm `document.documentElement.scrollWidth` never exceeds `clientWidth` on any of them.
- Disable CSS transitions before measuring layout in a non-compositing browser pane; transitioned properties otherwise report stale values.
- `.claude/launch.json` runs the Vite dev server for these checks.

## Child DOX Index

- `src/vault/AGENTS.md` - Browser cryptography, worker lifecycle, forms, recovery and team-vault presentation.

- `src/pages/` - Route-level dashboard screens; no separate child contract yet.
- `src/components/` - Reusable dashboard components and app templates; no separate child contract yet.
- `public/` - Static frontend assets; no separate child contract yet.

- Sources show known-source coverage, evidence, campaign/placement filters, Israel-local activity and separate Desk stages. Unknown sources stay unknown; shared links identify their original placement. GeoIP displays credit DB-IP and describe approximate network location.

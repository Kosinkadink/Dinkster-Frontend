# Design System

## Resource usage

`ProductResourceUsage` draws a card's memory segments and the last two minutes of usage in the shared gallery's Resource usage page. Callers supply measured values, labels, units and timestamps. Missing segments and limits stay absent. History is positioned by elapsed time, not by sample index, and samples outside the current two-minute window are omitted. A compact variant reduces graph height when several cards share a panel. The legend and accessible SVG description expose the same numbers without relying on color.

## Logo artwork

The logo and wordmark use outlined vector contours from
`branding/sources/dinkster-d.svg` and `letter-contours.svg`, assembled into
`Dinkster_Master.svg`. Both accent bands are coral; cyan and the theme-specific
lettering colors are unchanged. D outward corners use radius 24, the inward
stem junction uses 38.4, and outward letter corners use 2.47. The k has a flat
stem foot with its descending leg below the baseline. All sizes use the same
artwork, without small-icon cuts or pixel edits. Interface yellow stays in
the palette; it is not used by the logo.

Build and export commands are in `branding/README.md`. Header, boot, About,
gallery, website and account-page wordmarks consume those shared exports;
Desktop takes the published frontend bundle's platform icons.

## Browser icons

Browser tabs use the approved colored D in `branding/favicon/`. Its square
canvas fits the D's horizontal edges and centers it vertically; the artwork,
colors and proportions match `branding/svg/dinkster-symbol-color.svg`.
Shared branding and desktop icons retain their original framing.

The app serves `/favicon.ico` plus SVG and 32px PNG references. The 180px
Apple touch icon uses the same D at 90% width on opaque dark `#111316`;
manifest icons use transparent 192px and 512px exports. Vite serves those files
in development and includes them in production builds. Regenerate with
`python branding/sources/export_favicons.py --inkscape /path/to/inkscape` using
Inkscape 1.2.2. The exporter changes only the SVG viewBox, renders each PNG
from that vector and packages the 16-256px PNGs into ICO without resizing.

## Source of truth

The dark palette uses cyan-tinted greys: canvas `#0E1414`, panel `#141C1D`,
raised `#1E292A`, hover `#283537`, pressed `#324143`, and subtle border `#324143`.
The frame role is `#090D0D`, exposed as `surface.frame` and `--dinkster-surface-frame`.
The active workflow tab's top tint, `rgba(120, 205, 210, 0.08)`, is the translucent `interaction.activeTabTint`
(`--dinkster-interaction-active-tab-tint`); it is not a surface, because text
never sits on it alone.
Light-theme colors remain unused source data. Queued and skipped node outlines
use dedicated palette entries.

`branding/tokens/dinkster-colors.json` owns the dark/light palette and brand
identity values. `dinkster-components.json` beside it owns spacing, typography,
regular/bold weights, shape, motion, interaction and layout values. The private
`@dinkster/branding` package exports them as `@dinkster/branding/palette` and
`@dinkster/branding/components`. `packages/core/src/ui/tokens.ts` imports these
with native JSON type attributes and projects the semantic roles for the app
and canvas. It exports:

- `semanticDesignTokens`, the host token model;
- `semanticCssVariables` and `semanticCssRoot`, the CSS projection injected
  into the document head before application modules; and
- `canvasSemanticTokens`, the bounded typed subset available to Canvas code.

`pnpm build:ui` builds `packages/ui/dist/dinkster.css`, its relative `fonts/`
assets (including the font license), and `manifest.json` with the package
version and SHA-256 of each file. The framework-free stylesheet is exported
as `@dinkster/ui/styles.css`. Its classes live in `packages/ui/styles.css` and
`packages/ui/app-styles`; app rules are scoped to `html[data-dinkster-app]` in
the same output. The build adds semantic variables and expands the shared
768px breakpoint. Consumers copy the entire distribution, not the CSS alone.
Use `dinkster-root` on the page root and `data-density="site"` for 14px site
text; the default density is the app's 13px. The full-width shell has a 44px
top bar, 240px sidebar, 720px content column (960px for tables) and 32px page
padding. Below the standard breakpoint, the sidebar is hidden unless opened.
Components own the corresponding menu, form, dialog and notification behavior;
CSS does not implement keyboard interaction or confirmation policy.

The site geometry scale is `siteLayout` in `dinkster-components.json`, projected
as `--dinkster-site-*` variables only under `data-density="site"`. It defines the
1040px centered shell, 220px navigation, 36px fields and main buttons, 28px row
buttons (32px on mobile), 8px panels and 6px controls, along with the site menu,
authentication card and provider-logo dimensions. `siteInteraction` supplies the
unitless 0.14 status tint. These variables do not override app geometry or type.
Site components consume the scale through the shared stylesheet; a token
addition alone does not change a rendered component.

## Shared SolidJS components and gallery

`branding/tokens/design-rules.json` owns button roles/fills, message behavior,
notification lifetime, sentence case and hidden unconfigured services. It names
tokens rather than colors and is exported as `@dinkster/branding/rules`. The
portable distribution includes it in the SHA-256 manifest.

App action labels, settings categories and panel headings use sentence case.
Canvas context-menu actions set their labels at the registry source, including
reset actions and plural counts. Proper names, acronyms and user-authored node,
net and Switch branch names retain their original capitalization.

`@dinkster/ui` exports the script-enabled components from `packages/ui/src`.
They use only the shared stylesheet, not app-specific CSS. Import the stylesheet
alongside the components. `pnpm --filter @dinkster/ui dev` serves the live dark
component gallery on loopback port 5276 after `pnpm build:ui`; production gallery
files are in `packages/ui/dist/gallery`. The gallery is an isolated reference,
not an account service or a replacement for the app.

The standalone `#page-tabs` gallery uses `WorkflowTabs` and the shared
`createPageTabHost` from `packages/app/src/page-tabs.tsx`. A registered page
has an id, title, icon and component; opening it again focuses its existing
tab without replacing its opening parameters. The caller owns the mixed
tab list and active id. `PageTabPanel` renders page content without a workflow
document, and its context can close the page or replace it with a workflow
at the same active position. Disabled or unregistered pages close; dirty,
save and snapshot callbacks stay owned by each page.

The app uses that same host as `app.pages`: register a descriptor, then call
`app.pages.open(id, parameters)`. The shell renders its component beside real
workflow tabs and confirms closing dirty pages. Pages remain session-only;
`app.tabs`, workflow persistence and execution contain only documents. A page
context's `replaceWithWorkflow(tab)` takes the real tab returned by a workflow
open and retains the page's position in its editor group, including splits.

The Canvas pages include Tabs at controls and content zoom in dark:
the subgraph mark in the title bar, tabs above and below the node, crowded
icon strips and an overflow count, on open and minimized nodes. Hover reveals
a strip's words; clicking a tab or overflow opens its full details. The tab
look, its placement and the icon each tab uses are described in
[canvas-rendering.md](canvas-rendering.md#badges); Badges and toolbar shows
every core tab once.

- `ProductShell` owns the frame and responsive navigation. With site density,
  its 1040px centered frame contains 220px navigation and a 32px content gap,
  while the top bar's wordmark, Account product label and 32px account circle
  span the window 24px from its edges (8px on phones).
  With app density the sidebar spans the window's left edge. In both densities
  the content column is centered in the space beside the navigation (in the
  whole window without it); headings, text and content inside the column stay
  left-aligned. `contentDensity` sets a different density for the page area
  than the root's, such as site-density components inside the app-density
  frame; the page area then takes that density's body type.
  On phones the navigation is a 240px overlay aligned 8px from the window edge
  and 4px below its toggle button; it closes on an outside press, Escape or a
  choice without moving the page. A navigation item may carry headed groups
  of pages, shown under it while it or one of its pages is current; each
  heading is a button that opens and closes its pages.
  App density retains the full-width frame. The top bar stays while scrolling. Its caller
  changes `currentHref` and content synchronously in `onNavigate`, showing
  `ProductLoading` until data arrives. Selecting from open mobile navigation
  moves focus into the persistent main region, so loading and loaded content
  do not leave focus in the hidden sidebar. Desktop navigation keeps its link
  focused. Navigation retains real link targets.
  `ProductPage` owns the page title and the normal/table content width;
  `ProductSection` owns a titled section inside it.
- `createPageLoad` accepts one async read containing every fact that decides
  the page, such as a `Promise.all` of independent requests. Before the first
  result, `loading` stays false for 200ms; once true it stays visible for at
  least 300ms, including on failure. `ProductPageLoad` draws the content area:
  blank waiting, centred loading, or a failure notice with a retry button above
  any retained answer. Pass the helper as `page`, the retry `read`, a
  `loadingLabel` and a content render function. Its parent supplies the content
  area's height; arriving content fades and rises 6px over 240ms unless motion
  is reduced.
  For other regions fed by the same `page`, `ProductPageAnswer` takes that
  helper and a content render function, showing only the retained or arriving
  answer without another loading sign, error or retry. Keep known headings and
  actions outside both pieces so they stay mounted through reads and refreshes.
  Both accept `arrival="fade"` (200ms) or `arrival="rise"` (240ms, 6px upward
  settling). Both default to rise; callers do not need to choose an arrival.
  Reduced motion disables both animations.
  `pending` covers the whole read, `value` retains the previous answer during
  refresh, and `error` retains a failed read's message during a same-scope retry
  until success replaces it. `ProductRetryButton` owns Try again with a
  counterclockwise arrow and a visible outline; inside canvas nodes it uses
  the arrow alone with a Try again tooltip. Pending keeps the message, words
  and button position, disables another press and replaces the arrow with a
  spinner. Another failure restores the same action without counts or new
  words. Refresh uses a clockwise arrow for an unbroken list; Check again
  re-examines the computer. Named operations such as Run again, Restart engine,
  Upload again and Sign in again keep their names.
  A newer `load` supersedes an older
  completion; Solid owner disposal cancels timers and ignores late answers.
  A project list can use `ProductProjectListHeader` with an `id` outside the
  loading region and `ProductProjectRows` with that `labelledBy` inside it;
  `ProductProjectList` composes both for callers that load them together.
  Both loading components also accept persistent JSX children that read
  `page.value()` reactively, preserving interactive rows and focus through
  refresh completion; render functions instead replace the complete answer.
  Project fact values also accept these shared answer regions.
- `ProductButton` names `intent` as add/remove/neutral and `fill` as
  solid/outline, and accepts native button attributes. The default `outline`
  API value draws a dim filled body without an outline. `ProductIconButton` is
  the quiet, square icon-only control with a required accessible label and the
  same attributes. Independent toggles use `data-toggle` and `aria-pressed`:
  on-state labels and icons are cyan, with the shared accent fill for a filled
  body. Quiet icon toggles stay unboxed; their keyboard focus ring remains
  visible. Navigation and exclusive choices retain their selection treatment.
  `ProductIconButton` uses the label as a native title unless a nonempty
  `data-tooltip-label` assigns hover/focus wording to the host tooltip.
  `pending` shows the spinner and ignores presses under a
  stable name. A pending button, and a button that becomes disabled while it
  holds keyboard focus, stays focusable and is announced as unavailable, so
  focus is never dropped to the page. `ProductLink` is the text link.
  The variant gallery is deliberately not a real screen's action hierarchy.
- `ProductField` binds its label, description and error to its child control;
  an error carries the error icon. Pass its attributes to `ProductTextInput`,
  `ProductTextArea` or `ProductSelect`.
  Native checkbox/radio behavior remains in `ProductCheckbox`/`ProductRadio`.
- `ProductForm` takes an initial record of text and true/false values once per
  mounted form. Its render callback receives values, a field setter, dirty and
  pending state. Save and Undo changes are disabled until the values differ
  from the saved baseline. A resolved save updates that baseline. A save that
  resolves `false` keeps the edits and shows nothing itself, for a refusal the
  caller shows under a field. A rejected save keeps the edits and shows a
  dismissible error until a later save succeeds. The browser's own validation
  messages are off; field problems are shown by `ProductField`.
  Changing to another record mounts a new form.
- `ProductMenu` owns click, outside-click, focus-leave and Escape dismissal,
  keyboard item movement and opener focus restoration; optional `filter={{ label, placeholder }}` opens with a shared text field that matches item labels case-insensitively. The first enabled match is highlighted; Up/Down move that highlight and Enter selects, while focus stays in the field. Descriptions do not affect matches, Home/End retain text editing in the field, and reopening clears the query. `fill="quiet"` gives its text trigger the shared borderless quiet fill and retains its hover fill while open, while absent preserves the dim filled trigger. Items keep their buttons
  by position, so a host that passes new item objects while the menu is open
  (a count arriving) does not move focus or close it. Disabled items are
  skipped; a disabled-only menu remains keyboard-dismissable. The menu aligns
  to its trigger's left edge by default, or to its right edge with `align="end"` or when it would not fit, and
  then uses the app's viewport algorithm from `@dinkster/core/floating-surface`
  to clamp and to flip above when needed. Scroll outside or resize dismisses
  the menu rather than leaving a stale anchor. Its document listeners exist
  only while it is open. Item text follows its intent; optional non-interactive `labelContent` replaces visible trigger or item text while `label` and `triggerName` retain their accessible names, and `title` supplies the trigger tooltip. Optional `description` is a muted second line associated as the item's accessible description, without changing its label. Removal callbacks open a
  confirmation. Use `iconOnly` with an icon for compact folder actions; the
  label remains the trigger and menu's accessible name. `ProductAccountMenu` shows the person's initial and name on a
  borderless trigger (the initial alone below the breakpoint), reads out name
  and email with the menu, and invokes Sign out immediately. With no name it
  uses the email and its initial as a single identity line. With neither name
  nor email it draws the shared person icon and one Signed in line. Empty or
  repeated secondary identity lines are omitted; the trigger's accessible name
  follows the same primary line.
- `ProductNotice` is standing information without a dismiss button, including
  its warning tone for conditions the person clears and its error tone for failures. Error notices use the error icon and alert role; information and warning retain their note role.
  `ProductErrorBanner` is dismissed explicitly or by the caller after success.
  `ProductToast` is the corner region for success feedback. Keep one mounted
  and pass each success as a new `notification` object, so the region exists
  before its text. A notification can be dismissed at once and otherwise
  leaves after five seconds, counted from when the pointer and keyboard focus
  have both left it.
  Every message kind (error, warning, information, success) has one look:
  its text and icon in the meaning's colour, over that colour at 7% inside a
  1 px outline of it at 38% (the `quiet-background` and `quiet-border`
  tokens). A link inside a message stays primary and its close button
  secondary, so the strip is not one colour. The toast puts the message on
  the raised surface because it floats over other content.
- `ProductProgress` takes a required accessible `label` and optional fractional `value` from 0 to 1. Zero is determinate; omission sweeps without exposing a current value. Reduced motion replaces the sweep with a full static fill at 45% opacity, distinct from completion. The host owns phase wording, amounts and spacing. The address-only `#setup-components` gallery shows progress, notice tones and described menu choices together.
- `ProductConfirmation` orders the title, consequence, solid action and Cancel.
  Sites use it as page content. Inside `ProductDialog`, omit the confirmation's
  duplicate title and let the dialog provide it. `ProductDialog` provides native modal inertness,
  Escape dismissal, keyboard focus wrapping and opener restoration for apps;
  while `pending` it cannot be dismissed, however often Escape is pressed.
- `ProductList`/`ProductListRow` and `ProductTable` provide bordered data surfaces.
  The app-local `ProductEmptyState` draws plain dim text without a box, with a
  full stop between its title and hint; optional actions remain available.
  `ProductDialogEmptyState` preserves centered messages only inside dialogs.
  `ProductLoading` is one status region with its label;
  `ProductRunIcon` keeps a supplied Lucide kind icon visible while running,
  breathing in cyan over a 2.4-second cycle. Reduced motion leaves it still
  and cyan. Queued work stays cyan without motion. Its optional
  `finished`/`failed` result adds a 6 px lower-right cyan or coral dot with a
  2 px ring in the colour behind it, hidden while running. Tabs and the status
  bar use this same export.
  `ProductRunActivity` shows separate numeric running and waiting activity:
  a turning cyan ring always carries the running count, including one, and a
  still secondary-text clock always carries the waiting count. Zero counts
  hide their mark. Callers provide an accessible `label` and counts from
  their execution scope; reduced motion stops the ring. It is shared by
  canvas, top bar, status bar and Runs surfaces without owning their state.
  `ProductSpinner` alone announces its label; `ProductIcon` provides lucide
  icon anatomy.
- `ProductFacts` renders labeled account facts as a definition list; values may
  contain shared links. `ProductCodeBlock` preserves selectable multiline text
  and wraps long values without widening the page. `ProductCopyValue` adds a
  neutral Copy button, holds it pending until the clipboard write finishes,
  and uses `ProductCopyButton` for transient feedback without reflow. On refusal
  the button reads Copy failed for two seconds, then returns to its normal
  label; its copy icon stays. Icon-only copy controls show that label without
  hover and use a check for two seconds on success. No failure banner is added.
  Worded controls reserve their widest state label. Copy menu items close before
  the clipboard result; refusal shows the same small label by a surviving trigger
  for two seconds, or an ordinary short error toast if there is no visible trigger.
  Its caller owns success feedback
  through `onCopied` and must discard show-once secrets when the page leaves;
  the component stores nothing. `ProductDisclosure` uses native details/summary
  keyboard behavior for inactive history, initially closed unless `open`.
  `ProductQrCode` preserves the supplied image's aspect ratio and quiet zone,
  with required alternative text; the service owns enrollment content.
  These patterns appear on the gallery's Account data page.
- Passing an empty navigation list to `ProductShell` removes the sidebar and
  mobile toggle without centering the content in a card. The gallery's
  signed-out shell link demonstrates this state.
- The components supply short texts themselves, such as Save, Cancel
  and Sign out. `ProductStringsProvider` replaces any of them for its subtree,
  for another language; `defaultProductStrings` lists them.

The gallery names the components each sample shows, in monospace under its
heading, so a sample can be copied by name.

`reportProductEvent` is the single telemetry entry point. Its types permit only
page views, fixed action outcomes, and load/interaction timings for named
product routes. There is no provider, network call, storage, arbitrary string
payload, workflow content, prompt or filename. The function currently does
nothing; adding transport requires approval of the provider and event list.

`pnpm --filter @dinkster/ui test:browser` exercises the production gallery in
Chromium, with desktop/mobile screenshots and menu, form, toast, dialog and
navigation contracts, and runs axe on every page at rest and with a menu,
toast, refused form and dialog showing. `pnpm test:visual` includes these
checks. Keyboard focus, hover and pressed states are real browser states, not
simulated CSS classes.

### Centered site patterns

Use these inside `data-density="site"` with the shipped stylesheet:

- `ProductAuthCard` takes `title`, `children` and optional `footer`. It owns a
  centered 440px card with 28px padding and a 40px wordmark, without top bar or
  navigation. Use `signIn` for compact spacing on the sign-in form and its
  error states. It does not own submission, OAuth or session logic.
- `ProductProviderButton` takes `provider` (`github` or `google`), translated
  children and ordinary button attributes. Its bundled SVG logo is 20px; the
  button is 36px high and 220px wide by default. On sign-in, put full-width
  Google and GitHub buttons above "or" and the password form.
- `ProductPanel` groups fields or facts inside one bordered 8px panel.
  `ProductField` children become label/control rows; controls are at most
  360px wide, and stack below labels on phones. Keep Save outside the panel
  in `dinkster-actions`, 16px below it and at the right.
- `ProductStatusPill` takes `tone` (`good`, `warning`, `problem`, `neutral`) and
  translated children. It is for value/item statuses, not row descriptions.
  Semantic status colors have a 14% tint; neutral uses the shared hover gray.
- `ProductAccountMenu.pictureSrc` accepts an optional same-origin HTTP(S)
  picture. Null, disallowed origins and load failures keep the name initial.
  No upload or avatar-setting behavior is provided. The site trigger has no
  visible name or caret, and its menu aligns right edges with a 4px gap.
- Site selects and disclosures retain native keyboard behavior and draw
  Lucide chevrons rather than browser triangles.

Gallery routes `#site-security` (alice and the reference Security rows),
`#site-profile` (grouped fields/Save/facts), `#site-keys` (status/disclosure),
and `#site-card` (centered sign-in/providers) exercise the shared patterns.
The Security route has computed-geometry and interaction checks at 1280,
1440, 1920 and 390px; screenshots are captures, not an approved baseline.
The component gallery's own pages use the Canvas page's app-density frame
(full-height side list, top bar across the window, content centered beside the
list) while their content keeps site density, so the components show their
site sizes. Below the 768px breakpoint the pages other than Canvas keep the
site density's narrow frame: wordmark, no title, and the side list as a menu
panel.

## Shared design build checks

`pnpm check:design-system` checks the shared component source and gallery against
`packages/ui/styles.css`. The package build runs the same check before emitting
files, and `pnpm ci:fast` runs both the check and its command-line regression
cases. A violation exits nonzero with its source path and line.

- Colors and font sizes come from tokens, not source literals. The stylesheet
  cannot define replacement custom properties; token definitions belong in
  `branding/tokens`.
- The shared stylesheet is the only CSS source. Imports of other stylesheets,
  JSX/HTML inline styling and imperative DOM styling are rejected, except
  measured placement geometry. Native element attribute spreads are limited
  to the named primitive implementations; screens pass native attributes
  explicitly so style/class props cannot bypass the check.
- Class names must be static names defined by that stylesheet. Conditional
  choices between shared classes are supported; caller-provided class strings
  and `classList` are not. Product source cannot reference `parseHTMLUnsafe`,
  `setHTMLUnsafe` or `shadowrootmode`; their closed declarative trees cannot be
  inspected by the DOM/browser class monitor. Use enrolled DOM APIs instead.
- Native buttons, inputs, selects, textareas and dialogs belong only in the
  enumerated shared primitive implementations. Screens use Product components.
  The check also covers imperative control creation and class/style attributes.

`--source <directory>` replaces the default source roots and may be repeated
when checking another adopter. Paths are relative to the command's working
directory; the stylesheet and primitive identities remain repository-owned.
The legacy app's existing `check:raw-controls` ratchet remains independent;
the shared check also rejects literal fonts in app CSS, excluding node-output,
3D-output and editor-widget selectors in their inventory stylesheets, not host
selectors in those same files. Site sources are checked where their frontend
artifact is built; the Python service does not need Node to consume it.

## App semantic projection

The app, desktop About and gallery use dark appearance regardless of system,
stored settings or URL theme choices. There is no theme setting. Light token
values remain unused source data; restoring light appearance requires a new issue.
Primary actions use cyan with ink text, never white text on
cyan. Semantic danger reads the theme's danger entry, not identity coral.
Status foregrounds use their semantic status colors on panel surfaces.
Muted text on raised surfaces retains the brand guide's documented contrast
exception (dark 4.01:1, light 4.19:1); normal body copy uses secondary text.
Muted text on panel surfaces meets 4.5:1 (dark 4.64:1, light 4.82:1).
Dark-theme danger text on the hover background meets 4.80:1 while a danger item
is hovered or holds keyboard focus.

Deliberate literal-color exceptions are color-picker spectrum ramps and
editable color presets/defaults, user-authored media/GLSL/mask colors, calculated
black/white contrast labels, and graph data-type/link/execution-mode semantics.
These represent content rather than shell styling. Elevation shadows retain
neutral black alpha inside the token source. Canvas and minimap chrome share
the active renderer theme; graph data-type and link meaning do not switch.

Redesigned components consume semantic roles rather than copying token values.
Literal colors and dimensions are reserved for user data, media content,
calculated geometry, and other values that are not product styling. A surface
adopts the system when it replaces and deletes the old styling.

Schema catalogs, extension snapshots, mount discovery and collection pages
have a 30-second request deadline. A stalled read leaves loading for an error
with Retry; cancellation also prevents a late catalog from being committed.
The shell's connection display includes schema and mount HTTP failures rather
than treating a live WebSocket as sufficient. Library, Assets and Outputs
show ProductEmptyState alerts for those metadata failures and retry the failed
reads. Backends retains its schema retry and provides an output-mount retry.
Successful reads clear the corresponding error; a failed initial mount load
does not continue to claim it is loading. Concurrent mount readers follow the
newest request's snapshot or failure, so a late older response cannot restore
removed mounts in another panel. These presentation changes do not close the
WebSocket or change backend wire contracts.

Library collection and selection states, asset discovery and collection states,
and the output rail use ProductEmptyState for empty, loading and error content.
Collection request errors retain an enabled Retry action after the request
settles; a retry re-reads the selected source without changing its selection.
The Assets selection rail and single/multiple asset pickers use the same
ProductEmptyState instruction cards when nothing is selected. Picker staging,
upload limits, selection order, Apply and Cancel remain editor-owned.
Import resolution uses ProductEmptyState for absent replacement candidates.
The original asset name, unresolved radio choice, reason and decision footer
remain visible; accepting an unresolved name leaves its imported value intact.
Output states preserve the distinction between an absent execution, waiting
execution, retained-output loading, missing owner and failed execution.

Settings search and subgraph cleanup use the same ProductEmptyState title and
hint presentation. Cleanup distinguishes an unavailable workflow, no unused
definitions and no retained definitions without private success-border styling.
The Settings result-count announcement and Escape-to-clear behavior remain
independent of the empty presentation.

Problems uses the shared empty card without a private color override.

Collaboration discovery uses ProductEmptyState for unavailable, loading, empty
and error results, and for a workflow that is not shared. Loading announces
politely and errors are alerts. Refresh remains available after a failed read;
retrying clears the error when discovery succeeds. The unshared workflow keeps
its focus target and explanation of how to share from the tab menu.

App view uses ProductEmptyState when nothing is exposed and when an arrangement
group has no children. The empty group retains its list-item semantics and
instructions for moving content into the group.

Template gallery uses ProductEmptyState for loading, failed reads, empty catalogs
and searches without matches. Failed reads retain Retry, and the empty folder
explanation preserves the permission-gated server-path form below it.

The Problems panel uses ProductEmptyState when Selection only has no selected
entity or no matching problems. Selection filtering and canvas navigation
remain independent of the empty presentation.

Badge popovers use ProductEmptyState when error, log or problem details are
absent and when subgraph or replacement data is unavailable. These are missing
detail messages, not new runtime alerts; popover focus and existing actions
retain their behavior.

The region iteration inspector uses ProductEmptyState for absent iteration
activity, nodes without outputs, unavailable execution owners and loading.
Retained-value refusals keep their reason and explanation in a neutral status
card, not an execution error alert. Selection and stale-read cancellation
remain owned by the inspector. Progress and reconciliation updates for the same
execution and workspace tab-list refreshes preserve the selected iteration and
body node. Switching tabs, region occurrences or executions starts a new
inspection.

The workflow queue popover uses ProductEmptyState when its owner has no jobs.
Queue activation, disclosure, keyboard navigation and Escape focus restoration
remain owned by the queue control.

Search feedback in the asset picker, node palette and universal search uses
ProductEmptyState for loading, no matches and provider failures. Loading is a
polite status with a decorative spinner that respects reduced motion; provider
failures are alerts. Result selection and provider isolation remain owned by
the search surfaces.

Declarative host UI accepts semantic tones only. The app renderer maps those
tones to host-owned text, status, and action classes; extension trees cannot
provide classes, style, theme values, tags, or elements.

Product forms use one host-owned language across settings, backend controls,
ordinary widget editors, and modal flows. `ProductField` associates the label,
optional help or validation message, control, and row actions. `ProductNotice`
provides semantic info, warning, error, and polite-status presentation.
`ProductActionFooter` keeps decision actions and optional status copy in one
wrapping footer that stacks at narrow widths. These primitives own structure
and semantic-token styling only; callers retain value, validation, command,
and request lifecycle ownership.

`ProductTextInput` accepts `density="canvas"` for an opt-in 24px field with
12px text from the shared tokens. The default app field remains 40px and the
site field remains 36px. The canvas variant retains native string values,
`inputMode`, field associations, validation, focus, disabled and read-only
behavior; it does not parse numbers. Core widget rows in the gallery shows
the actual primitive beside the default field, with exact integer strings,
decimal input and unavailable/invalid states. Canvas editors do not adopt it.

## Product primitive catalog

Every host control uses one of these primitives. A native control or styling
literal may remain only when it is recorded by `pnpm check:raw-controls` and
linked to tracked work. The app build and fast CI reject new exceptions and
increases through this check.

The check rejects stale allowlist entries, including files with zero remaining
raw controls, and `rawControl` or `cssLiteral` ceilings above the current total.
After removing controls or literals, run `pnpm check:raw-controls:write` to remove
stale entries and lower ceilings. Write mode never permits count increases.

`packages/app/src/styles.css` is the ordered entrypoint for the surface files
in `styles/`. Keep imports in cascade order: base and product controls, search
and modals, canvas and widget surfaces, panels and library, shell and execution
log, widget assets and App view, then collaboration, boot and shared editors.
Keep each surface's responsive and reduced-motion rules beside its rules;
do not regroup selectors across files if that changes override order.
The `cssLiteral` entry for `styles.css` aggregates the entrypoint and every
CSS file under `styles/`, so extracting a surface cannot bypass the ratchet.
Standalone component stylesheets keep their existing ownership and scope.

The executed image viewer uses compact `ProductButton` controls and grid tiles,
`ProductNumberInput` for independent left/right image selection, and
`ProductSlider` for the compare split. Selected modes use the primary variant.
Number inputs can normalize committed text with `normalizeCommit`; the viewer
restores blank input and clamps/truncates image numbers before displaying them,
including when the selected image does not change. Grid and toolbar CSS owns
layout only; shared primitives own control colors, borders and focus states.

Document-backed number fields use `onCommitAsync` instead of synchronous
`onCommit`. It returns final acceptance and receives a `stillWanted` guard
for caller-owned notices. While pending the field is read only and steppers
are disabled; refusal retains exact text for explicit Enter retry. Escape
restores the controlled value without cancelling the command. Callers present
errors, and `onDraftActive` lets the owning layout preserve unaccepted drafts.
Synchronous local-draft and continuous `onInput` behavior is unchanged.

Document-backed `ProductSelect` callers use `onSelectAsync` for final acceptance
instead of synchronous `onSelect`. The menu stays open with a busy state while
pending, ignores duplicate choices and retains the active option after refusal.
Acceptance closes it. The callback receives a `stillWanted` guard for notices
after dismissal; Escape, Tab and outside clicks dismiss without cancelling the
submitted command. Synchronous select callers keep their immediate behavior.
Option IDs preserve pointer targets across inventory refreshes and reordering;
labels, values and disabled state follow the current inventory.

The GLSL editor uses ProductEmptyState for missing targets, absent runtime
inputs and unavailable browser previews. Preview refusals stay neutral while
their diagnostics remain alerts; shader editing and native execution remain
independent of whether the browser can display a preview.

Runtime settings uses compact `ProductButton` actions and `ProductTextInput`
fields for worker arguments, logger overrides and textual memory values.
`ProductField`, `ProductNotice` and `ProductActionFooter` retain the form
structure; numeric, slider, select and checkbox editors use their existing
Product controls. Native form submission, disabled fieldsets, grants, reset
and refresh behavior remain owned by the runtime settings panel.

The output descriptor editor uses compact `ProductButton` actions,
`ProductTextInput` name/ID fields, `ProductTextArea` stored JSON and the existing
`ProductSelect` type picker. Semantic tokens style its entry and stale-link
containers. The editor retains draft commits, profile probing, read-only
metadata, exact stored JSON and stale-link disconnection behavior.

Disabled primary buttons keep their accent body and fade as a whole, like every
dimmed button, so the main action stays recognisable while it is not ready.

| Primitive            | Contract                                                                                                                                          | Adopted surfaces                                                                                                        |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `ProductButton`      | Native button props and caller-owned aria-busy; primary, secondary, danger and ghost variants; loading disables activation and exposes busy state | Node help, Activity, Execution log, Problems, Desktop management, mounts, audio recorder and Image document empty state |
| `ProductTextInput`   | Native text input props and invalid state                                                                                                         | Desktop management and mounts                                                                                           |
| `ProductFileInput`   | Hidden native file input; forwards ref, accept, multiple and change events to a separately labelled activation button                             | Image document import, layers and masks                                                                                 |
| `ProductTextArea`    | Native textarea props and invalid state                                                                                                           | Desktop management                                                                                                      |
| `ProductSelect`      | Labelled combobox/listbox with controlled selection, keyboard navigation and focus restoration                                                    | Settings, Execution log and Desktop management                                                                          |
| `ProductPanelHeader` | Level-two title, optional headingId for section labelling, count and actions                                                                      | Problems, Backends, Memory and Collaboration                                                                            |
| `ProductEmptyState`  | Title, hint, icon and action slots; empty, polite loading and alert error states                                                                  | Node help, Activity, Execution log, Problems, Image document and Memory                                                 |
| `ProductListRow`     | Leading, primary, secondary and action slots with selected state                                                                                  | Activity and Execution log                                                                                              |
| `ProductTable`       | Native table semantics in a labelled keyboard-scrollable region, with optional caption and sticky header                                          | Data-heavy product surfaces                                                                                             |

Backends and Memory use the shared panel header without local title-size or
padding overrides. The add-backend form uses `ProductField`, `ProductTextInput`
and a primary `ProductButton` in `ProductActionFooter`; discovery errors are
`ProductNotice` alerts associated with the address input. Memory uses
`ProductEmptyState` for missing device, consumer, detail and lease facts. An
initial telemetry failure replaces loading with an error, without claiming
that any previous telemetry has been retained.

The raw-control baseline after these adoptions is 441 controls, 70 inline-style
attributes and 423 CSS color/radius literals. The largest remaining control
surfaces are App view (60), Canvas host overlays (39), Image document's editor
controls outside its converted empty state (36), App shell (20), Executed image
viewer (18), Compositor editor (15), Runtime settings (13), and
Output descriptor and Combo editor (12 each). Their counts may shrink but may
not grow. This inventory is a migration queue, not a second component system.

## Token model

| Family      | Roles                                                                                                                                               |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Space       | 4, 8, 12, 16, 24, 32 px                                                                                                                             |
| Type        | metadata 11/16, canvas 12/16, body 13/20, section 15/20, title 18/24; regular 400, bold 700                                                         |
| Surface     | canvas, panel, inset, raised, selected                                                                                                              |
| Text        | primary, secondary, muted, disabled, inverse, on-selected                                                                                           |
| Border      | subtle, hover, strong, focus, selected                                                                                                              |
| Meaning     | accent, success, warning, danger, info; each has foreground, background, border, rest border, quiet border, quiet background, wash and pressed wash |
| Shape       | 4 px small, 6 px control, 8 px card/panel, capsule for tags and removable active filters only                                                       |
| Interaction | 32 px compact control, 40 px primary input, 24 px canvas input, 2 px focus ring, hover, pressed, selected, disabled                                 |
| Motion      | fast, standard, reduced-motion duration, one product easing curve                                                                                   |
| Elevation   | low and high only                                                                                                                                   |

Canvas code receives space, relevant type roles, surfaces, text, borders,
meaning, shapes, and bounded interaction state. It does not receive DOM
elevation or motion tokens. DOM surfaces consume the generated
`--dinkster-*` variables.

A control's fill gets stronger at each step: at rest, under the pointer
(`interaction-hover`), then pressed (`interaction-pressed`, one step past
hover). No pressed fill is weaker than its hover. An add or remove button
keeps its text and icon in cyan or coral, with a dim body of that same
colour and no outline: 16% over its containing surface at rest (`button-fill`),
24% under the pointer (`wash`) and 28% while pressed (`wash-pressed`). In dark
mode, dim-filled remove buttons use lighter coral `#FF968C` for their words
and icons in every state and on every surface; other coral marks and solid
remove buttons keep the product coral. A plain
button uses primary text over an 8%, 12%, then 16% primary-text tint of its
containing surface, keeping it visible on pages, panels, raised blocks and
dialogs without an outline. Quiet buttons and keyboard focus rings are
unchanged, and solid buttons keep their own fill. An unavailable button keeps
its own fill, border, icon and words and fades as a whole at the shared
`interaction-disabled-opacity`, with no hover or pressed look and the plain
cursor; no button has its own dimmed look. Pending buttons keep their working fill
and spinner and fade at the same strength, in dialogs too.

Inside a node body, Add rows, declared buttons and lookup retries use the
neutral `button.face` tokens instead of app button fills. A lit top edge and
shadow frame the resting and hovered faces. Pressing keeps the box outline
but drops both lighting effects. Disabled actions retain the raised face at
the shared disabled opacity. The member remove cross stays coral.

Each screen and each dialog shows at most one solid coloured button, the one
that does its main job. Its other actions have dim filled bodies of their role.
A popover or dialog counts on its own, and so does a confirmation step that
replaces the button that opened it.

Every scrolling surface in the app, the gallery and the site uses one scrollbar
that Dinkster draws itself, `ProductScrollbar`, and no surface shows the
browser's, so every browser shows the same bar: `scrollbar-size` (8 px) with
no track or arrows, so the surface behind shows, and a fully rounded thumb 1 px
clear of each side. The thumb is `border-subtle` at rest, `border-hover` under
the pointer and `border-strong` while dragged. Render it right after the
scrolling element, or inside a popover or floating surface with `inside`. The
bar overlays the element's inline end; a surface that keeps that space clear
pads for `--dinkster-scrollbar-size`. The canvas paints a text box's bar the
same way.

`pnpm check:raw-controls` also rejects undefined `--dinkster-*` references in
app TypeScript and every app stylesheet. Use a name from the shared projection
or a local CSS declaration. Compact controls use `control-compact-height`,
caption text uses the metadata type scale, and monospace labels use `font-mono`.

The application bundles Noto Sans regular, bold and italic and Noto Sans Mono
in `packages/app/public/fonts`, with the SIL Open Font License beside them.
DOM and canvas text share these faces through the type tokens. Font faces use
`font-display: block`; startup waits for them before canvas text measurement.
Generic sans-serif and monospace families are fallback glyph sources only.
To replace the fonts, replace the woff2 assets and license, update
`packages/app/src/fonts.css`, the font loads in `main.tsx`, and the two family
tokens in `packages/core/src/ui/tokens.ts`, then regenerate the visual baselines.
These woff2 files are lossless conversions of Debian `fonts-noto-core` and
`fonts-noto-mono` version `20201225-2`, made with FontTools 4.67.0 and Brotli 1.2.1.

Selected surfaces use `text.onSelected` for foreground content. Token objects
and their projections are recursively frozen at runtime.

The shared application shell consumes this projection directly: top bar,
workflow tabs, activity rail, panel hosts, the right zone's tab row, status
bar, focus rings, and responsive sheets use semantic surface, text, border,
space, type, shape, interaction, motion, and elevation roles. Feature panel
bodies do not supply private shell headers, tab chrome, or resize chrome.
Status-bar Product buttons retain their shared colors, borders and focus
behavior but use intrinsic metadata-line height without vertical padding to
preserve the 28 px desktop footer and its canvas space.
Desktop status groups use the shared 8 px gap so full metadata and contribution
labels fit at 1280 px with wider system fonts. Compact status groups retain
their wrapping layout.

Transient product UI shares `.floating-surface` for root chrome and uses
`placeFloatingSurface` for block, inline, or point anchoring. Universal search
uses that chrome while retaining its search-specific dialog geometry. Its
host-owned `SearchInput`, `SearchResultGroup`, `SearchResultRow`, and state
components define searchable hierarchy without accepting provider markup or
styles. The node palette composes the same vocabulary with its category
browser, type-filter dialogs, schema preview, and Canvas placement lifecycle.
`SearchInput` also owns optional clear-button focus restoration and compact or
primary presentation. Assets supplies only its query behavior and result copy;
it does not fork search chrome.
The ASSET widget dialog composes the same `SearchInput` and state vocabulary
inside its shared `CollectionPanel`, uses `ProductNotice` for validation and
source failures, and uses `ProductActionFooter` for upload status and decisions.
Its compact requirements, current selection, semantic preview fallbacks, and
model-variant facts remain product presentation; exact AssetRef identity,
compatibility, source paging, uploads, and command semantics remain with their
existing owners.
Context-menu children and seed-controller options use the same semantic text,
surface, border, spacing, type, shape, and interaction roles. At reduced motion,
loading indicators and animated switches use the zero-duration motion role.
Seed-controller menus use measured point placement so the complete menu stays
inside the canvas as its bounds change, with internal scrolling on short stages.

The bounded Canvas projection is available and tested. The renderer consumes
it through the `DesignTokens` adapter rather than maintaining a second color
authority.

## Canvas visual-system contract

### Token projection

`packages/core/src/ui/tokens.ts` is the only semantic token authority.
`CanvasSemanticTokenProjection` selects the roles available to Canvas2D:
spacing, compact typography, canvas/surface/text/border meanings, status
meanings, shape, focus, selection, and disabled state. Canvas-only metrics such
as row height, pin radius, link width, hit slop, preview thresholds, and grid
spacing may be typed geometry tokens, but must be derived beside this
projection and may not redefine a semantic color, type role, or state meaning.

`packages/canvas/src/tokens.ts` constructs the existing `DesignTokens` adapter
from that projection. Canvas, raised node, panel header, and inset widget roles
own the primary surfaces; primary/secondary/disabled text, subtle/selected
borders, accent selection, selected overlay, and info/success/warning/danger
meanings own their matching paint roles. The adapter remains the shared mutable
`defaultTokens` object accepted by custom renderers. Compact Canvas typography,
all layout and text-measurement metrics, the data-type palette, and unmatched
run/mute/bypass meanings remain unchanged. The focused multiline editor uses
the corresponding CSS variables while retaining the same projected geometry.
The subtle-border role owns idle ordinary-node outlines through `nodeIdleOutline`,
as well as inset preview and widget chrome. The strong-border `nodeOutline` role
owns structural borders and pseudo-node outlines. Run, problem, hover and selection
outlines retain their separate meanings.

Groups keep user-authored colors as document data. Uncolored groups use the
semantic strong-border role for their existing fill, header, and border
alphas. Selection uses the shared selected-border role plus the existing
dashed outset, without changing group paint order, geometry, or hit targets.

Canvas navigation chrome uses the DOM projection directly. The minimap frame,
settings and switches, zoom/fit cluster, and Graph/Lens controls share panel,
raised, text, border, focus, selection, shape, motion, and elevation roles with
the shell while retaining their labels and behavior. Above 520px the corner
cluster remains 250 by 200 pixels. At 520px and below it becomes 210 by 172
pixels, with a 210 by 122 minimap and a separate 210 by 44 zoom/fit footer.
Every action keeps a hit target of at least 36 by 36 pixels.

DOM chrome consumes the CSS projection of the same source. A canvas adoption
change therefore updates the projection or its canvas geometry adapter once;
it must not patch Canvas2D, app CSS, minimap, and tooltip colors independently.
Type colors remain data semantics, while selection, focus, status, warning,
error, mute, and bypass remain visual meanings. Every status also needs a
shape, label, line style, icon, or other non-color cue.

### Shared state and geometry

The document and core model own graph/product semantics. `scene.ts` owns the
immutable document-to-scene projection and `layout.ts` owns world geometry.
The app host owns runtime-derived presentation state: progress, diagnostics,
mode, companions, previews, badges, remote presence,
and focused/transient controls. Command and undo ownership do not move into
the renderer.

One typed host projection must feed paint, hit, tooltip, keyboard mirror, DOM
overlay, and minimap consumers. Consumers may simplify presentation, but may
not re-derive semantic truth. In particular:

- paint and hit use the same committed bounds and shared geometry helpers;
  an unpainted affordance is not hittable;
- tooltips resolve the same target identity and state that paint exposes;
- DOM media/editors project the same node region and are transient;
- the minimap uses the same citizen identity, bounds, selection, mode,
  progress/error precedence, bookmarks, and viewport state, while intentionally
  simplifying curves, text, row content, pins, badges, and previews; and
- resizing and dragging use explicit transient geometry, then return to one
  committed scene after dispatch.

The main renderer's fixed paint phases are groups, links, reroutes/net views,
nodes and boundary nodes, selection/gesture
adornments, and screen-sized toolbox chrome. Host-owned bookmark state is
painted as minimap marker descriptors, outside the main renderer. Changes may
insert only into a named phase and must preserve occlusion and matching hit
priority.

### Culling and level of detail

Interactive zoom remains `0.05..4`; fit remains clamped to `0.1..2`. Every
world-space descriptor supplies finite conservative bounds. The host culls
groups, link control hulls, reroutes, nodes, pseudo-nodes, and adornments
before expensive paint. Screen-sized strokes and controls expand bounds by
their full paint radius so they do not pop at viewport edges.

`CANVAS_DETAIL_MIN_SCALE` is the shared `0.5` boundary for renderer text
detail and transient media DOM. `defaultTokens.mediaControlMinScale` is the
shared `0.75` boundary for interactive media controls and output paging. The
renderer derives one `CanvasDetailLevel` from those owners and the Canvas host
passes the same tier into hit testing:

| Scale and tier            | Required detail                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0.75..4` - `controls`    | Full node and row detail; interactive media controls may mount for a visible, active, or focused preview.                                                                                                                                                                                                                                                                           |
| `0.5..<0.75` - `content`  | Node, group, row, badge, net-name, and detailed lens text remain; media is visible but compact controls are non-interactive.                                                                                                                                                                                                                                                        |
| `0.05..<0.5` - `overview` | Node rows, titles, badges, link midpoint handles, detailed lens paint, toolbox, and resize targets are omitted. Typed pins, links, reroutes, groups, selection, progress, execution/problem/mode outlines, drop targets, decoded images, and compact video/audio type/count badges remain. Omitted row and handle regions fall back to structural body, link, or group-header hits. |

The grid doubles world spacing until dots are at least 12 CSS pixels apart.
Critical outlines, links, typed pins, reroutes, selection, and dash patterns
retain a minimum screen-space weight at low zoom; their conservative culling
and hit radii expand by the same scale policy. Pending, cached, skipped, error,
muted, bypassed, done, and running states combine thickness, dash, alpha,
progress, or wash cues with color. Level of detail changes paint and hit
complexity, not document/scene identity or world geometry. Offscreen or omitted
detail must not retain DOM, decode, tooltip, or hit work.

### Accessibility mirrors

Workflow tablists own only their tab triggers through `aria-owns`; close and
new-workflow buttons stay separately operable in the visual overflow strip.
Listbox groups use their visible headings as accessible group names without
exposing the headings as invalid listbox children. Text controls derive their
names from their visible labels, and contextual names retain the visible text.
Canvas control mirrors are labelled groups. The shell has one level-one
heading and context help lives in a named landmark.

Run `node packages/e2e/a11y-pass-dinkster.mjs` against a fresh frontend and the
workflow-pinned native backend with its development pack loaded. In the
disposable backend's library root, set `settings.json` to
`{"features":{"templates":{"enabled":true}}}` before starting it so the
gallery is available. Set
`AUDIT_BASE`, `AUDIT_OUT` and `AUDIT_RESULTS` for the frontend URL, screenshots
and JSON report. The check requires each named screen's visible state before
capturing it and fails on missing screens, browser errors, or any
critical/serious axe violation across the original 18 audit screens. The demo
uses served Empty Image -> Upscale Image By -> Preview Image nodes; the scale
node supplies the COMBO editor and Empty Image supplies the INT editor. Axe
incomplete checks remain in the report for manual assessment; they are not
reported as passed checks or as violations.

The canvas keeps one accessible host label and DOM shell controls. Focused
editors, media controls, and popovers remain host-owned DOM. General semantic
navigation is a host-owned listbox over the shared presentation projection.
Its semantic inventory is derived only while the listbox has focus and it
mounts exactly five option rows regardless of graph size. `aria-posinset`,
`aria-setsize`, and `aria-activedescendant` preserve the complete reading
position without one live DOM node per graph citizen or subscriptions to
pan/zoom updates.

Mirror entries expose deterministic scene order, citizen kind and name,
selection, port direction/type/optionality, link endpoints, group membership,
and execution/problem/mode state. Arrow, Page, Home, and End keys move only the
reading cursor. Enter or Space selects and centers the current citizen without
changing the document; Escape restores Canvas focus. Paint and camera movement
remain independent until activation.

Host-owned audio/video previews and finished-output pagers mount only when
their projected region intersects the clipped Canvas stage. At most 24 media
or pager roots from each family may be live at once. Visible scene order is
stable, while a focused, playing, selected, or open-viewer item may displace
the last ordinary item so interaction is not destroyed by the cap. Tab changes
clear transient ownership. Canvas2D images and compact low-zoom media cues do
not add DOM roots.

### Canvas gallery

The shared component gallery includes `/#canvas`. Its pages show fixed
examples painted by the production `CanvasRenderer`, registry widget painter,
layout and scene builder, without a backend. They are listed in the gallery's
side list under Canvas, in headings Nodes, Tabs and states, Rows, Wires,
Subgraphs and Zoom. Only the heading holding the current page starts open; a
heading opens and closes on a click, Enter or Space, and opening a page opens
its heading. Each page has its own link, `?page=<id>#canvas`. The foot of the
page links the previous and next page in list order by name. The page is dark
and has no theme control or URL theme selection. Each page
has one sentence on what to look at. Each example is its own card: a canvas
sized to the example's nodes, links, tabs and toolbar, with its name as the
caption, in rows that wrap. Whole graphs (structural parts, subgraph pages and
the minimap) are one card. A card wider than the column scrolls inside itself,
so no page scrolls sideways at phone width. A page that compares a previous
look with the current one shows both side by side for each example, captioned
Before and After, instead of a selector. The reusable fixtures live under
`packages/canvas/gallery/` and name each example's nodes; the gallery shell
owns only selection, cards, captions and decoded preview images. Gallery
captions are annotations, not part of node paint. Widget fixtures include link-driven inputs, offered
family members, propagated values and diagnostics. The widget-state page selects
each kind to show default, hovered, offered, diagnostic and empty rows. Zoom pages
cover controls, content and overview detail. The minimap includes groups, links and reroutes.
Core widget rows compares selected, empty and long values for the core kinds.
Closed row summaries draws each kind's closed row empty, populated and in a
narrow node, with incoming values, problems and the pointer readout.
The default `widgetRowLook: 'raised-editors'` keeps a value typed in its row,
color included, in an inset field, and raises every row that opens an editor:
asset, recording, camera, 3D model, crop, trim, compare, save target,
list, colors, curve and camera angle. A raised row has a
lucide icon for its kind and an opening chevron; an output mount is drawn as a
choice row. A row whose editor is parked (`PARKED_EDITOR_VIEWS`, today the
compositor's layers) opens nothing, so it is drawn inset with its summary as
plain text and no hover wash; its icon stays listed for when an editor
returns. A color's 10 px square sits directly before its code, over a
checker pattern when the color has opacity. A list, several choices or several
files show as many values as fit, in stored order and separated by a comma,
then `+N`, each number written as stored in the shortest text that reads back
as the same number, never rounded to the element's step; a choice reads as its
option label, an empty item as `""`. When none fits whole the first is cut,
unless less of it would stay visible than the count, which then stands alone
(`3 selected`, `3 items`, `3 assets`). Markdown shows its first line
with text and its line count, `# Heading (3 lines)`. A crop region reads
`x 8, y 12; 512 x 768`, with
a shorter form for a narrow row (`8, 12 / 512 x 768`); a value that fails its kind's
validation reads `Invalid value` with its problem outline. The 3D, image
comparison and camera angle rows say what they open (`Open 3D viewport`,
`Open image comparison`, `Open camera angle`). Pointing at a row shows its
summary and each item with its position in the tooltip, at most 20 and then
how many more, fewer when the window is too short to hold them; the tooltip
opens above the row when it does not fit below.
A curve is drawn on its row's second line from the row's start, clear of the
row's edges. An empty row says what it asks for ("Choose image", "Choose
model", "No clip", "No frame", "No edits", "Default output", "Empty",
"No selections"); an empty number shows its declared `placeholder` or nothing. A
value passed down a wire shows the same text, square or squares its own row
would. The widget pages (Widget kinds, Core widget rows, Collection widget rows,
Rows that open an editor, and the link-driven, offered, propagated and state
pages) draw `widgetRowLook: 'inset-raised'` as Before, with views wrapped to
draw their earlier text, and the default as After.

Widget output pins shows a field's output pin (the widget tap of
`docs/architecture.md` section 5c), painted from real documents: a number row
at rest, pointed at, with a fitting wire dragged toward it from an input, and
wired; the pin beside each kind of row with the node pointed at; a field driven
by a wire passing its source on; a folded section whose wire leaves from its
header; and a receiving row showing the value it will get. Two cards say what
does not work today: a field in a group's member has no pin, and the wire from a
field under a choice's option is lost on copy and paste and on replacing the
node, and a subgraph's face cannot offer it. A card may carry its own pointer
state, the same overlay the interaction controller sets for that gesture.

Switch and Primitive, under Flow nodes, draws the Switch and Primitive nodes,
one card per
state, each painted from its own document at the top level or inside a subgraph
entered through one subgraph node. The Switch cards show a pick known before the
run with the branch not picked dimmed, a pick arriving on a wire, a picked
branch with nothing plugged in, a stored branch that was removed, a position
outside the branch list, a wired text picking a branch by name, a Custom Combo
on Pick, a Choice primitive on Pick, a text that names no branch, renaming and random picks, and
one subgraph row driving two Switches with and without matching branches. The
Primitive cards show a range worked out from the fields it feeds, fields that
share no value, typed and pinned limits, the typed Int, Float, Text, Boolean and
Choice primitives beside the general one, the Inputs panel with and without a
subgraph node, a value arriving on a wire, refused edits and plugging in that
narrows the range. A card may carry its own scene, run states, companions, row marks
and dimmed nodes. Captions name what the canvas does not draw yet: "Not run" and
"Nothing plugged in" text, and "Not known yet" in place of a wired field's
struck-through stored value.

Or else, Has value and Only if, under Flow nodes, draws those three nodes as
ordinary nodes, one card per state of their design. The cards show Or else
giving its first input that has a value and stopping there, falling through a
skipped stage, an added third input, two orders of its rows, every input
nothing, a failure that is not a fallback and a refused wire of another type;
Has value on 0, No, empty text, an empty list, nothing and no wire; Only if on
and off, behind a switched-off stage with an Or else after it, with nothing
plugged into Value, with a Condition that is itself nothing, and with
Condition shown on two subgraph nodes beside a finished run. A value on a wire
is named in the caption, since the canvas does not paint it; a skipped node
shows today's Skipped state and a node that was not run shows no state.

The Idle outline page compares the previous outline (Before) with the quieter
current outline (After) on idle, hovered and selected nodes. The app and
gallery default to the shared subtle idle border; Before overrides only that
page's `nodeIdleOutline` role to retain the former strong-border comparison.

The app canvas and gallery use contrast-adjusted dark type colors.
The named palette keeps each hue and meets 3:1 against the node body;
colors already meeting the threshold remain unchanged. Unknown types keep their
stable hashed hue with contrast-adjusted lightness. The Pins and links page retains the previous
colors as a page-only Before; it cannot change app defaults or other gallery pages.

Node titles retain normal letter widths and end in an ellipsis when they do not
fit the space left by header marks. The typed `titleOverflow` default applies to
app canvases and node previews. Node titles and Node titles at content zoom
compare this current look with Previous squeezing in dark, using fitting,
long, renamed and minimized titles in the same production layout. Only those
gallery pages can select the previous look; it cannot change other pages or the
app. Title placement, available width and overview title painting are unchanged.
The canvas gallery loads its regular, semibold and italic faces before measuring
or painting, so a cold page and a return to a page use the same glyphs.

Subgraph names compares previous generated names with production ids as
written in the interior Inputs/Outputs panels and the collapsed occurrence.
The default gallery document uses production derivation without display-name
overrides for ids. Exact case, underscores, member suffixes, custom names and
uppercase unnamed output types pass through the real schema/scene builder.
Only the previous-name comparison stages historical labels as explicit names.

Editable workflow run states and Frozen run states compare the same six runtime
states and absent execution. Editable paint retains only running and failed
nodes; frozen paint retains every recorded state and its bottom label. Collapsed
instances aggregate occurrence severity and running progress before this
visibility filter. These gallery-only pages use the shared canvas presentation
API, not an adopted app-view policy, and draw the run state as the product's
bottom tab.

`packages/ui/test/canvas-gallery.spec.ts` compares each page in dark
in the same Linux Chromium job as the shared component screenshots, and
checks that no page scrolls sideways at 390px and that the column is centered.
Intentional paint changes include reviewed picture differences; token-only
moves preserve the pictures. `packages/canvas/src/tokens.ts` owns shared
semantic paint roles and the fixed `canvasPaintTokens` geometry. Existing
geometry exports are aliases consumed by both drawing and hit testing;
changing their source cannot leave an independent pointer target behind.

`pnpm check:canvas-literals` checks canvas source and every app source file
using the TypeScript AST. App paint operations are identified by their typed
2D context, including editor previews, offscreen contexts, memory graphs and
new painter helpers; unrelated DOM styles and data are not canvas paint.
Fixed paint colors, sizes, opacity, font sizes and dash arrays belong in the canvas token file,
not context assignments, drawing arguments or named geometry declarations.
Constant aliases, including imports, helper returns, array lookups and
array/object destructuring, do not hide literal paint values. Destructured
bindings follow their selected source values and defaults. Later variable
assignments and arguments passed to painter helpers are traced to the same
value sources, using declarations rather than identifier spelling. Collection
lookups inspect stored values, not data keys. Computed property names are
resolved before checking context writes. Native `CanvasPattern` results are
paint objects; image sources and repetition modes are not color literals.
Paint used to draw a pattern's tile is checked normally.
The check runs in fast CI and before the app production build. Coordinate
origins, count/unit arithmetic, normalized clamps and fully opaque context
resets are not designed dimensions; protocol and gesture policy remain outside
paint ownership. A measured hex-value label is text, not a paint color.

### Extension descriptors

Extensions never receive canvas, DOM, CSS, theme, app-store, socket, network,
or full-scene handles.

Future adornments use retained typed descriptors containing a namespaced
stable id, semantic token roles, an anchor, conservative bounds, one fixed
paint phase, bounded primitives, and at most one optional host-routed hit
action. The app-internal lens registry is not a general extension provider.

Every descriptor provider requires design review and declares enforceable
limits for descriptors per anchor and frame, path segments, text length, and
interactive regions. The host validates the limits, culls by declared bounds,
clips to the allowed anchor region, orders by phase and stable id, and resolves
actions through registered commands. A provider without approved numeric
limits or a conservative bounds function cannot register. Default descriptors
are non-interactive; descriptor data can name an action but cannot carry an
arbitrary callback.

### Performance methodology and budget

A wall-clock test requires elapsed time to be the property under test and a
bound derived from the slowest hosted runner with at least a threefold margin.

Performance comparisons use the same machine, Chromium build, display mode,
viewport, device scale, fixture, ports, worker count and environment on both
sides. Preserve measured distributions rather than a selected favorable sample.
Profiler evidence informs hot-path caching and algorithm changes. Nodes,
links, groups, overlays and minimap remain batched and cullable Canvas2D;
no per-node DOM may enter paint, pan or zoom paths.

Activity rows apply the shared data-rich surface language directly: separate
metadata fields, semantic badges and row markers, selectable message text,
keyboard-focusable overflow, and responsive reflow. The bottom-panel host
continues to own title, Clear, close, and resize chrome.

Library content applies the same language inside the existing left-dock host.
Packs, Templates, and Workflows expose source-specific empty/error copy,
selectable identity and provenance, semantic badges, and a selected-item detail
rail that collapses back into the row at narrow widths. The backend context is
always visible and distinguishes protocol and connection state without relying
on color alone. See [Library](library.md).

Subgraph-definition cleanup applies the same language without changing core
authority: named reachability badges, labelled impact facts, exact wrapping
identifiers and dependency names, focusable list overflow, and explicit empty
and unavailable states. The shared modal and action footer continue to own
dialog and destructive-action presentation.

Output inspection applies this language to read-only execution media. The rail
and modal use semantic surface, border, text, accent, success, warning, danger,
focus, spacing, radius, and control tokens. Preview imagery remains supporting
content: visible text carries backend, execution, runtime node, output,
descriptor, source, media, identity, and availability meaning. Long identities
wrap in metadata regions, while image stages and metadata tails scroll
independently at narrow widths and browser CSS zoom. See
[Output inspection](output-inspection.md).

App view validation and remote-choice failures use ProductNotice error feedback
beside their existing controls. Correcting a local value clears its validation
notice; a remote failure does not disable editing unrelated fields.

## Extension boundary

Extensions contribute namespaced serializable content and commands. The host
owns layout, breakpoints, tokens, focus order, ARIA wiring, transient-surface
placement, error boundaries, cleanup, and contribution ordering. Extension
DOM, CSS, class names, inline styles, themes, raw Canvas handles, app stores,
sockets, and unrestricted network handles are outside the contract.

Core surfaces use the same contract as extensions. A rich interaction that
the contract cannot express becomes a reviewed host primitive rather than an
escape hatch.

Extension management uses nested semantic groups for pack, category, and
contribution identity. Complete ids wrap instead of truncating. Text labels
distinguish deployment policy, user gates, registration, activity, missing
contributions, and activation failure; color and checkbox state only reinforce
those labels. Disabled controls reference a visible reason, diagnostic rows
retain severity and code, and stable list positions preserve keyboard focus
when a gate changes. The body owns contained scrolling and reachable tails at
narrow widths and browser CSS zoom.

## Extension asset editors

The specialized asset editor shell is parked in
[Extension asset editor shell](https://github.com/Kosinkadink/comfy-vibe-station/issues/1216). Generic
`WidgetView.editorUi` contributions still use bounded group, text, status
and action nodes through the Host UI renderer. The ordinary builtin asset
picker is independent and remains available.

## Font loading and captures

Bundled Noto faces use `font-display: swap` so site text does not wait for a
cold font transfer. Canvas startup still loads its measurement faces before
rendering. The shared browser capture fixture in `packages/e2e/visual.ts` waits
for `document.fonts.ready` and verifies the visible product font faces before
page, locator or golden-image captures. Failed font loads reject the capture;
screenshot baselines do not use fallback text.

## Desktop information

`ProductWindowChrome` reserves the native title-bar overlay area and the
macOS traffic-light inset (neither when the host passes `fullScreen`, since
full screen hides the window buttons), uses the shared 44px bar and palette,
and marks its empty background draggable while its contents remain
non-draggable. The shared toolbar does the same: its grid cells are
draggable and the controls inside them are not.
The host supplies the exact title and platform. Optional `qa` and `development`
flags add `ProductWindowIdentity` inside the bar. The visible Development label
has the full unpublished-project explanation in shared tooltip help. QA and development
labels stack at narrow widths instead of occupying the bottom-right toast
corner; the existing toast inset is unchanged. The gallery shows Windows,
Linux and macOS geometry;
native Electron control behavior is checked by the adopting Desktop application,
not the browser gallery.

The site wheel carries `desktop-chrome.js`, a DOM-only IIFE exposing
`DinksterDesktopChrome.install({title, platform, theme, qa?, development?})`,
and `desktop-chrome.json` (`dinkster.desktop-chrome/1`). The JSON supplies
scoped shared CSS with embedded Noto fonts plus token-derived native overlay
colors/height and macOS traffic-light position. The DOM bar and native overlay
both use `surface.frame`. `native.minimumWidth` supplies Linux, macOS (`darwin`)
and Windows (`win32`) widths from the three `toolbarMinimumWidth` layout tokens:
384, 464 and 520px. These include the shared narrow row's 360px with running activity and native
reservations; hosts with additional controls must measure that fuller row and
apply a greater minimum. The host applies the minimum to window construction
and resizing; CSS does not enforce a native window size. The installer reuses the first
`.dinkster-window-toolbar-host`, `.topbar`, `.dinkster-topbar` or direct body
header, preserving its children. On a shared toolbar it mounts identity inside
the toolbar grid; a host-managed toolbar leaves its component `qa` and
`development` flags unset so the installer alone owns those markings. The
artifact includes the canonical toolbar container rules, including the compact
metadata row. A host's reactive `data-service-kind="qa"` or `"custom"`
also supplies the identity at wide and compact widths without installer option
flags. Wide Custom text is omitted when the toolbar already has a full service
label; compact identity still carries the service kind. Without an application
bar it prepends `ProductWindowChrome`.
If the app later creates or replaces its bar, the installer moves its markings there and removes its own
fallback; removing the app bar restores the fallback. Reinstallation disconnects
the prior observer and replaces only its own markings/fallback. The host inserts
the supplied CSS and runs the
installer after document load, using its existing isolated renderer boundary.
The bundle has an embedded symbol, no network imports, no Node/Electron API and
no preload bridge. Content styles and the page's CSP remain host-owned. Both
files are hashed by the site manifest and required by the wheel packager.

`ProductWindowToolbar` composes the same native geometry with brand, search and
actions slots, an optional service label and QA/development identity, and an
optional rightmost account slot separate from actions. It has a fixed 44px
height and 32px controls. Wordmarks and avatars retain their drawn dimensions;
the site account trigger is a borderless, unpadded 32px circle. The 2px focus
outline and 2px offset fit inside the bar's 6px vertical clearance.
Below the fixed 940px available-content `toolbarExpandedRowWidth`, a container
query compacts `ProductWindowAction` labels to icons. This boundary holds across
execution, account and project-name changes. In the expanded row Search takes
spare grid width and gives it back first. Search keeps an unfilled outline, is
capped at the 480px `toolbarSearchMaxWidth`, and centers on the window when the
surrounding controls leave room; otherwise it stays within its available grid
slot. The app-menu button uses the D symbol alone at every width, with no
chevron, not a wordmark or a three-line menu icon. Its accessible name is
unchanged. Off macOS it is centred over the 54px `iconBarWidth` column of the
editor's left icon bar, which spans the frame strip up to the first panel, and
the next control in the brand slot starts at that column's edge, where the
panels start. On macOS the editor moves it to the top
of the left icon bar, below the bar's row, and the project follows the window
buttons; while the left bar is hidden it returns to the bar after the window
buttons. The editor reads the platform from the bar's `data-platform`, which
Desktop sets.
The brand slot may follow it with `ProductProjectMenu`: a folder, the project's
name and a chevron at every width. The chevron uses the muted text color at rest
and the normal color on hover, keyboard focus and while the menu is open. The name shows at most 160px and shortens to 64px
before anything else in the slot gives way, ending in an ellipsis; the full
name is the trigger's accessible name and tooltip. Its menu lists the current
project checked, up to 8 other projects in the order given, each with an
open-in-window action shown on hover and keyboard focus, then All projects and
New project; it opens at once and the other projects fill in when they arrive,
or one muted line says they could not be loaded. Service and development become a single
bold warning-colored marking after actions, before the account slot: QA, Custom,
Dev, QA Dev or Custom Dev. `serviceKind` supplies the stable QA/custom meaning
independently of the localized full `service` label. Full words remain in the
marking's title and accessible name. The marking does not wrap, clip or hide. Native reservations therefore reduce
available space before the breakpoint is evaluated. Actions retain their full
accessible name and title. An optional `shortcut` shows a keyboard hint beside
the expanded action label; compact mode hides the hint but retains it in the
button's title and accessible description without changing its action name.
Changing or removing the shortcut updates both presentations. The hint is
informational: the caller still owns shortcut registration and activation.
An optional `labelContent` replaces the expanded visible label. The required
string `label` still owns the accessible name and title; rich content must be
non-interactive. Compact mode clips action content and shows the action's icon
without changing activation or menu ownership, except for the app-menu brand
slot, which retains its D symbol at every width. Pending toolbar
actions retain their exact non-pending width and shared disabled/focus behavior.
The spinner replaces the compact icon, the leading icon in an expanded rich
label, or the app-menu D symbol.
For a text-only expanded label, it replaces the drawn text at the center while
the label continues to supply the accessible name. No other control moves when
an action becomes pending. Ordinary ProductButton presentation is unchanged.
The actions slot also accepts a render function receiving a reactive `narrow`
accessor. It switches below the fixed 406px available-content token
`toolbarFullRowWidth`, after native reservations, independently of account or
execution state; 406px is the widest gallery row's measured need with the
project in the brand slot and no account. The layout menu then holds the left, bottom and right panel
switches together, followed by left bar, status bar and Reset layout. In the full
row the three panel switches stay in the bar and are not repeated in the menu.
`ProductMenuItem.checked` draws the shared checkmark and exposes
`menuitemcheckbox` with `aria-checked`; checkbox and ordinary items share keyboard
navigation and dismissal. The host owns visibility and commands in either place.
Compact and narrow brand triggers show the bundled 22px color D symbol inside
32px controls, with the accessible name Dinkster menu. Toolbar icon buttons are
unboxed at rest; hover and pressed use shared interaction fills. Cancel run
retains its coral outline. Collaboration uses the two-person Users icon and
comes before the layout menu and the panel switches, which then sit next to the
window buttons on every platform.
`ProductMenu.triggerName` separates the accessible trigger name from its drawn
label and menu name when needed.

`ProductSignInControl` starts sign-in through its host callback. Every row uses
a 28px outlined circle with a person icon inside the same 32px trigger, with
Sign in as its tooltip and accessible name and no drawn text. Pending retains
the trigger and focus, replaces the person icon with the shared spinner, and
exposes Signing in as its
accessible name and tooltip. It remains operable: its menu offers Open the
sign-in page only when the host holds a local authorization URL callback, then
Cancel sign-in. Changing pending state closes the menu. A host-provided
`unavailableReason` instead opens an informational menu without starting sign-in.
The host supplies authoritative account availability and owns all network,
start/cancel/popup and error handling. ProductButton pending activation remains
unchanged. Signed-in account triggers use the shared 28px filled avatar in this
toolbar, with existing name/email/person fallbacks. With `rail`, both account
controls draw the same circle in a side bar, as the app's left bar does above
Settings, and their menus open beside the trigger with bottom edges aligned.
The signed-out rail trigger is named Account menu. Only selecting Sign in
from that menu starts authentication.

The gallery's Window toolbar page demonstrates plain menu and rich brand
presentations across production and QA/custom services, all three platforms,
both app themes and idle/running/pending states. Supply an icon-bearing brand
menu or action and the fixed QA/custom service labels;
arbitrary environment names are outside this toolbar contract. These are shared
patterns, not app adoption or OS-input acceptance.

`ProductAbout` renders the bundled theme-specific wordmark, product title and
version with shared typography and spacing. Hosts use the dark wordmark;
`title` carries the host's identity, including QA markings.
`ProductStringsProvider` can replace the Version label. The component adds no
controls, navigation or network activity. The gallery's Desktop information
page shows the dark appearance and the QA title at narrow widths.

## Account site assets

`packages/site` builds the SolidJS account and authorization views on
`@dinkster/ui`, with no site-owned stylesheet or controls. The account service
owns API calls, navigation state and show-once secret lifetime; the view accepts
its bound screen model and exposes fields through `data-account-field`. Field
IDs and labels remain owned by `ProductField`. The service supplies the person's
name and email to the account menu. The renderer owns changed-field disabling;
controller callbacks update service state without rewriting button attributes.
Rejected changes remain retryable, and only a successful save advances the saved
baseline. Same-screen responses reconcile the existing controls, so a focused
Save remains focused through refusal or success. After success it is announced
as unavailable until focus leaves, then becomes natively disabled. Conditional
fields and token-history membership update with the service model.
Dismissing a toast or error updates the service-owned message state.
The service calls the view's `clear()` on pagehide alongside clearing its secret
variables; this removes secret DOM before a restored page is rendered.
The service model selects `layout: 'card'` for standalone sign-in, create-account
and reset flows. These render `ProductAuthCard` with no top bar. Blocks stay in
service-provided order: the sign-in form, separator, GitHub, then Google.
Provider blocks use `ProductProviderButton` with bundled logos and remain hidden
when that provider is not configured. Optional `screen.footer: { text, action }`
places the sign-in create-account prompt and outline action below the card.

Account pages use the shared Account shell. A `{ t: 'section', text, blocks }`
block maps to `ProductSection`; `{ t: 'panel', blocks }` groups facts or fields
inside one `ProductPanel`. The service declares these groups rather than the
renderer guessing them from headings. Nested fields retain `data-account-field`,
changed-field Save disabling, conditional visibility and same-screen focus.
Fact chips use `ProductStatusPill`; optional `tone` is `good`, `warning`,
`problem` or `neutral` (the default), independent of translated status text.

Optional `AccountModel.pictureSrc: string | null` passes the service-owned avatar
URL to `ProductAccountMenu`. Its existing same-origin HTTP(S) check and absent
or failed-picture initial fallback remain authoritative; no avatar setter or
upload control is supplied. The service owns any approved image proxy.

Authorization uses the same centered `ProductAuthCard`, retaining a native POST
form with the signed consent token and explicit approve/deny submitter values.

`pnpm --filter @dinkster/site build` creates the account, authorization and
portable Desktop About templates, renderer modules, one shared stylesheet,
bundled fonts and a SHA-256 file manifest. `about.html` uses relative local
assets and a self-only CSP with no network connection permission or inline
styles/scripts. Desktop supplies `title` and `version` as URL query parameters;
they render as text through `ProductAbout`. The view follows the OS color
scheme, including changes while open, and reports only the no-send
`desktop-about` route event. The existing wheel carries these files under
`static/site/`; consumers retain that directory structure.
Each template preloads its renderer and transitive static imports from Vite's
build manifest so controller imports do not add serial discovery round trips.
The build manifest itself is not distributed.
`scripts/build_release.py` includes these under `static/site/` in the existing
frontend wheel, covered by its version and wheel hash; its command-line build
runs the source design-system and raw-control checks before packaging. Template
configuration placeholders must be HTML-attribute escaped by the service. No
Node tooling is required by the Python consumer. The renderer reports only
fixed route/timing events through the shared no-send reporting function.

### One-response callback page

`callback.html` is a static rendering of `ProductAuthCard` and `ProductLink`.
It embeds the shared stylesheet, bundled Noto faces and color wordmark, with no
scripts or follow-up asset requests. A loopback listener may close immediately
after its response. The return-to-Dinkster link is optional: when there is no
safe app destination, remove the whole anchor containing the
`__CALLBACK_RETURN_URL__` destination slot before binding slots. Do not
substitute an empty destination or a placeholder link.

The `dinkster.site/1` manifest hashes the unbound template in `files` and provides
`callback.template`, `callback.csp`, `callback.textSlots` and
`callback.destinationSlot`. The existing frontend wheel version and SHA-256
identify the distribution. The wheel packager requires the callback template and
checks its manifest slots, digest and exact embedded-style CSP before producing
a release. Consumers also verify the template hash before binding values.

Replace all slots simultaneously in one pass (not repeated replacements):

- `__CALLBACK_HEADING__`: heading, accessible card label and document title.
- `__CALLBACK_MESSAGE__`: terminal outcome, as plain text.
- `__CALLBACK_RETURN_LABEL__`: link label, normally "Return to Dinkster".
- `__CALLBACK_RETURN_URL__`: destination in a double-quoted `href` attribute.

HTML-escape every value, including both quote characters, `&`, `<` and `>`.
Text slots never accept markup or a URL. Slot-like text inside a supplied value
stays literal. The engine must validate and capture the originating HTTP(S) app
root before starting authorization, without credentials, query or fragment, then
attribute-escape it for the destination slot. The provider's `flow.redirect` is
the callback endpoint, not the app return destination. Escaping alone does not
validate a destination; do not bind untrusted provider URLs to this slot.

Serve as UTF-8 HTML with `Cache-Control: no-store`, `X-Content-Type-Options:
nosniff` and `Referrer-Policy: no-referrer`. Use the manifest's exact CSP as a
response header, optionally adding `frame-ancestors 'none'` there (not supported
in a meta policy). The same CSP is embedded before content: deny by default,
only the exact stylesheet SHA-256 allowed, `data:` images/fonts, no base URL or
form submission. It permits no scripts, connections, external assets or inline
style attributes. Binding the slots does not change the stylesheet hash. Do not
add a service policy that permits extra sources or substitute style content.

## Replacement rule

Dinkster is unreleased. A redesigned surface deletes the superseded UI, styles,
exports, tests, docs, and contribution path in the same change. There are no
deprecation windows, shims, adapters, feature-flagged dual paths, or migration
periods for superseded frontend APIs. Internal work coordinates by sequencing
against the new contract.

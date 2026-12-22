# Shared UI and layout

[Documentation](../README.md) / Features

This guide describes shared typography, controls, tabs, dialogs, scrolling and
responsive layout, with checks for layout and interaction.

Use these representative **CSS viewports** for manual layout checks. Automated
regressions concentrate on layout breakpoints and constrained viewports, as
described under [automated coverage](#automated-regression-coverage).
Test physical-device behavior separately; display scaling and browser chrome
affect the available viewport.

| Layout | Viewport |
| --- | --- |
| Small phone | 320 × 568 |
| iPhone portrait / landscape | 393 × 852 / 852 × 393 |
| Short landscape / reduced height | 568 × 320 / 393 × 400 |
| OnePlus Open, folded | 412 × 915 |
| OnePlus Open, unfolded / rotated | 832 × 906 / 906 × 832 |
| iPad mini, portrait / landscape | 744 × 1133 / 1133 × 744 |
| iPad, portrait / landscape | 820 × 1180 / 1180 × 820 |
| Large tablet | 1024 × 1366 |
| Desktop | 1440 × 900 |
| Intermediate widths | 561 × 700 / 640 × 700 / 641 × 700 |

## Contents

- [Layout contract](#layout-contract)
- [Notifications](#notifications)
- [Startup status](#startup-status)
- [Typography](#typography)
- [Panel content](#panel-content)
- [Appearance and colors](#appearance-and-colors)
- [Shared controls](#shared-controls)
- [Automated regression coverage](#automated-regression-coverage)
- [Route-validation regression checks](#route-validation-regression-checks)
- [Plate-modal regression checks](#plate-modal-regression-checks)

## Layout contract

- `core/ui/viewport.ts` observes the visual viewport once for the application.
  CSS handles ordinary resizing; visual-viewport differences account for keyboard
  occlusion and panning. Pinch zoom does not trigger a reflow that defeats magnification.
- `core/ui/viewport.css` defines the visible rectangle, safe-area bounds and touch
  minimum. The shell, search, recommendations and dialogs share these bounds.
  Map panels use their containing workspace's actual available size.
- At widths up to 880px, the logo becomes a 44px icon. Between 601px and 880px,
  the route heading aligns with it, with 12px gaps before both inputs. Each row
  allocates its own remaining space so its controls cannot widen another row. The
  logo, search and Settings share one row even on narrow phones. About and the FAA
  data cycle selector live in Settings on every screen size; “Default · Latest”
  restores automatic cycle selection. Toolbar heights are shared variables,
  so overlay bounds do not duplicate guessed offsets for each device.
- The compact About popup remains in Settings. Its **Features and getting started**
  link opens the separate [public product page](product-discovery.md) in another tab.
- At widths up to 600px and heights of at least 400px, the route editor gets its
  own full-width row. Advise, Fit and warnings sit below it. The Route heading opens
  a menu with copying, supported sharing actions and Clear Route. Layout uses CSS
  viewport size, covering ordinary phone widths and folded cover screens. Short landscape windows
  keep one row to preserve map space. The Route menu stays outside the scrolling
  editor, and resizing preserves an in-progress edit.
- Feature cards keep the identifier, append action and close control outside one
  scrollable body. Metadata, tabs and details remain reachable even in short windows.
  Short detail panels start at the bottom of the NavLog handle's full touch
  target. On maps up to 300 px tall, tabbed navigation cards omit the feature
  type above the tabs to leave room for the scrollable content.
  An unstowed feature-details card marks its map point with an open-center crosshair;
  every selected entity's identifier stays visible beside it. Stowing or closing the card
  removes this focus marker. See [NavData](../../src/layers/navdata/README.md#interaction-efficiency).
  Layers likewise has one scrollable body. Short maps arrange zoom controls horizontally.
  Map Display groups the METAR/TAF and advisory switches under **AWC Weather**;
  advisory, Progs, radar, PIREP, cloud, icing and wind controls use seven content tabs in two rows inside its left toolbox.
- The workspace clips sliding panels without becoming a scroll container. Panel
  bodies own scrolling; focusing or closing a panel must not shift the map frame.
- Map chrome has one isolated stacking context below the search and route toolbars
  and their menus. Crosshairs and ruler grips stay below panels/controls. Open
  nearby-feature and Map Display menus clear panel bodies and presented edge tabs
  (menu level 17, bodies through 14, presented tabs 16); otherwise choices can be
  visible but unclickable where a menu overlaps details. Focused edge panels still
  come forward within the panel band. Full-screen/modal surfaces use the browser's
  top layer. Map drawing bands are owned by the [architecture guide](../architecture/overview.md#map-rendering-stack).
- Chart/MBTiles status, GPS, Terrain, Glide and AWC Weather retain their compact contents and tuck away
  off the left edge. Clicking or tapping a tab toggles its panel open or closed, on
  desktop and touch devices alike. Moving across the map or hovering another tab
  never changes the open state. Opening another tab switches panels, and Escape
  closes the active panel for keyboard users. Hidden controls leave the tab order while
  GPS tracking, terrain rendering and selected altitude continue unchanged. The
  Glide tab sits directly above AWC Weather, which sits directly above Terrain. Glide retains
  its ratio, start altitude and active coverage while stowed. Completed Glide ranges
  remain cached while panning, rotating or zooming, including zoomed-out overviews. Weather retains its
  time selection, filters and active map weather while stowed. Its Advisories, Progs, Radar, PIREP, Cloud, Icing and Winds content tabs
  share core's keyboard navigation and retain selection while stowed. One weather
  timeline above the content tabs combines recent radar observations and forecasts
  while preserving the selected time across all seven tabs.
  The selector uses two fixed rows (four and three products) with core's compact sizing. Enabled-product
  dots remain distinct from the selected tab. The bottom-anchored toolbox grows
  upward by 36px (656px preferred height), capped by available map height. Active
  wind barbs, radar and Progs remain over the selected shaded forecast when switching tabs.
  These toolboxes scroll within the available map height in short landscape windows. Edge tabs
  retain 44px touch targets without adding headers to the panels.
  When the map container is at most 300px tall, the bottom tab stack uses a second
  column 48px inward. AWC remains above Terrain, and the top/bottom stacks cannot
  cover each other's touch targets. Panel widths account for that inset.
- The experimental AHRS toolbox also opens from the left edge. The simulator
  display stows immediately. Stowing a device session asks for confirmation and
  pauses display updates. Calibration and
  estimation still receive every IMU sample. Stop ends the session. Full screen
  preserves calibration, selected leg and instrument state. See the
  [AHRS lifecycle](../../src/layers/ahrs/README.md#integration).
- A right-click, or a stationary long press on touch screens, queries a small map
  radius and opens a nearby-feature chooser when airport, navaid or fix points
  overlap. Ordinary clicks select the foremost rendered point directly, including
  inside a TFR. Where no point is hit, a left click or tap in an area opens **TFR Details** in the
  right-side panel, listing overlapping restrictions without map labels.
  Empty-space context gestures open a temporary GPS waypoint with coordinates and
  terrain elevation, without editing the route. When a plugin contributes actions,
  the shared map menu combines them with nearby features or that coordinate waypoint.
  If the details panel is sliding closed, its closing animation can finish
  without dismissing a newly opened map menu.
  **Inspect TFRs** appears inside a published area while the NOTAM plugin is enabled
  and opens the same panel; context gestures never open it directly. TFR details
  have no dedicated edge tab; a map selection or that menu action reopens them.
  **Show glide range** selects a temporary planning point, enables Glide coverage
  and opens its altitude control. A labeled pin and dashed teal outline distinguish
  it from the solid teal ownship ring; the panel and menu can clear the selection.
  This action works without a route or GPS. Plate actions apply inside the current plate footprint. **Inspect weather** applies
  while AWC weather is enabled and available at the point, including with its toolbox stowed; ordinary
  taps on a PIREP circle open the temporary **PIREP in View** list; other weather
  uses the context action. The list follows the viewport and active report filters,
  using core DetailPanel and typography. Closing it preserves the enabled overlay. Releasing a long press cannot activate a newly opened
  menu item. A map press and an open menu hold the automatic GPS camera; live GPS
  data still updates. Deliberate camera movement dismisses the menu, while automatic
  GPS movement cannot dismiss it. Keyboard arrows/Home/End select
  its actions. Plugins retain ownership of the commands and revoke them on unload.
- Map handles and sliders can opt into a 44px touch minimum, including on tablets
  with a mouse or trackpad. Shared controls keep their chosen height on touch
  devices. Text-entry controls use 16px on those devices. MapLibre CSS is
  imported in a lower-priority cascade layer; lazy loading cannot override app controls.
- Map and PDF ResizeObservers preserve the mounted view through rotation and folding.
  PDF fitting fills the available width at 100% zoom, allows vertical scrolling,
  limits canvas memory, and preserves explicit zoom.

## Settings

Settings tabs appear in this order: **General**, **Offline**, **Plugins**,
**Notifications**. General contains appearance, FAA data cycle, app updates, About,
and **Advanced**. Offline groups regional downloads with app
storage controls. The selected tab persists across closing and reloading; switching
tabs leaves downloads running. The tab rail scrolls on narrow screens and supports
arrow-key navigation.

**General → Advanced** places **Position source** above **Delete all local data**.
The default is **Device GPS**. Choosing [X-Plane (localhost)](../development/local-development.md#x-plane-11-bridge)
shows connection status and setup instructions. The header keeps **SIM** visible
while the simulator is selected, including when the GPS panel is closed or the
bridge is offline.

Settings uses a single B612 hierarchy: a 24px dialog title, 18px bold section
headings, 16px bold subsection/group titles, 15px body text and actions, and 14px
supporting text and tabs. Text-entry fields retain the shared 16px minimum.
Appearance and FAA data cycle use the same group-title treatment. Advanced is a
section disclosure with subordinate source and reset headings. Sentence case and natural
letter spacing apply throughout, apart from the small ZLayer brand eyebrow.

General, Plugins and Notifications do not initialize regional downloads. Offline
starts that work only on its first visit, after the dialog can paint, and retains
its controller thereafter. Its content remains visible while storage estimates
and saved-file checks run, with local status messages and disabled mutations.

## Notifications

Workspace status bubbles (offline, FAA cycle/feed issues, saved-download health,
navigation availability, chart-cache failures, map errors and workspace connection
failures) dismiss when their body is clicked or tapped. The body is a native button
with keyboard activation. Titles use 15px bold text, messages use 14px prose
and **Tap to dismiss** uses muted 12px text. Retry and reload are separate
regular controls (15px text, 44px minimum height). Using an action does not
mark the notice as dismissed.

Dismiss buttons expose the notice title as their accessible name and the message
as their description, including the available version and reload guidance for app
updates. Keyboard and screen-reader users can read the notice before dismissing it.

**Settings → Notifications** lists all active notices, including dismissed ones,
with the same recovery actions. Dismissal only hides the bubble; it never marks a
condition resolved or changes data availability. An unchanged notice stays hidden
through rerenders and repeated tile failures. Changed notices and conditions that
resolve and recur appear again. Resolved notices leave the list. Dismissals are
session-only and reset on reload; Notifications is a current-status view, not a
persistent event history. The Settings tab rail scrolls on narrow screens.

Map tile request warnings resolve after successful tile loading leaves no failed
tiles in that source's current demand, removing both the bubble and its
Notifications entry. A source becoming idle does not prove recovery: MapLibre also
considers failed requests settled. Discarding old tiles while an outage continues
does not reset dismissal. Recovery clears only matching request warnings,
preserving unrelated chart, storage, integrity and rendering errors.
Each map source retains one request warning, independent of individual tile URLs;
the tracker holds weak references to outstanding tiles without retaining their
data or an error-message history. Retired tiles are pruned even when MapLibre caches
them without an abort event, and tile identity survives world-wrap changes.
Removing a source retires its request warning and tile tracking before a replacement
can reuse that source ID. Ordinary metadata updates do not clear failed tiles.
This applies to every map source, including VFR/IFR charts. Whole-file chart
requests additionally resolve through verified archive-read status from the service
worker, keyed by the complete URL including content identity. Pending requests are
retained independently behind one dismissible request bubble: recovery of one source
cannot hide another failure, and dismissal lasts until the request condition ends.

Background imagery failures use plain language explaining that saved charts and
navigation remain usable, without provider URLs, internal source names or raw
fetch errors. Classification and recovery still use the original error and source
identity, so known-offline misses stay covered by the Offline notice. A chart-cache
startup failure says that charts could not open and offers retry/reopen guidance;
it does not ask users to understand service workers or MBTiles. Storage and
integrity failures retain their separate actionable notices.

App-update bubbles likewise dismiss through their body or **Later**. Available
updates remain in Notifications and General's App updates section; update dismissal
keeps its existing per-release lifecycle. Blocking startup/map failures and inline
feature validation keep their own recovery UI.

## Startup status

The splash shows Workspace, the requested map layers and Map. The progress
bar counts finished steps once the workspace is known. NavData, a saved
route, an on-map approach, selected charts, terrain and obstructions appear
only when needed. Empty routes and layers with no work at this scale add no
rows. Plugin names come from their registrations. Activation failures remain
visible, and **Limited data** or **Unavailable** lets startup finish.

Weather overlays and restored airport reports start when the workspace opens.
Their progress and errors appear in the Weather toolbox or report cards. The
[launch sequence](../architecture/workspace-startup.md) covers the first map
render, responsive frames, early entry and offline recovery. Later refreshes
cannot bring the splash back.

## Typography

| Role | Treatment |
| --- | --- |
| Application UI and map attribution | Locally bundled B612, regular 400 / bold 700; synthesis disabled; native controls inherit the UI font |
| UI headings and titles | Natural B612 spacing (`letter-spacing: normal`), shared by `h1`–`h6`; no negative tracking |
| Raw TAF and Morse | Shared system monospace stack; preserve report spacing and letter groups |
| Map identifiers, terrain and GPS projection labels | Bundled Noto Sans Bold glyphs; preserve sizes and halos |
| Compact metadata and badges | 11 px minimum in application CSS; a design choice, not an accessibility-standard minimum |
| Compact toolbox titles | 13 px bold, natural spacing; shared by GPS, Terrain, Glide, AWC Weather and AHRS |
| Dense controls and data | 12 px labels, actions, tabs and compact guidance; 11 px metadata; 14 px emphasized values and report prose |
| Airport Info/Plates section headings | 12 px bold, sentence case; source acronyms such as METAR and TAF retain their spelling |
| Explanatory prose | Default 14 px, line height 1.6–1.7; compact toolboxes use 12 px with 1.5 line height |
| Touch text-entry fields | 16 px minimum; terrain altitude input remains 18 px |
| Long airport and procedure names | Wrap without discarding identifying suffixes; search names use the full width below the identifier/category row |

Core's `--ui-text-meta`, `--ui-text-compact`, `--ui-text-title` and `--ui-text-body`
tokens own this compact scale. `--ui-text-action` and `--ui-text-large` provide
15px actions and 16px fields and group headings. `ui-toolbox` in `src/core/ui/toolbox.css` provides
the shared 8px × 10px inset, panel surface, border and 1.5 reading rhythm;
`ui-toolbox-title` and `ui-section-title` distinguish headings from metadata.
Plugins retain widths, scrolling, report layouts, status colors and instrument
geometry. Use 8px between control groups and 4px between related tab rows.
The feature identifier stays prominent at 24px; coordinate titles use 22px.
Settings retains its larger dialog hierarchy above. NavLog and ruler captions
follow the 11px metadata minimum. Fullscreen AHRS keeps 14px supporting prose
and its specialized instrument scaling. Touch text-entry minimums still apply.
Map notices sit below the NavLog handle and zoom controls. On phones, the left
map toolboxes also clear the handle so an expanded chart-status tab remains reachable.

Use the shared font stacks and `--text-muted` for secondary labels, with explicit
placeholder color and opacity. `src/core/ui/styles.css` owns the shared heading
spacing rule; panel and dialog styles should inherit it rather than tighten titles
individually. Panel headings, field labels and supporting copy use sentence case
and natural spacing. Published acronyms and category badges retain their spelling;
TAF categories must expand with letter spacing. Layer descriptions wrap without
tight identifier tracking.
Map glyphs cover current identifier/numeric labels; arbitrary place names require
additional ranges (see [map fonts](../../public/fonts/README.md)). FAA chart and PDF
text remains publisher-supplied and readable through the existing zoom controls.

Check long names, all four TAF categories, cached weather, gusts/runways, expanded
fix controls, regional downloads, About, recommendations and both terrain modes:

- Review 1280×900 and 320×740, plus 640×450 at device scale 2 to emulate the layout
  and raster size of a 1280×900 window at 200% zoom. This is not native browser zoom.
- Repeat narrow/enlarged layouts with line height 1.5, letter spacing 0.12em,
  word spacing 0.16em and paragraph spacing 2em, following the
  [W3C text-spacing check](https://www.w3.org/WAI/WCAG22/Understanding/text-spacing.html).
- Measure text contrast against composited backgrounds using the
  [W3C contrast calculation](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html)
  and inspect screenshots over actual map overlays. Ancestor colors alone do not
  establish contrast over every chart, gradient, hover state or backdrop.
- Compact status badges may ellipsize and closed native selects may shorten text;
  full chart/cycle choices must remain available in their controls. Scrollable
  editors and panels must keep their content reachable.

Apply these checks to all controls, including AHRS and reset flows. They do not
establish full WCAG conformance by themselves.
Physical iOS/Android rasterization, native selects and OS accessibility text
settings still require device checks.

## Panel content

Core's `src/core/ui/panel-content.css` owns the ordinary content hierarchy inside
side panels, toolboxes and compact menus. Choose a role by what the element does;
do not copy its font size, weight, line height or muted color into a plugin rule.
Use the native heading, label, table or disclosure element for its semantics.
Disclosure sizing and states live with the [shared controls](#shared-controls).

| Shared class | Use |
| --- | --- |
| `ui-panel-content` | Compact 12px / 1.5 content baseline when the host is not already a toolbox or feature card |
| `ui-panel-title`, `ui-toolbox-title` | 13px bold panel or item title |
| `ui-section-title` | 12px bold section heading, primary text color |
| `ui-note` | 12px supporting guidance, source status or empty state |
| `ui-meta` | 11px timestamps, units, counts and secondary descriptions |
| `ui-prose` | 14px / 1.6 report reading, including interpreted NOTAMs |
| `ui-field` | 12px label above a native control, with 4px separation |
| `ui-section`, `ui-section--divided` | 12px section separation, 8px below its heading; optional top divider |
| `ui-item-copy` | Wrapping 13px bold identity and 11px supporting description, separated by 2px |
| `ui-data-table` | 12px data, 11px column labels, aligned numbers and restrained row dividers |
| `ui-badge` | Compact 11px status badge; the feature supplies meaningful status colors |
| `ui-disclosure` | Regular summary with a 44px minimum, bold 16px label, keyboard focus and 8px separation from expanded content |
| `ui-disclosure--compact` | Compact summary with a 32px minimum, 12px label, 4px vertical padding and 4px separation from expanded content |

Use 4px for related content, 8px between groups and 12px between sections, via the
shared spacing tokens. Keep descriptions and identifying names able to wrap.
Empty states use the same compact inset as other content instead of reserving a
large blank card. Choose the [shared control size](#shared-controls) for each
panel. Use regular targets for full-size interactive list rows.
Runway numbers stay with their headings, while the Best Wind badge can wrap below
that pair so ordinary phone layouts can show both wind components. The table's
local scroller still handles longer content and enlarged text.
Runway components and NavLog reuse `core/ui/wind-arrow.tsx` for the same SVG
directions. Each view owns its compact sizing, accessible labels and component
colors; tailwind remains amber and headwind blue-gray.

These roles are used by airport weather and runway details, nearby navaids,
plate lists, NOTAM controls, AHRS setup/recordings, Glide and AWC disclosures,
route recommendations, Map Display and the map feature chooser. Plugins retain
content order, column widths, scrolling, semantic colors and specialist report
layouts. Use the shared type tokens when a specialist layout needs its own
selector, such as NOTAM minima or an instrument readout. Instrument faces, raw
report spacing, prominent feature identifiers and the larger Settings/dialog
hierarchy remain separate roles; compactness should not flatten their hierarchy.

## Appearance and colors

Settings → General → Appearance offers **Light** and **Dark** with native radio
controls, B612, sentence-case 15 px labels and 44 px minimum targets. Dark is the
default, including for existing installations and invalid/unavailable saved choices.
The versioned host UI record `appearance` saves in the action; a denied write still
changes the current session. Startup applies the choice before React mounts, and
storage events synchronize open windows. Full local-data reset removes the choice.
Changing appearance updates CSS and browser chrome without recreating the map,
reloading data, or disturbing open panels, route edits or camera state.

Both themes use opaque surfaces to separate controls from the chart. Use
`--surface-toolbar` for toolbars and dialog headers, `--surface-panel` or
`--surface-dialog` for reading areas, and `--surface-raised` for fields and data
rows. In light mode the toolbar is gray and fields are nearly white. Dark mode
steps from graphite to lighter slate. Use steel blue for selections and links,
teal for primary actions and enabled switches. The route editor keeps matching
opaque covers on its overflow shadows so only scrollable edges cast a shadow.

`tools/theme/palette.ts` owns both themes. Main surfaces and controls pair dark
and light values where their visual hierarchy or text polarity changes.
`tools/theme/color.ts` derives the other light tones in OKLab, reducing chroma
to fit sRGB. Light shadows use less opacity. Modal scrims and fixed colors stay
unchanged. Native fields inherit the active color scheme.

Use named roles in feature CSS. Hex suffixes identify legacy shades. Run
`npm run theme:generate` after editing the palette and include the generated
`tokens.css` and light wordmark. `npm run check` checks both for stale output.
The generated CSS also styles standalone fixtures, lazy plugins, the public
About page and the info server status page.

Source charts, PDFs/paper, map geometry/halos, weather/terrain scales and their
legend fills, and AHRS instrument faces keep their established colors.
Brand cyan stays fixed. The icon retains its dark tile; the light wordmark's ink is
generated from primary text and the original SVG, and is included in the offline shell.
Supporting controls and report text adapt; flight-category text keeps its hue
family. Navigation category glyph ink on light panels mixes its identity color
with primary text. These are UI modes, not a recoloring of aviation source content.

Palette tests enforce 4.5:1 for opaque light text/surface pairs and 7:1 for
primary panel text in both modes. They also check buttons, switches, selected
controls and focus rings. Browser checks cover switching, keyboard access,
cross-window synchronization, reload, denied storage, and narrow settings layout.
These checks do not establish contrast for every gradient, chart overlap or
physical device. The earlier [color-system proposal](../product/color-system-plan.md)
retains its unimplemented category/action consolidation and broader visual audit.

## Shared controls

`core/ui/styles.css` is the shared UI entry: typography, native font inheritance,
viewport/touch tokens, scrolling and `core/ui/controls.css`. The application imports
it once through `src/styles.css`; standalone UI fixtures import it directly when
they do not load the application stylesheet. The shell owns workspace layout.

Use `ui-button` on native action buttons and `ui-input` on text/search/number inputs,
selects and textareas. Native fields inherit the active light/dark color scheme so
WebKit's select surface stays readable with the shared text. Core owns their border,
background, padding, typography,
hover, keyboard focus and disabled treatment. Keep native attributes, refs, labels
and event handlers with the feature; these classes add no JavaScript or wrapper DOM.

Use `ui-progress` on a native `<progress>` element for determinate or indeterminate
work, with an accessible label and product-owned `value`, `max` and `aria-valuetext`.
Startup and AWC forecast preparation share its compact track and fill styling.

```tsx
<label>Heading
  <input className="ui-input" type="number" value={heading} onChange={onHeadingChange} />
</label>
<button className="ui-button ui-button--primary" type="submit" disabled={busy}>Save</button>
```

Choose the size independently of emphasis and state. Regular is the default.
For compact controls, add the modifier to the base class or pass `size="compact"`
to `TabList`. Each size sets minimum height, padding and typography together in
`core/ui/controls.css`. The heights use `--ui-control-height` and
`--ui-control-height-compact` on both mouse and touch devices. Allow controls to
grow when labels wrap or the user enlarges text.

Both sizes use B612 with natural spacing and casing. Regular controls use 1.4
line height. Compact controls use the panel line height of 1.5. Text has weight
400 unless marked bold (700). Primary actions are bold in either size.
Padding below is vertical / horizontal, in pixels.

| Control | Regular · 44px | Compact · 32px |
| --- | --- | --- |
| Button | `ui-button` · 15px, 8 / 12 | `ui-button--compact` · 12px, 5 / 8 |
| Input or select | `ui-input` · 16px, 9 / 10 | `ui-input--compact` · 14px (16px on touch), 3 / 6 |
| Content tabs | `TabList` · bold 14px, 8 / 12 | `size="compact"` · bold 12px, 5 / 4 |
| Disclosure summary | `ui-disclosure` · bold 16px, 6 / 0 | `ui-disclosure--compact` · 12px, 4 / 0 |
| Standalone switch | `ui-switch` · 15px, 8 / 4 | `ui-switch--compact` · 12px, 4 / 4 |

Settings uses regular controls. The AWC toolbox, NavLog toolbar and altitude
and aircraft editors use compact controls. Text buttons keep at least 44px of
width even for short labels like **Use**. Add `ui-button--icon` to center an icon
in a square matching the chosen height, without padding. Give it an accessible
name. Keep layout and content-specific widths in the feature. Preserve specialized
layouts such as NavLog's two-line altitude cells and the terrain altitude readout.

Airport/navaid Info/Plates/NOTAM, NOTAM area selectors, Terrain coloring and both
AWC product rows use compact tabs. The visible **ARTCC/FIR** label omits spaces
around its slash so the area row fits narrow cards.

Compact inputs keep the touch font minimum to avoid zooming on focus.
Native selects contain their internal painting so long values with expanded text
spacing cannot widen an enclosing scroller in WebKit; their full option labels
remain available in the native menu.
The shared stylesheet removes browser-default focus outlines across HTML and SVG,
including pointer-focused charts, canvases and scroll regions. `:focus-visible`
provides a theme-colored keyboard cue; ordinary controls and specialized feature
cues can override its low-specificity default. Keep elements focusable and retain
keyboard navigation rather than blurring them after pointer interaction. Text
fields may also match `:focus-visible` during pointer entry and retain their cue.

Pressed/selected buttons follow their ARIA state. Preserve text-entry minimums and
existing specialized geometry, including AHRS's compact bezel and 44px fullscreen
buttons; see its [toolbox contract](../../src/layers/ahrs/README.md#toolbox-and-full-screen).

Use `ui-button--primary` for the main action, `ui-button--quiet` for a low-emphasis
alternative and `ui-button--danger` for deletion or removal. Avoid feature-specific
button colors. Simple confirmations use `core/ui/confirmation-dialog.tsx`. Pass
`destructive` for its danger variant. It owns native modality, initial Cancel focus, cancellation and
cleanup. Keep feature-specific decisions and actions in the caller. Local focus
rules should target specialized controls, without overriding shared buttons/fields.
Dialogs with custom actions or live status use `core/ui/use-modal-dialog.ts` for
opening, initial focus and close-on-cleanup. Callers retain their native dialog
markup, cancellation policy, actions and any explicit focus handoff. Fullscreen
readers and instruments continue to use `PanelSurface` for inline/modal transitions.

Route identification uses these same buttons for station selection and `ui-input`
for the route-point selector. NavData owns the bearing table layout; core owns
its action focus, pressed/disabled states and minimum dimensions. Supporting text uses
`--text-muted`, and bearing/distance columns use tabular numerals.

AHRS, Ownship, Terrain, Ruler actions, navigation fix settings, weather station
selectors, route forms/pickers/recommendations, plate viewer actions, confirmations,
Settings and startup/error/reset actions use these styles. Feature CSS retains layout,
widths and meaningful states such as recording, selected terrain modes and route
procedure choices. Route chips, search-result rows, map tools, sliders,
radio choices and instrument graphics retain their specialized presentation.
Compact weather reports, including TAF formatting, stay plugin-owned; their
ordinary controls still use core's styles and compact variants.
Core's panel/tab/surface primitives continue to own their existing lifecycles.
Selected edge handles paint above both panel bodies so overlapping left/right panels remain
operable on narrow maps. Focusing a panel raises its body above the opposite edge
and preserves both selections and their mounted content. When a panel stows,
deferred focus restoration respects any newer focus choice. Stowed tabs stay below open
bodies so short-map inset tabs cannot cover their controls. Core drives the body and
handle with the same measured offset and reveal fraction.
`ToolPanel` render children receive `(visible, panel)`, including the owning edge
panel controller. Feature actions can request `panel.setOpen(true, onCommit)` to
reveal their toolbox through core's existing stow guards; change local tabs only
on commit and wait for `panel.open` before focusing controls.

Selected navigation features and weather advisories use `core/ui/detail-panel.tsx`.
`DetailPanel` composes `EdgePanelFrame` with the existing detail-card presentation:
responsive bounds, heading/actions, close control, metadata fields and one focusable
scroll body. Its styles live in core's UI entry. Pass the feature's `useEdgePanel`
controller, labels, close callback and content; `wide` accommodates airport plates
while features request opening on selection through that controller. Features keep their report content,
tabs and demand decisions, without overriding the shared frame's width, header or
scroll layout.
An optional `contentKey` replaces only the scroll body when the feature selects
a different content view, starting that view at the top. Keep the key stable
while stowed so the reading position and mounted content survive. Airport NOTAM
area tabs sit in the fixed header below the main tabs and use this key for
Airport/ARTCC–FIR changes; their notices and filters share the existing scroll body.

Content tabs use `core/ui/tabs.tsx`: `TabList` owns the shared native buttons,
selected state, roving tab stop and Left/Right/Home/End navigation. Pair it with
`tabPanelProps` using the same base ID and tab values for panel IDs, labels and
visibility. Settings, Terrain, AWC Weather and Info/Plates use this primitive. Feature owners
retain selection storage and decide whether inactive content remains mounted;
Info/Plates keeps inactive panel shells empty so hidden weather and PDF catalog
content do not start work. Identification temporarily leaves both tabs unselected.
The optional `scrollable` variant keeps a single horizontal row with core
scrollbar styling and overflow-edge cues. Selection/resize reveals the active tab
by scrolling only the row, preserving the enclosing panel/page position. AWC uses
the `rowSize` option for two rows of compact tabs with separate rounded backgrounds
and a 4px gap, matching the stacked NOTAM tabs. They remain one tab list with
keyboard navigation across both rows. Its separate hourly weather scale scrolls horizontally
without widening the toolbox or changing the shared 32px button height.

The native button owns `role="switch"`, `aria-checked` and activation. Give it an
accessible name and a decorative `.switch` child. Core sizes the indicator, handles
keyboard focus and styles disabled switches. Settings uses a regular standalone
switch with a 44×26px indicator. GPS, AWC Weather and Terrain use compact switches
with 27×16px indicators in their toolbox headings. Labeled product rows use a
compact button with the same small indicator.

```tsx
<button className="ui-switch ui-switch--compact" type="button" role="switch" aria-label="Show terrain"
  aria-checked={enabled} onClick={onToggle}>
  <span className="switch" aria-hidden="true"><i /></span>
</button>
```

Core's UI entry owns the reduced-motion policy as well as the shared
animations, so standalone UI imports receive the same behavior as the application.

Scrollbar appearance also comes from core: every scrollable element uses the shared
thin scrollbar and muted thumb on a transparent track, including nested plugin
content, plate readers and dialogs. No class is needed to opt in. `panel-scroll`
adds scroll containment and a stable gutter only; keep these layout choices local
instead of applying them globally. Plugins should not define separate scrollbar
palettes. The compact route editor retains its intentionally hidden horizontal bar.

## Automated regression coverage

`test/e2e/responsive.spec.ts` checks actual search text space after padding (at least
140px), touch target dimensions, zoom hit testing, scrollable card and layer content,
and the ability to scroll a plate target fully into view. Its viewport matrix
covers 320×568 and short landscape, both sides of the 370px route-label, 600px
phone, 640px detail-panel and 880px shell breakpoints, the 400px stacked-editor
height boundary, and wide desktop.
With mouse and touch input it checks the height, padding, font size, weight
and line height of buttons, fields, tabs, switches and disclosure summaries in
Settings, AWC and NavLog. It also verifies the switch indicators. It checks the single header row and cycle selector
inside Settings, plus returning from About to Settings with Escape and restored
focus. Recommendations, Settings and About are checked against simulated portrait
and landscape safe areas.
A controlled visual-viewport fixture changes keyboard geometry without
resizing the layout viewport, verifies search results and Settings remain reachable,
and checks that pinch zoom does not resize the application.

`test/e2e/plate-fullscreen.spec.ts` checks fitting, focus restoration, touch controls,
fullscreen and explicit zoom. Reading buttons stay on one line down to a 320px
viewport; narrow readers use a Page picker for navigation and the source link.
The percentage button resets zoom, orientation and scroll without changing the page.
An open plate survives seven fold/tablet size changes
without another PDF request, and returns to the same airport edition and selected tab.
`test/e2e/route-editor.spec.ts` covers touch and keyboard editing through data refreshes
at 320, 360, 390, 430, 480, 600, 601, 744, 832 and 1280px. It checks the full-width
phone editor, Route menu access, accessible replacement fields, clearing and
focus restoration, and an unfinished entry through both sides of the phone breakpoint.
Screenshots were also inspected at small-phone, short-landscape, iPad mini and
unfolded OnePlus sizes; element bounds alone do not detect every overlap.

`test/e2e/map-edge-tools.spec.ts` checks compact bounds, touch toggles, hover stability,
keyboard focus and Escape, retained altitude and uninterrupted GPS tracking at
320×568, 393×852, 568×320, 744×1133, 832×906 and 1440×900.

The AHRS browser suites cover toolbox controls, full screen, attitude geometry,
rolling digits and local recordings. They also cover calibration without any GPS
fix, low-speed GPS, and continued horizon movement beneath the cross during
prolonged GPS absence and high uncertainty, followed by GPS-aided recovery. See
the [display policy](../../src/layers/ahrs/README.md#calibration-and-validity).
`test/e2e/reset.spec.ts` covers confirmation,
reset across open windows, interrupted reset and offline completion. These automated
cases do not establish physical sensor behavior.

Run `npm run verify` for imports, types, unit tests and bundling. Run the browser
regressions with:

```sh
npm run test:browser -- test/e2e/responsive.spec.ts test/e2e/route-editor.spec.ts \
  test/e2e/map-edge-tools.spec.ts test/e2e/nearby-picker.spec.ts \
  test/e2e/workspace-persistence.spec.ts test/e2e/plate-fullscreen.spec.ts \
  test/e2e/plate-pinch.spec.ts test/e2e/plate-rendering.spec.ts \
  test/e2e/ahrs.spec.ts test/e2e/ahrs-fullscreen.spec.ts \
  test/e2e/ahrs-geometry.spec.ts test/e2e/ahrs-drums.spec.ts \
  test/e2e/ahrs-recording.spec.ts test/e2e/reset.spec.ts
```

Physical Safari/iPadOS and Android checks remain necessary for real OS keyboards,
pinch and focus-driven viewport panning, fold transitions, browser chrome, suspension
and storage pressure. Desktop viewport emulation and CDP inset overrides do not certify
those behaviors. See [deployment readiness](../development/deployment.md).

## Route-validation regression checks

Use `test/browser/routes.html?open` to check route warnings and expanded explanations
without clipping at phone/tablet/desktop widths, including below the 880px breakpoint.
Gesture tests verify that adding a second touch, ending with a touch remaining,
or cancelling a touch cannot delete a route waypoint.

## Plate-modal regression checks

Check initial focus on Close, background controls outside the tab order, Escape
restoring the opening plate row, and keyboard access to native browser chrome.
Reopening and resizing must preserve reachable controls and a width-fitted page
without horizontal overflow at 100% zoom. New views start at the top and allow
vertical scrolling; reopening restores the saved reading position.
A cached PDF must reopen when its source is unavailable.

The plate dialog now remains mounted while the renderer and PDF load, with the
shared Settings skeleton and a fade into the completed page. Automated checks
hold both downloads to verify stable geometry, disabled zoom controls, close
availability and focus restoration before the renderer is ready.

Two-finger pinching inside the PDF updates the viewer's 50–400% zoom, anchored
between the fingers. The current bitmap previews the gesture immediately; PDF.js
redraws sharply after release. Non-passive touch and Safari gesture handlers prevent
browser magnification over the plate while preserving one-finger scrolling.
Anchor correction rounds scroll offsets to the nearest CSS pixel because WebKit
truncates fractional offsets; this keeps the zoom centered without a directional bias.
The same viewer handles Safari tabs and Home Screen apps. Trackpad wheel gestures use
the same zoom state. External browser magnification still increases the backing
resolution without changing the PDF layout. Each canvas is limited to 8,388,608
pixels (32 MiB), with at most one temporary buffer alongside the displayed canvas.
Tests cover live zoom percentages, finger anchoring, cancellation, remaining-finger
panning, zoom buttons after pinching, cold offline reopening, no repeated PDF fetch,
and the allocation bound.
Pinch geometry checks wait for the shared edge panel to finish sliding before
capturing canvas coordinates.
Chromium receives native multitouch input through CDP; WebKit tests touch/gesture
event handling. Physical iOS/Android gesture checks remain necessary.

The cold offline pinch test disconnects the test origin. Playwright's Linux WebKit
offline emulation rejects even a standalone service worker's generated response;
stopping the server leaves that response usable. Disconnecting the origin tests
cached navigation without this emulation limitation.

For a repeatable plate startup profile, measure from the plate-row click to the
completed bitmap's copy onto the visible canvas, separating verification from
PDF rendering. The September 18 profile used KPAO's 49,209,653-byte Southwest
Chart Supplement in Chrome mobile emulation (393×852, DPR 2, 4× CPU throttling).
Receipt reuse reduced application reads from 50,315,882 to 1,106,229 bytes in that
profile. See [deployment readiness](../development/deployment.md) for the device
checks required before release.

The [storage verification contract](offline-storage.md#catalogs-and-verification)
defines receipt checks, legacy migration, full-hash requirements and the limits
of trusting previously verified bytes. Receipt reuse avoids a full hash scan on
reopening. PDF range reads and chunked verification avoid buffering the whole
book in application memory.

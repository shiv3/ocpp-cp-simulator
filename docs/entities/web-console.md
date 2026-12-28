---
title: Web console (browser UI)
type: entity
summary: The React + TypeScript web console at `/` (the classic UI was retired in #426) — served from GitHub Pages (Local mode) or by the daemon / Docker image / desktop app (Remote mode).
sources:
  - apps/web/src/ (React app)
  - index.html
  - vite.config.ts
related:
  - ../concepts/fleet-templates.md
  - ../concepts/error-reporting.md
  - web-console-tour.md
  - desktop-app.md
  - daemon.md
  - ../concepts/local-vs-remote-mode.md
  - ../concepts/web-console-i18n.md
  - ../concepts/state-persistence.md
  - ../concepts/expert-ocpp-calls.md
  - ../concepts/scenario-format.md
  - ../concepts/vehicle-profiles.md
  - open-ev-directory.md
  - ../concepts/operational-timeline.md
  - ../concepts/charging-sessions.md
updated: 2026-12-28
---

# Web console (browser UI)

React + TypeScript web application with Flowbite/Tailwind UI. The same bundle
(`dist/`, built by Vite) is served in three ways: the hosted static site, the
[daemon](daemon.md) with `--web-console` (and therefore the
[Docker image](docker-image.md)), and the [desktop app](desktop-app.md).

**Look.** The console uses neutral graphite surfaces with one blue accent,
kept for the selection and the primary action. A status is a small colored dot
plus plain text, never a filled pill (one color map for charge point statuses
and scenario run states: green, blue, amber, red, gray, purple for stepping).
Text is IBM Plex Sans, with IBM Plex Mono for ids, versions and numbers; the
font files are bundled with the app (`@fontsource/ibm-plex-*`, imported in
[`apps/web/src/main.tsx`](../../apps/web/src/main.tsx)), so the console looks the same offline,
in the daemon image and in the desktop app. Light and dark themes both come
from the palette variables in [`apps/web/src/index.css`](../../apps/web/src/index.css) (`--cx-*`,
exposed to Tailwind as `bg-cx-card`, `text-cx-muted`, …), which also retune the
shared shadcn variables, so dialogs, menus and the graph editor follow.

![Web console — a charge point charging over OCPP 1.6J against SteVe, with labels, its connector card and the message log](../images/web-console-overview.png)

The [web console tour](web-console-tour.md) shows each feature in a short recording.

## Web Version

https://shiv3.github.io/ocpp-cp-simulator/

The hosted web version runs in **Local mode** — every charge point lives in the
browser tab, persisting to IndexedDB via sql.js. Closing the tab keeps the data;
clearing site data drops it.

When the same React UI is served by `ocpp-cp-sim --web-console`, the Docker
image, or the desktop app, it runs in **Remote mode**. The page first probes
`/v1/healthz` at its own origin; a `200` response with `{ "ok": true }` means a
daemon is present. After that detection, all simulator control uses the same
Socket.IO connection documented in [Control plane](../concepts/control-plane.md):
`rpc` acks for commands and `event` push envelopes for CP / registry updates.
The detection rules are in [Local vs Remote mode](../concepts/local-vs-remote-mode.md).

The **Scenario Editor** authors all of schema 1.5 and 1.6 ([Scenario format](../concepts/scenario-format.md#csmscalltrigger-replace-callresponse-from-and-usebehavior-schema-15)):
`csmsCallTrigger` with `behavior: "replace"` and `onBusy`, a `callResponse` node and a `useBehavior` node. The
`useBehavior` form has a mode (use / disable) and, for a behavior whose params it knows, **one form rendered from the
params schema** (a select for an enum, a number field for an integer, a checkbox for a boolean, text for a string, a
JSON box for anything else), filled with the defaults; it saves only the keys that differ, and "Reset to defaults"
clears them. The built-in `default.*` behaviors are known to the console; for any other id it falls back to a JSON box
for `params`, because the console has no list of the daemon's loaded behaviors yet (`behavior.list` has it). `$from`
has no control of its own (type it in the payload JSON) and the console has no selector for which behaviors a charge
point runs (the RPC `cp.behaviors.set` does).

Local mode can also run **behavior code**: `LocalChargePointService.loadBehaviorBundle(id, blob | text)` imports a bundle
built with `ocpp-cp-sim behavior build` through `import(blobUrl)` and loads it onto one charge point of the page. It is
programmatic only (no console UI), runs with the page's full authority, and is not persisted across a reload. Verified in
Chromium: [Charger engine migration → Verification results](../analyses/charger-engine-migration.md#verification-results).

## Layout (route prefixes)

The browser app serves one web console:

- **`/`** — the web console: a fleet of **Charge Points**, per-charge-point
  detail (`/cp/:id`), a cross-CP **Scenarios** page (`/scenarios`, see
  [Scenarios page](#scenarios-page): the live **Active runs** and the
  **Library**, whose row `…` menu — Duplicate, Export JSON, Delete — opens in a
  portal and flips upward near the bottom of the window, so it is never clipped
  by the table, #365; a Library scenario is edited inline at
  `/scenarios?tab=library&edit=<id>`) with a per-connector editor
  (`/scenarios/edit`, see
  [Scenario editor](#scenario-editor-steps-and-graph)) and a read-only run
  page (`/scenarios/run`, see
  [Scenario runs](#scenario-runs-panel-and-page)), a cross-CP **Run history**
  (`/scenarios/runs`, #388), a global **Message log** (`/logs`),
  **Fleet templates** (`/fleets`, remote mode: list, view, save, delete and
  create a fleet from a [fleet template](../concepts/fleet-templates.md#web-console), #445),
  and **Settings** (`/settings`, where global
  [network simulation](../concepts/network-simulation.md), the
  [**Vehicle profiles**](#settings-page) card and the **Reset all
  simulator data** button live; the Settings cards and the Network Simulation
  card share one centred `max-w-5xl` column so their left edges line up).
  Every configuration form of the console confirms with **Save** (Default EV
  settings, Tag IDs, Configuration JSON, the charge point form, network
  simulation, the scenario editor and its node panel); the buttons that
  start an action keep their verb. Every page takes its state from the URL, so
  a deep link or a reload opens the same view; an unknown path shows a **Page
  not found** page with a link back to the charge points.
- **`/v2/...`** — where the classic UI was served from #411 until #426
  retired it, once the console had the features found only there (#415–#424,
  #434). A bookmark redirects to the same console route without the prefix,
  as for `/v3` below: `/v2` → `/`, `/v2/settings` → `/settings`.
- **`/v3/...`** — where the console was served before #411. A bookmark
  redirects to the same route without the prefix, keeping the query string
  and the hash (`/v3/scenarios/run?cp=…&id=…` → `/scenarios/run?cp=…&id=…`).
  The redirect is client-side, so the GitHub Pages base path applies; the
  [daemon](daemon.md) serves the app for these paths like any other.
- **`/v1`** — no longer a UI. The original single-page UI was removed in
  #411; its last version is the `legacy-v1-final` tag. A browser route under
  `/v1/...` redirects to `/`, so an old bookmark opens the console rather
  than an empty page. Only the client-side router does this: when the
  [daemon](daemon.md) serves the console, it answers `/v1/...` itself (the
  health endpoint, `404` for the removed REST paths), and these paths never
  reach the app. Its URL-hash preset links (`#config=…`) are not carried
  over: they had not loaded since the v1 code moved under `src/v1` (the
  hash key became `config-v1`). To share a configuration, use the JSON
  export / import in **Settings**.

The console's sidebar holds the navigation, the mode pill (**Local mode** or
**Remote mode**) and the version line. In Remote mode
the pill's dot follows the connection to the daemon (#423): amber while
connecting, green once connected, red when the daemon cannot be reached, with
the reason in its tooltip, as the classic navbar's badge did. Before #423 it
was always green. Local mode has no daemon, so its dot carries no status.

The button beside the logo (**Collapse sidebar** / **Expand sidebar**)
folds the sidebar into a 52 px icon rail: the logo, the navigation icons
(each label becomes the link's tooltip and accessible name), the mode dot
and the theme toggle. The server URL is hidden while it is collapsed; the
version line sits in the page footer and stays visible. The sidebar starts expanded; the collapsed state is kept in
`localStorage` (`ocpp-cp.console.sidebar.collapsed`), so it survives a
reload, and a browser without storage just does not keep it.

### Dashboard

The dashboard (`/`, titled **Charge Points**) lists every charge point in one
of three **views**, under a row of **filters**. It replaces the card grid and
the **Recent activity** box of earlier versions; the traffic is on the
[Message Log](#message-log-page) page.

**Views.** A segmented control in the header (`role="group"`, label `View`;
the header reads: view switch, **All charge points** menu, **Add Charge
Point**) picks the layout. The choice is `?view=` in the URL; the Hierarchy
view is the default and leaves the parameter out.

| View (`?view=`)               | Shows                                                                                                                                                                                                                    |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Hierarchy** (`hierarchy`)   | One row per charge point in one bordered card, with its connectors as a grid of small cells under it.                                                                                                                    |
| **Charge points** (`cp`)      | A table, one row per charge point: id, OCPP version, status, **In use** (`busy / total` connectors, busy = Charging, Preparing, SuspendedEV, SuspendedEVSE or Finishing), scenario badge or `—`, last Heartbeat, labels. |
| **Connectors** (`connectors`) | A flat table, one row per connector: `<cp id> #<n>`, status, meter (kWh), transaction (`#<id>` or `—`), scenario run state or `—`, and the charge point's status.                                                        |

In the Hierarchy view a row's head holds, left to right: a **twist** button
(`Collapse connectors of <id>` / `Expand …`, `aria-expanded`) that folds the
connector grid away (kept on the page, not in the URL), a charging-station
[icon](#icons) colored by status, the id, the OCPP version as small muted text, the status (dot and text), the
**Scenario** badge (amber **Waiting: …** while a run is parked), the **Net
sim** badge, the [labels](../concepts/control-plane.md#charge-point-labels) as
`key=value` chips, one small dot per connector (tooltip `#<n> <Status>`), and at the
right end, only while the charge point is connected, the last Heartbeat as
muted mono text (`heartbeat 3m ago`, `heartbeat never` before the first). The
list has no **Connect** / **Disconnect** button, in either view: connecting is
in the side panel's header and the **All charge points** menu. Status colors, for
the pill, the dots and the icon: Available and Connected green; Charging blue;
Preparing, Finishing, Reserved, SuspendedEV and SuspendedEVSE amber; Faulted
and Unavailable red; Disconnected gray
([`statusColor.ts`](../../apps/web/src/console/components/statusColor.ts)).

A **connector cell** shows little text: `#<n>`, the status with a colored dot,
a small play icon in the run state's color while a scenario runs on it, and at
the right either `Tx <id>` or, with no transaction and a non-zero meter, the
energy in kWh (nothing otherwise). The rest is in the tooltip, joined with
`·`: status, energy, `Tx #<id>`, and `<run state>: <scenario name>`. The
snapshot carries no fault code, so a Faulted connector's tooltip shows the
status only. The cell is a button (`aria-pressed` while it is the connector
open in the panel) and opens the panel on that connector.

**Filters.** The row above the list narrows it; every field is a URL
parameter, kept when the panel opens and changed with a replace (Back leaves
the page, not the last keystroke). The connector filter is `?conn=`, not
`?connector=`: that one is the side panel's selected connector (see below) and
the two are independent. The comboboxes filter as you type; **Enter**
takes the first suggestion, **Esc** closes the suggestions (and does not close
the side panel), and **Clear** empties the field. The list has no
arrow-key navigation yet; the [UI SDK evaluation](../analyses/ui-sdk-evaluation.md)
(#936) records the gap and why the fix stays in this component.

| Field (label)             | URL            | Matches                                                                                                                                                                                                                                                        |
| ------------------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Charge point** combobox | `?q=`          | A substring of the charge point id, case-insensitive. Suggestions: every id, with a status dot and the OCPP version.                                                                                                                                           |
| **Connector** combobox    | `?conn=`       | A connector number, `3` or `#3` (the URL holds `3`): connectors whose number equals it. Text that is not a number matches nothing; `#` alone does not filter yet. Suggestions: every connector number once, as `#n`.                                           |
| **Transaction** combobox  | `?tx=`         | A transaction id or part of one, `42` or `#42` (the URL holds `42`): connectors whose transaction id contains it, so `42` also finds `4207`. Text that is not a number matches nothing. Suggestions: every running transaction as `#<id>` with `<cp id> #<n>`. |
| **Status** select         | `?status=`     | The connector's OCPP status (the nine values, in enum order). An unknown value in the URL is ignored.                                                                                                                                                          |
| **Label** combobox        | `?label=`      | Comma-separated `key=value` pairs, all of which must match exactly (`site=s1, env=lab`); a bare `key` matches on the key's presence. Suggestions: every `key=value` pair in the list. Local CPs have no labels (#446).                                         |
| **OCPP version** select   | `?version=`    | The charge point's version (`config.ocppVersion` in Remote mode; in Local mode the shared config's), among the versions present in the list.                                                                                                                   |
| **Connected** checkbox    | `?connected=1` | Charge points that are connected: transport up, or a status other than Unavailable.                                                                                                                                                                            |
| **Scenario** checkbox     | `?scenario=1`  | Connectors with an active scenario run.                                                                                                                                                                                                                        |

The **connector-level** filters (Connector, Transaction, Status, Scenario) hide the
charge points that have no matching connector and, in the Hierarchy view, the
connectors that do not match; the others (Charge point, Label, OCPP version,
Connected) hide whole charge points. Filters combine with AND. At the right
end the counter reads `<n> CPs · <m> connectors` for what is shown. When
nothing matches, the list says **No charge points match the current
filters.**; with no charge point at all it keeps **No charge points** and the
add action. The filter logic is a pure module,
[`cpListFilters.ts`](../../apps/web/src/console/pages/dashboard/cpListFilters.ts).

The list shows 100 charge points at a time, with **Previous** / **Next** under it
when there are more (`?page=`). The filters, their suggestions and the counters
always cover all charge points, and a change of filter or view goes back to the
first page. In Remote mode the rows come from one subscription, the daemon's
[station summaries](../concepts/control-plane.md#event-push-and-rooms), so an
open console costs the same few messages a second whatever the number of
charge points. With an older daemon, and in Local mode, each charge point is
followed on its own.

Clicking a charge point — its row, its id, a table row or a connector cell —
opens it in a **side panel** beside the list, without leaving the page. The
panel holds the [charge point page](#charge-point-page)'s content, with
**Open as full page** and **Close** buttons added to its header. The state is
in the URL, so a reload or a shared link reopens it:

| URL                       | Meaning                                                       |
| ------------------------- | ------------------------------------------------------------- |
| `/?cp=<id>`               | The list with that charge point open in the panel.            |
| `/?cp=<id>&connector=<n>` | The same, on connector `n` (a connector cell or row sets it). |
| `/?cp=<id>&tab=<section>` | The same, with that tab of the bottom panel.                  |
| `/cp/<id>?connector=<n>`  | The full page, reached from **Open as full page**.            |

- **Open, swap, toggle.** Opening from a closed list adds one history entry.
  Clicking another charge point (or connector) while the panel is open swaps
  its content and replaces the entry; clicking the open charge point's row
  again closes the panel. A button, link or form control inside a row keeps
  its own job: **Connect** / **Disconnect** does not open the panel. The row
  of the open charge point is highlighted (`data-selected="true"`).
- **Close.** The **Close side panel** button, **Esc** (unless a dialog inside
  the panel handles it first), or a click on the list's background. Closing
  replaces the history entry and removes `cp` and `connector`; other search
  parameters stay.
- **Resize.** The panel's left edge is a handle (`role="separator"`): drag it,
  or focus it and press **←** (wider) / **→** (narrower) for 32 px a step. The
  width stays between 360 px and the window width minus 320 px, and is kept in
  the browser (`localStorage`, key `ocpp-cp.console.panel-width`); the default
  is `min(680px, 48vw)`. From 1100 px of window width the list stays usable
  beside the panel; below that the panel covers the page and the handle is
  hidden.
- **Open as full page** goes to `/cp/<id>?connector=<n>`. Leaving the full
  page with **← Back to charge points** returns to `/?cp=<id>&connector=<n>`:
  the list with that charge point still open in the panel, and its row
  scrolled into view.

With two charge points or more, the header's **All charge points** menu (#416) runs an
action on every charge point at once, as the classic UI's Multi-CP dialog did:

| Action                       | What each charge point does                                                                                                                                 |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Connect all**              | Connects.                                                                                                                                                   |
| **Disconnect all**           | Disconnects.                                                                                                                                                |
| **Send Heartbeat to all**    | Sends a Heartbeat.                                                                                                                                          |
| **Start transaction on all** | Starts a transaction on connector 1 with its own TagID: the first charge point gets the first TagID, and so on. A charge point left without one is skipped. |
| **Stop transaction on all**  | Stops every running transaction, read when the action runs. A charge point without one is skipped.                                                          |

The action runs on every charge point in parallel and ends with a one-line
report under the header, for example `Send Heartbeat to all: 1 of 2 charge
points. Failed: CP-2 (not connected).` The TagIDs come from **Settings**.

### Charge point page

The charge point page (`/cp/:id`) is one column, top to bottom:

- **Header.** The charge point id, its status, a network-simulation badge when
  it is on, the OCPP version with the security profile (`OCPP-1.6J · SP2`)
  and, in Remote mode, the charge point's
  [labels](../concepts/control-plane.md#charge-point-labels) as `key=value`
  chips; the WebSocket URL under it. The actions, in order: **Labels** (Remote
  mode), **Config**, **Connect** / **Disconnect**, and **More** (a `…` button),
  then **Open as full page** and **Close** in the side panel.
- **Labels** (#471), when on (`aria-expanded`, highlighted), opens a card
  under the header that relabels the charge point **in place**
  (`cp.labels.set`): no rebuild, so it stays connected and its transactions
  and scenarios are untouched. The rows (**Add label**, a **×** per row) are
  filled once, when the card opens; a registry push while the operator types
  updates the chips but not the rows. **Save labels** checks them with the
  same rules as the Add form below (trimmed keys, blank rows ignored, a
  message for a value without a key, an invalid or duplicate key, an
  over-long value or more than 32 labels), sends the complete map — removing
  every row clears the labels — and, once the daemon acknowledges it, shows
  that map in the chips and closes the card. If the daemon refuses,
  the card stays open with the rows as typed and shows the error; opening
  then **Cancel** sends nothing. The button is disabled while the labels are
  unknown (the charge point could not be read, or its snapshot carries no
  config), so an unknown map is never replaced by an empty one. The chips
  follow the registry's `updated` push, so a relabel from another tab, the
  RPC or MCP shows without a refresh. Local mode has no labels: no chips and
  no button (`LocalChargePointService.setChargePointLabels` rejects with
  `UnsupportedFeatureError` `browser_labels_unsupported`).
- **Config**, when on (`aria-expanded`, highlighted), opens an inline form in
  a card under the header: the same fields and checks as the Add / Configure
  dialog (both are `ChargePointConfigForm`), with the charge point id locked.
  **Save** updates the charge point (`cp.update` in Remote mode, the saved
  configuration in Local mode), re-reads it and closes the form; if the save
  fails the form stays open. **Cancel** closes it. In Remote mode a SOAP charge
  point's form shows the effective SOAP callback URL under the field, with a
  **Copy** button and, when it was derived from the daemon's tunnel, a note that
  it may change between daemon runs (#183).
  The form's sections, in order: **Model specification** (Vendor, Model,
  Firmware Version, **Number of Connectors**: what the charge point _is_, sent
  in BootNotification), **Connection** (Charge Point ID, **Protocol**,
  **Version**, the WebSocket URL, or the Central System URL for SOAP, and the
  **Effective WebSocket URL**), then Security, **Labels** (Remote mode, Add
  form only), Optional settings and the rest.
  **Labels** (#446) sets a new charge point's
  [labels](../concepts/control-plane.md#charge-point-labels) as key / value
  rows (**Add label**, a **×** per row). Save trims keys, ignores fully blank
  rows, and refuses with a message a value without a key, an invalid or
  duplicate key, an over-long value or more than 32 labels — the daemon's own
  rules. The edit form has no Labels section (#471) and its `cp.update` never
  carries `labels`, so the daemon keeps the current ones: `cp.update`
  reconnects the charge point, and the copy the form opened with could undo a
  relabel made since. Relabel from the header's **Labels** card instead.
  Local mode has no labels and no section.
  **Protocol** (`JSON` / `SOAP`, derived from the stored version) comes before
  **Version**, which lists only that protocol's versions (JSON: 1.6, 2.0.1,
  2.1; SOAP: 1.2, 1.5, 1.6; the stored `ocppVersion` stays `OCPP-1.6J`,
  `OCPP-1.6S`, ...). Switching the protocol keeps the version number when the
  other protocol has it (1.6 JSON to 1.6 SOAP) and otherwise takes the first
  version of the new protocol; the Central System URL scheme follows as before
  (#164). For a JSON charge point the **Effective WebSocket URL** is a
  read-only display of the WebSocket URL with the Basic Auth user and password
  embedded (the URL the charge point dials), with a **Copy** button (**Copied**
  for 1.5 s; it does nothing when the browser has no clipboard API). It is not
  an input: the value is edited in the WebSocket URL and Basic Auth fields
  only. The **Send periodic meter values as TransactionEvent (Updated)**
  checkbox (#550) is the `txUpdatedMeterValues` option
  ([OCPP versions and transports](../concepts/ocpp-versions-and-transports.md);
  on by default since #551; clear it to send standalone `MeterValues`). It is offered only for OCPP 2.0.1 and 2.1, because 1.x
  ignores the option, and it follows the version select. In Remote mode the
  Add and Edit forms send it with `cp.create` / `cp.update` (an Edit that
  never touched it sends back the value it read). In Local mode the config is
  shared by every browser charge point, so the option is stored in that shared
  config like the OCPP version: it applies to all local charge points,
  including already running ones. The Add dialog opens with the Charge Point ID focused. The helpers are in
  [`chargePointConfig.ts`](../../apps/web/src/components/chargePointConfig.ts).
- **Test connection** (#1132), in the Add and the Edit form between the
  Security section and the optional settings
  ([`ProbeConnection.tsx`](../../apps/web/src/components/ProbeConnection.tsx)).
  In Remote mode it sends the form's current connection fields (id, URL, OCPP
  version, Basic Auth or security profile and authorization key, TLS paths) to
  the daemon as [`cp.probe`](../concepts/control-plane.md): one WebSocket
  handshake as the charge point would make it, closed at once, no OCPP message,
  nothing created. Under the button it shows the verdict (connected or not), the
  stage it got to (DNS lookup, TCP, TLS, WebSocket upgrade, subprotocol, ...),
  the stable `code`, the HTTP status of a refused upgrade, and the daemon's
  message, hint and warnings. The daemon redacts the URL and the message; the
  form's secrets are never displayed. Changing a connection field clears the
  verdict. In Local mode the button is disabled with the reason: the browser
  runs no probe of its own. It is disabled too for the SOAP versions (the check
  covers OCPP-J) and while the id or URL is empty.
- **Charge point (connector 0)**, a card above the connectors (below).
- **The connectors.** The full page shows **every connector at once**, like the
  classic UI: one [connector card](#connector-card) per connector, each followed
  by its own [scenario card](#scenario-card), in **one row that scrolls
  horizontally** (the cards never wrap to a second row): **at most four cards
  are visible**, each at least a quarter of the row and at least about 400 px
  wide, and the rest are reached by scrolling the row (scroll snapping lands on
  a card edge without forcing it; the row is a focusable `region` labelled
  _Connectors_, so the arrow keys scroll it). Fewer connectors share the width
  (two connectors on a wide window are two half-width cards, one is full width;
  a phone shows one card per view). The connector named in `?connector=` is
  scrolled into view along the row as well as down the page. Pure CSS, no
  measuring (`grid-auto-flow: column` with
  `grid-auto-columns: minmax(min(100%, max(400px, quarter)), 1fr)` and
  `overflow-x: auto`). The card lays itself out by **its own width** (a container query, not the viewport):
  the battery sits beside the figures from about 340 px of card width, with the
  drawing above the SoC figure under about 560 px, the stepper goes
  compact under about 520 px (tighter padding and lines, the TagID select or
  `Tx #…` note on its own line), which also governs the card in the side
  panel. The side panel shows **one connector at a time**: a strip
  of `#1`, `#2`, … buttons (`role="tablist"`, each tab `aria-selected`, a dot in
  the connector's status color; the arrow keys, Home and End move the
  selection) over the selected connector's card and scenario card. A charge
  point without connectors shows **No connectors** instead.
- **The bottom panel** (the charge point's lower half): docked to the bottom
  of the page (and of the side panel), always visible, like an editor's
  Panel. The content above it (header, charge point box, connector cards)
  scrolls in its own area (`data-testid="cp-scroll-area"`); the page itself
  does not scroll, and the panel stays put. Its **header bar** holds an
  underline tab strip (`role="tablist"`, _Charge point sections_): **Message
  log** (the default), **Transactions**, **Operational events**, **Session
  analysis**, **Diagnostics**, **Configuration**, **Expert**, **Network simulation** (only when the
  charge point has network simulation, that is, its snapshot's `networkSim`
  is not `null`) and **Inbound answers** (`?tab=overrides`); the arrow keys, Home and End move along it, and the strip
  scrolls sideways when it does not fit. At the right end of the bar sit the
  tab's actions (on the Message log tab, **Open in Message Log →**) and a
  **chevron** (**Collapse panel** / **Expand panel**, `aria-expanded`) that
  folds the panel to its header bar; so does a double-click on the bar's empty
  area. Clicking a tab while the panel is folded selects it and unfolds the
  panel; clicking the active tab does nothing. The panel's **top edge drags**
  (a `separator` named _Resize panel_; ↑ / ↓ move it by 32 px when focused)
  between 120 px and the room that leaves 160 px for the content above; the
  default is 320 px. Height and folded state are kept in `localStorage` per
  variant (`ocpp-cp.console.cp-panel.page.*` on the full page,
  `ocpp-cp.console.cp-panel.side.*` in the side panel; `.height` and
  `.collapsed`). The tab's content scrolls inside the panel's body, which
  stays mounted while folded. Esc never touches the panel (in the side panel
  it closes the side panel, as before). The **Network simulation** tab edits
  this charge point's layer, an override of the global one, so while no global
  layer is saved (`getNetworkSimGlobal()` is `null`) it shows **Network
  simulation is not set up** (_Create the global layer first; this charge
  point's settings are an override of it._) with a link **Open Settings →
  Network simulation** to `/settings#network-simulation` (the Settings page
  scrolls that section into view); once a global layer exists it shows the
  editor. A load error is shown instead of either. See
  [network simulation](../concepts/network-simulation.md).

The same content is what the list's [side panel](#dashboard) shows. Two URL
parameters keep the view across the full page and the panel:

| Parameter        | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `?connector=<n>` | The selected connector. Absent, or naming a connector the charge point does not have (for example a removed one), the first connector is selected. In the panel it is the tab shown; on the full page it marks that card (an accent ring, `data-selected`) and scrolls it into view on load; a click anywhere inside a card's frame selects it, except on its own controls (buttons, links, inputs, selects, switches), which act instead. It is also what the run panel (`?run=`) and the Diagnostics select use. Selecting one replaces the history entry. |
| `?tab=<section>` | The bottom panel's tab: `transactions`, `events`, `analysis`, `diagnostics`, `expert` or `network`. Absent (or any other value) is the message log. The panel drops it when another charge point opens or the panel closes.                                                                                                                                                                                                                                                                                                                                  |

On the full page a click on a card's header (the title, status and
availability, not its **Config** / **Controls** buttons) selects that
connector. Picking a bottom-panel tab sets `?tab=` (replacing the history entry)
and swaps the content. **Diagnostics** is the state transition diagram (Local
mode only; its connector select starts on the selected connector).

**More** holds **Scenarios** (a link to `/scenarios?tab=library&cp=<id>`, the
Library filtered to this charge point) and, after a separator, **Delete**
(red); the sections moved to the tab strip. **Delete** (#415) asks for a
confirmation, removes the charge point and goes back to the dashboard (from the
side panel, it closes the panel). In Remote mode it calls `cp.delete`, which
also deletes the charge point's persisted rows
([Control plane](../concepts/control-plane.md)); in Local mode it drops the
charge point from the saved configuration. In Local mode it refuses while that
configuration has not loaded, instead of saving one without any charge point.
On a failure the page stays open and says why.

The **Charge point (connector 0)** card
([`ChargePointControls.tsx`](../../apps/web/src/console/pages/cp/ChargePointControls.tsx),
#420) has the charge-point-level calls of the classic charge point card in the
connector card's shape. Its header reads `Charge point` / `connector 0` and
carries a **Heartbeat** figure (the interval, `30 s`, or `—` when none is
configured; a note, `next in 4s` while connected, `last sent 26s ago` or `not
sent yet` otherwise, `not configured` without an interval; and a bar that fills
from the last Heartbeat to the next, accent while connected, grey otherwise,
refreshed every second), **Send Heartbeat** (one click for the most common
call) and a **Controls ▾** toggle. The **Controls** block, folded by default
and laid out like the connector's [Simulator controls](#simulator-controls),
has three groups: **Heartbeat** (the interval, when the last one was sent, and
**Send Heartbeat**), **Authorize** (a TagID from **Settings**, with a hint
when there is none) and **Status and faults** (a StatusNotification for
connector 0: `Available`, `Unavailable` or `Faulted`, the last with an error
code, §7.6). The error codes are the connector card's: any code but
`NoError`, `InternalError` by default (#441). Every call is disabled while the
charge point is disconnected.
Each group shows its own failure; a failed **Send Heartbeat** from the header
also shows under the header while the block is folded, so it is never
invisible. `Figure`, `Group`, `Row` and `Hint` are shared with the connector
card ([`Figure.tsx`](../../apps/web/src/console/pages/cp/Figure.tsx),
[`controlPrimitives.tsx`](../../apps/web/src/console/pages/cp/controlPrimitives.tsx)).

#### Connector card

A connector card is the connector as a charging session
([`ConnectorCard.tsx`](../../apps/web/src/console/pages/cp/ConnectorCard.tsx)), top to
bottom:

- **Header**: a generic plug [icon](#icons), `Connector <n>`, its status, its availability (`Operative` /
  `Inoperative`, set by ChangeAvailability, #422), then **⚙ Config** (the
  [Config dialog](#config-dialog)) and **Controls ▾** (`aria-expanded`,
  `aria-controls`), which unfolds the [simulator controls](#simulator-controls)
  inside the card.
- **Session stepper** (`role="group"`, _Charging session_): **Plug in → Start
  charging → Stop charging → Unplug**, no numbers. Done steps carry a ✓
  (green), the next step is the primary button (▶), later steps are faint.
  Where the session stands comes from the connector: `Available` (or anything
  else without a transaction) → **Plug in**; `Preparing`, or a charging status
  without a transaction → **Start charging**, with a TagID select beside it
  (the TagIDs from **Settings**; with none it reads _No TagIDs configured_ and
  Start is disabled), and **Unplug** stays pressable as a secondary button
  (outlined) to unplug without charging, even when Start is disabled; a
  transaction → **Stop charging**, with `Tx #<id> · <tag>`
  at the right; `Finishing` → **Unplug**. `Faulted` marks the step it was at
  (**Charging (faulted)** with a transaction) with nothing to press;
  `Unavailable` disables every step and says _Unavailable: send Available in
  Controls to plug in_. Start calls `startTransaction(cp, n, tag)`, Stop
  `stopTransaction`. **Plug in** drives the connector's EV and cable model
  (`evPlugIn`, #453): an idle `Available` connector reports `Preparing`, in
  any other state the cable is only recorded (see
  [Charging sessions](../concepts/charging-sessions.md#ev-and-cable-model)). **Unplug** is an EV-side disconnect
  (`evDisconnected`, #488): the station returns a `Preparing` or `Finishing` connector to `Available`
  without a transaction; with one, `StopTransactionOnEVSideDisconnect` stops it with
  `EVDisconnected` or keeps it as `SuspendedEV` (see
  [Charging sessions](../concepts/charging-sessions.md#ev-side-disconnect-and-connection-loss)).
  The stepper offers Unplug only in `Finishing` or, without a transaction,
  as the alternative to Start. A start on a connector already in `Preparing`
  does not send it again (#496). While a step's call runs the stepper waits; a failure shows under it.
- **EV and battery**: an SVG battery whose fill follows the SoC (accent with a
  bolt while `Charging`, green once the SoC reaches the target, red when
  `Faulted`, the foreground grey otherwise), a dashed line at the target, and the
  SoC as the hero figure (`—` without one). Under it: _Target 80 % · about
  3 h 27 min at 7.4 kW · Tesla Model 3_; the time to target is (target − SoC) /
  100 × capacity ÷ power, left out without power or SoC, and _Target reached_
  once the SoC is there. The target is the one that ends the session: the SoC of the
  vehicle behavior's intent, else the EV settings' target SoC, or the energy the
  intent asks for when that comes first (_Target 14.0 kWh_, the line where it brings
  the SoC to; `chargeTarget`). The vehicle is the EV settings' model name, else the
  preset whose battery and power match, else _Custom EV_. The battery is also a
  range input (`aria-label="State of charge (drag)"`): the figure follows the
  drag and `setConnectorSoc` is called on release (with SoC ↔ meter sync on,
  the meter is moved to match, as the former Meter & SoC dialog did).
- **Figures** (a `dl`): **Energy added** (the register minus its value at
  transaction start, `of <capacity> kWh`, a 3 px bar), **Power** (what the station reports
  now, kW, `max <EV max>`, a bar), **Session** (time
  since the transaction started, `Tx #<id>`) and **Meter** (the register in
  kWh). The readings are kept per connector by `useConnectorPower` from the
  `connector-meter` and `connector-status` events and the snapshot, for the current
  transaction only: a new transaction id starts them over, and past 720 readings
  every other older one goes. The snapshot's `metering` gives the register at the
  start and the power at once, also when the page is opened half-way. With a daemon
  that sends neither, the power is the slope of the last two readings and the energy
  counts from the first one seen. All times are the stations'
  ([Simulated time](../concepts/simulated-time.md#the-web-console)).
- **Power this session**: the readings' power as a line over a 14 % area, the
  EV's max power as the top grid line, the auto meter curve as a
  dotted ghost on the same time axis while it moves the register, a dot at the latest reading, `start` and
  `now` ticks; _no transaction_ without readings. Under it the auto meter row:
  a switch (**Auto meter values**, `setAutoMeterValueConfig` with `enabled`
  toggled, from the live configuration, else the saved one, else the default),
  `every <n> s · <energy> kWh over <m> min, peak <p> kW[, stop at target SoC]`
  (while it is off: that nothing moves the meter by itself, and this as what on
  would do; with `meter.energyFromPower`: that the meter follows the vehicle's power
  and no curve applies) and **Edit curve…**, which opens the Config dialog on **Auto meter**.
- **Footer**: `Tag <tag>` while a transaction runs, and the collapsed
  **Charging profiles (n)** list (#422): each profile's purpose, kind, stack
  level and schedule periods, the one in effect marked **Current**, one whose
  every limit is 0 marked **Paused**; it follows SetChargingProfile /
  ClearChargingProfile live.

#### Config dialog

**⚙ Config** opens _Connector n · Config_
([`ConnectorConfigDialog.tsx`](../../apps/web/src/console/pages/cp/ConnectorConfigDialog.tsx)),
a dialog with a vertical tab rail (`role="tablist"`, `aria-orientation="vertical"`;
it lies across the top on a narrow screen). It reads the connector's settings
when it opens; **Save** applies only what changed and closes, **Cancel** drops
it. A failed or refused value keeps the dialog open with the reason.

- **EV**: **Vehicle** (the presets of `EV_PRESETS` with their battery and
  power, **Custom**, and the saved [vehicle profiles](#settings-page); a
  preset fills Battery and Max power; a model name that is no preset — an
  applied profile, a scenario's EV — is listed under its own name, where it
  used to read **Custom**). Picking a profile fills Battery and Max power and
  takes its curve, current type and phases; the line under the select
  summarizes what will run (`DC · 12-point charging curve`,
  `AC · 3 phases · flat charging curve`) with the profile's
  [resolution notes](../concepts/vehicle-profiles.md#resolution-to-ev-settings). **Battery**
  (kWh), **Max power** (kW), **Initial SoC** and **Target SoC** (%), checked on
  Save (battery and power above 0, SoCs within 0–100), then `setEVSettings`.
  **Charging behavior** (#835) picks a
  [vehicle behavior](../concepts/vehicle-behavior.md) preset (**None**,
  **Immediate**, **Stop asking at the target SoC**, **Start after 15 minutes**,
  **Overnight**, **Pause 2 min after 5 min**, **Cut to 3.7 kW from minute 5 to
  10**) as `vehicleBehavior: { preset }`; **None** removes it. A behavior set
  over the control plane that is not a bare preset reads **Custom** and is
  kept as it is unless another preset is picked.
  **Sync SoC and meter through the battery capacity** is the simulator-wide
  preference that derives one from the other with the battery capacity and the
  initial SoC; it needs a capacity above 0 kWh. It is read when the dialog
  opens (`getSocMeterSync`) and applied to the connector then, as the former
  Meter & SoC dialog did; a toggle is staged until **Save**, which saves it
  (`saveSocMeterSync`) and applies it (`setConnectorSocMeterSync`). Until the
  preference is read the switch is disabled; if it cannot be read, the dialog
  says so.
- **Auto meter** (#418): **Enabled**, `every [n] s` (how often the register
  moves; on 1.x the MeterValues themselves go out every
  `MeterValueSampleInterval`, #722; on 2.x they follow `n`), **Stop at target SoC**,
  the presets **Constant 7.4 kW**, **Ramp and hold** and **Taper (DC-like)**
  (under the EV's max power), and the **curve editor**: power (kW) over the
  session (minutes) as an SVG, points dragged with the pointer (kept between
  their neighbours, at whole minutes and 0.1 kW, and under the EV's max power,
  drawn as a dashed red line), a points table (minute, kW, ✕; at least two
  points) with **+ Add point**, and a summary (duration, energy over the curve
  and its share of the battery, peak, the number of meter updates at the
  interval). It starts on the connector's live configuration, else the one
  saved for it, else the default; when the saved one cannot be read, the tab
  says so and offers no editor (it would start on the default). **Save**
  applies the configuration (`setAutoMeterValueConfig`; a running transaction
  picks it up at once) and stores it (`saveAutoMeterConfig`), reported apart.
  The saved copy is only read back by this dialog: a restart does not restore
  it into the connector.

The connector's `AutoMeterValueConfig.curvePoints` is **cumulative energy**
(kWh over seconds) that the simulator evaluates as one Bézier over all its
control points, not power samples, so the editor converts at the boundary
([`powerCurve.ts`](../../apps/web/src/console/pages/cp/powerCurve.ts)): a constant power
is written as the exact two-point line; any other shape as its energy integral
sampled once a minute (at most 240 points, uniform times), which the Bézier
follows within a few percent, smoothed over a couple of minutes around a
corner. Reading, 12 or more uniform samples are read as samples; any other
curve is evaluated as the simulator evaluates it and turned back into the
fewest power points that draw it. An untouched curve is saved as it was. The
scenario editor's meter node keeps its own Bézier editor
(`MeterValueCurveModal`).

#### Simulator controls

**Controls ▾** unfolds, inside the card, _Simulator controls — what a real
charger would not do by itself_, three groups that each report their own
failure (`role="alert"`) and wait for their own call:

- **Readings**: SoC `[n] %` **Set** / **Clear** (`setConnectorSoc`; Clear
  means the next MeterValues carries no SoC; with sync on, Set also moves the
  meter), Meter `[kWh]` **Set** (`setMeterValue`, in Wh), **Send MeterValues
  now** (`sendMeterValue`). Until edited, the fields follow the live readings.
- **Status and faults**: a status and **Send status** (`sendStatusNotification`),
  an error code and **Send Faulted**: Faulted with that code (#434), any code but
  `NoError`, `InternalError` by default (before #434 the console sent none, so
  the charge point reported the connector's current error code). The
  availability line says the CSMS sets it with ChangeAvailability.
- **Connector**: **Plug in** / **Unplug** (the stepper's calls; Unplug is
  pressable during a transaction, which makes it an EV-side disconnect) and **Remove
  connector** (#419), which asks first. The removal is not saved: the
  connector comes back when the charge point is created again (a reload in
  Local mode, a daemon restart).

#### Scenario card

Under each connector card, its **scenario card**
([`ScenarioCard.tsx`](../../apps/web/src/console/pages/cp/ScenarioCard.tsx)) shows the
scenario run executing or parked on that connector, else its
[Library](#scenario-library) scenario:

- **A run is live**: its name as the title, a button (`›`) that opens the
  scenario in the [run panel](#scenario-runs-panel-and-page) (see
  [below](#opening-the-scenario-in-the-side-panel)), its state, `step k of N · <current
step> · <elapsed>`, **Open run** (straight to the
  [run page](#scenario-runs-panel-and-page)) and **Stop**; a 3 px progress bar
  under it; while the run waits, what it waits for with the wait controls (see
  [Scenario editor](#scenario-editor-steps-and-graph)). The runs are read once
  for the whole page and filtered by connector. The
  [Scenarios page](#scenarios-page) lists the runs of every charge point.
- **No run**: the assigned scenario's name as the title (a button that opens
  the panel) with _Not running_ — or **No scenario running** and _Pick one from
  the Library to run on this connector._ when none is assigned — then a select (`aria-label="Scenario for connector <n>"`)
  of the Library scenarios, **None** first, showing the one the connector's
  copy came from (its `libraryId`). Changing it assigns at once: the
  connector's persisted definition set becomes exactly one copy of that
  scenario (or empty with **None**), and **Scenario set** shows for 2 s. A
  connector holding a definition that is not a Library copy shows it as a
  disabled `<name> (not in the Library)` entry. **▶ Run** (primary; disabled
  with **None**) starts the connector's copy (`runScenario`); should the
  runtime answer "not found", the copy is loaded into it and run again. **Open**
  and **Edit** open the assigned scenario in the run panel, read-only or
  already in its editor (replacing the former **Edit in Library** link, which
  stays only where no panel is available). **Use on all N connectors** (on a charge
  point with more than one) assigns the same Library scenario to every
  connector, after a confirmation naming the connectors whose different
  scenario it replaces. A failed call is shown under the card.

##### Opening the scenario in the side panel

The scenario's name, **Open** and **Edit** (and a live run's name) put the
scenario in the URL, not in component state, so the view is shareable:
`?connector=<n>&run=<scenarioId>[&edit=1]`, where `scenarioId` is the
connector's definition (the Library copy). Opening from a closed panel pushes
one history entry; swapping, **Edit**/leave-editor and closing replace it.
Changing the connector drops `run` and `edit`.

- **Charge point page** (`/cp/<id>`): the [run panel](#scenario-runs-panel-and-page)
  opens beside the page, `min(960px, 70vw)` wide.
- **Charge Points list** (`/?cp=<id>&connector=<n>`): there is **no second
  panel**; the scenario view **replaces the charge point's content in the
  same side panel** (`?cp=…&connector=…&run=…[&edit=1]`, the list's own
  `view` and filters untouched; its Graph / Steps choice is kept in
  `?pview=`, as `view` is the list's). **← Back to <id>** (or Esc, see
  below) returns to the charge point; the close button closes the whole
  panel.
- **Esc**: in the editor it is the editor's Cancel (asks when there are
  unsaved changes); in the read view it closes the run panel (page) or goes
  back to the charge point (list); another Esc closes the list's panel.
- The connector table and cells of the Charge Points list only select a
  connector (opening the panel on the charge point); the scenario entry point
  is its scenario card.

#### Message log tab

The bottom panel's **Message log** tab (#421) is the
[Message Log page](#message-log-page)'s viewer (`LogViewer`) on this charge
point's lines, oldest first: the filter sidebar (Level, Type, Connector,
Direction, Action; no Charge point group, the lines are all this one's), the
toolbar (**Filters**, `<n> total / <m> filtered`, Auto-scroll, Download, Clear
screen, Clear screen + DB; it wraps, #405), the search box and the table. In
the **side panel** the filter sidebar starts **closed**, so the table gets the
whole width; on the full page it starts open. The **Filters** button opens and
closes it either way. The panel's
header bar has **Open in Message Log →**, a link to `/logs?cp=<id>` (the id
URL-encoded), while this tab is open. The viewer fills the panel's body, so
its height follows the panel's.

The **Connector filter follows the selected connector**: selecting connector 2
(a card click on the page, the `#2` tab in the side panel) leaves only the
lines that reference connector 2, and selecting another connector narrows it to
that one. (Lines that name no connector, such as the charge point's own
traffic, are hidden while a connector is selected.) While the filter is exactly
the selected connector, a chip **Connector _N_** with a **×** button
(`aria-label="Show every connector"`) sits in the header bar beside **Open in
Message Log →**; the **×** clears the filter. To widen it instead, tick other
values in the sidebar's Connector group (add `(none)` for the charge point's
own traffic): the chip then disappears, and the choice holds until the
selection changes again. With the sidebar closed, the **Filters** badge counts
the Connector group. The `LogViewer` takes this as the controlled props
`selectedConnectorIds` / `onConnectorFilterChange`, like the charge point
filter.

- **Download** saves every persisted log row of the charge point as JSON
  Lines (`ocpp-logs-<cp>-<timestamp>.jsonl`, the
  [log format](../concepts/log-format.md));
- **Clear screen** hides the lines on screen;
- **Clear screen + DB** also deletes the persisted rows (`logs.clear` in
  Remote mode). Before #421 the console's **Clear screen + DB** left the
  persisted rows in place.

The viewer replaced the compact one-line-per-message list the charge point
page used since the redesign. The run page shows no message log, so a run's
traffic is read here or on the Message Log page.

#### Transactions tab

The bottom panel's **Transactions** tab (`?tab=transactions`) lists the charge
point's [charging sessions](../concepts/charging-sessions.md) (#447), newest
first: one row per transaction, the same columns for every OCPP version —
**Started** (local time), **Connector**, **Transaction** (the id, truncated
with the full value in its tooltip), **idTag**, **Duration**, **Energy**
(in kWh, two decimals), **Stop reason** (the 2.x `triggerReason` in its
tooltip) and **Outcome**, a coloured dot (active blue, completed green,
interrupted amber, failed red) with, when the CSMS refused the id, `CSMS
answered <status>` in its tooltip. A value the simulator does not know (an
active session's end, a 1.6 id the CSMS never assigned) shows as `—`, never a
guess.

The tab reads the newest 50 sessions (`sessions.list` in Remote mode, the
in-browser charge point in Local mode) when it opens, then applies each
session the charge point pushes (`charging-session`): a known one is replaced
in place, a new one is added at the top. It has no paging and no **Refresh**
button. A failed read — against a daemon older than #447, for one — shows the
error instead of an empty table. Before #447 the tab listed the
transaction-type entries of the charge point's state history.

#### Configuration tab

The bottom panel's **Configuration** tab (`?tab=configuration`, #612) lists the
charge point's OCPP configuration keys (`cp.config_keys.get` in Remote mode, the
in-browser charge point in Local mode): **Key** (a 2.x station also shows the
Device Model `Component.Variable[instance]`), **Value** and **Access**. A
writable key has an input and a **Save** button; a read-only key shows its value
only. A refusal (read-only key, value outside the key's type or bounds) appears
under that row; `RebootRequired` says the value takes effect after a reboot. A
write-only value is never shown. Strings are in the `cp.configKeys.*` keys of
all three locales.

#### Operational events tab

The bottom panel's **Operational events** tab (`?tab=events`, #448) renders the
charge point's [operational timeline](../concepts/operational-timeline.md),
oldest first: a table of time (local, to the millisecond), the entry's kind as
a badge (faults and rejections red, recovery green, connection events blue),
connector and summary, under a `<n> events` count and a **Refresh** button.
Entries of a network-fault incident carry a red left border, and the
incident's `recovery_completed` summary gives the recovery time. An entry
attributed to a scenario run has a **View run** link to the
[run history](#scenario-runs-panel-and-page)
(`/scenarios/runs?run=<runId>&runCp=<cpId>`).

The tab reads the timeline when it opens, then appends each entry the charge
point pushes (`timeline-entry`), without reading it again. A pushed entry that
skips a `seq` (events missed while the daemon connection was down) makes it
read the whole timeline again; **Refresh** does the same on demand. A failed
read shows the error instead of an empty table. Local mode reads the
in-browser charge point directly; it has no scenario entries and no run links.
Not to be confused with **Session analysis**, which rebuilds a session from
the OCPP message log.

### Message Log page

The global **Message Log** (`/logs`) is the old log screen's shape, restyled
with the console's tokens: the `LogViewer`
([`log-viewer.tsx`](../../apps/web/src/components/ui/log-viewer.tsx)) fills the window
under a header that keeps **Pause** / **Resume** (it stops the console's log
buffer from taking new lines, so it belongs to the page, not to the view).
The viewer has three parts:

With a daemon that has more than 100 charge points the page follows only the
selected ones (`?cp=`), and a line above the viewer says so and has a box to
add one. A charge point's own page and panel always follow it. The lines from
before a charge point was selected are in the stored log (**Download**).

- **Filter sidebar.** Groups with a checkbox and a count per value, a
  _Filter values_ box in each, folded by their uppercase heading: **Charge
  point** (shown once a line has arrived), **Level** (a status dot per level),
  **Type**, **Connector** (the ids a message names, `(none)` for the rest),
  **Direction** (Sent / Received, parsed from the OCPP frame) and **Action**
  (the OCPP action; a response takes the action of the call it answers). Ticking
  several values of one group matches any of them; groups combine with AND, and
  the counts are over all lines, not the filtered ones.
- **Toolbar** (wraps in a narrow window, #405): a **Filters** button (first;
  `aria-pressed`, it shows or hides the sidebar, which stays mounted so the
  ticked values survive; while the sidebar is closed and some groups have a
  selection, a small count badge on the button shows how many groups, so a
  hidden filter is never invisible; the page starts with the sidebar open,
  `defaultFiltersOpen={false}` starts it closed), `<n> total / <m> filtered`,
  **Auto-scroll** (keeps the table at the newest line), **Download**,
  **Clear screen** and **Clear screen + DB**; under it a **search** box over the
  message text.
- **Table**: Timestamp (UTC, `HH:mm:ss.SSS`, mono), Charge point (with the
  group), Level, Type, Direction, Action (mono) and Message, one line each. A
  level, type and direction is a colored dot and its text, not a filled badge.
  A long message scrolls sideways instead of wrapping; the chevron at the start
  of the row expands it to the whole message with the first JSON object
  pretty-printed.

The newest line is at the bottom. The charge point group is `?cp=<id>`,
repeated for several (`?cp=CP-A&cp=CP-B`): the page opens with them ticked (the
**Open in Message Log →** link of the charge point page sets one, and an id no
line has yet stays listed), ticking writes the parameter back by replacing the
history entry, and unticking the last one removes it. **Download**,
**Clear screen** and **Clear screen + DB** act on the ticked charge points, on
all of them when none is ticked:

- **Download** saves the persisted rows, not the filtered lines on screen, as
  one JSON Lines file: `ocpp-logs-<cp>-<timestamp>.jsonl` for one charge point,
  `ocpp-logs-selected-…` for several, `ocpp-logs-all-…` for none ticked;
- **Clear screen** drops those charge points' lines from the console's buffer
  and leaves the persisted rows;
- **Clear screen + DB** also deletes their persisted rows (`logs.clear`, once
  per charge point); progress and the result (or the failure) are shown in a
  [toast](#toast-notifications).

#### Trace tab

Two tabs sit under the header: **Log** (the `LogViewer` above, the default)
and **Trace** (`?view=trace`; switching replaces the history entry and keeps
`?cp=`). Only the active tab is mounted. **Trace** shows the same buffer's
OCPP-J frames as [trace records](../concepts/trace-format.md) in the
[Open OCPP Trace viewer](https://github.com/open-ocpp-trace/viewer)
(`@open-ocpp-trace/viewer-react`, loaded as its own chunk when the tab
opens), in
[`TraceView.tsx`](../../apps/web/src/console/components/TraceView.tsx):

- **What it lists.** Each `Sent:` / `Received:` line goes through the
  simulator's own converter, `logLineToTraceRecord` and a `TraceCorrelator`,
  serialized the way the CLI's `--trace-output` writer does
  ([`traceFeed.ts`](../../apps/web/src/console/lib/traceFeed.ts)). Every
  other line, SOAP exchanges included, is not a frame and stays in **Log**; a
  note above the viewer says so. A CSMS CALL's `Inbound validation:` line
  becomes its `meta.validation` when both arrive in the same buffer update.
  Each record carries its charge point's `ocppVersion`, from the snapshot's
  `config` in remote mode and from the browser's config in local mode, mapped
  the way `--trace-output` does (`toTraceOcppVersion`); a charge point whose
  version is unknown gives records without one. Records carry no
  `connectorId` yet: the converter does not set it (#999).
- **Feed.** One viewer store per visit of the tab, filled from the buffer
  when the tab opens, then fed only the lines it has not seen (ids
  `sim-seq-<seq>`). When the buffer (2000 lines) overflowed past lines the
  tab had not read yet, a **dropped** gap is listed where they were.
- **Correlation.** Responses pair with their CALL per charge point (scope
  `chargePoint`): two charge points may receive CSMS CALLs with the same
  message id.
- **Filters.** The viewer's own panel (charge points, directions, message
  types, actions, text search). Its charge point group is the page's
  `?cp=`, shared with **Log**; the other choices are kept while the tab
  stays open.
- **Export.** **Export selection** and **Export filtered** download the
  records as `ocpp-trace-<scope>-<timestamp>.jsonl`, in the trace format.
- **Detail panel.** The inspector shows the selected entry; its payload is
  syntax-highlighted
  ([`jsonHighlight.ts`](../../apps/web/src/console/lib/jsonHighlight.ts),
  lenient: a cut or redacted payload stays readable). The raw frame, error
  details and meta are not: viewer-react 0.1.0 hands the host the payload
  only. **Hide details** / **Show details** in the toolbar folds the panel
  so the list takes its width; the choice is kept in `localStorage`
  (`ocpp-cp.console.trace.detailsHidden`).
- **Look and language.** The viewer follows the console's dark mode, its
  `cx-*` colors and fonts, and its controls are restyled like the console's
  buttons, inputs and section labels
  ([`TraceView.css`](../../apps/web/src/console/components/TraceView.css));
  its texts go through react-i18next
  (`dashboard.logs.trace.viewer.*`); a few rare ones (inspector markers,
  error texts) stay in English.

The viewer packages (`@open-ocpp-trace/viewer-core`,
`@open-ocpp-trace/viewer-react`) come from GitHub Packages, like the trace
SDK: `bun install` needs a `GITHUB_TOKEN` with `read:packages`
([CONTRIBUTING.md](../../CONTRIBUTING.md)).

### Scenarios page

The Scenarios page (`/scenarios`) has the header **Scenarios** with the
Library's `<n> total` (Library scenarios, not the connectors' copies), the
**Import JSON** and **+ New scenario** actions, and two tabs under it. `?tab=library` opens the **Library**; without it (or with
any other value) the page opens on **Active runs**. Switching tabs replaces the
history entry and keeps the other parameters.

**Active runs** lists the live scenario runs (`running`, `waiting`, `paused`
or `stepping`) of every charge point, read per charge point like the scenario card
and re-read when a scenario event arrives on that charge point. It has:

- **State tiles**: **All** and one tile per state (running, waiting, paused,
  stepping) with its count. The tiles are the state filter: the pressed one
  sets `?state=<state>`, **All** clears it. The counts always cover every run,
  not the filtered list.
- Two comboboxes: **Scenario** (`?q=`, a substring of the scenario name; the
  options are the names of the live runs) and **Charge point** (`?cp=`, a
  substring of the id; the options are every charge point, with its status dot
  and OCPP version), and a `<shown> / <total>` counter. The filters replace the
  history entry, so a reload or a shared link shows the same list.
- One row per run: the state, the scenario name over `<charge point> #<connector>`,
  the current step with `k/N · <elapsed>` and a thin progress bar (left out
  while the scenario's node count is unknown), and the controls: **Skip** on a
  `waiting` run (continue past the parked wait, #240), **Next** on a `stepping`
  run (one step), and **Stop** on every run. A failed control is logged and
  shown under its row. There is no **Pause** or **Resume**: the service has no
  method for either, so a `paused` run only offers **Stop**.

The tab says **No scenario is running.** when no charge point has a live run,
and **No active run matches the current filters.** when the filters leave
none.

**Library** is where scenarios are kept and edited — see
[Scenario Library](#scenario-library) below.

Clicking a row of either tab opens the scenario in a **side panel** beside the
list (the same panel shell as the [Charge Points list](#dashboard): resize,
**Esc**, a click on the page's background, or the **Close side panel** button
closes it). The panel is in `?open=`, so a reload or a shared link reopens it;
each part is URI-encoded:

| `?open=`                            | Panel                                                                                                                                                                                                   |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `run:<cp>/<connector>/<scenarioId>` | An active run's row: the [run panel](#scenario-runs-panel-and-page).                                                                                                                                    |
| `def:<cp>/<connector>/<scenarioId>` | A Library row: the definition panel, `def:__library__/cp/<id>`. An older link naming a charge point's own scope (`cp` in place of the connector is its charge-point scope) still opens that definition. |

`&edit=1` beside `?open=` shows the panel's **edit mode** (see
[Editing in the side panel](#editing-in-the-side-panel)), so a reload keeps it;
with `?open=` the `edit` parameter is always this flag, never the Library
tab's inline editor (`edit=<id>`, which has no panel).

Opening from a closed page adds one history entry; clicking another row swaps
the panel and replaces it; clicking the open row again closes the panel.
Closing replaces the entry and keeps the tab and the filters; opening,
swapping and closing leave the edit mode. A click on the page background does
not close a panel in edit mode (its unsaved changes would be lost). A row's own
controls (**Skip**, **Next**, **Stop**, **Edit**, the enabled box, the
`…` menu) keep their job and do not open the panel. The open row is highlighted
(`data-selected="true"`).

The **definition panel** shows the scenario's name, `Library`, its step count
(and branch count: the lanes that run, of every branch point that picks or
fans out), **Edit scenario** (the panel's
[edit mode](#editing-in-the-side-panel)), **Used by** — the
connectors assigned a copy of it, as chips linking to
`/cp/<id>?connector=<n>`, a running one marked with its run state's dot, or "no
connector uses it" — and its steps in the Steps view without any run state.

#### Scenario Library

Scenarios are edited in one place, the Library; each connector picks which
Library scenario it uses on the [charge point page](#charge-point-page).

**Storage.** There is no new table or schema change. A Library scenario is an
ordinary scenario definition stored through the per-scope definition API
(`scenario.definitions.*` in Remote mode) under the reserved charge point id
`__library__` with no connector; it keeps `targetType: "connector"` and no
`targetId`. No charge point is ever instantiated for that id, `state.reset`
wipes it with everything else, and `cp.delete` never touches it
([State persistence](../concepts/state-persistence.md)). A connector **uses**
a Library scenario when its own scope holds a copy of it: the scenario
retargeted to the connector, with `libraryId` naming the Library scenario
([scenario format](../concepts/scenario-format.md), v1.4) and the id
`<libraryId>@<cpId>#<connector>`, so assigning the same scenario again replaces
the copy rather than adding one. That copy is what the runtime, auto-start and
`listScenarios` read. The data model is kept behind the helpers of
[`apps/web/src/console/lib/scenarioLibrary.ts`](../../apps/web/src/console/lib/scenarioLibrary.ts).

**The tab.** The template gallery (the first eight [templates](scenario-templates.md)
as cards; **Browse all N templates** above it opens the template browser, see
below), the **Charge point** filter (`?cp=`, an
exact id: the scenarios some connector of that charge point uses; the charge
point page's **Scenarios** menu item opens it with this set) and **Enabled
only**, then one row per Library scenario:

| Column   | Shows                                                                                                              |
| -------- | ------------------------------------------------------------------------------------------------------------------ |
| Scenario | The name, the description under it (muted).                                                                        |
| Steps    | The step count of the Steps view's block tree; a scenario without a START shows its node count and a `graph` chip. |
| Used by  | `<n> connectors` (the connectors holding a copy; the tooltip names them), or —.                                    |
| Running  | One state pill per live run of a copy, or —.                                                                       |
| Enabled  | A checkbox; a change saves the Library scenario and re-pushes it to its users.                                     |
| Edit     | **Edit** (the inline editor) and the `…` menu: **Duplicate**, **Export JSON**, **Delete**.                         |

**+ New scenario** asks for a name only and **Use template** and **Import JSON**
ask nothing: each creates a Library scenario (a template instance or an
imported file loses its connector target; an imported id already in the
Library gets a fresh one) and opens it in the editor. **Delete** confirms,
naming the connectors that use the scenario; it removes the copy from each of
them (their other definitions stay), then the Library scenario.

**Template browser.** The gallery only shows eight cards, so **Browse all N
templates** (N is every built-in template, 40+ with the `cert16-*` suites)
opens a dialog, **Scenario templates**
([`TemplateBrowserDialog.tsx`](../../apps/web/src/console/pages/scenarios/TemplateBrowserDialog.tsx)),
split in two. On the left: a search box (focused on open; matches the name or
the description, case-insensitive), the count `N of M`, and a scrollable list
with one row per template: name, target type chip (`chargePoint` /
`connector`), the description (two lines) and **Use template**. A click on a
row selects it; **↑ / ↓** in the search move the selection and **Enter** uses
the selected template. The selection starts on the first template, and falls
back to the first one still listed when the search hides it. On the right, the
selected template as the scenario editor would show it, read-only
([`TemplatePreview.tsx`](../../apps/web/src/console/pages/scenarios/TemplatePreview.tsx)):
its name, description, step and branch count and trigger, a primary **Use
template**, the **Graph / Steps** views (Graph first and by default; loops drawn as in the
editor; no `+` controls), and, for a step picked there, the editor's inspector
with every field disabled. A shape the views cannot draw is listed as an
outline. In a narrow dialog the two sides take turns: a row opens the preview,
**← Templates** goes back. **Use template** creates the Library scenario exactly
like the gallery's button and closes the dialog. The search starts empty each
time the dialog opens. (This dialog is the only way to a template beyond the
first eight.)

**The editor.** `?edit=<id>` opens the [editor](#scenario-editor-steps-and-graph)
in place of the table, with the header `← Library`, the name, the trigger, the
enabled flag and **Save**, and under it **Used by** chips (a running one
marked). Saving writes the Library scenario, then re-pushes the copy to every
connector using it, in parallel (each connector's copy keeps its id; its other
definitions stay), so **Save** reads **Save and apply to <n> connectors** when
there are any. Re-pushing replaces the connector's definition set, which the
daemon answers by reloading the connector's runtime and discarding a run in
flight: when a copy is running, a confirmation says **A run of this scenario
is active on <n> connectors and will be stopped. Save?** first.

**Migration.** State written before the Library existed has definitions only
on the connectors. When the Library tab opens with an empty Library while
charge points hold definitions, each distinct definition (keyed by
`templateId`, else by name) is copied into the Library once, and every
connector definition is re-saved with `libraryId` set to its Library entry
(keeping its id). It runs once per page load and logs a summary line
(`[scenario library] migrated …`); a non-empty Library makes it a no-op. A
Library emptied later (every scenario deleted) is filled again the same way on
the next load from what connectors still hold.

**Charge points arriving late.** The Library is read and watched on its own,
independently of the charge point list; the connectors' copies (Used by,
Running) are re-read when the charge point list changes and whenever a scope's
definitions change, so in Local mode, where the registry fills in after the
page mounts, a hard reload of `/scenarios?tab=library` still shows the
Library and its users.

### Scenario runs: panel and page

A scenario run shows in two places with the same content: the **run panel**
(beside the Scenarios page's Active runs, beside the full charge point page
at `/cp/<id>?connector=<n>&run=<scenarioId>`, whose **Close** removes `run`
and replaces the history entry, or in place of the Charge Points list panel's
charge point; it opens for a scenario that is **not running** too, see
[Opening the scenario in the side panel](#opening-the-scenario-in-the-side-panel)) and the read-only **run page**
(`/scenarios/run?cp=…&connector=…&id=…[&run=<runId>][&view=steps]`). Both
show the scenario name, `<charge point> #<connector>`, the run state,
`k / N · <elapsed>` and a progress bar, **Start** or **Stop**, the wait
controls while the run is parked, and **Edit scenario**: in the panel it
switches the panel to its [edit mode](#editing-in-the-side-panel)
(`&edit=1`, on the charge point page `/cp/<id>?connector=<n>&run=<id>&edit=1`);
on the run page it links to the [editor](#scenario-editor-steps-and-graph).
Either way a copy of a [Library scenario](#scenario-library) edits the Library
entry (its `libraryId`), and a definition that is not a copy edits itself. The
panel's expand button goes to the run page (with `run=<runId>`); the page's **← Back**
returns to where it was opened from (the panel, still open), else to
`/scenarios`. **Start** is disabled for a charge-point-scope scenario (it
runs per connector when its trigger fires). A run of a charge-point-scope
scenario on a connector is found in the charge point's scope, and **Edit
scenario** opens it there (or in the Library, for a copy).

The run page has no message log (the charge point page and the Message log
page hold the traffic); its **Run history** stays under the steps, full width.
It also has a **Graph | Steps** switch, kept in `?view=` (replacing the
history entry; Graph is the default, `?view=steps` opens Steps). The panel has
the same switch (Graph by default, fitted to the panel; `?view=steps`, on the
Charge Points list `?pview=steps`), and under the steps its own **Run
history** — the connector's recorded runs, or _No runs yet_ — so the last
outcome shows without a live run. The panel is resizable (drag its left edge
or use ←/→); it opens at `min(960px, 70vw)` for a scenario, a width the
operator chose wins. A small **Open in Library** link in its header goes to
the Library editor.

- **Steps** — the [block tree](#editor-model-block-tree) drawn top to
  bottom, one box per step, numbered in tree order (a branch point, then
  each of its lanes, then what follows): the step type's tile (its
  category's [icon](#icons) and colour), its title and summary, the state
  pill on the current step and a check on a done one; steps not reached yet
  are dimmed. A **branch point** — a START with several edges, a `switch`, a
  `choice`, a step with more edges than its first — is its box (none for
  START) over a framed block: a header saying how it picks (**Switch on
  `<value>`**, **Choice: one option at random, by weight**, **Start: all
  run**, **Only the first runs**), then its lanes side by side, each under a
  lane tag: the lane letter (`A`, `B`, … in the lane colour), the condition
  chip (`case-0 → "Accepted"`, `default`, `option-1 · 30% · "slow"`, `all
run`, `runs`, `ignored`, `unpickable: case-7`) and the lane's step count
  (`done/total` during a run). A lane the executor never takes (_ignored_,
  _unpickable_) is dashed and muted. A lane holds its own steps, branch
  points and loops, to any depth. Where the lanes meet again the block ends
  with **Continues at step N** and the sequence goes on below it. A
  **loop** is drawn like Scratch's "forever" block: its steps sit inside a
  C-shaped block (tinted purple) whose top arm reads **Repeat forever** — or
  **Repeat** when a `switch` / `choice` inside may leave it — plus "each
  round waits at step N first" when the loop starts at a Delay or a trigger,
  and whose bottom arm reads **Back to step N**. A loop drawn by a
  [loop edge](../concepts/scenario-format.md#loop-edges-schema-110)
  (schema 1.10) says its bounds on the top arm instead, in the order
  `times`, `forSeconds`, `until`: **Repeat 3 times / for 2 h / until
  `$from: connector.power.soc` is `≥ 80` (whichever first)** — the `until`
  cases as chips (a `$match` case described as in a switch's lane chip),
  _(whichever first)_ only with two bounds or more — or **Repeat forever**
  when the loop edge has none; a malformed `loop` reads **Repeat (bounds
  unreadable: …)**. A bounded loop can stand anywhere in a lane: the steps
  after its block run once a bound fires. A lane of a branch point
  inside the loop that never comes back to the loop's first step leaves the
  loop: its tag in the block says **Leaves the loop (below)**, and its steps
  follow the block under **After leaving the loop at step N** (they run once).
  A sequence that ends in a jump elsewhere gets a one-line note: **Then back
  to step N** (a back edge that is not a loop) or **Then on to step N** (a
  join). Steps nothing reaches are listed last under **Steps nothing
  reaches**.
- **Graph** — the same block tree drawn as connected cards, laid out
  recursively ([`treeGraphLayout.ts`](../../apps/web/src/console/lib/treeGraphLayout.ts)):
  a START dot, then a column of cards; under a branch point its lanes stand
  side by side, each as wide as what it holds (a nested branch point widens
  its lane), each under a lane tag (letter, condition chip, step count; dead
  lanes dashed and muted). The branch point's curve ends at the top of the
  tag and the lane goes on from its bottom, so no curve crosses a tag's
  text. Lanes that meet again run into a merge point below the lowest lane,
  and the sequence goes on under it; a lane end is an END ring. A loop is a
  tinted rounded rectangle behind its body, labelled **Repeat forever** /
  **Repeat** (and "each round waits at step N first"), or with a loop edge
  its bounds as in the Steps view (the label truncates; the full text is its
  tooltip), with a solid purple
  return arc from each way back, down the rectangle's left side into the
  loop's first card; a lane that leaves the loop stands right of the
  rectangle, its curve crossing the rectangle's edge; every lane that
  leaves the loop, at any depth, has its tag marked with a leave icon. A
  bounded loop goes on from the bottom of its rectangle to the block after
  it. A
  jump (a link: a back edge that is no loop, a join) is a dashed orthogonal
  line with an arrowhead: out of the source card's side, up or down a
  channel (beside everything between the two rows, or the corridor between
  two columns), across the gap row above the target and down into the
  target's top corner; of the channels, the shortest that crosses no card
  or lane tag and keeps clear of END rings, `+` discs and merge points
  wins, each further jump in a channel one step aside. When every plain
  route crosses a card, routes that leave along the source's own gap row, or
  enter along another free row above the target, are tried too; when none is
  clean (none of 30000 random layouts needed it), the jump is drawn as a dashed
  curve beside everything instead, and may cross cards. An edge back into a
  START that fans out is not drawn (START has no card). Steps nothing reaches
  stand in a column on the right under **Steps nothing reaches**. A
  travelled path takes its lane's colour; the canvas scrolls sideways when
  wider than its column. It is drawn by the console itself (SVG and placed
  cards), not a graph library.

Both views draw any scenario with a START. A scenario without one is shown
as a flat list in definition order instead, marked "order approximate".

### Scenario editor: steps and graph

The editor shows one scenario in two views, switched by the **Graph | Steps**
toggle and kept in the URL (`&view=steps|graph`). Graph is the main view: it
is the default and the toggle's first option, and `&view=steps` opens Steps
(the template preview opens on Graph too). It opens inline on the
Library tab for a [Library scenario](#scenario-library)
(`/scenarios?tab=library&edit=<id>`, header `← Library`, **Save and apply to
<n> connectors**, **Used by** chips), as the per-connector editor
(`/scenarios/edit?cp=…&connector=…&id=…`, header `← Back`, the target chip and
**▶ Run**) for a definition of a charge point's own scope that is not a
Library copy, and in a [side panel](#editing-in-the-side-panel). **Edit
scenario** everywhere edits the Library entry when the scenario is a Library
scenario or a copy of one (`libraryId`). All use the same content
([`ScenarioEditorContent`](../../apps/web/src/console/pages/scenarios/edit/ScenarioEditorContent.tsx)):

**Graph canvas and side panel** (editor and template preview alike). The
Graph view is its own scroll container (both axes, at most 75% of the window
high), so a wide graph (a switch with many lanes, e.g. template
`dataflow-authorize-branch-16`) never draws under the right-hand step panel;
it opens scrolled to the trunk. Its toolbar has **−**, **+**, **Fit** (the whole
graph visible, never above 100%) and **100%**; Ctrl/⌘ + wheel zooms (25%–200%).
The zoom (a number or `fit`) is remembered in `localStorage`
(`ocpp-cp.console.graph.zoom`, one value for every Graph view). The step panel
folds into a thin rail with the round button on its edge (`aria-expanded`),
remembered per view (`ocpp-cp.console.scenario.inspector.collapsed`,
`ocpp-cp.console.template.inspector.collapsed`); selecting a step expands it.
Both stores are best effort: blocked storage only means nothing is remembered.

- **Steps** — the run views' Steps view of the block tree, with its
  controls. Every structural edit goes through the tree's operations
  ([below](#editor-model-block-tree)), and every control is enabled from
  `editCapabilities`: a control that does not apply is disabled with the
  reason as its tooltip, and a refused keyboard edit (Alt+↑ / Alt+↓, Delete)
  says why in a line above the steps. A click selects a step (a branch
  point's box too): its form opens in the inspector (beside the steps,
  sticky, when the editor is wider than about 860 px; under them when it is
  narrower), whose header holds **Add a branch** (a `switch` / `choice`),
  **Repeat from this step to the end of its lane** (`wrapInLoop`), **Stop
  repeating** (`unwrapLoop`, shown for a step a loop repeats), move up /
  down **within its sequence** and delete. Hovering the gap before a block
  shows a small `+` (**Insert step between n and n+1**, or **Insert step
  before step n** at the top of a lane) that opens the step picker there
  (known limitation: the root sequence has no `+` before step 1; insert
  after it and move the new step up);
  **+ Add step** at the end of each sequence appends (it is left out under a
  block every path of which ends on its own, and disabled with the reason
  where nothing runs). The step picker lists the types in groups (Status,
  Transaction & reservation, Meter & EV, Wait & Trigger, Flow control, OCPP
  messages, Station quirks & config), each with the same icon as its step
  card; hovering or focusing (ArrowUp / ArrowDown) a type describes it in a
  pane beside the list, and the search matches titles and descriptions. An
  entry that cannot go to that place stays listed but is marked disabled
  (`aria-disabled`, still hoverable and focusable): picking it does nothing,
  and the pane shows why under its description (also its tooltip). Under
  Flow control, **Repeat** (where the view passes `onPickStructure`: both
  views of the editor) opens an empty Repeat block at that place (UI only;
  nothing is saved until a step is in it). At the end of a lane that ends
  (END, a jump, nothing) the repeat is a plain back edge and repeats until
  the run stops, as before. Anywhere else — steps follow it, or the lane
  goes on to a merge — it is written as a loop edge with the default bound
  `times: 3` so the steps after it stay reachable, the block says so, and
  its step picker refuses Switch, Choice and End (a bounded loop is checked
  after its last step, which must go on: `cannot.loopNeedsNextStep`). It is
  refused only as a loop's first block (`cannot.loopHeader`) and where no
  step can go. Picking **Switch** or **Choice** inserts a branch
  point with one empty lane per case / option, meeting again at the block
  that followed (`insertForkBlock`). Each step box has a grab handle
  (**Drag to reorder**): dragging shows a drop line, a release moves the
  step within its sequence (a branch point or a loop is one block and stays
  where it is; a branch point's box has no handle; a refused drop says why,
  as a refused key does), **Escape** cancels; a
  focused box takes **Alt+↑ / Alt+↓** and **Delete** (asked first, in the
  page). Each branch point's header has **+ branch** (`addLane`: START, a
  `switch` / `choice` with a case or option no lane has yet — refused with
  "Every case or option already has a branch" otherwise, and on a step's
  extra edges, "Only START, a switch or a choice can take another branch");
  each lane tag has a remove button (`removeLane`, asked first when the lane
  has steps; refused for the last lane and for a running lane whose removal
  would let an ignored edge with its handle run). Under a chain from START,
  **+ Add parallel branch** makes START fan out: the chain becomes its first
  lane, the new lane holds one Delay. The inspector of a sequence's last
  step has the **After this step** select (_End of scenario_, _Go to step
  N_, or _Loop back to step N_ for a step a run comes back from, `setLink`);
  on the step that closes a loop it is disabled and points to **Stop
  repeating**. **Bounds** (on every loop block's top arm, and beside a Graph
  loop's label, where it opens the editor below the label) edits when the
  loop ends, built like a switch: **A number of rounds** (`times`), **A
  duration** (hours, minutes, seconds → `forSeconds`) and **Until a value
  matches** — the switch step's own value field and case list
  ([`switchCases.tsx`](../../apps/web/src/components/scenario/forms/switchCases.tsx),
  shared with `SwitchForm`: a `$from` or a constant, cases as constants,
  `$match` cases shown as chips, the duplicate and `$from`-in-a-case
  warnings) (`setLoopBounds`). Each change is written at once to the loop
  edge's `loop` (the edge keeps its id, `kind` and unknown fields; the
  editor writes only the bounds it shows, so unknown keys inside `loop`
  go). Bounds on a plain loop turn its one back edge into a loop edge
  (refused with several back edges, `cannot.loopSeveralBackEdges`, or when it
  leaves a `switch` / `choice`); the branch then ends when a bound fires,
  and steps can be added after the loop. A loop with steps after it (or a
  lane going on to a merge) cannot lose its last bound: that checkbox is
  disabled with "Steps follow this repeat: keep at least one bound"
  (`cannot.unboundedMidLane`). At the end of a lane the bounds can all go;
  `loop` is then removed and the loop edge repeats forever. **Stop repeating** (on the loop block's top arm and in the
  inspector) takes the innermost loop around the step away: its steps run
  once, and every edge that went back to the loop's first step (the closing
  step's, and each lane's that came back) goes on where the loop went on —
  the block after the loop, else where its sequence went (END for a loop
  that ended its lane). Those edges keep their id and fields; only their
  target changes. Lanes that already left the loop stay as they are. Edits never change which lane
  of a `switch` / `choice` an edge runs (see
  [the schema 1.6 nodes](../concepts/scenario-format.md#the-schema-16-nodes)).
- **Graph** — the same tree drawn as on the [run page](#scenario-runs-panel-and-page),
  with the same edits as the Steps view, all through the tree's operations
  and enabled from `editCapabilities`. A click selects a card for the
  inspector (the selected card gets a small ✕ that removes it); a `+` disc
  at the end of each sequence (**Add step after step n**; on an empty lane
  **Add step to <condition>**) and a `+` shown on hover in the gap before a
  block (**Insert step between n and n+1**, **Insert step before step n**)
  open the step picker at that place; **+ branch** beside each branch
  point's card (beside the START dot for START, which fans out a chain)
  adds a lane, disabled with the reason when refused (inside a loop the
  rectangle is wide enough to hold it); a lane tag's ✕ removes the lane;
  **Stop repeating** at the right of a loop's label unwraps the loop. A card drags up or down within its sequence like a
  Steps box (the card follows the pointer over a drop line; a press that
  moves less than 6 px is a click, so it still selects; **Escape**
  cancels); a branch point's card does not drag. A focused card takes
  **Alt+↑ / Alt+↓** and **Delete** the same way. Above the steps, a warning box lists wiring the executor would only half run (`validateScenarioGraph`, see [connection rules](../concepts/scenario-format.md#connection-rules)): a fork after a step, a step nothing reaches, a `switch` / `choice` edge it never takes (no handle it can pick, or a second edge on one handle), an edge to a missing node, a Call Response its branch holds no CALL for, a `replace` trigger whose CALL is never answered. It never blocks Save.
  The editor works the diagnostics out once per change and marks each one
  where it applies ([`graphIssueMarks.ts`](../../apps/web/src/console/lib/graphIssueMarks.ts)):
  - a step it names gets a severity badge (icon and count; rose for an
    error, amber for a warning, blue for info) and a border or inset ring in
    that colour: top-right on Graph cards and Steps boxes, at the right end
    of outline rows. The badge's tooltip and the card's accessible description
    list the messages.
  - in the Graph view, an edge it names that the view draws (the edge into a
    card, a lane's edge, the edge into END or a merge point, a loop's return
    arc, a jump) is stroked in
    the severity colour, with a marker at its midpoint and `data-issue` set
    to the codes on the path. A dashed link stays dashed.
  - an edge the view does not draw (a dangling edge, or any edge in the
    Steps view and the outline) marks its source step as an edge issue
    instead ("On an edge from this step: …").
  - START and END are marked only by a diagnostic about them (in the Graph
    view, beside the start dot and the end rings). `missingStart` names no
    node, so it is listed in the box only.

  Each line of the box that has a step is a button. It selects that step
  (the inspector opens, as a click on the card does) and scrolls it into
  view. Hovering or focusing a line highlights its card or edge. Hovering or
  focusing a marked card tints its lines. The run page and the Library's
  read view have no box and no marks. The template preview shows the marks
  without the box (no shipped template has any). A scenario without a START
  cannot be drawn: it is shown as an outline list (steps in order, following
  their edges, with where each jumps to) whose steps can be selected and
  edited, but not re-wired. There is no ReactFlow editor
  any more (retired in the round that added loops).

The two views share the drag
([`useLaneDrag`](../../apps/web/src/console/lib/useLaneDrag.ts), pointer events, no
drag-and-drop library), the insert picker and the tree's operations, so
they behave the same.

#### Editor model (block tree)

Underneath both views sits one model of the graph, the **block tree**
([`blockTree.ts`](../../apps/web/src/console/lib/blockTree.ts),
`recognizeBlockTree`, now in
[`blockTree/recognize.ts`](../../apps/web/src/console/lib/blockTree/recognize.ts);
its types, structural successors, dominator computation and tree helpers
(`treeNodes`, `assertTreeCovers`, in `blockTree/treeHelpers.ts`), the
write-back (`rebuildFromTree`, in `blockTree/rebuild.ts`) and the edit
primitives (`cloneTree`, `seqAt`, `insertBlockAt`, in
`blockTree/edit/primitives.ts`), the capability checks (`editCapabilities`,
`canWrapInLoop`, in `blockTree/capabilities.ts`) and the edits they simulate
(`applyRemoveStep`, `applyUnwrapLoop`, in `blockTree/edit/applies.ts`) and the
operations themselves (`insertStep`, `moveStepTo` in `blockTree/edit/steps.ts`;
`addLane`, `setLaneExit` in `blockTree/edit/lanes.ts`; `wrapInLoop`,
`setLoopBounds` in `blockTree/edit/loops.ts`; `setLink` in
`blockTree/edit/links.ts`) live in
[`blockTree/`](../../apps/web/src/console/lib/blockTree/) and are re-exported
by `blockTree.ts`): nested sequences of steps, forks and loops, recovered
from the graph the way the executor reads it (`lowerScenario`,
`nextStep`, `pickableHandles`; see
[connection rules](../concepts/scenario-format.md#connection-rules)).
"Structure what can be structured; every other edge stays visible as a link."

- **Forks**: START with several edges (all run), a `switch` / `choice` (one
  lane per handle it can pick, in handle order), and a step with more than
  one edge (only the first runs). A second edge on one handle, an edge with
  a handle the node never picks, and a step's later edges are lanes too,
  marked _ignored_ / _unpickable_, so no edge disappears; a `switch` /
  `choice` whose only edge it never takes is a one-lane fork, not a chain.
  Lanes meet again at the fork's immediate post-dominator (its _merge_),
  and the sequence goes on there. Loops and merges are worked out on the
  edges that run only, so a never-taken edge cannot make a loop or hide a
  merge.
- **Loops**: a back edge whose target dominates its source (a reducible
  loop) makes a loop block; its first exit (file order) is where the
  sequence goes on. Any other back edge (an irreducible loop) stays a link.
- **Loop edges** (schema 1.10, `kind: "loop"`): the loop edge a step follows
  (`loopStep`) out of `S` back to `H` makes a **bounded** loop block
  (`LoopBlock.loopEdge`: its id and `loop`) when it is the only back edge of
  `H`'s natural loop and `S`'s ordinary next edge leaves that loop: the
  body runs from `H` to `S` (its _latch_), and the sequence goes on along
  `S`'s ordinary edge — mid-lane, unlike a plain loop. A loop edge out of a
  fork (a `switch` / `choice`, a step with extra edges), into a header that
  has other back edges, or that is not a reducible back edge stays a link
  (role `loopEdge`, written back untouched).
- **Links**: an edge into a step placed elsewhere (join), a back edge that
  is not a loop, an edge into START, an edge to a missing node, an edge out
  of END. **Detached**: steps no path from START reaches.
- Every node other than END is placed exactly once and every edge is drawn
  once or kept once as a link (`assertTreeCovers`). Recognition never throws
  and depends only on file order, never on sorted ids.

Writing a tree back (`rebuildFromTree`) never changes what the file means:

- an edge is reused by (source, target, handle), else retargeted from an
  unused edge with the same (source, handle) — inserting a step turns `s→t`
  into `s→n` with the same id, handle and unknown fields — else made new;
- reused edges keep their index in `edges` (a new edge takes the slot of the
  edge it replaces, else goes last), and `assertFirstEdgeWins` checks that
  every edge drawn as running is still the one the executor takes (first
  edge to an existing node; first edge per handle), so reordering can never
  revive a dead edge;
- links are written back untouched; existing node positions never move (a
  new node goes just below its predecessor);
- a round trip without edits returns the file unchanged except `updatedAt`
  (checked on every shipped template and docs example, and on seeded random
  graphs, also with random loop edges);
- a bounded loop's edge is matched by id only and never to an ordinary edge
  (nor the other way); it goes from whichever step is the body's latch
  now, so inserting, removing or moving the last step of the body moves the
  loop edge with it, its id, `kind`, `loop` and unknown fields kept. A loop
  edge no loop keeps any more (its loop was unwrapped, or emptied) goes, and
  its id is never reused for an ordinary edge.

The tree's operations (`insertStep`, `moveStep`, `removeStep`, `addLane`,
`removeLane`, `insertForkBlock`, `wrapInLoop`, `unwrapLoop`, `setLink`, `setLaneHandle`,
`setLaneCondition`, `setLoopBounds`) are pure functions of the definition and the tree, and
`editCapabilities` tells which apply to a selection, with the reason
(`scenarios.editor.cannot.*`) when one does not. An edit that would make a
never-taken edge run — removing a lane, a step or a one-lane `switch` while
an ignored or unpickable edge waits behind it, or changing a running lane's
handle — is refused (`revivesDeadEdge`); remove the dead edge first.
Removing the first lane of a step's extra edges is allowed with a note
(`note.promotesNextEdge`): the next edge then runs, which is what removing
the first one means. A bounded loop must keep exactly one latch, a step
that leaves by "next" (and follows no earlier loop edge): an edit that
would end its body with a `switch` / `choice` (inserting one last, moving a
chain switch last, removing the latch after a branch point) is refused with
`cannot.breaksLoopBounds`. `wrapInLoop` makes a bounded loop (`times: 3`)
when something follows the wrapped blocks and a plain back edge otherwise;
`unwrapLoop` on a bounded loop drops its loop edge and the latch goes on
along its ordinary edge. The Steps view and the inspector use them (above);
what the views read off the tree (numbering, condition chips, lanes that
leave a loop) is in [`stepTree.ts`](../../apps/web/src/console/lib/stepTree.ts).
`deriveStepLayout` (the old chain-plus-one-fork projection) no longer draws
any view; it calls a file with any loop edge unsupported.

Both views edit the same definition: unsaved changes survive a switch, and
nothing is written until **Save**. The per-connector editor's Save saves this
scenario only (the connector's other scenarios are kept); the Library editor's
re-pushes it to its users. The name, trigger and enabled
flag are edited in the header in both views, and under it the description and
the collapsed **Scenario EV Settings** (#424): the EV the scenario applies to
its connector when it starts, field by field (an empty field keeps the
connector's value; the placeholders show the Default EV Settings from
**Settings**); a scenario whose fields are all empty saves no EV settings.
Its vehicle select offers the saved [vehicle profiles](#settings-page) too,
copying their values into the scenario (#458).
Whether the inspector (and its empty **Select a step** box) sits beside the
steps or graph or under them follows the editor's own width, not the
window's (a container query: two columns above about 860 px), on the page and
in a side panel alike. The inspector lays its fields out in two columns when
it is wide enough itself (under the steps) and in one beside them.
The editor does not rewrite the trigger from a **Status Trigger** node, as
the classic UI's graph editor did, so pick **On status change** in the header for a scenario that should start
on a status. Before #411 a branching
scenario opened read-only, with a link to the classic UI's graph editor; before
the Library, the Steps view showed only a single chain.

#### The switch and choice inspectors

A step's JSON values are edited without writing JSON. The **value field** (`ScenarioValueField`, used for a
`switch` `value`, a `notify` `requestId` and a `setState` `value`) toggles between **Constant** — a type (text,
number, true / false, null, JSON) and the matching input — and **Read from…** — a root (`call`, `charger`,
`connector`, `state`) and a path with suggestions: the fields each root reports, `payload.` for `call`, and the keys
the scenario's `setState` steps store for `state`; it writes `{ "$from": "<root>.<path>" }`. Any value round-trips:
one it cannot show otherwise (an object, a `$from` on an unknown root) is shown as JSON, unchanged until edited, and
text that does not parse keeps the last valid value with the error beside the field. An unknown field or state key
is noted, not refused.

A **switch** lists its cases, each a constant (cases cannot read from the run) beside the lane it leads to (**Step
n · title**, **End of scenario**, or _no step yet_), with up / down / remove, **Add case**, and a last read-only
**default** row with its lane. A **choice** lists its options with a weight, a bar and a percentage of the total
weight, an optional label and its lane. Reordering or removing an item moves the lanes' edges with their items in
the same change ([scenario format](../concepts/scenario-format.md#the-schema-16-nodes)); removing one whose lane leads
somewhere asks first in the page, naming how many edges the lane holds, and on yes removes that lane's edges only.
Adding an item whose handle already holds an edge in the file (left past the list, never picked so far) asks before
adding, naming where it leads: keep that edge (the new item runs it), detach it (that handle's edges only), or cancel.
A duplicated case value (only the first can match), fewer than two options and a weight that is not above 0 are
warned beside the list; none blocks Save. Malformed lists stay as the file has them: `cases` that are not a list are
shown with a notice and change only on **Replace with an empty list**; an option that is not an object (`null`) is
shown as an invalid row drawn with weight 1, as the executor reads it, until **Replace with an empty option**. A
`notify` `requestId` constant must be a whole number of at least 0; a `$from` path is checked against the fields
each root reports, by structure (`charger.connectorIds.0`, `connector.power`), and an unknown one is only noted. In
the template preview the same inspector is read-only.

#### Editing in the side panel

**Edit scenario** in the Scenarios page's definition panel and in a run panel
(the Scenarios page's Active runs, or beside the charge point page) turns the
panel body into the editor (`&edit=1`, kept on reload) instead of leaving the
page. The panel's header holds the name, **Save** (**Save and apply to <n>
connectors** for a Library scenario with users), **Cancel**, the expand button
(**Open in the Library editor**, or **Open in the editor** for a definition
that is not a Library copy: the editor page on the same scenario) and close;
the trigger and **Enabled** sit under it, then **Used by**, the description
and EV settings, the **Graph | Steps** switch (Graph first and by default), and the graph or the steps
with the inspector under them — or beside them, sticky, once the panel is
dragged wider than about 860 px of editor. **Cancel** returns to the read view; with unsaved
changes it first asks in the panel (**Discard unsaved changes?** —
**Keep editing** / **Discard**), not in a browser dialog. **Esc** in edit mode is the same
Cancel, on both the Scenarios page and the charge point page's run panel: it
returns to the read view at once when nothing changed, otherwise it shows
the same question and the panel stays open until it is answered (Esc no
longer closes an editing panel and drops its edits). The header's close
button asks the same way: a clean editor closes the panel at once; with
unsaved changes **Discard** closes it and **Keep editing** keeps it open
with the edits. Save behaves as on
the page: a Library scenario is saved to the Library and re-pushed to every
connector using it (with the same confirmation when a copy is running), a
definition that is not a copy is saved in its own scope. Leaving the edit
mode re-reads the run panel's definition.

In the console, a connector's [scenario card](#scenario-card) (under its card on the
[charge point page](#charge-point-page)) shows the run executing or parked on
it, and its **Open run** link opens the scenario's
[run page](#scenario-runs-panel-and-page)
(`/scenarios/run?cp=…&connector=…&id=…&run=<runId>`). The run panel and the
run page **attach** to a run that is already live in the runtime rather than
showing a fresh idle state: it hydrates the state (`running` / `waiting` / …),
current and already-executed nodes, the waiting expectation with its timeout
countdown, and the runId from `scenario_status`, and **Stop** acts on that
run. Opening or reloading them never starts a run; a run of the scenario
started elsewhere while the page is open (for example an auto-start trigger)
is attached the same way. When the run page's `run=` names a run that has ended or been
superseded, a banner says so (daemon only — local mode mints no runId) (#366).

While a run is `waiting`, the scenario card, the run panel and the run page offer **+30 s**
(only when the wait has a timeout), **Retry** and **Continue** beside the
waiting expectation ([Controls on a parked wait](../concepts/scenario-format.md#controls-on-a-parked-wait),
#240). The countdown follows the runtime's `waitDeadlineAt`, so an extension
shows at once, and a control the runtime refuses is shown inline instead of
being dropped. In Remote mode every open console re-reads the run on
`scenario_wait_changed`, not only the one that acted.

A charge point's **Expert** tab (in the bottom panel) sends an
[expert OCPP call](../concepts/expert-ocpp-calls.md) (#389): pick any
station-initiated action of the CP's OCPP-J version, edit the payload as JSON (the default) or, with the **Form / JSON** switch
(#1084), through a form built from the action's schema — pre-filled with the
smallest schema-valid one, **Reset to default** restores it — and **Send**. The
JSON text stays the source of truth: the form edits it by path and keeps unknown
fields and invalid values
([Form and JSON editing modes](../concepts/expert-ocpp-calls.md#form-and-json-editing-modes-console-1084)). The schema check runs as you type; a schema-invalid payload
is sent only with **Skip schema validation** ticked, and text that is not a
JSON object never is. **Apply the answer to the station's state** is off by
default. The section shows the frame as sent and the CALLRESULT or CALLERROR, or
why the call was refused; a SOAP CP gets a notice instead of the form. It
works in both modes.

The **Inbound answers** tab (`?tab=overrides`) arms a
[response override](../concepts/call-precedence.md) for the next
CSMS-initiated CALL of an action, without writing a scenario. Pick an action of
the CP's OCPP-J version and the answer: **Status** (the values of the action's
response `status`; not offered when the response has none), **CALLRESULT
payload** (pre-filled with the smallest schema-valid CALLRESULT, **Reset to
schema default** restores it; any JSON value, sent as written), **CALLERROR**
(any code, the usual ones suggested, and a description), **Normal answer,
late**, or **No answer**. An optional delay (ms) holds back any answer but
**No answer**; the form accepts at most 25000 ms, the bound of the
`set_response_override` RPC contract (core and the call-precedence page allow
600000; see the open finding on the contract). **Applies to** chooses the next
call, the next N calls (`times`) or every call until cleared (`persistent`).
**Arm** calls `ChargePointService.setResponseOverride`: the
`set_response_override` control-plane method in Remote mode, the browser's
charge point in Local mode. Arming an action again replaces its override, as
the engine does.

Below the form, **Armed from this console** lists what this console armed on
the CP, with the uses left, a **Remove** per action
(`clear_response_overrides { action }`) and **Clear all**
(`clear_response_overrides {}`, which also drops overrides a scenario or
another client armed). The control plane has no method that lists armed
overrides, so the list is the console's own: it survives switching tabs, a
use is counted when the station logs the override's answer, and it empties
when the CP disconnects (the engine drops overrides on connection close). An
override armed elsewhere is not shown. A SOAP CP gets a notice instead of the
form.

The run page's **Run history** lists the recorded runs (the daemon's, or the
browser's `scenario_runs` table in Local mode, #394) of that
scenario on that connector — the latest 20, newest first, with each run's
result and verdict — plus the run the page is tracking until the daemon records
it, so the history survives navigating away and back or a daemon restart with
`--state-db`. Selecting a recorded run opens its report: verdicts, timing,
errors, assertion results, wait interventions and the run's OCPP transcript,
downloadable as JSON. **View all runs** opens the **Run History** page
(`/scenarios/runs`), which lists every recorded run across charge points
with filters on charge point, connector, scenario id, verdict and execution
state, pages of 50, and the selected run's report beside the list. Filters, the
page and the selected run are kept in the URL (`?cp=&connector=&scenario=
&verdict=&state=&offset=&run=&runCp=`), so a copied URL reopens the same view;
a linked run that is no longer on that page (newer runs pushed it down) is
looked up by `runId` and its report still opens. A run is identified by its
charge point and its `runId` (`runCp` + `run`), since a runId is unique per
charge point only; a link without `runCp` opens its run only when that id
names a single one. Both re-list when the daemon
records a run, and when a charge point is deleted or the simulator reset
([Scenario run history](../concepts/control-plane.md#scenario-run-history), #388).
Local mode behaves the same, from the browser database.

The console shows the running build as
`ocpp-cp-simulator · ui vX.Y.Z · daemon vX.Y.Z · GitHub` in a footer under the
page, as the classic UI's footer did (#93); it first sat at the bottom of the
sidebar (#364), whose 220px width wrapped it one item per line. Each version is
labelled with its side. The `ui` value comes from `apps/web/src/lib/appBuildLabel.ts`: the package
version stamped by the release tooling (`__APP_VERSION__`, shown `vX.Y.Z`),
falling back to `<sha7>-dev` when the build stamped a commit (`__APP_COMMIT__`:
the GitHub Pages deploy and the GHCR branch images, both built from `main`),
and to `local-dev` for a local build that stamped nothing. In Remote mode the
line also shows the connected daemon's version, `· daemon …`, from the
`version` of [`server.info`](../concepts/control-plane.md) (re-read on
reconnect), since the UI bundle and the daemon can be different builds — e.g.
the hosted console pointed at a self-hosted daemon. The daemon follows the same
rule (`packages/contracts/src/buildVersion.ts`, see
[Daemon](daemon.md)): `1.2.3`, `<sha7>-dev` or `local-dev`. A `v` is
prepended to a semver only, so a dev build reads `daemon 1a2b3c4-dev`; an older
daemon still reporting `0.0.0-dev` reads `daemon v0.0.0-dev`. Local mode has no
daemon and shows no daemon version; neither does a daemon that predates
`server.info`.

The console's dashboard (the connector cells and the Connectors view) and the connector cards format a connector's live readings
with
`apps/web/src/lib/connectorFormat.ts`: the meter value, which is in Wh, as kWh with
2 decimals (`16208` → `16.21 kWh`), and the SoC with 1 decimal (`20.5%`). The
console's connector card shows `—` when no SoC is reported (#368).

The console promotes scenarios, charge points and logs to first-class routes,
where the classic UI nested them in panels.

### Settings page

`/settings` holds the runtime mode, the **Default EV Settings**, Tag IDs, the
Configuration JSON export / import, the **Vehicle profiles** card,
[network simulation](../concepts/network-simulation.md) (`#network-simulation`)
and **Reset all simulator data**, which also deletes the saved vehicle
profiles ([State persistence → Reset](../concepts/state-persistence.md#reset)).

**Vehicle profiles** (`/settings#vehicle-profiles`, #458;
[`VehicleProfilesCard.tsx`](../../apps/web/src/console/components/vehicle/VehicleProfilesCard.tsx),
[`ImportVehicleDialog.tsx`](../../apps/web/src/console/components/vehicle/ImportVehicleDialog.tsx))
lists the saved [vehicle profiles](../concepts/vehicle-profiles.md) — name,
specs, curve preview, origin and **Attribution** — and manages them:

- **Import from Open EV Directory**: search by make and model, pick a
  variant, then an explicit **source record** (the sources' specs side by
  side, a value the source does not give shown as _missing_) and an explicit
  **curve** (source, quality, quality basis, observations, a preview) or
  **No curve — charge flat at the maximum power**. Nothing is preselected.
  Fill in what is missing (a usable battery capacity, and an AC or a DC
  maximum power, are required), read the attribution, **Save**.
- **Edit** the name and the four numeric values; only the differences from
  the imported values are stored (as overrides). **Reset to imported values**
  drops them.
- **Refresh** re-reads the profile's source record and curve, lists the
  differences and asks **Replace the imported values?** (**Replace** /
  **Keep current**); your edits are kept. If the catalog no longer has the
  vehicle, the profile is kept and marked _no longer in the catalog_ (a later
  refresh that finds it again lists _back in the catalog_, and **Replace**
  clears the mark); any other failure leaves it
  untouched and says why.
- **Delete**, with an inline confirmation.

Where the catalog is reached depends on the
[mode](../concepts/local-vs-remote-mode.md#consequences). In Remote mode the
dialog searches through the daemon and its key, which never reaches the page;
when import is off on the daemon (`--oed-base-url none`) it says so.
In browser-only Local mode the dialog asks for the API URL (the public
`https://evdb.juherr.dev` by default, remembered in
`localStorage` as `ocpp-cp.oed-base-url`) and **your API key** (held in memory
for this tab only, **Forget** to drop it; optional, as the catalog is
anonymous, and provisioned by the Open EV Directory operator while keys are
not self-service); a network or CORS failure is
explained with a pointer to daemon mode — the public instance sends no CORS
headers. See
[Open EV Directory](open-ev-directory.md).

The saved profiles appear in the vehicle selects of the connector
[Config dialog](#config-dialog), the Default EV Settings and a scenario's
**Scenario EV Settings**, once per current type (DC and AC). A type the
profile lacks a value for is listed disabled with what is missing; a pick
copies the values, so later edits of the profile do not change what was
applied. A preset picked over a profile's vehicle — in the same edit or after
a save and a reopen — replaces it, curve included; **Custom** keeps the
current vehicle's fields
([Replacing a vehicle](../concepts/vehicle-profiles.md#replacing-a-vehicle)).

## What the console can do

- Remote mode: save daemon addresses and switch between them from the sidebar ([Local vs Remote mode](../concepts/local-vs-remote-mode.md#switching-daemons-remote-mode), #619).
- Create charge points and connectors, connect to a CSMS over OCPP-J
  (1.6J / 2.0.1 / 2.1) or — in Local mode, send-only — the SOAP versions
  (see [OCPP versions & transports](../concepts/ocpp-versions-and-transports.md)).
  In Remote mode, when the daemon holds a SOAP public base (`--soap-tunnel
ngrok` / `--soap-public-base-url`), the SOAP callback URL is optional in the
  create / edit form — the derived value is previewed — and the charge point's
  **Config** form shows the effective URL with a **Copy** button, the value
  to register in the CSMS (#183).
- Author, import and export scenarios in the node-graph
  [scenario format](../concepts/scenario-format.md); load the built-in
  [scenario templates](scenario-templates.md), including the `cert16-*`
  certification flows.
- Follow a charge point's [operational timeline](../concepts/operational-timeline.md):
  connection loss, injected network faults and their recovery time, status
  changes, transactions, authorization rejections and scenario runs.
- Review a charge point's [charging sessions](../concepts/charging-sessions.md)
  (duration, energy, stop reason, outcome) on its
  [Transactions tab](#transactions-tab).
- Arm what a charge point answers the next CSMS-initiated call with (status,
  CALLRESULT payload, CALLERROR, delay, no answer) on its
  [Inbound answers tab](#charge-point-page), and clear it again.
- View the message log and download it as JSON Lines in the shared
  [log format](../concepts/log-format.md) (the same shape the daemon writes
  and the [trace adapter](../concepts/trace-format.md#producing-records) consumes).
- Persist everything (charge points, scenarios, configuration overrides,
  logs) — sql.js + IndexedDB in Local mode, the daemon's SQLite in Remote
  mode ([State persistence](../concepts/state-persistence.md)).

## Toast notifications

Transient feedback for a user action (#937) goes through one typed API,
`notify` in `apps/web/src/lib/toast.ts`, rendered by a single `<AppToaster />`
(`components/ui/sonner.tsx`) mounted in `App.tsx` inside `DarkModeProvider`.
The library ([Sonner](https://sonner.emilkowal.ski/)) is a dependency of the
web app only; nothing under `packages/` or `apps/cli` imports it.

- `notify.success | error | warning | info(message, { id?, description?, duration? })`
  and `notify.promise(promise, { loading, success, error, id? })` (pending,
  then success or error in the same toast; returns the original promise, so
  the caller still handles a rejection).
- Auto-dismiss: success / info 4 s, warning 6 s, error 10 s. Hovering or
  focusing a toast pauses the timer; each has a close button; Alt+T focuses the
  region.
- Dedupe: the id defaults to `<kind>:<message>`, so the same message repeated
  updates one toast instead of stacking, while a success never replaces an
  error (different id). `notify.promise` gets a unique id per call, so
  overlapping operations keep separate toasts.
- Accessibility: one `aria-live="polite"` region labelled `common.toast.region`
  (translated; the close button is `common.toast.close`). Errors go through
  the same polite region (no assertive alert), so they do not interrupt speech; animations are off under `prefers-reduced-motion`. Light / dark
  follows the console theme; colours come from the `--popover` / `--border`
  tokens. At most five toasts are visible.
- Translate the message at the call site (`t(...)`, or `translate(...)` outside
  React); the toaster only translates its own chrome.
- Not for: per-field validation and errors the user must act on (keep those
  inline, e.g. `ConfigurationKeysTab`), and OCPP frames, status changes or log
  entries (they belong in the Message Log / timeline). There is no notification
  center.
- Migrated so far: create / update / remove charge point errors
  (`useCpConfigActions`), the Message Log page and charge-point-page log
  download / clear (pending → done / failed). Other `alert()` call sites
  (`ScenarioLibraryPage`, `MeterValueCurveModal`, ...) are still blocking
  alerts and can move to `notify` one at a time.

## Icons

The console draws its icons from two libraries (#823):

- [Lucide](https://lucide.dev) (`lucide-react`) for generic UI: navigation
  chrome, actions, menus, dialogs and controls.
- [EVIcons](https://evicons.dev/icons) (`@evicons/react`) for EV-charging
  concepts, where an icon names a domain entity:

| Where                                                 | EVIcons icon      | Stands for               |
| ----------------------------------------------------- | ----------------- | ------------------------ |
| Sidebar **Charge Points** link, dashboard empty state | `ChargingStation` | the charge points        |
| Dashboard Hierarchy row head, colored by status       | `ChargingStation` | the charge point         |
| [Connector card](#connector-card) header              | `ChargingPlug`    | a connector              |
| Step tile, **Transaction** step                       | `ChargingBolt`    | a transaction            |
| Step tile, **Connector Plug** step                    | `CarPlugged`      | the EV plugged in or out |

Rules:

- An EVIcons icon is used only where its documented meaning matches what is
  shown. `ChargingPlug` is the generic plug ("no specific connector type");
  `ChargingSocket` ("no tethered cable") and the connector-standard icons
  (`PlugType2`, `PlugCcs2`, …) are not used: OCPP data does not tell the
  physical connector, and the console never infers it from a connector id or
  status. Each step type has its own tile icon (#884, the map in
  [`stepVisuals.ts`](../../apps/web/src/console/pages/scenarios/run/stepVisuals.ts));
  the other step types draw Lucide icons. The Transaction step starts and
  stops a session, so it takes the general `ChargingBolt` ("charging or
  electricity in general") rather than `ChargingSession` ("a live session").
  `EnergyKwh` (0.11.0, "energy in kilowatt-hours") matches the Meter Value
  step, which seeds and increments the energy register, but it is not used:
  its "kWh" letters fill a third of the 14 px tile and blur at 1x, so the
  step keeps Lucide `Gauge` (#1071).
- Domain icons are decorative (`aria-hidden`) and sit beside a text label.
  One exception: in the collapsed sidebar the **Charge Points** icon stands
  alone, and the link keeps its label as accessible name and tooltip. A status
  color on an icon repeats the status written next to it.
- Icons draw in `currentColor`, so they follow the light and dark themes.
- EVIcons draws a 1.5 stroke by default, Lucide 2: pass `strokeWidth={2}`
  where an EVIcons icon sits among Lucide ones. A component that takes either
  kind types its icon prop as
  `ComponentType<{ className?: string; strokeWidth?: number }>`.
- Import icons by name from the package root; the package has no side
  effects, so the bundle keeps only the icons used.
- Licenses: EVIcons is
  [MIT, © 2026 Landolsi Digital](https://github.com/evicons/evicons/blob/main/LICENSE)
  and Lucide is [ISC](https://github.com/lucide-icons/lucide/blob/main/LICENSE).
  Both ask that the notice travel with copies of the code, so `vite build`
  (the `rollup-plugin-license` entry of
  [`vite.config.ts`](../../vite.config.ts)) writes
  `dist/THIRD-PARTY-LICENSES.txt`: every bundled package with name, version,
  SPDX id, repository and license text (a package that ships no license file
  gets its SPDX id and author instead). It lives in `dist/`, so the npm
  tarball (`files`), the [Docker image](docker-image.md) (`COPY dist`) and the
  [desktop app](desktop-app.md) (`frontendDist` and the `web-console/`
  resource) carry it with no extra step; `scripts/verify-cli-tarball.sh` fails
  a tarball whose `dist/` lacks it (#857). The file ends with the attribution
  of the OCA JSON schemas, the text of the ocpp-ts SDK's
  `schemas/NOTICE.md` verbatim (it states the license of each set), which the same script
  checks in `dist/` and in `dist-cli/` (#1052).
- The package is pinned exactly in `package.json` (`0.8.0`, as `@noble/curves`
  is): it is young, so bump it on purpose.

## Presentational components

The console's reusable-looking parts (`EvBattery`, `PowerSparkline`, `SessionFlow`,
`CurveEditor` under `apps/web/src/console/pages/cp/`) follow a few conventions, so
that one of them can be lifted out later without a rewrite
([#962](https://github.com/shiv3/ocpp-cp-simulator/issues/962)). Nothing is
extracted today, and nothing here is mandatory for other components.

- **Explicit props and callbacks.** Data comes in as props, changes go out as
  `onXxx` callbacks (`EvBattery`'s `onSocCommit`); the component does not reach
  into a data context or call commands itself.
- **Presentation apart from data.** Hooks, the card model and domain classes
  stay in the container (`ConnectorCard`); the part only draws.
- **No simulator types in the props.** Use plain values and small types the
  component owns (`EvBattery.types.ts` holds `BatteryTone`), not `Connector`,
  `ChargePoint` or other core classes.
- **Labels through i18n.** Text comes from `useTranslation`, so a lifted part
  needs either its labels as props or a single small context hook; do not
  scatter `t()` calls on keys of other pages.
- **Tokens, not literals.** Colours and spacing use the Tailwind theme
  variables (`--color-cx-*` in `apps/web/src/index.css`), merged with `cn`.
- **Imports.** A presentational file imports React, `@/lib/utils`, i18n and
  types it owns (type-only imports are fine); no router, no data hooks.

Lifecycle: develop in the app, refine as the props settle, validate with a
component test, extract, then consume from the package. Extract a part only
when a second consumer exists (another app, a documentation site or the Tauri
shell) and two releases have not changed its props. `ConnectorCard`,
`OperationalTimelinePanel` and `StateTransitionViewer` are app composition and
stay in the app.

## Development

```bash
bun install

# Web dev server (Local mode)
npm run dev

# Production build → dist/
npm run build
```

The build inlines `VITE_HEALTH_PATH` (default `/v1/healthz`) as the Remote-mode
probe path; it must match the daemon's `--health-path` when that is changed
(see [Daemon → Health](daemon.md#health)).

`VITE_ERROR_REPORTER=sentry` with `VITE_SENTRY_DSN` (and optionally
`VITE_SENTRY_ENVIRONMENT`), set when the bundle is built, turns on opt-in
error reporting in the console ([#794](https://github.com/shiv3/ocpp-cp-simulator/issues/794)). Without `VITE_ERROR_REPORTER` the
console reports nothing and never downloads an adapter chunk; with
`sentry` but no `VITE_SENTRY_DSN` it downloads the adapter chunk, not the
Sentry SDK, and reports nothing; see
[Error reporting](../concepts/error-reporting.md).

### Prerequisites

- Node.js (v18 or later)
- Bun for anything that touches the daemon / desktop sidecar (see
  [Desktop app](desktop-app.md#development))

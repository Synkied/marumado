---
name: Marumado
description: One hub for every project on this machine, and for the machines themselves, built like a Braun T3.
colors:
  body: "#e7e5e0"
  panel: "#f4f3f0"
  well: "#e7e5e0"
  ink: "#1c1c1b"
  ink-2: "#5f5e5a"
  ink-3: "#9a9893"
  track: "#dcdad4"
  grid: "#e1dfd9"
  grid-major: "#d3d1cb"
  rule: "#c9c7c0"
  rule-soft: "#dedcd6"
  graphite: "#2a2a29"
  on-graphite: "#f4f3f0"
  pen-off: "#b4b2ac"
  green-light: "#2f7d3d"
  braun-orange: "#f05a1a"
  braun-orange-text: "#b5400b"
  on-orange: "#1c1c1b"
  done-slate: "oklch(0.52 0.08 235)"
  night-body: "#1b1b1a"
  night-panel: "#262624"
  night-ink: "#ecebe7"
  night-ink-2: "#a9a7a1"
  night-ink-3: "#6f6d68"
  night-rule: "#454541"
  night-green-light: "#74c482"
  night-orange: "#ff6a2b"
  night-orange-text: "#ff8a55"
  night-done-slate: "oklch(0.74 0.08 235)"
  module-projects: "oklch(0.44 0.1 266)"
  module-urls: "oklch(0.5 0.085 158)"
  module-machine: "oklch(0.48 0.07 215)"
  module-docker: "oklch(0.49 0.075 190)"
  module-agents: "oklch(0.48 0.1 300)"
  module-skills: "oklch(0.46 0.085 330)"
  module-ports: "oklch(0.5 0.08 85)"
  module-tasks: "oklch(0.47 0.09 0)"
  module-momentum: "oklch(0.5 0.07 245)"
  module-processes: "oklch(0.46 0.03 60)"
  module-machines: "oklch(0.45 0.04 250)"
  module-usage: "oklch(0.49 0.08 45)"
typography:
  display:
    fontFamily: "Inter Tight, Helvetica Neue, Arial, sans-serif"
    fontSize: "clamp(32px, 3.2vw, 50px)"
    fontWeight: 400
    lineHeight: 1.04
    letterSpacing: "-0.025em"
  title:
    fontFamily: "Inter Tight, Helvetica Neue, Arial, sans-serif"
    fontSize: "21px"
    fontWeight: 600
  wordmark:
    fontFamily: "Inter Tight, Helvetica Neue, Arial, sans-serif"
    fontSize: "clamp(19px, 1.5vw, 23px)"
    fontWeight: 600
    letterSpacing: "-0.01em"
  body:
    fontFamily: "Inter Tight, Helvetica Neue, Arial, sans-serif"
    fontSize: "16px"
    fontWeight: 400
    lineHeight: 1.45
  label:
    fontFamily: "Inter Tight, Helvetica Neue, Arial, sans-serif"
    fontSize: "11px"
    fontWeight: 500
    letterSpacing: "0.12em"
  data:
    fontFamily: "IBM Plex Mono, ui-monospace, monospace"
    fontSize: "14px"
    fontWeight: 400
  terminal:
    fontFamily: "Iosevka, ui-monospace, monospace"
    fontSize: "13px"
    fontWeight: 400
rounded:
  xs: "4px"
  sm: "6px"
  md: "10px"
  lg: "12px"
  xl: "16px"
  control: "999px"
spacing:
  unit: "2px"
  gutter: "clamp(16px, 1.2vw, 24px)"
  control-sm: "30px"
  control: "40px"
  touch: "44px"
components:
  key:
    backgroundColor: "{colors.well}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "0 18px"
    height: "40px"
  key-hover:
    backgroundColor: "{colors.graphite}"
    textColor: "{colors.on-graphite}"
  key-orange:
    backgroundColor: "{colors.braun-orange}"
    textColor: "{colors.on-orange}"
    rounded: "{rounded.control}"
  segmented-pressed:
    backgroundColor: "{colors.graphite}"
    textColor: "{colors.on-graphite}"
    rounded: "{rounded.control}"
  chip:
    backgroundColor: "{colors.well}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "0 12px"
    height: "30px"
  field:
    backgroundColor: "{colors.well}"
    textColor: "{colors.ink}"
    rounded: "{rounded.lg}"
    height: "44px"
  panel:
    backgroundColor: "{colors.panel}"
    rounded: "{rounded.xl}"
  tile:
    backgroundColor: "{colors.well}"
    rounded: "{rounded.lg}"
---

# Design System: Marumado

## Tokens

Every design decision lives in `frontend/src/tokens.css`: colours (light and dark), syntax colours, the terminal palette, fonts and their imports, the type scale, tracking, spacing, control heights, corners, elevation and motion. Components refer to tokens only, so a retheme is an edit to that one file. The desktop app's two bundled pages (`desktop/setup/index.html`, `starting.html`) can't load the app's CSS, so they carry a copy of the palette, the panel and well shadows and the font stacks; change them together with `tokens.css`.

- **Colour**: `--ground` (the body), `--ground-raised` (a panel), `--well` (sunk into a panel), `--disc` (a dial's face, the well), `--ink`, `--ink-2/3`, `--track`, `--grid(-major)` (a chart's rules), `--rule(-soft)`, `--solid` and `--on-solid(-2)` (the graphite key), `--pen-off`, `--moss` (the green light), `--signal(-text)` and `--on-signal` (Braun orange), `--done` (slate), `--c-<module>` (each module's colour), `--syn-*` for the code viewer, `--term-*` for the terminal. A `.mod-<id>` class sets `--mod`, the one hook components read for "this module's colour"; outside a module it is ink.
- **Type**: `--f-sans` (Inter Tight), `--f-mono` (IBM Plex Mono), `--f-cjk` (the two vendored Noto Serif JP glyphs for 丸窓); weights `--weight-body/strong/heavy` (400/500/600; `--weight-light` is 400, since only 400–600 ship); sizes `--text-2xs` (10) to `--text-3xl` (28), fluid `--text-display(-sm/-xs)`, `--text-wordmark`, `--text-crumb`; tracking `--track-display/title/snug/caps/caps-wide/wordmark`. The live terminal keeps its own narrow mono, Iosevka (imported in `Terminal.tsx`), so a wide pane fits at a bigger size.
- **Spacing**: `--sp-N` is N × `--space` (2px), from `--sp-1` (2px) to `--sp-22` (44px). `--gutter` is the page margin and the gap between panels.
- **Sizes**: `--control-sm` (chips, small keys), `--control` (keys), `--touch` (round header keys, the phone minimum).
- **Corners**: `--radius-xs` to `--radius-xl` (4–16px), and `--radius-control` (a pill) for keys, chips, segmented controls and the picker; lights, dials and round windows stay `50%`.
- **Elevation**: `--shadow-panel` (a panel on the body), `--shadow-well` (a well pressed into a panel), `--shadow-key` (a key's lip), `--shadow-float` (what floats over the page).
- **Motion**: `--ease`, `--dur-quick` (hover, state), `--dur-base` (surfaces), `--dur-enter` (a sheet arriving), `--dur-slow`, `--dur-sweep` (a dial's arc settling on its reading).

Rules for new CSS: no raw colours, font sizes, letter-spacing, radii, shadows or durations; spacing from `--sp-*` (1px hairlines and `em` offsets are fine); the geometry of marks (the scale and marks in `Dial.tsx`, the seal in `fleet.tsx`) stays literal. CSS can't read a variable inside a media query, so the phone breakpoint (860px) is written into `app.css`.

## Overview

**Creative North Star: "The Braun T3."** Marumado is a calm household appliance for your machines and agents, after Dieter Rams: a warm grey body with soft-cornered panels set on it like a radio's faceplate, wells pressed into the panels, pill keys, status lights and dials. It is quiet and familiar: big targets, clear grouping, lights everyone reads without a legend.

One orange is the one control that waits on you. A green light means working or all clear; slate means done and ready to read; grey means resting. If nothing needs you, there is no orange on screen. The pets live in round windows (丸窓) sunk into the panels; a pet that needs you carries an orange light on its window's rim. It refuses the dashboard card grid, glass, gradients, neon, and decoration that is not a control or an instrument.

**Key Characteristics:**
- Panels on a warm grey body, lifted by a soft shadow, never a border.
- Wells, tiles and round windows in the body's grey, pressed into the panels.
- Pill keys; the pressed or selected one is the graphite key; orange only for what needs you.
- Dials with a 270° scale open at the foot, the reading in mono in the middle.
- Inter Tight for words, IBM Plex Mono for values, Iosevka in the terminal.
- Both themes ship: the T3 by day, a graphite T3 at night.

## Colors

A warm grey appliance with one orange and one green light; module colours where a chart needs to tell channels apart, and every state in its own light.

### Primary
- **Braun Orange** (`braun-orange`, text in `braun-orange-text`, legends on it in `on-orange`): needs you, and nothing else. The status light and its words, the light on a waiting pet's window, a dial's arc or a meter past its budget, a reading tile that needs you (an orange ring on a faint orange wash), a lane waiting on you, fault lights, the answer key, an armed destructive key. Legends on an orange key are dark (5:1), as on Braun's coloured keys.

### Secondary
- **Green Light** (`green-light`, 4.6:1 on a panel): working, alive, all clear. The status light at rest, a machine's light, lights of running things, a dial's light while something works, working lanes.

### Tertiary
- **Done Slate** (`done-slate`): finished, ready for you to read. Done lights, a done pet, done lanes; quieter than the orange.
- **Module colours** (`module-*`): one colour per module, at the chart recorder's full chroma so channels tell apart at a glance, used for chart channels (the hour ribbon's reading/editing/running/thinking, strip charts, the record's marks inside a dial) and module icons. Never for state.

### Neutral
- **Body** (`body`): the page, and the grey of every well, tile and round window. **Panel** (`panel`): sheets, home's machine panels, the key strip, the palette, menus, the desktop card.
- **Ink** (`ink`): text and the darkest marks, a dial's value arc. **Ink-2** (6.2:1 on a panel): all secondary text. **Ink-3**: resting lights, strokes; never text.
- **Graphite** (`graphite`, text `on-graphite`): the pressed key: the open module in the key strip, the pressed segment, a key on hover, the streaming key when on, text selection. At night it turns pale (`night-ink`) with dark text.
- **Track** (`track`): the empty part of a meter and a dial's scale. **Rules** (`rule`, `rule-soft`): hairlines inside a panel.
- **Night** (`prefers-color-scheme: dark`): a charcoal body (`night-body`), panels a step lighter (`night-panel`), wells back down to the body; `night-ink-2` at 6.4:1; a brighter orange and green. The roles stay the same.

### Named Rules
**The One Orange Rule.** Orange means "act". If nothing needs you, no orange is on screen.

**The Graphite Key Rule.** What is pressed, open or selected is the graphite key, never a module colour.

**The Text Is Ink Rule.** Text is `ink`, `ink-2`, `braun-orange-text`, or a key's legend. Green, slate and module colours carry meaning through lights and marks, not long runs of letters.

## Typography

**Sans:** Inter Tight (with Helvetica Neue, Arial), a compact neo-grotesk in the line of Braun's Akzidenz legends, for names, prose, controls and labels.
**Mono:** IBM Plex Mono, for every value, reading, axis, path, port, PID, log and code.
**Terminal:** Iosevka, narrow, so a wide agent pane fits at a bigger size.

**Character:** Plain and exact, like the legends on a faceplate. Small tracked caps name panels and sections.

### Hierarchy
- **Display** (400, `clamp(32px, 3.2vw, 50px)`, 1.04, -0.025em): sheet titles, in sentence case.
- **Title** (600, 21px): a machine panel's name, "Agents at work".
- **Wordmark** (600, `clamp(19px, 1.5vw, 23px)`, -0.01em): "marumado" in lowercase beside the round-window mark, the version in mono under it; 丸窓 at 62% in `ink-2`, shown from 1600px up.
- **Dial reading** (Plex Mono 400, 13–15% of the dial's width, tabular): the value in a dial's middle.
- **Body / row** (400, 16px, 1.45): item names, inputs, lede (max 60ch). Sub-lines at 14px in `ink-2`.
- **Key** (500, 14px): key and segment legends, sentence case; the key strip's names at 12px.
- **Label** (500, 11px, 0.12em, uppercase): panel and section labels, reading names on home tiles, field labels.
- **Data** (Plex Mono, 11–15px): readings, axis ticks, time spans, paths, ports, PIDs, logs, code.

### Named Rules
**The Mono Is Data Rule.** Plex Mono where a value is read. Sentences, names and statuses ("1 needs you", "this machine · up 11h") are set in Inter Tight.

**The Quiet Controls Rule.** Keys, toggles and links are sentence case. Uppercase is for labels that name things, never for actions.

## Layout

- **The top bar** sits on the body: back/forward, the wordmark, the machine picker (on machine pages), the streaming and lock keys (round, on a panel), then the **key strip** (a pill panel holding one key per work module, each a small dial whose reading fills its face and its name, then a ⋯ key dropping a menu of the pages without a dial, Projects and URLs, each with its reading, and the top pets in round windows after a hairline), the round search key, CPU/RAM, and the status light with its words. Below 1600px 丸窓 goes first; with the picker also in the bar, the keys drop their names; from 861–1365px they always do.
- **Home** scrolls to the window's edges: "Agents at work" as a panel, then each machine as a panel (machines that need you first).
- **A module page** is the sheet in one panel, the full width; the Agents page is two panels of its own, the list and the open agent. On wide screens the app is one viewport tall and each panel scrolls on its own. Panels are `--gutter` apart.
- **Below 860px** the key strip takes a row of its own under the bar, names under the dials; a module page is its sheet panel alone with a Home back link. Every control is at least 44px tall.
- Inside a panel, lists are rows of at least 56px on `rule-soft` hairlines; grids of tiles use `auto-fill` with a `min(100%, …)` minimum, so they never scroll sideways.

## Elevation & Depth

Three levels, each declared once: the body; a panel lifted off it (`--shadow-panel`: a 1px inner highlight, a tight 1–2px shadow and a soft 18px fall); and a well pressed into a panel (`--shadow-well`, an inner shadow). Keys carry a 2px lip at their foot (`--shadow-key`). What floats over the page (the search palette, menus, the dock) adds `--shadow-float`. A surface takes a shadow or a border, never both; tiles inside a panel are flat body-grey.

### Named Rules
**The Faceplate Rule.** Panels sit on the body, wells sit in panels, and nothing nests deeper: a tile is never a panel inside a panel.

## Shapes

- **Circles** are the signature: round windows, dials, lights, round keys, the wordmark's mark (a rim and its light).
- **Pills** for keys, chips, segmented controls, the key strip and the picker.
- **Soft corners**: panels 16px, tiles, fields and cards 12px, small inner pieces 4–10px.
- **Thin outline icons**: one authored set on a 24px grid with a 1.6 stroke, in `ink-2`.

## Components

### Keys (buttons)
- **Shape:** a pill (40px; 44px on phones), legend at 14px weight 500.
- **Default:** body grey on the panel with its lip; `.btn--quiet` is transparent with a `rule-soft` outline.
- **Hover:** the graphite key.
- **Orange key:** the one action that answers what needs you. **Armed (destructive):** orange; stop, kill and remove go through `ConfirmButton`, which asks for a second press.
- **Icon keys:** round, quiet until hovered (a well), pressed is graphite.

### Chips
- **Style:** small body-grey pills (30px; 44px on phones), 12px legends in sentence case; on a tile they turn panel-coloured. Hover is graphite.

### Cards / Containers
- **Panels:** 16px corners, `panel`, `--shadow-panel`, no border.
- **Tiles:** project and container cards, home readings, home's agent lanes, plan items, the Tasks board's columns: body grey, 12px corners, no shadow; hover draws a `rule` hairline ring. Kanban cards sit raised on their column (panel colour with the panel shadow).

### Inputs / Fields
- **Field:** label in tracked caps above a well (12px corners, `--shadow-well`); focus draws an `ink-2` hairline.
- **Filter and search:** borderless, on a single soft underline.
- **Segmented:** a pill well holding its options; the pressed one is the graphite key. Module tabs are plain words on the head's rule, the open one underlined in ink.

### Navigation
- **Key strip:** the open module's key is graphite with a light legend; hover is a well. The agents' key carries an orange count on its corner.
- **Status:** a 10px light plus words: green "all clear", or orange "1 needs you" with a soft halo (it comes on with one fading ring).
- **Palette:** `/` or ⌘K opens search over everything, a floating panel; the selected result is graphite.

### Dial (signature)
A module's channel as a Braun dial (`Dial`): a round face sunk into the panel, a 270° scale (`track`, 9 units, round caps) from seven-thirty to four-thirty, open at the foot, and the reading in mono in the middle (name in tracked caps and a caption under it on large dials; the caption is hidden under 190px). What it shows comes from the module's `Summary` in `registry.ts`:
- **fraction**: the value as an ink arc along the scale, orange when it needs you; it sweeps in once on load.
- **trace** and **ticks**: the recent record as scale marks inside the arc, oldest at the left, as long as their values (ticks on a square-root scale); on the alarm the newest eighth is orange.
- **lanes**: the scale split into one segment per item: green working, slate done, `ink-3` off, orange fault.
- **light**: at twelve o'clock above the scale, green and breathing while something works, orange and steady when it needs you.
Off is an empty face with a dashed `pen-off` scale and "off" in `ink-2`. A quiet dial draws lighter. The time span is printed in the scale's open foot ("30 min", "12 wk").

### Round windows (the pets)
Every agent is a pet in a round window (`components/Pet.tsx`, `pet.css`), in the agents' list (38px) and heading, home's agent lanes (58px; several agents of one folder overlap their windows, and shrink together to fit their column), the top bar (46px) and a task's facts (26px). The window is the well's grey a step toward ink, and its rim is the light of the agent's state: green working, blue done, orange needs you, a hairline at rest, dashed `pen-off` when unknown. On home a working lane also carries a green edge, as a waiting one carries an orange frame.

### Machine panels (home)
Home (`modules/fleet.tsx`, readings in `modules/readouts.ts`) shows every machine as a panel:
- **Header:** the machine's light (green when well, orange with a halo when something needs you, a dashed grey ring while connecting), its name (opens its Machine page), a context line, its status ("all clear", "2 need you", "unreachable"), and Arrange and Fold icon keys.
- **Readings:** body-grey tiles on `repeat(auto-fill, minmax(136px, 1fr))` (140px on phones), so they wrap and every machine shares the same columns: the name in tracked caps with its **seal** (a 32px Braun dial: one ink arc along the 270° scale with a tick at its budget, or one segment per item) beside it, the value large in mono (`--text-3xl`), and a line of words under it, or for CPU its last half hour as a line with a dot at now. A reading that needs you keeps its place, with an orange ring on a faint orange wash. An absent module's value pales and its seal is dashed. New modules add an entry to `READOUTS`.
- **Per machine:** Arrange shows, hides and reorders readings; "Use on every machine" copies them. Saved per viewer in browser storage.
- **Order and folding:** machines that need you (or are unreachable) rise to the top and stay open; this machine is open; calm remote machines fold to one line with their vitals. In the side-by-side layout each machine is a narrow panel with one reading per line.

### Agents at work (home)
A panel at the top of home (`modules/agentPulse.tsx`, data from `/api/agents/pulse`): one tile per agent (agents of one kind in one folder share a tile), all on the same columns: the pets in their windows (each opens its agent), its name with its project quietly beside it, its session's name on a line of its own (its state is the pet's and the tile's to show, not spelled out), the last thing it did in mono, and its **hour ribbon**: a bar a minute, as tall as the steps it took (square-root scale), split by kind in the module colours (reading in Momentum's, editing in URLs', running in Ports', thinking in a pale Agents colour), an ink rule where you wrote to it, an orange mark under the baseline where a step failed, a rule every ten minutes, and a dot at now (pulsing while it works). On the right, its turn ("at it 14m", "waiting", "quiet"), files changed, steps, failures. A tile waiting on you takes an orange ring and wash.

### The Agents page
The list panel (workspaces, sources, one thread per agent with its pet in a round window, two dense lines: who and where (name in strong, project beside it with the room to be read, how long ago in small mono at the end; its kind is its mark on the pet's corner, 18px, named on hover), then what (its session's name, the whole width, wrapping once when long); the open one sits in a well) beside the open agent's panel: its head (pet, name, state, project, tools), the slim next-move bar (orange only while it waits on you, with the answer as the orange key), and the chat or the **terminal**, which takes the rest of the panel: a dark screen set into it (`--term-bg` in both themes, an inner shadow), since agents draw for dark terminals.

### Strip charts
On module pages (`DotChart`): a line across ruled space, oldest at the left, a dot at now on the right, axis values in mono, the span under it. A channel that went quiet (a URL down) ends at its last reading, marked by a dashed orange break. Meters are 6px pill grooves in `track` filled in the module colour (ink outside a module) with an ink budget tick, orange past budget.

### The day (Rhythm)
Rhythm's Day tab (`modules/rhythmDay.tsx`), four readings of one day, each saying what the others don't. Time is drawn as a **dot's area**, never as a long bar: the chapters and the hour card share that rule, and dots take the category colours.
- **The reading:** the time at the PC at display size in mono, set against your usual weekday or weekend day (the median of the four weeks before, up to the same time of day when today isn't over; left out with fewer than three days), then figures, each with a line that says what it means.
- **The day clock:** a 24-hour face, midnight at the top: what you did on the wide ring, agents working or waiting on the inner one, the hours you are usually here on the rim. The middle reads the minute under the pointer. Its key is the list of categories. It stays in view beside the chapters, and outlines the one pointed at.
- **What you did:** the day in chapters (a project, a call, else a category), at most about 14: anything shorter than the grain joins its longer neighbour, and 10 minutes or more away is a quiet line of its own. Each has its start, its dot, its name and apps, what else went on (focus, agents, music) and its length.
- **Hour by hour:** a perforated plate: a row per project, app, call, agents' state and artist, a hole per hour filled by area (a full hour to the edge), the total and share at the end. The rest of a long group folds into "N more". Beside it, the tracks most played.
- **Minute by minute:** the zoomable timeline, where a span is inspected and corrected. Folded until opened, or until a chapter, an hour or the clock is picked.
A day kept by the hour has no chapters or timeline; its hour card sits beside the clock.

### Mixes (Rhythm)
How a whole splits into a few parts, on Listening (`Mix` in `modules/rhythm.tsx`): one sunk pill groove (`well`, `--shadow-well`), its parts largest first with 2px gaps, in the module's colour from solid to pale, and the key under it: a dot, the name, the time and the share. A picked span lists what it held as plain names and times, without meters.

### Stats (Rhythm)
Rhythm's Stats tab (`modules/rhythmStats.tsx`) is the loud page of a quiet app: scale and contrast, never effects. A span as a pill well, then the **lead** on a graphite face (`--solid` by day; at night a black window below the panel, never the pale key): agent hours for each of yours as one huge mono numeral (Plex Mono 300, up to 180px), beside it the sentence it means, with your hours in the Rhythm colour and the agents' in the Agents colour, and four figures under a hairline, split by hairlines. Then parts on hairlines, in this order: Focus, You and your agents, Changing app, With music, Habits and records. Each part opens with its name small in `ink-2` and **one sentence at `--text-display-sm`** that says what its figures add up to, computed from them and left out when there is too little to tell (no verdict is ever made up). Then a few figures at size: mono 300, their units (h, min, /h, AM/PM) at half size in the sans, one short line under each. Every part gets the instrument that suits its data, not one shape for all:
- **Focus:** a 24-hour dial sunk as a round well, midnight at the top, a wedge per hour as long as its share in focus, the best hour in graphite and read in its middle; an hour with under 30 minutes at the PC over the span is a stub, not a guess. Beside it the figures and what ended the blocks as a Mix groove (solid to pale).
- **You and your agents:** one baseline in a well, you above and your agents below, on the same days and one scale (never two scales on one chart); weekends on a faint band; past 92 days a column is a week.
- **Changing app:** changes of app by hour as columns in a well, and where you go next as a table.
- **Records:** numerals in wells, the name under each, the day in small mono.
Tables stay for what is truly a table (waits, where you go next, artists). What is an estimate, or only goes together, is said once in a small footnote under its part. No motion: the page is read, not watched.

### Listening (Rhythm)
Rhythm's Listening tab (`modules/rhythmListening.tsx`, `GET /api/rhythm/music`). Filters on top as one wrapping row: the span as a pill well (it scrolls sideways inside its well on a phone), then Every day / Weekdays / Weekends, a time of day (Morning 5–12, Afternoon 12–17, Evening 17–22, Night 22–5) and where it played as quiet pills that drop a menu; a pill turns graphite only while it filters. A picked artist or day joins the row as a graphite pill with a ×, then "Clear filters". The server applies them, so every figure follows; each chart ignores its own filter so it still shows what can be picked. Picking an artist (a row, or an artist's name under a track or play) filters the whole page to them. What plays now is a well with a record turning in a raised round window (still under reduced motion); the plays before it share the well past a hairline, their lines level with its own (two to four as there is room, none on a phone). On a wide page that strip and the lead under it stand on the same three columns, 5 to 7 and the clock: the **reading** (the span or picked day, the minutes at display size in mono, a day's average, then on a hairline the longest stretch and the track on repeat, and the mix of where it played), the **days** as columns in a well as tall as the reading, weekends on a faint band (not on dense spans), slim for a week, where a column picks its day, and the **hour clock**: a 24-hour dial, midnight at the top, a segment per hour on a square-root scale; a segment is a key that picks its hour (graphite), the others pale; its middle reads the busiest or picked hour. Under 940px the days take a row below. How many artists, tracks and plays there are is said once, on their tabs. Artists and tracks show as a **grid** (the default) or a **list**, switched by two icon keys beside the sort and remembered per browser; History is always a list. In the grid each is a tile in a well (rank and time across its head, the name at most two lines, its facts, a thin meter at the foot), the leader twice as wide at display-xs. They sort (artists by time, tracks or plays; tracks by time, plays, latest or new); in the list the first row is the leader at display-xs; meters show a share of the whole.

### Usage
The Usage page (`modules/usage.tsx`, opened from its dial in the key strip, which reads today's tokens against the busiest of the last 30 days with the last 14 days as ticks, and from the Agents page's head) is built around one reading. A span segmented control (14, 30, 90 days, All) sits in the head (left out on Collector). Under it, five tabs as plain words on the head's rule (`#/m/usage/<tab>`), each with its count in quiet mono: **Overview** (the reading, the mix, the day strip, the averages, every day), **Compare** (sources, projects or models side by side), **Projects** (what was done), **Models** (by model and source) and **Collector** (an orange light on its tab when a source can't be read). With several sources, a row of chips under the tabs picks one (graphite) or all of them, and every figure follows, on every tab but Collector. The span, the source and the picked day hold across tabs; Compare, Projects and Models open on a scope line (what the numbers are for, and their total) over a short day strip that picks the day as on Overview. The parts:
- **The reading:** what it covers in tracked caps ("Last 30 days", or the picked day with "Back to 30 days"), the tokens at display size in mono, the cost at API prices and the calls, and a line of context: the busiest day and on how many days agents worked, or the picked day's share of the span and how it compares with an average day worked. Beside it (under it on narrow screens), the **mix**: one bar split by kind, in the Usage colour from solid (output) to its palest (cache read), with a key of tokens and shares.
- **The day strip**, right under the reading, since it is how you pick: one column a day in a well, oldest at the left, on a square-root scale (top and quarter rules, values in mono), a dot under today. A column is a key that picks its day, which turns graphite.
- **Averages** (`modules/usageStats.tsx`, `lib/usageStats.ts`): eight figures on hairlines (a day worked, the median day, 30 days at this pace, the change against as many days before, calls a day, a call, the share read from cache, a million tokens), then an average week as seven columns in a well. Over full days only: today is left out. A change shows only when the ledger goes back far enough; costs per call and per million count priced models only.
- **Compare:** one table, switched between sources, projects and models, with the same figures for each; a source's name picks it as the page's source. Under projects and models, a second table splits each one's tokens over the sources. Tables scroll sideways in their own box.
- **What was done:** every project of the span (or the picked day), largest first, as one bar chart: the name, a meter of its share in the row (under it below 860px), its share, tokens and cost, and a "Summarize" chip. A summary is a few bullets Claude writes (`core/recap.py`) from what the project's agents were asked, its commits and its finished tasks; it opens under its row with what it was written from, when, and "Write again". While it is written, a breathing green light and plain words say so. "Summarize all N" in the section's head writes the missing ones one after the other. Summaries are kept per project and days, so they come back. Past seven projects the rest fold behind "N more".
- **By model** and **by source** (when there are several), one under the other, in the same columns as the projects, the meter in the row.
- **Every day** with use, as rows of tokens and cost, which pick the day too (picked: a well).
- **Collector**, at the foot, with "Read now" and "Check <day>" chips: each source's ledger with its light (green up to date, grey catching up, orange unreadable), a meter of its records read, and its last runs in mono ("2m ago: 3 records, 1.2 MB, +14 calls in 0.3s"). A check opens a well with a table of the day's biggest records per source, what the ledger holds against reading the record again, and how many calls another record holds too; a row that disagrees is set in `signal-text`.

### Tasks board
Tasks has two tabs under its head, a segmented control: **Tasks** (the board, the default) and **Plans** (the plans list); an "Archived" quiet button in the head opens the archive (finished plans and done tasks put away, each with Restore). As on a GitHub project board: five columns (To do, Working, Needs you, To review, Done), each headed by a small lamp in its state's colour (an outline for To do, moss for Working, orange for Needs you, a slate ring for To review, solid slate for Done), its name and its count. On desktop the board takes the height left under the tabs, so the foot of every column is in view; each column scrolls its own cards. Card titles stop at three lines. At the foot of every column but Needs you, a quiet full-width "+ Add a task" (Add and hand over, Add to review, Add as done) opens into a small card in the Tasks colour: the prompt (its first line names the task; Enter adds and keeps it open for the next one, Shift+Enter starts a new line, Escape closes it), the project (remembered per browser), Add and Cancel. A task added under Working is made, then goes to choosing its agent. On phones, a column per screen width, swiped across. Cards move between columns by dragging. Under Done, beside "Show all", a quiet "Archive all" (pressed twice).

### A task's page
`#/m/tasks/<id>` (`TaskDetailView` in `modules/tasks.tsx`, styles in `modules/taskPage.css`), top to bottom:
- **The head:** the state as the board's column light and words in sentence case, with how long ("Working · 14m in", "To review · finished 4m ago"; orange with its halo when it needs you); the title whole at `--text-display-sm` (it wraps, never cut); then one line of facts: the project, the plan (its strip, this step ringed, "Step 2 of 4 in <plan>"), the agent in its round window with its name, kind and source, the tokens it used, the pull request. A ⋯ key at the head's corner holds what is rare or ends something: Mark done (in review: "without merging"), Discard its work, Back to To do, Delete; each that can't be undone asks twice.
- **The next move:** a well under the head (an orange ring on a faint orange wash when it needs you), the task's state in a sentence and the one key for it, graphite (orange when it needs you), the next ones quiet beside it. To do: Give it to the agent, with who takes it (new or open agent, as a sentence) under a hairline in the well; edits are saved first. Queued: Open the plan, or Go when its turn has come. Working: Watch live. Needs you: the agent's question with its answer keys, inline. To review on a branch: Merge into <branch> (the clean-up option under it), Send back… (opens what to change in the well; ⌘/Ctrl+Enter sends), Open a pull request; in the folder: Mark done, Send back…. Failed: why, then Try again. Done: Archive, Reopen. Archived: Restore. On a phone its keys sit in a bar at the foot of the page.
- **Tabs** as plain words on their own rule, in the address (`#/m/tasks/<id>/brief|activity|changes`); without one the state picks it (to review or done: Changes; at work: Activity; not started: Brief): **Brief**, the prompt read as text in a well with Edit (the prompt, title and project; ⌘/Ctrl+S saves, Escape cancels); **Activity**, the agent's states as one bar, its recording, then everything that happened; **Changes**, the branch or folder, its commits and the file tree beside the diff, in a well, with the plan's check as a light and words.

### Plans
Under the Plans tab, plans grouped by state (Running, Scheduled, Paused, Draft, Finished; each group headed by its name and count, empty groups left out): each plan a tile of the body's grey with its name, project and progress, and its **strip**, the plan's shape in miniature (a column per row, a cell per step: the Tasks colour when at work, paler once finished, orange when it needs you, an outline while queued). A plan's page:
- **Setup** as a sentence with inline selects on a soft underline ("demo · new agents are claude on vm"); Start / Pause / Resume and Delete beside the title; once finished, Archive (the plan and its steps leave the plans list and the board; its page says so, with Restore).
- **Lanes**, the plan as a record: one lane per agent (named in mono), time running left to "now" over three quarters of the width; what ran inked in the Tasks colour (solid at work, paler finished, orange needing you), what is queued past "now", dashed, in the order it will start.
- **The builder**: the rows hang off a rail on the left: a numbered mono node per row (outlined; ringed while at work; filled in the Tasks colour once finished, orange when it needs you), "at once" under it when the row has several steps, a hairline with an arrowhead down to the next row, ending on a dashed "+" node for the next step. A row's steps sit side by side as cards: a grip, the lamp and title (made from the step's prompt), a folded "Prompt" under it that opens to the whole prompt, quiet arrow buttons top-right (up: earlier, on its own; down: later, on its own; join: with the row above; ×: remove), who takes it, and the who-select. A step that continues with the agent of the step above it is tied to it by a dotted line in the Tasks colour. A step that hasn't started is dragged onto a row (a dashed "Runs at the same time" card shows where it lands) or between rows (the gap opens into a dashed "Run on its own here" slot). After a row's steps, a dashed card the size of a step, "+ At the same time", opens into a card with a roomy text box (Enter adds, Shift+Enter a new line, Escape cancels); the last line, a three-line text box written as you'd tell the agent, adds the next step or takes one from To do.
- A queued task's lamp is a dashed ring.
- **Asking first**: a step marked "Ask me before it starts" (a checkbox on the step, and under the next-step field) doesn't start by itself. Once its turn comes it reads as needing you: orange lamp, cell and node, "waits for your go" in its sub-line, a Go button on the card, and a notice under the setup with the same Go. The Agents bell counts these steps, and the inbox lists each one above the questions, with its Go.
- **The plans modal**, over the Agents page (`modules/planModal.tsx`): the queue button in the agent's toolbar (a list with an arrow, the count of steps queued for it, orange when the next one waits for your go) and "Next: …" in its header line open it. It is a modal `<dialog>` on the floating shadow over a blurred ground, nearly the window's size (full screen on a phone), with a segmented control: **Next for <agent>**, a roomy text box (its first line names the step, all of it goes to the agent; Ctrl/⌘+Enter queues it), "Ask me before it starts" (remembered per browser), a sentence saying when it will start, and the queue as numbered dashed rings in the Tasks colour (solid orange when waiting for your go); and **Plans**, the plans list, a new plan and a plan's page, moving between them inside the modal. Escape or a click on the backdrop closes it.

### Weather panel
The top bar's weather key opens it (`components/WeatherPanel.tsx`), a modal `<dialog>` like the plans modal (full screen on a phone): the place and the local time of the reading, a sliders key back to Theme and place. Now, in display mono with its words, feels like, high and low. Seven reading tiles as on home (a tile left alone on the last row takes the whole row), each with its seal (`components/Seal.tsx`, shared with home's readings): humidity and rain chance as shares, UV against 11 with a tick at the day's peak, pressure from 970 to 1050 hPa with a tick at 1013, the sun as the day gone between sunrise and sunset; the moon's is the moon itself, lit as it looks tonight (mirrored south of the equator), its phase computed from the clock with the share lit and the next full or new moon; the wind's is a closed compass with north marked and a needle where the wind goes. The next 24 hours as a strip chart (an ink line, the hours after dark as a well band behind it, rain chance as bars in Momentum's blue when any is forecast), and the week as low-to-high ranges on one scale, today's with a ring at now.

### The kitchen (who the agents are)
Each agent is something from the kitchen, with a name: 24 looks (`components/kitchen.tsx`), bowls and dishes, pots and pourers, knives and tools. They are made of Marumado's materials, cream, graphite, stone, walnut and oak (`--k-*` in `pet.css`, lightened at rest in dark themes so iron doesn't sink into its window); food and the light of the state are the only colours. The pose says the state without the colour:
- **working**: it steams, drips or is used, its eyes on its work.
- **needs you**: it tips over and spills orange, wide-eyed; tools and cold dishes rattle.
- **finished its turn**: served, with its food, on a blue tray.
- **idle**: washed up and put away: upside down, laid on its side, or its lid on.
- **unknown**: grey and faint.
They are still drawings. A change of state plays once, under a second (a hop, a start, a stretch, settling down), as a transform on an HTML wrapper, and nothing loops: WebKitGTK repaints an SVG whose parts move. Reduced motion leaves the pose.

A project has a crew (`backend/core/characters.py`): an agent opened there takes its first free character and keeps it while it runs; the project remembers its look and its name. The name comes first wherever an agent is named, with what its terminal title says it is on in `ink-2` beside it or under it. The window in the Agents page's heading is the key that opens Name and look (`modules/agentCharacter.tsx`).

### Streaming mode
An eye key in the top bar (on by default, and forced by `?stream`) masks SSH logins, host names, paths, addresses, commands and logs with a quiet "… hidden" placeholder (`Secret`, `useRedact`). On, it is the graphite key.

### The desktop app's own pages
The first-run page and the starting page (`desktop/setup/`) follow the same world from their own copy of the tokens: the connect form is one panel on the body with well fields, a pill segmented control and a graphite pill key; the starting page shows a dial-like ring whose arc turns around a solid light.

## Do's and Don'ts

### Do:
- **Do** set every surface as panel on body, or well/tile in panel, with its one shadow (`--shadow-panel` or `--shadow-well`).
- **Do** make the pressed, open or selected control the graphite key.
- **Do** put every pet in a round window, and light its rim orange when it needs you.
- **Do** give every new module a label, an icon and a summary (value, fraction, caption, fault, off, and a `chart`) in `registry.ts`, and a reading in `readouts.ts`, so it appears on every machine's panel and as a dial.
- **Do** draw real data on a dial; with no history, show its items as lanes rather than inventing a trace.
- **Do** treat "unavailable" (Docker off, Herdr not running, a machine unreachable) as a calm, explained state: an empty dial and plain words, not an error.
- **Do** label states in plain words for someone who isn't the owner ("1 of 4 working", "Herdr not running").
- **Do** keep live numbers in tabular figures, and change a value's colour only when it crosses a budget.
- **Do** check both themes: every change ships in the T3 and the graphite T3.

### Don't:
- **Don't** use orange for anything that doesn't need the viewer, or green for decoration.
- **Don't** give a project, an item or a category a colour of its own; module colours are for chart channels, and state stays green, slate and orange.
- **Don't** put a border and a shadow on the same surface, or a panel inside a panel.
- **Don't** add gradients, glass, glow, neon, or bevels and metal beyond the panel, well and key shadows.
- **Don't** set sentences, names or statuses in mono, or actions in uppercase.
- **Don't** add kicker labels above titles or numbered section indexes.
- **Don't** give home fixed columns. Readings are wrapping tiles; details live in each module's page.
- **Don't** animate layout properties. Use transform, opacity or stroke drawing, with a short fade under reduced motion.

### Agent decisions (2026-10-05)
Waiting-agent alerts and home agent links open `#/m/agents/inbox/<source>/<pane>`. The named question comes first among agent questions and receives keyboard focus. Its project links back to the project page; the terminal remains available for fuller context.

After a successful input request, keep the question and the selected response in the inbox for the current visit. “Response sent” acknowledges delivery; “Agent resumed” requires a reported working state. Idle and finished states are named separately. Failed sends leave controls available for retry; unreadable screens disable input. Read-only connections explain where to answer. Responses are temporary UI receipts, not a persistent approval history.

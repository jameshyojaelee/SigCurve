# SigCurve visual design and motion

Implementation specification for [the architecture plan](ARCHITECTURE_PLAN.md), §§1, 6.2 and 7. All sizes below are product defaults. They do not certify journal compliance. Treat scientific settings as document state and studio appearance as a local preference.

## 1. Studio tokens

Start in **Light Paper Mode** on first use. Restore an explicit **Dark Graphite Mode** choice before first paint. Follow FlowCyto's preset and theme selectors. Blue identifies the current selection or action. Teal identifies an active fit or alignment. Use amber for a question requiring review and red for invalid input. Pair each state with text or a distinct icon. Keep chrome flat, without glow, violet accents or decorative gradients.

```css
:root, html[data-font-preset="native"] {
  --font-sans: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI Variable", "Segoe UI", system-ui, sans-serif;
  --font-mono: "SF Mono", ui-monospace, "Cascadia Mono", Menlo, Consolas, monospace;
  --font-figure: Arial, Helvetica, sans-serif;
}
html[data-font-preset="plex"] {
  --font-sans: "IBM Plex Sans", system-ui, sans-serif;
  --font-mono: "IBM Plex Mono", ui-monospace, monospace;
}
html[data-font-preset="source"] {
  --font-sans: "Source Sans 3", system-ui, sans-serif;
  --font-mono: "Source Code Pro", ui-monospace, monospace;
}
html[data-font-preset="publication"] {
  --font-sans: "Helvetica Neue", Helvetica, Arial, sans-serif;
  --font-mono: Menlo, Consolas, monospace;
}
.app {
  color-scheme: light;
  --bg: #f4f4f2;
  --panel: #fafaf8;
  --elev: #ffffff;
  --plot: #ffffff;
  --line: rgba(17, 17, 20, .08);
  --edge: rgba(17, 17, 20, .12);
  --soft: rgba(17, 17, 20, .18);
  --grid: rgba(17, 17, 20, .065);
  --control: #81818a;
  --ink: #111114;
  --text: #37373e;
  --mute: #62626b;
  --inverse: #ffffff;
  --hover-bg: rgba(17, 17, 20, .045);
  --active: rgba(29, 78, 216, .09);
  --accent: #1d4ed8;
  --fit: #0f766e;
  --success: #166534;
  --amber: #884408;
  --warning-bg: #fff4df;
  --warning-line: #e6c38c;
  --error: #ae1939;
  --shadow-sm: 0 1px 2px rgba(17, 17, 20, .05);
  --paper: #ffffff;
  --print-ink: #111114;
  --space-1: 2px;
  --space-2: 4px;
  --space-3: 6px;
  --space-4: 8px;
  --space-5: 12px;
  --space-6: 16px;
  --space-7: 24px;
  --radius: 5px;
  --sidebar: clamp(208px, 18vw, 280px);
  --inspector: clamp(268px, 22vw, 336px);
  --toolbar: 44px;
  --status: 32px;
  --row: 26px;
  --field: 28px;
  --snap: 6px;
  --unsnap: 10px;
  --ease-out: cubic-bezier(.20, .80, .20, 1);
  --ease-in: cubic-bezier(.40, 0, 1, 1);
  --ease-panel: cubic-bezier(.20, 0, 0, 1);
  --time-guide: 80ms;
  --time-snap: 100ms;
  --time-panel: 160ms;
  --time-pill: 140ms;
  display: grid;
  height: 100dvh;
  grid-template-columns: var(--sidebar) minmax(0, 1fr) var(--inspector);
  grid-template-rows: var(--toolbar) minmax(0, 1fr) var(--status);
  background: var(--bg);
  color: var(--text);
  font: 400 13px/18px var(--font-sans);
  font-synthesis: none;
}
.app[data-theme="dark"] {
  color-scheme: dark;
  --bg: #0c0c0e;
  --panel: #131317;
  --elev: #18181d;
  --plot: #101014;
  --line: rgba(255, 255, 255, .08);
  --edge: rgba(255, 255, 255, .12);
  --soft: rgba(255, 255, 255, .18);
  --grid: rgba(255, 255, 255, .07);
  --control: #767681;
  --ink: #f4f4f6;
  --text: #d5d5dc;
  --mute: #a1a1ac;
  --inverse: #0c0c0e;
  --hover-bg: rgba(255, 255, 255, .055);
  --active: rgba(140, 180, 255, .14);
  --accent: #91baff;
  --fit: #66d5c5;
  --success: #79d59b;
  --amber: #ffca76;
  --warning-bg: #302518;
  --warning-line: #765329;
  --error: #ff8da0;
  --shadow-sm: 0 1px 2px rgba(0, 0, 0, .35);
}
.app, .app *, .app *::before, .app *::after {
  box-sizing: border-box;
  font-variant-numeric: lining-nums tabular-nums;
}
.app :is(button, input, select, textarea) {
  font-family: inherit;
  font-size: inherit;
}
.app :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
@media (prefers-reduced-motion: reduce) {
  .app {
    --time-guide: 0ms;
    --time-snap: 0ms;
    --time-panel: 0ms;
    --time-pill: 0ms;
  }
}
```

Bundle Plex and Source locally. Keep native UI the default. Reserve mono for formulas, code and identifiers. Right-align numbers, retain leading zeros and align decimal places within each column. Keep precision in the model. Use a true minus sign in figures. Tabular digits apply to edits, ticks, tooltips, statistics and exports.

Use 1 px hairlines for grouping only. Use `--control` where a boundary identifies a control. Target at least 4.5:1 for normal text and 3:1 for control outlines and focus indicators. Use `--inverse` on solid accent buttons. Use `--plot` for the interactive surround. The sheet stays `--paper` with `--print-ink` in both modes. Scope all sheet colors and fonts explicitly, including embedded SVG. Never inherit dark chrome into an export.

## 2. Three-pane studio

All dimensions here are CSS px. Span the toolbar and status bar across all columns. Keep navigation, work area and inspector independently scrollable. Use 13/18 regular for body and cells, 13/18 semibold for selected rows and section titles, 12/16 medium for controls and units, 11/14 regular for metadata and 16/22 semibold for the document title. Use 16 px icons with 1.5 px strokes and at least 24 × 24 targets.

| Region | Geometry and behavior |
| --- | --- |
| Left Navigator | Porcelain panel, 1 px right edge, 8 px inset. Rows 28 high, 6 gap from icon to title, 14 indent per tree level. Active row gets a 2 px blue edge and tinted fill. Cmd/Ctrl+1 through 5 select Data Tables, Transforms, Analyses, Graphs and Layouts. Pin Audit Log and Diagnostics below the scroll area. |
| Virtual Data Grid | 36 action strip, 30 formula bar, sticky 26 group and 24 subcolumn headers, frozen 44 row index. Rows 26 high, columns 96 wide by default, 8 horizontal inset. Virtualize with 8 rows and 2 columns of overscan per side. Use stable row IDs, 2 px inset selection perimeter, 1 px internal rules. Strike excluded values and expose the recorded reason. Distinguish empty, zero and failed parse. |
| Interactive SVG Canvas | Center the physical sheet with at least 24 surrounding space at fit zoom. Keep controls off the sheet. Draw 6 px handles with 24 px hit areas in a separate overlay. Double-click or press Enter on a mark to select it and reveal the matching inspector section. Keep the viewport still during selection. |
| Right Context Inspector | 1 px left edge, 12 inset, 32 section headers, 8 between rows, 4 between label and field. Pair a flexible label with a 96-wide numeric field and 32-wide unit slot. Use separate sections for series, intervals, axes, comparisons and legend. Persist expansion per object type. |
| Multi-Panel Figure Composer | Replace the center only. Use 20 px rulers, 1 mm minor and 5 mm major ticks at readable zoom, 3 mm gutters, 4 mm inner margins and 0.25 mm optional grid. Align by plot frames and baselines. Place panel letters in reserved top-left space 1.5 mm above the plot. Share legends only for identical encodings. Keep live graph references. |

Below 1100 px, collapse the inspector to a drawer. Below 820 px, move the navigator into a second drawer. Open one at a time, restore focus on Escape and retain horizontal scrolling inside the grid. Never shrink physical text to fit a viewport. A resize or zoom changes only the camera.

## 3. Scientific figure defaults

### Physical output

Begin at 89 × 65 mm. Use the same scene for studio, CLI, MCP and export. Layer order is background, grid, axes, bands, curves, error bars, points, brackets, legend, annotations. Emit named groups and live text by default. Keep selection, guides and diagnostics outside the scene.

Use Arial, Helvetica fallback. A point is 25.4/72 mm. For an SVG with `width="89mm" height="65mm" viewBox="0 0 89 65"`, convert pt to numeric user units once. A 7 pt label becomes 2.469444 units. Writing a CSS 7pt length directly in that scaled viewBox would enlarge the text. Use native pt in PDF. Round raster dimensions once at output using `round(mm × dpi / 25.4)`. At 600 dpi this sheet is 2102 × 1535 px. Report font substitution and remeasure labels before export. Outline glyphs only on request.

| Element | Default at final size |
| --- | --- |
| Type | 7 pt regular ticks, legend, annotations and comparison labels. 8 pt regular axis titles including units. 9 pt bold optional title, 10 pt bold panel letters. Use 1.2× line height. |
| Axes | Left and bottom only, 0.625 pt ink, square caps and mitered L join. Permit 0.5 to 0.75 pt. Major ticks 3 pt outward at axis weight. Minor ticks 1.5 pt outward at 0.5 pt. Leave 2 pt to tick text and 4 pt from its measured bounds to the axis title. |
| Scales | Target 4 to 6 labeled major ticks, steps of 1, 2, 2.5 or 5 times a power of ten. Use decade labels on log10 and unlabeled ticks at 2 through 9 if space permits. Flag nonpositive values. Grid off by default. Optional major rules 0.5 pt at 15% ink. |
| Fits | Sigmoid 1.5 pt, compact variant 1.25 pt, round joins. Plot model predictions over the observed domain. Dashed 3/2 pt extrapolation only on request. Optional labeled 95% confidence band at 14% opacity behind points. Identify the interval method. |
| Callouts | Use 0.5 pt dashed 2/2 pt guides and a 4.5 pt open node for a finite EC50. Label the estimate with its unit. The badge depicts a symmetric log-dose curve. Never infer an EC50 from the visual inflection of an arbitrary model. |

### Observations and replicates

- **Individual points + Mean ± SD.** Show each included observation as a 3.5 pt filled circle at 85% opacity. Apply deterministic horizontal packing by stable ID within ±18% of group pitch, with no vertical jitter. Draw an ink 10 pt mean rule at 1 pt weight, a 0.75 pt stem and 6 pt caps behind points. Offset the summary to the right when marks overlap. For paired data, link actual pairs with 0.5 pt gray lines. The small-sample guard offers points for bar-only continuous groups with at most 20 independent observations. [Weissgerber et al.](https://pubmed.ncbi.nlm.nih.gov/25901488/) motivate showing distributions. The sizes and SD default are SigCurve choices.
- **SuperPlot.** Require confirmed independent-unit IDs. Place technical observations as 2.5 pt dots at 30% opacity. Overprint each biological replicate mean as a 6 pt opaque symbol with a 0.75 pt white stroke. Match color within replicate across conditions and vary shape redundantly. Use a separate black mean ± sample SD summary over equally weighted independent replicate means. Show both independent and technical counts. One independent unit gets no SD. Never infer independence from row count or assign IDs from clustering. See [Lord et al.](https://pubmed.ncbi.nlm.nih.gov/32346721/).
- **Intervals.** Label SD, SEM, 95% CI or IQR explicitly. State the unit of analysis and denominator. Missing values and exclusions retain their audit records. A diagnostic can suggest a review, never silently change the test, fit constraint or data hierarchy.

### Comparisons

Use a 0.625 pt square-ended bracket, 3 pt downward legs centered on the compared groups. Keep leg tips at least 4 pt above all intersecting marks, intervals or earlier labels. Center a 7 pt label 2 pt above the rail by ink bounds. Default to numeric *p* with the adjustment identified when applicable. Format from the result, with three significant digits and scientific notation for small values. Never round to zero. Optional 8 pt bold stars require a visible key with thresholds and boundary rules.

Place shorter spans first, then sort by left anchor and stable comparison ID. Reserve the full union of label and bracket bounds plus 4 pt clearance before the next overlapping tier. Allow disjoint spans to share a tier. Reserve headroom or flag overflow before exporting. Never change the comparison when moving its label.

## 4. Figure palettes

Use opaque sRGB in the listed order. Assign by stable series or replicate ID and persist the mapping when filtering. Default to Okabe-Ito. Use an ink keyline around light fills on paper, distinct symbols and line patterns, and labeled swatches. Check grayscale, protanopia, deuteranopia and tritanopia previews without mutating the document. Warn at palette exhaustion and offer redundant encodings. Do not advertise all presets as colorblind-safe. Violet and saturated colors in named data palettes are confined to data marks.

| Preset | Ordered hex values |
| --- | --- |
| Okabe-Ito (8) | `#000000 #E69F00 #56B4E9 #009E73 #F0E442 #0072B2 #D55E00 #CC79A7` |
| Viridis (9 discrete samples) | `#440154 #472D7B #3B528B #2C728E #21918C #28AE80 #5EC962 #ADDC30 #FDE725` |
| Nature NPG (10) | `#E64B35 #4DBBD5 #00A087 #3C5488 #F39B7F #8491B4 #91D1C2 #DC0000 #7E6148 #B09C85` |
| Science AAAS (10) | `#3B4992 #EE0000 #008B45 #631879 #008280 #BB0021 #5F559B #A20056 #808180 #1B1919` |
| Lancet (9) | `#00468B #ED0000 #42B540 #0099B4 #925E9F #FDAF91 #AD002A #ADB6B6 #1B1919` |
| Prism Classic (20) | `#0000FF #FF0000 #00C000 #AD07E3 #FF8000 #000000 #94641F #000080 #610051 #A00000 #056943 #F2B77C #00FF00 #90BFF9 #C0C0FF #606060 #FFFF00 #C06000 #D4D4D4 #C0C000` |

- [Okabe-Ito](https://github.com/matplotlib/matplotlib/blob/main/lib/matplotlib/_cm.py) uses black first. The three journal-inspired sets use [ggsci](https://nanx.me/ggsci/reference/index.html) 3.2.0, respectively `pal_npg("nrc")(10)`, `pal_aaas("default")(10)` and `pal_lancet("lanonc")(9)`, omitting the opaque alpha byte. These are styling choices, independent of journal submission rules.
- **Prism Classic** is SigCurve's display name for [ggprism](https://search.r-project.org/CRAN/refmans/ggprism/html/prism_colour_pal.html) `ggprism_data$colour_palettes$colors` ([data](https://github.com/csdaw/ggprism/blob/master/data/ggprism_data.rda)). Preserve explicit colors on import. No claim of a universal GraphPad preset under that name.
- **Viridis** encodes ordered magnitude. The nine samples above evaluate the [Matplotlib 3.9.4 table](https://github.com/matplotlib/matplotlib/blob/v3.9.4/lib/matplotlib/_cm_listed.py) at k/8 for k = 0…8. For a continuous legend use the complete 8-bit table below, left to right then down. Index by `min(255, floor(256 * clamp(t, 0, 1)))` after normalization. Treat missing values separately. Never interpolate between just the nine samples.

<details>
<summary>Viridis, 256 hex values</summary>

```text
#440154 #440256 #450457 #450559 #46075A #46085C #460A5D #460B5E
#470D60 #470E61 #471063 #471164 #471365 #481467 #481668 #481769
#48186A #481A6C #481B6D #481C6E #481D6F #481F70 #482071 #482173
#482374 #482475 #482576 #482677 #482878 #482979 #472A7A #472C7A
#472D7B #472E7C #472F7D #46307E #46327E #46337F #463480 #453581
#453781 #453882 #443983 #443A83 #443B84 #433D84 #433E85 #423F85
#424086 #424186 #414287 #414487 #404588 #404688 #3F4788 #3F4889
#3E4989 #3E4A89 #3E4C8A #3D4D8A #3D4E8A #3C4F8A #3C508B #3B518B
#3B528B #3A538B #3A548C #39558C #39568C #38588C #38598C #375A8C
#375B8D #365C8D #365D8D #355E8D #355F8D #34608D #34618D #33628D
#33638D #32648E #32658E #31668E #31678E #31688E #30698E #306A8E
#2F6B8E #2F6C8E #2E6D8E #2E6E8E #2E6F8E #2D708E #2D718E #2C718E
#2C728E #2C738E #2B748E #2B758E #2A768E #2A778E #2A788E #29798E
#297A8E #297B8E #287C8E #287D8E #277E8E #277F8E #27808E #26818E
#26828E #26828E #25838E #25848E #25858E #24868E #24878E #23888E
#23898E #238A8D #228B8D #228C8D #228D8D #218E8D #218F8D #21908D
#21918C #20928C #20928C #20938C #1F948C #1F958B #1F968B #1F978B
#1F988B #1F998A #1F9A8A #1E9B8A #1E9C89 #1E9D89 #1F9E89 #1F9F88
#1FA088 #1FA188 #1FA187 #1FA287 #20A386 #20A486 #21A585 #21A685
#22A785 #22A884 #23A983 #24AA83 #25AB82 #25AC82 #26AD81 #27AD81
#28AE80 #29AF7F #2AB07F #2CB17E #2DB27D #2EB37C #2FB47C #31B57B
#32B67A #34B679 #35B779 #37B878 #38B977 #3ABA76 #3BBB75 #3DBC74
#3FBC73 #40BD72 #42BE71 #44BF70 #46C06F #48C16E #4AC16D #4CC26C
#4EC36B #50C46A #52C569 #54C568 #56C667 #58C765 #5AC864 #5CC863
#5EC962 #60CA60 #63CB5F #65CB5E #67CC5C #69CD5B #6CCD5A #6ECE58
#70CF57 #73D056 #75D054 #77D153 #7AD151 #7CD250 #7FD34E #81D34D
#84D44B #86D549 #89D548 #8BD646 #8ED645 #90D743 #93D741 #95D840
#98D83E #9BD93C #9DD93B #A0DA39 #A2DA37 #A5DB36 #A8DB34 #AADC32
#ADDC30 #B0DD2F #B2DD2D #B5DE2B #B8DE29 #BADE28 #BDDF26 #C0DF25
#C2DF23 #C5E021 #C8E020 #CAE11F #CDE11D #D0E11C #D2E21B #D5E21A
#D8E219 #DAE319 #DDE318 #DFE318 #E2E418 #E5E419 #E7E419 #EAE51A
#ECE51B #EFE51C #F1E51D #F4E61E #F6E620 #F8E621 #FBE723 #FDE725
```

</details>

## 5. Motion and direct manipulation

| Event | Behavior |
| --- | --- |
| Grab | On pointer down capture the pointer, record the original geometry and preserve the grab offset. Begin a drag at 3 px movement. Transform the latest pointer sample through the inverse screen matrix once per animation frame. Apply the preview immediately with no tween or inertia. |
| Snap | Within 6 screen px, lock the relevant coordinate to the nearest valid target. Resolve ties by anchor, plot edge, then grid. Release at 10 px to prevent chatter. Hold Alt/Option to bypass snapping. Show a 1 px teal guide fading in over 80 ms with `--ease-out`. Fade it out over 80 ms with `--ease-in`. |
| Bracket or legend | Vertical bracket motion changes tier. Horizontal motion offsets the label and leader while preserving the group anchors. A legend snaps by edges or center to the plot frame, gutters and adjacent panels. Check occupied bounds before committing. Show the proposed legal placement during drag. |
| Release | Commit one undoable document change. For a remaining correction of at most 6 px, settle the overlay in 100 ms with `--ease-out`. No overshoot. If there is no valid placement, restore the prior position and explain why. Escape or lost capture cancels an unfinished gesture. Arrows nudge 0.1 mm, Shift+arrows 1 mm. |
| Inspector | Toggle `aria-expanded` immediately. Animate measured section height and a 90° disclosure rotation together over 160 ms with `--ease-panel`. Retarget from the current height on reversal. Keep the selected control visible and remove collapsed controls from tab order. |
| Guardrail | Reserve a 32 px diagnostic row above the work area. A 24 px pill enters once per new finding, from 3 px below and opacity 0 to rest and opacity 1 over 140 ms with `--ease-out`. Include one action and a dismiss control. Announce politely after computation settles. Never take focus, pulse or cover the graph. |

Reduced motion makes all transitions immediate, preserves guide visibility during interaction and disables automatic camera moves. Never tween measured values, fitted parameters or test results between analytical states.

## 6. Launch reel blueprint

Target `scripts/record-launch-reel.mjs` and `assets/sigcurve-launch-reel.webp`. Capture a deterministic synthetic project from the built studio. Use 1920 × 1080 output, 25 fps, 40 ms per sample, 600 samples, 24 s, silent loop. Keep a 96 px horizontal and 54 px vertical safe area. Use the real cursor target, one focal action at a time and short 32 px semibold captions on an opaque paper margin. Keep controls and axis labels clear. Render close-ups at their final resolution.

| Act | Time (s), frames inclusive | Shot and action |
| --- | --- | --- |
| 1. From table to graph | 0–4, 0–99 | Hold the Light Paper grid. Select the dose and response columns, then choose Analyze. Pan from the grouped headers to the selected model. Hold the model name. |
| 2. Fit the response | 4–9, 100–224 | Open a symmetric 4PL fit on log dose. Move to 1.25× centered on the EC50 marker. Select the curve, expand its inspector and hold on the computed estimate and interval. |
| 3. Show the replicates | 9–14, 225–349 | Return to 1×. Open a second, nested example with known replicate IDs. Accept the point overlay and select SuperPlot. Hold both counts and the matching replicate symbols in frame. |
| 4. Compose the figure | 14–20, 350–499 | Open the prepared two-panel layout. Drag an existing comparison to a clear tier, then snap the legend to a panel edge. Toggle Graphite, holding the white sheet and its values stationary. |
| 5. Export and return | 20–24, 500–599 | Show the physical SVG export preview, then the corresponding R/Python code view. Return to the original Light Paper grid by frame 575. Hold through frame 599 for a seamless loop. |

For every camera, pointer and opacity segment with inclusive endpoints `a < b`, use

```js
const t = Math.max(0, Math.min(1, (frame - a) / (b - a)));
const u = t * t * t * (10 + t * (-15 + 6 * t));
const value = start + (end - start) * u;
```

The first and second derivatives vanish at both ends. Join segments at matching values for C² motion. Allow 10–15 frames for a pointer move, 15–20 for a camera move and at least 25 for a result hold. Pause the camera while dragging. Blend only chrome or use a stationary cut between datasets. Keep the pointer attached to the moving object. Drive capture from frame index after local fonts, layout and analysis settle. Skip unsupported actions during production review rather than simulate computed output.

Decode the WebP and check dimensions, 24,000 ms total duration including merged holds, first/last pose, readable units, correct snap endpoints and no stale results. Target at most 12,000,000 bytes. Provide a static poster for reduced motion.

## 7. Brand assets and handoff

The [512 px badge](../assets/sigcurve-icon.svg) places the EC50 node at (256, 256). Preserve its transparent corners, porcelain rim and white separation ring. Scale the complete viewBox, including the inset, for desktop icons. Inspect at 32 px and 512 px.

Use [Download Desktop](../assets/btn-download.svg) (204 × 40), [Install CLI & MCP](../assets/btn-cli.svg) (192 × 40) and [Launch Web Studio](../assets/btn-web.svg) (204 × 40) in that order, with 8 px gaps and wrapping. Supply matching alt text on the linked images. Labels are IBM Plex Sans and Mono outlines so rasterizers need no fonts. The CLI subtitle follows the planned scoped package. Verify its public invocation before release.

## 8. v0.2 Minimal Motion & Polish

- Set inline `--seg-index` (zero-based) and `--seg-count` (number of visible buttons) on `.sc-workflow-seg`, `.sc-subtabs` or the enclosing `.sc-inspector-tabs`. Update selection semantics immediately. The `::before` thumb moves one equal-width cell plus its 2 px gap per step using `translate3d` over 240 ms with `cubic-bezier(0.22, 1, 0.36, 1)`. Omit either variable for static selection. Underline tabs retain their own indicator.
- Primary actions lift 0.5 px on hover. Pressed controls scale to 98.5%. Reduced motion skips both effects and places the thumb immediately. Keep the floating bar centered, the work area clipped and figure paper white in both themes.
- Limit 14 px blur and 1.15 saturation to the floating bar, command palette, popovers and assistant drawer. Use opaque surfaces when transparency is reduced or filtering is unavailable.
- Mark related rows with a teal dot and copied styles with a blue Magic pill. Keep code selectable in the local mono font. Pair the two-column subscription grid with a compact `.sc-sub-patch` textarea. Use a dismissible welcome row and hairline borders around interpolation and fit comparisons. Scientific values update immediately.

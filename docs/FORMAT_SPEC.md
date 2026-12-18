# SigCurve Format & Interoperability Specification

> **Canonical Native Schema:** `.sigcurve.json` (`schemaVersion: "1.0.0"`)  
> **Source of Truth:** [`packages/stat-core/src/schema/types.ts`](../packages/stat-core/src/schema/types.ts) & [`zod.ts`](../packages/stat-core/src/schema/zod.ts)  
> **Interop Formats:** Prism `.pzfx` (v5–9) & `.prism` (v10) table import/export, Excel (`.xlsx`), CSV/TSV, 11 Bench Instruments (TapeStation, Qubit, NanoDrop, Bio-Rad CFX, QuantStudio, Seahorse XF, Incucyte, BMG LABTECH, BioTek Gen5, SoftMax Pro, Tecan Magellan), FlowCyto `.pzfx`, Layered SVG, Vector PDF 1.4, EPS, PNG/TIFF

---

## 1. Canonical `.sigcurve.json` Workspace Format (v1.0.0)

`.sigcurve.json` (and the OS-associated `.sigcurve` extension) is a human-readable, deterministic, Git-diffable JSON representation of a complete scientific project: raw data tables, non-destructive cell exclusions, reactive transforms, statistical and nonlinear regression specifications, physical-mm publication plots, multi-panel figure layouts, and provenance audit logs.

### 1.1 Deterministic Serialization Guarantees
- **Sorted object keys** at every nesting depth for zero-noise `git diff` and semantic `sigcurve diff`.
- **Raw data separated from cached results:** Computed DAG outputs live strictly inside the optional `computedSnapshot` field (omittable via `--no-cache` for ultra-clean lab repositories).
- **Zero hidden binary blobs:** Every parameter constraint, outlier exclusion rationale, bracket placement, and axis scale is plain JSON.

### 1.2 Top-Level `SigCurveWorkspace` Schema

| Field | Type | Required | Description |
| :--- | :--- | :---: | :--- |
| `schemaVersion` | `"1.0.0"` | Yes | Fixed semantic schema version (`SIGCURVE_SCHEMA_VERSION`). |
| `id` | `string` | Yes | Stable workspace identifier. |
| `name` | `string` | Yes | Human-readable study title. |
| `description` | `string` | No | Optional study overview or protocol summary. |
| `createdAt` | `string` | Yes | ISO-8601 creation timestamp. |
| `updatedAt` | `string` | Yes | ISO-8601 last-modified timestamp. |
| `metadata` | `Record<string, string \| number \| boolean \| null>` | No | Arbitrary flat key-value metadata (assay ID, operator, compound batch). |
| `notes` | `WorkspaceNote[]` | No | Structured lab info sheets (`{ id, title, body, constants?: Record<string, string> }`). |
| `tables` | `DataTable[]` | Yes | Raw data tables (discriminated union of the 8 Prism-compatible table archetypes). |
| `transforms` | `TransformNode[]` | Yes | Reactive transformation nodes chained from `tables` or upstream `transforms`. |
| `analyses` | `AnalysisNode[]` | Yes | Statistical tests, REML mixed models, survival/ROC, PCA, and nonlinear curve fits. |
| `plots` | `PlotSpec[]` | Yes | Physical-mm publication plot definitions linked to tables/transforms and analyses. |
| `layouts` | `LayoutSpec[]` | Yes | Multi-panel journal figure composer artboards referencing live `plots`. |
| `provenance` | `ProvenanceEntry[]` | Yes | Append-only audit log of user, agent, system, and importer operations. |
| `computedSnapshot` | `ComputedWorkspaceSnapshot` | No | Optional cached DAG evaluation (`evaluatedAt`, `engineVersion`, `derivedTables`, `results`, `diagnostics`, `methodsParagraphs`). |

### 1.3 Minimal Valid `.sigcurve.json` Example

```json
{
  "schemaVersion": "1.0.0",
  "id": "ws-kinase-ic50",
  "name": "Kinase Inhibitor Dose-Response",
  "createdAt": "2026-01-15T10:00:00.000Z",
  "updatedAt": "2026-01-15T10:05:00.000Z",
  "tables": [
    {
      "id": "tbl-dr",
      "name": "Compound A IC50",
      "kind": "xy",
      "xTitle": "log10[Compound A]",
      "xUnits": "M",
      "xFormat": "numbers",
      "xValues": [-9, -8, -7, -6, -5],
      "yTitle": "Viability",
      "yUnits": "%",
      "subcolumnFormat": "replicates",
      "subcolumnCount": 3,
      "series": [
        {
          "id": "ser-a",
          "name": "Compound A",
          "subcolumns": [
            [99.2, 94.1, 52.3, 12.8, 3.1],
            [101.0, 91.5, 48.9, 10.4, 2.7],
            [98.7, 93.2, 50.6, 11.9, 3.4]
          ]
        }
      ],
      "exclusions": []
    }
  ],
  "transforms": [],
  "analyses": [
    {
      "id": "an-4pl",
      "name": "4PL Dose-Response Fit",
      "sourceId": "tbl-dr",
      "enabled": true,
      "spec": {
        "kind": "nonlinear_regression",
        "equationId": "log_inhibitor_4pl",
        "ciMethod": "profile_likelihood",
        "alpha": 0.05
      }
    }
  ],
  "plots": [],
  "layouts": [],
  "provenance": []
}
```

---

## 2. The 8 Prism-Compatible Data Table Archetypes

Every table inherits `BaseDataTable` (`id`, `name`, `kind`, `notes?`, `sourceFile?`, `rowTitles?`, `exclusions: CellExclusion[]`, `metadata?`) and discriminates strictly on `kind: TableKind`. Missing values are encoded as `null` (`CellValue = number | null`).

| `kind` | Prism Equivalent | Key Structural Fields | Primary Statistical & Plot Uses |
| :--- | :--- | :--- | :--- |
| **`xy`** | XY | `xFormat` (`numbers` \| `mean_sd` \| `mean_sem` \| `mean_ci`), `xValues`, `xError?`, `xErrorUpper?`, `subcolumnFormat`, `subcolumnCount`, `series: XYSeriesColumn[]` (`subcolumns[subcol][row]`) | 4PL/5PL dose-response, Michaelis-Menten, binding, exponential decay, Deming & linear regression, correlation |
| **`column`** | Column (One-Way) | `yTitle?`, `yUnits?`, `matchedRows?: boolean`, `columns: NumericDataColumn[]` (`{ id, name, values, color? }`) | Descriptive, normality, outliers, Student/Welch/Paired/Ratio-Paired t, Mann-Whitney, Wilcoxon, 1-way ANOVA / RM-ANOVA / Kruskal-Wallis / Friedman, ROC |
| **`grouped`** | Grouped (Two-Way) | `rowFactorName?`, `columnFactorName?`, `rowLabels: string[]`, `subcolumnFormat`, `subcolumnCount`, `repeatedMeasures?: { rowFactor?, columnFactor?, subjectIds? }`, `groups: GroupedDataColumn[]` | Type III 2-way ANOVA, 2-way RM-ANOVA (GG/HF), REML mixed-effects for missing RM cells, FlowCyto `.pzfx` cohort tables |
| **`nested`** | Nested (3-Level) | `groupFactorName?`, `bioReplicateLabel?`, `groups: NestedGroupColumn[]` → `replicates: NestedBioReplicate[]` (`{ id, name, batchId?, values }`) | Nested t-test, Nested 1-way ANOVA (hierarchical REML + ICC), first-class **SuperPlots** (matching replicates across groups via `batchId`) |
| **`contingency`** | Contingency | `rowFactorName?`, `columnFactorName?`, `rowLabels: string[]`, `columns: ContingencyColumn[]` (`{ id, name, counts }`) | 2×2 & R×C Fisher's exact test, Pearson χ² (optional Yates), Cochran-Armitage trend, OR/RR with Baptista-Pike exact or Woolf CIs |
| **`survival`** | Survival | `timeTitle?`, `timeUnits?`, `arms: SurvivalArmColumn[]` (`{ id, name, times, status, color? }`) where `status` is `1` (event), `0` (right-censored), or `null` | Kaplan-Meier product-limit curves, Greenwood SE, log-log 95% CIs, risk tables, Log-rank (Mantel-Cox), Gehan-Breslow-Wilcoxon, Mantel-Haenszel & Log-rank HRs |
| **`parts_of_whole`** | Parts of Whole | `valueTitle?`, `valueUnits?`, `slices: PartsSlice[]` (`{ id, label, value, color? }`) | Proportion summaries, stacked bars, horizontal parts charts, pie/donut figures |
| **`multiple_variables`** | Multiple Variables | `columns: MultiVarColumn[]` (`{ id, name, kind: 'numeric' \| 'categorical' \| 'ordinal' \| 'id', units?, values, levels? }`) | PCA biplots, correlation matrices (Pearson/Spearman/Kendall + BH-FDR), tidy dataframe slicing |

### 2.1 Subcolumn Formats (`SubcolumnFormat`)
Used by `xy` and `grouped` tables (`subcolumns[subcolumnIndex][rowIndex]`):
- `'replicates'` — $m$ raw replicate observations per row (`subcolumnCount = m`).
- `'mean_sd_n'` — 3 subcolumns `[mean, SD, N]`.
- `'mean_sem_n'` — 3 subcolumns `[mean, SEM, N]`.
- `'mean_ci_n'` — 4 subcolumns `[mean, lowerCI, upperCI, N]` (or 3 symmetric `[mean, halfWidth, N]`).

---

## 3. Non-Destructive Exclusions & Provenance Audit Log

SigCurve **never deletes or overwrites raw observations** when an outlier is excluded. Every exclusion is recorded in `table.exclusions: CellExclusion[]`:

```json
{
  "id": "excl-001",
  "cellRef": { "columnId": "ser-a", "subcolumnIndex": 2, "rowIndex": 4 },
  "active": true,
  "source": "rout",
  "ruleDetail": "ROUT (Q = 1.0%, residual z = 4.82)",
  "reason": "Gross pipetting outlier detected by ROUT (Q = 1%)",
  "timestamp": "2026-01-15T10:06:12.000Z"
}
```

- `cellRef.columnId` references the series/column/group/arm/slice ID (or `'__x__'` for an XY table's X column).
- `active` can be toggled between `true` and `false` to re-run the reactive DAG without losing audit history.
- `source` is strictly `'manual' | 'rout' | 'grubbs'`.
- Every workspace-level mutation appends a `ProvenanceEntry` (`id`, `timestamp`, `actor: 'user' | 'agent' | 'system' | 'importer'`, `action`, `targetId?`, `summary`, `details?`), powering both the Studio Audit Log and the 1-click journal **Methods Paragraph** generator.

---

## 4. Reactive DAG Specifications

### 4.1 Transforms (`TransformNode`)
Each `TransformNode` (`{ id, name, sourceId, steps, enabled }`) evaluates pure `TransformStep[]` in order:
- `log10` / `ln` (`target: 'x' | 'y' | 'both' | 'columns'`, optional `offset`, `multiplier`)
- `normalize_0_100` (`zeroDef`, `hundredDef`, `outputScale: 'percent' | 'fraction'`)
- `baseline_subtract` (`mode: 'subtract' | 'ratio' | 'percent_change'`, `baselineSource`)
- `fold_change` (`controlSource`, optional `log2Output`)
- `ddCt` (Livak $2^{-\Delta\Delta C_t}$ qPCR transform with `referenceGeneColumnId`/`referenceGeneRowLabel`, `calibratorColumnId`/`calibratorGroupName`, `efficiency`, `outputMode`)
- `prune_rows` (`mode: 'every_kth' | 'range' | 'drop_missing' | 'x_range'`)
- `formula_col` (`outputColumnName`, safe recursive-descent AST `expression` — strictly zero `eval`/`Function`)

### 4.2 Analyses (`AnalysisNode`)
Each `AnalysisNode` (`{ id, name, sourceId, spec, enabled }`) specifies one of 15 `AnalysisSpec` kinds:
`descriptive`, `assumptions`, `outliers`, `one_sample_test`, `two_sample_test`, `one_way_anova`, `two_way_anova`, `reml_mixed`, `nested_model`, `contingency`, `survival`, `roc`, `correlation`, `pca`, and `nonlinear_regression` (supporting 45+ `EquationId` values + `'custom'` AST equations, `ParameterConstraint` modes `free | fixed | shared | bounded`, `WeightingMode`, `RobustLossMode`, and `ConfidenceIntervalMethod: 'profile_likelihood' | 'asymptotic'`).

### 4.3 Publication Plots (`PlotSpec`) & Multi-Panel Layouts (`LayoutSpec`)
- **`PlotSpec`** uses physical print millimeters (`widthMm`, `heightMm`, defaulting to `89 × 65 mm`), defaults `representation` to `'points_mean_sd'` (individual observations overlaid on Mean ± SD — never hiding small-n distributions behind bar-only plots), and persists direct-manipulation offsets (`brackets[].yMmOffset`, `brackets[].xShiftMm`, `legend.offsetMm`, `annotations[]`, `referenceLines[]`, `insets[]`, `superplot`, `survival`, and `cvdSimulation`).
- **`LayoutSpec`** defines a journal artboard (`journalPreset`, `widthMm`, `heightMm`, `marginMm`, `panelLabelStyle`, `panelLabelFontSizePt`, `panels[]`, `sharedAnnotations?`) referencing live `PlotSpec` IDs so upstream data edits flow cleanly into multi-panel figures.

---

## 5. Prism `.pzfx` (v5–9) & `.prism` (v10) Table Import/Export

SigCurve implements clean-room **Prism `.pzfx` (v5–9) & `.prism` (v10) table import/export** covering all 8 data table archetypes, replicate & summary subcolumns, row titles, info notes, and non-destructive `Excluded="1"` cell flags. Closed binary graph-style blobs are not parsed; SigCurve generates physical-mm publication plots directly from imported tables.

### 5.1 Prism `.pzfx` (v5–9) XML Table Codec
SigCurve reads and writes `.pzfx` XML files via a pure-TS, zero-XXE XML parser/serializer (DTD declarations and external entities are strictly rejected):
- **XML Structure:** `<GraphPadPrismFile PrismXMLVersion="5.00">`, `<Info>` notes/constants, `<Table ID="..." TableType="...">`, `<Title>`, `<XColumn>`, `<RowTitlesColumn>`, `<YColumn Subcolumns="N">`, `<Subcolumn>`, and `<d Excluded="1">value</d>`.
- **TableType Mapping:**

| Prism `.pzfx` `TableType` | SigCurve `TableKind` | Notes |
| :--- | :--- | :--- |
| `XY` | `xy` | Preserves `XFormat`, `YFormat` (`replicates`, `SDN`, `SEMN`), `Subcolumns`, and X/Y titles |
| `OneWay` | `column` | Preserves column names, notes, and excluded cells |
| `TwoWay` | `grouped` | Preserves `<RowTitlesColumn>`, group columns, and padded `<Subcolumn>` blocks |
| `Nested` | `nested` | Maps each nested subcolumn stack to `NestedBioReplicate` |
| `Contingency` | `contingency` | Preserves row/column factor labels and integer count matrices |
| `Survival` | `survival` | Maps X time column + Y arm status columns (`1`/`0`) into `SurvivalArmColumn[]` |
| `PartsOfWhole` | `parts_of_whole` | Preserves slice labels and values |
| `MultipleVariables` | `multiple_variables` | Infers numeric/categorical column kinds cleanly |

- **Exclusions:** `<d Excluded="1">42.7</d>` is imported non-destructively into `table.exclusions` with `source: "manual"` and `reason: "Imported excluded cell from Prism .pzfx"`, and re-emitted with `Excluded="1"` on export.
- **FlowCyto `.pzfx` Handoff:** FlowCyto exports `PrismXMLVersion="5.00"`, `TableType="TwoWay"`, `<RowTitlesColumn>`, and padded `<YColumn Subcolumns="N">` blocks representing gated population percentages/MFIs across cohorts. SigCurve ingests FlowCyto `.pzfx` files directly as first-class `grouped` tables with zero reformatting.

### 5.2 Prism `.prism` (v10) Archive Table Codec
GraphPad Prism 10 replaced `.pzfx` with a ZIP archive container (`.prism`), breaking backward compatibility with Prism 5–9. SigCurve reads and writes `.prism` table archives in pure TypeScript (`fflate`) across Browser, Desktop, CLI, and MCP:
- **Archive Layout:**
  - `document.json` — Project metadata, sheet registry, and version tags
  - `data/sheets/<sheetId>/sheet.json` — Sheet title, table type, subcolumn configuration, and notes
  - `data/tables/<tableId>/content.json` — Column/subcolumn definitions, format metadata, and excluded cell coordinates
  - `data/tables/<tableId>/data.csv` — Tabular numeric cell payload
- **Schema Tolerance:** Defensive traversal handles minor Prism 10.0–10.4+ structural variations and falls back to scanning `data/tables/*/data.csv` if metadata pointers differ, while preserving unrecognized Prism metadata fields in `table.metadata`.
- **Cross-Version Table Bridge:** `sigcurve convert study.prism legacy.pzfx` and `sigcurve convert legacy.pzfx study.prism` convert table data, subcolumns, notes, and exclusions cleanly in both directions.

---

## 6. Tabular & 11 Auto-Detecting Bench Instrument Parsers

All 11 bench instrument adapters implement `InstrumentAdapter` (`detect()` + `parse()`) in `@sigcurve/stat-data`, returning a complete, DAG-validated `SigCurveWorkspace` with ready-to-render plots/layouts and non-destructive `CellExclusion` flags:

| Format / Instrument | Detection Signature | Key Parsing &amp; Drop-to-Plot Guarantees |
| :--- | :--- | :--- |
| **Excel `.xlsx`** | ZIP OOXML (`xl/workbook.xml`, `xl/sharedStrings.xml`, `xl/worksheets/*.xml`) | Pure-TS `fflate` + safe XML parser; multi-sheet support; **explicitly preserves string headers (`SEPT7`, `MARCH1`, `OCT4`) without Excel date mangling** |
| **CSV / TSV** | Extension or delimiter frequency analysis (`,`, `\t`, `;`) | RFC 4180 quoted fields, BOM stripping, European decimal-comma (`1,234` vs `12,5`) auto-detection, Tidy R/pandas long-to-Prism auto-pivot |
| **1. Agilent TapeStation** | `RINe` / `DIN` / `Region Molarity` / `Sample Description` (`.csv`/`.xml`) or `Size [bp]` + `FU` trace | Generates RINe/DIN QC plot (dashed `7.0` threshold, degraded flags) + Conc./Molarity tables, or overlaid XY electropherogram trace |
| **2. Thermo Fisher Qubit** | `Original Sample Conc.` / `Qubit Tube Conc.` / `Assay Name` (`.csv`) | Groups replicates, converts `Out of Range` / `Too Low` / `Too High` into non-destructive exclusions, outputs `points_mean_sd` concentration plot + stats |
| **3. Thermo Fisher NanoDrop** | `Nucleic Acid` + `A260/A280` (`260/280`) + `A260/A230` (`.tsv`/`.csv`) | Creates Concentration + Purity tables and a **2-panel publication layout** with dashed `1.8` &amp; `2.0` `A260/A280` QC lines and low-purity warnings |
| **4. Bio-Rad CFX / LightCycler** | `Well`, `Fluor`, `Target`, `Sample`, `Cq` or `Pos`, `Name`, `Cp` (`.csv`) | Excludes `N/A`/`NaN`/`Undetermined`, auto-detects housekeeping gene &amp; control group, computes Livak $2^{-\Delta\Delta C_t}$ fold-change plot + stats |
| **5. Thermo Fisher QuantStudio** | `[Results]` / `[Amplification Data]` sections with `Well`, `Sample Name`, `Target Name`, `CT` / `Cq` | Parses `Undetermined` safely as `null`; pairs directly with the built-in **Livak $\Delta\Delta C_t$** transform (`ddCt`) for normalized fold-change output |
| **6. Agilent Seahorse XF** | `OCR` + `ECAR` + `Measurement`/`Time` + `Group` (`.xlsx` or `.csv`) | Generates a **2-panel Nature 2-col layout**: XY OCR kinetic trace with dashed `Oligomycin`, `FCCP`, `Rot/AA` lines + Basal/ATP-Linked/Maximal/Spare Capacity grouped metrics |
| **7. Sartorius Incucyte** | `Elapsed` + time-series replicate columns (`Confluence` / `Phase` / `Green` / `Red`) (`.txt`/`.csv`) | Outputs an XY kinetic growth curve (`Elapsed Time (h)` vs `Confluence (%)`, Mean ± SD) with automatic logistic/sigmoidal growth fit |
| **8. BMG LABTECH** | `User:` / `Test Name:` / `BMG` / `CLARIOstar` / `PHERAstar` / `Chromatic` (`.csv`/`.txt`) | Extracts 96/384-well grids or tables, converts `OVER`/`OVRFLW`/`*****` into non-destructive exclusions, renders grouped `points_mean_sd` plot |
| **9. BioTek Gen5** | `Read N:wavelength` / `Software Version` / 96- or 384-well `A–H` / `A–P` grid matrices | Multi-read / multi-wavelength extraction; automatically flags `OVRFLW` saturated wells as candidate non-destructive exclusions |
| **10. Molecular Devices SoftMax Pro** | `##BLOCKS=` header and `~End` block terminators | Preserves multi-block plate reads, kinetic reads, and wavelength metadata |
| **11. Tecan Magellan / i-control** | Well-coordinate / cycle-time CSV or Excel plate tables | Extracts endpoint grids and kinetic time-series directly into `xy` or `grouped` tables |

---

## 7. Vector & Raster Publication Exports

All exporters render from the single deterministic physical-mm `SceneDocument` (`layers: background, grid, axes, bands, curves, error-bars, points, brackets, legend, annotations`):

| Format | Implementation | Technical Guarantees |
| :--- | :--- | :--- |
| **Layered SVG (`.svg`)** | `@sigcurve/stat-data/export/svg` | Explicit physical `width="89mm" height="65mm"` + matching `viewBox`, semantic `<g id="layer-...">` groups, live editable `Arial, Helvetica, sans-serif` `<text>`, square-cap mitered axis L-joins, zero redundant `<clipPath>` wrappers; opens cleanly in Illustrator, Figma, and Inkscape |
| **Vector PDF 1.4 (`.pdf`)** | `@sigcurve/stat-data/export/pdf` | Pure-TS vector PDF writer; exact `MediaBox` (`mm * 72 / 25.4`), native vector stroke/fill operators, editable Type1 Helvetica text (`BT ... Tj ET`), zero native PDF dependencies |
| **EPS (`.eps`)** | `@sigcurve/stat-data/export/eps` | Pure-TS PostScript Level 2 EPS with exact `%%BoundingBox` and `%%HiResBoundingBox` |
| **PNG & TIFF (`.png`, `.tiff`)** | `@sigcurve/stat-data/export/raster` | 300 / 600 DPI exact pixel sizing (`round(mm * dpi / 25.4)`); pure-TS anti-aliased software rasterizer with embedded geometric sans-serif + Greek glyph atlas so headless CLI and MCP multimodal `render_plot` work identically across macOS, Windows, Linux x64, and Linux ARM64 without Chromium |

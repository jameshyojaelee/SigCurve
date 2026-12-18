# Switching to SigCurve — Zero-Friction Lab Migration Guide

Labs rarely stay locked into expensive seat-licensed statistics and graphing software because of the interface—they stay because of **years of archived GraphPad Prism `.pzfx` (v5–9) and `.prism` (v10) table files, raw bench instrument exports (TapeStation, Qubit, NanoDrop, QuantStudio, Bio-Rad CFX, Seahorse XF, Incucyte, plate readers), SigmaPlot/OriginPro workbooks, and FlowCyto population exports**.

SigCurve migrates **all of it** cleanly—locally on your own computer, with zero cloud uploads—either through **Drop Raw Lab File → Instant Publication Plot** (drag-and-drop onto the studio or the 3-Step Import Wizard) or via **`sigcurve convert` / `sigcurve auto` / `sigcurve batch`**.

---

## 1. What Gets Migrated

| Source Ecosystem | Supported File Formats | Preserved Scientific Details | SigCurve Target |
| :--- | :--- | :--- | :--- |
| **GraphPad Prism 5–9** | `.pzfx` XML | **Prism `.pzfx` (v5–9) &amp; `.prism` (v10) table import/export**: all 8 table archetypes, replicate &amp; `Mean/SD/N` / `Mean/SEM/N` subcolumns, `Excluded="1"` flags, row titles, info notes | `.sigcurve.json` (plus `.pzfx` / `.prism` table re-export) |
| **GraphPad Prism 10+** | `.prism` ZIP/JSON/CSV | **Prism `.pzfx` (v5–9) &amp; `.prism` (v10) table import/export**: multi-sheet tables, subcolumns, exclusions, metadata, and notes—**also exports tables back to `.pzfx` for Prism 9 collaborators** | `.sigcurve.json` (or `.pzfx` via `sigcurve convert`) |
| **SigmaPlot** | `.xlsx`, `.csv`, `.tsv` exports | Multi-sheet workbooks, XY curves, grouped replicates, summary error columns | `xy`, `column`, `grouped`, or `multiple_variables` tables |
| **OriginPro** | `.xlsx`, `.csv`, `.tsv` exports | Multi-column worksheets, units rows, replicate blocks, XY/error columns | `xy`, `column`, `grouped`, or `multiple_variables` tables |
| **Microsoft Excel** | `.xlsx`, `.csv`, `.tsv` | Multi-sheet workbooks, European comma-decimals, **zero gene-symbol date mangling** (`SEPT7`, `MARCH1`, `OCT4` preserved verbatim) | Native `DataTable` in `.sigcurve.json` |
| **Nucleic Acid QC (3)** | **Agilent TapeStation** (`.csv`/`.xml`), **Thermo Fisher Qubit** (`.csv`), **Thermo Fisher NanoDrop** (`.tsv`/`.csv`) | RINe/DIN + electropherogram traces, `Out of Range` non-destructive exclusions, `A260/A280` &amp; `A260/A230` purity + dashed QC threshold lines (`RINe 7.0`, `1.8`/`2.0`) | Instant QC publication plots &amp; 2-panel layouts |
| **qPCR (2)** | **Bio-Rad CFX / Roche LightCycler** (`.csv`), **Thermo Fisher QuantStudio** (`.txt`/`.csv`/`.xlsx`) | Auto-excludes `N/A`/`Undetermined`, auto-detects housekeeping gene &amp; control group, computes Livak $2^{-\Delta\Delta C_t}$ fold-change | Ready-to-plot grouped/column fold-change + stats |
| **Metabolism &amp; Live-Cell (2)** | **Agilent Seahorse XF** (`.xlsx`/`.csv`), **Sartorius Incucyte** (`.txt`/`.csv`) | OCR/ECAR kinetic traces w/ dashed `Oligomycin`, `FCCP`, `Rot/AA` lines + Basal/ATP-Linked/Maximal/Spare Capacity; live-cell confluence growth curves + sigmoidal fits | 2-panel Seahorse Nature 2-col layout; XY kinetic growth plot |
| **Plate Readers (4)** | **BMG LABTECH**, **BioTek Gen5**, **SoftMax Pro**, **Tecan Magellan / i-control** | 96/384-well grids, multi-wavelength &amp; kinetic blocks, `OVER`/`OVRFLW`/`*****` saturation flags as non-destructive exclusions | Structured `xy` / `grouped` tables + `points_mean_sd` plots |
| **FlowCyto** | FlowCyto `.pzfx` population export | `PrismXMLVersion="5.00"`, `TableType="TwoWay"`, `<RowTitlesColumn>`, padded cohort `<YColumn Subcolumns="N">` | Ready-to-analyze `grouped` table for 2-way ANOVA / REML / SuperPlot |

---

## 2. Option A — 3-Step GUI Migration & Plate Import Wizards

Open the migration or instrument importer directly in SigCurve Desktop or Web Studio via **File → Import / Migrate Prism…** (or drag-and-drop files onto the studio window):

1. **Step 1 — Drop Files or Folders (Instant Auto-Detection in `< 5 ms`):**
   - Drop Prism `.pzfx` (v5–9) / `.prism` (v10) tables, `.xlsx`, `.csv`, `.tsv`, or raw exports from any of the **11 supported bench instruments** (TapeStation, Qubit, NanoDrop, Bio-Rad CFX, QuantStudio, Seahorse XF, Incucyte, BMG LABTECH, BioTek Gen5, SoftMax Pro, Tecan Magellan).
   - Dropping a recognized bench instrument file directly onto the main Studio window immediately generates its publication plot and opens **Live Split View** (`Data + Live Plot`).
2. **Step 2 — Inspect Preview & Exclusions:**
   - Preview the detected instrument badge, tables, subcolumn counts, biological replicate nesting, and any preserved Prism `Excluded="1"` cells or instrument QC/overflow flags (`Out of Range`, `OVER`, `OVRFLW`, `Undetermined`) before committing.
   - Click **Import & Plot Now →** for 1-click instant plotting, or try any of the built-in synthetic instrument sample chips right inside Step 1.
3. **Step 3 — Open in Studio (with Audit Trail):**
   - Tables, analyses, and instant publication plots appear immediately in the Left Navigator with `sourceFile` provenance recorded, non-destructive exclusions intact, and `Style Copy` available to unify formatting across your study.

---

## 3. Option B — `sigcurve convert` & `sigcurve batch` CLI

Migrate entire project directories, bridge Prism v9 and v10 collaborators, or automate plate processing in Nextflow/Snakemake/CI:

```bash
# Prism .pzfx (v5–9) & .prism (v10) table import/export to canonical .sigcurve.json
sigcurve convert dose_response.pzfx dose_response.sigcurve.json
sigcurve convert collaborator_v10.prism study.sigcurve.json

# Bridge Prism v9 <-> v10 table files cleanly in either direction
sigcurve convert collaborator_v10.prism legacy_compatible.pzfx
sigcurve convert legacy_study.pzfx modern_v10.prism

# Auto-detect and plot any of the 11 supported bench instrument exports
sigcurve auto tapestation_rna_qc.csv --apply --out rna_qc.sigcurve.json --json
sigcurve convert seahorse_mito_stress.xlsx mito_study.sigcurve.json
sigcurve convert gen5_readout.txt assay_plate.sigcurve.json

# Batch-apply a saved analysis + journal figure template across an entire folder of plates
sigcurve batch templates/ic50_nature.sigcurve.json ./raw_plates/*.txt --out ./results --json
```

> **AI Agents:** Claude Code, Codex, Cursor, and Antigravity can invoke the exact same migration codecs via the `import_file` and `export_file` MCP tools (see [`AGENT_INTEGRATION.md`](AGENT_INTEGRATION.md)).

---

## 4. Source-Specific Migration Playbooks

### 4.1 Migrating from GraphPad Prism 5–10 — Prism `.pzfx` (v5–9) & `.prism` (v10) Table Import/Export

- **No Prism license needed to migrate tables:** SigCurve performs clean-room **Prism `.pzfx` (v5–9) & `.prism` (v10) table import/export** directly (XML for `.pzfx`; ZIP/JSON/CSV for `.prism`)—preserving all 8 table archetypes, replicate and `Mean/SD/N` / `Mean/SEM/N` subcolumns, row titles, notes, and `Excluded="1"` cells. *(Closed binary Prism graph-style blobs are not parsed; SigCurve generates clean publication-ready `Points + Mean ± SD` plots immediately and lets you unify styling across graphs in one click with **Style Copy**.)*
- **Exact exclusion fidelity:** Every Prism excluded value (`Excluded="1"`) is preserved non-destructively in `table.exclusions` with full audit metadata, rendered struck-through in the spreadsheet, and excluded from statistical calculations without losing the raw measurement.
- **Modern statistical upgrades available immediately:**
  - **2-way ANOVA with missing repeated-measures cells:** Run SigCurve's exact **REML Mixed-Effects** model (`Satterthwaite` df + marginal means) matching R's `nlme`/`lme4` + `emmeans`.
  - **Asymmetric 95% CIs on `IC50`/`EC50`:** Switch from symmetric Wald approximations to exact **profile-likelihood CIs**, which flag flat/unbounded plateaus cleanly instead of reporting impossible negative concentrations.
  - **Replicate honesty:** Convert nested biological/technical experiments into first-class **SuperPlots** with automatic pseudoreplication guardrails.
- **Batch-convert an entire lab archive:**
  ```bash
  for f in ~/LabArchive/**/*.pzfx ~/LabArchive/**/*.prism; do
    sigcurve convert "$f" "${f%.*}.sigcurve.json"
  done
  ```

### 4.2 Migrating from SigmaPlot & OriginPro

Both SigmaPlot (`.jnb`) and OriginPro (`.opju`) use proprietary binary containers, so export worksheets once to `.xlsx` or `.csv`/`.tsv`:
1. In **SigmaPlot:** **File → Export → Microsoft Excel (`.xlsx`)** (keeps multiple notebooks/sheets intact) or **Text (`.csv`/`.tsv`)**.
2. In **OriginPro:** **File → Export → Excel (`.xlsx`)** (select *Export All Sheets in Workbook*) or **ASCII (`.csv`/`.tsv`)**.
3. Open the exported `.xlsx` or `.csv` directly in SigCurve or convert via `sigcurve convert workbook.xlsx study.sigcurve.json`.
4. If your workbook stores pre-computed `Mean / SD / N` or `Mean / SEM / N` columns, set `subcolumnFormat` to `mean_sd_n` or `mean_sem_n`—SigCurve's weighted nonlinear regression (`1/SD²`) and error-bar renderer handle summary columns natively.

### 4.3 Migrating from Microsoft Excel (`.xlsx`, `.csv`, `.tsv`)

- **Direct drag-and-drop & multi-sheet support:** Drop `.xlsx` workbooks directly into SigCurve Desktop or Web Studio, or copy-paste cells directly from Excel / Google Sheets into the Virtual Data Grid.
- **Zero gene-name corruption:** Unlike Excel's auto-date coercion, SigCurve's pure-TS OOXML parser preserves text headers like `SEPT7`, `MARCH1`, `DEC1`, and `OCT4` verbatim.
- **Locale-aware CSV/TSV:** Automatically detects comma, tab, or semicolon delimiters and European decimal commas (`12,45`).

### 4.4 Drop-to-Plot Playbook for All 11 Supported Bench Instruments

| # | Bench Instrument | Supported Export | Instant Drop-to-Plot Recipe &amp; Automated QC |
| :-: | :--- | :--- | :--- |
| 1 | **Agilent TapeStation** (4150 / 4200) | `.csv`, `.xml` | Parses RINe/DIN + Conc./Molarity summary (`RINe = 7.0` dashed QC line, degraded sample flags) **or** `Size [bp]` vs `FU` electropherogram trace into an overlaid XY trace plot |
| 2 | **Thermo Fisher Qubit** (4 / Flex) | `.csv` | Auto-groups sample replicates, converts `Out of Range` / `Too Low` / `Too High` into non-destructive `CellExclusion`s, and generates a `points_mean_sd` concentration plot + descriptive/ANOVA analysis |
| 3 | **Thermo Fisher NanoDrop** (One / 2000) | `.tsv`, `.csv` | Extracts Concentration + `A260/A280` &amp; `A260/A230` Purity into a **2-panel publication layout** with dashed `1.8` &amp; `2.0` purity QC threshold lines and low-purity warnings |
| 4 | **Bio-Rad CFX** (CFX96 / CFX384) &amp; LightCycler | `.csv` | Excludes `N/A`/`NaN`/`Undetermined` non-destructively, detects housekeeping gene (`GAPDH`/`ACTB`/`18S`/`RPLP0`) &amp; control group, and computes Livak $2^{-\Delta\Delta C_t}$ fold-change + statistical test |
| 5 | **Thermo Fisher QuantStudio** | `.txt`, `.csv`, `.xlsx` | Parses `[Results]` / `[Amplification Data]` (`Undetermined` → `null`) and pairs directly with the built-in **Livak $\Delta\Delta C_t$** fold-change transform (`ddCt`) |
| 6 | **Agilent Seahorse XF** (Mito Stress / Glycolysis) | `.xlsx`, `.csv` | Builds a **2-panel Nature 2-col layout**: XY OCR kinetic trace with dashed vertical `Oligomycin`, `FCCP`, and `Rot/AA` injection lines + derived Basal / ATP-Linked / Maximal / Spare Capacity grouped metrics |
| 7 | **Sartorius Incucyte** | `.txt`, `.csv` | Detects `Elapsed` time-series (`Confluence`/`Phase`/`Green`/`Red`) and renders an XY kinetic growth curve (`Mean ± SD`) with an automatic sigmoidal/logistic curve fit |
| 8 | **BMG LABTECH** (CLARIOstar / PHERAstar) | `.csv`, `.txt` | Extracts 96/384-well plate matrices/tables, flags `OVER` / `OVRFLW` / `*****` non-destructively, and builds a ready-to-plot grouped `points_mean_sd` figure |
| 9 | **BioTek Gen5** | `.txt`, `.csv`, `.xlsx` | Detects `Read N:wavelength` blocks and 96/384-well grids; flags `OVRFLW` saturated wells as candidate non-destructive exclusions |
| 10 | **Molecular Devices SoftMax Pro** | `.txt` (`##BLOCKS=` / `~End`) | Splits multi-wavelength and kinetic plate blocks into clean `xy` / `grouped` tables |
| 11 | **Tecan Magellan / i-control** | `.xlsx`, `.csv` | Extracts endpoint plate maps and kinetic cycle-time series directly into `xy` or `grouped` tables |

### 4.5 Cross-App Handoff from FlowCyto

SigCurve is built alongside [FlowCyto](https://github.com/jameshyojaelee/FlowCyto) (flow, spectral, and mass cytometry) and [pStash](https://github.com/jameshyojaelee/pStash) (molecular cloning) with zero port collisions and native file handoff:

```bash
# Export gated population frequencies from FlowCyto as Prism XML, then analyze & plot in SigCurve
flowcyto stats *.fcs --workspace pbmc.flowcyto.json --format prism > pbmc_cohorts.pzfx
sigcurve convert pbmc_cohorts.pzfx pbmc_cohorts.sigcurve.json
sigcurve analyze pbmc_cohorts.sigcurve.json --test two_way_anova --posthoc tukey --json
sigcurve plot pbmc_cohorts.sigcurve.json --journal nature-1col --out fig2_pbmc.svg
```

Or simply open any FlowCyto-exported `.pzfx` file in SigCurve Desktop (`.pzfx` is OS-file-associated on macOS, Windows, and Linux).

---

## 5. Post-Migration Verification Checklist

1. **Verify Mathematical Accuracy on Your Machine:**
   ```bash
   sigcurve verify --json
   ```
   Runs the deterministic 45-check NIST StRD + R/SciPy golden battery directly on your installed engine (or open **Tools → Verify Math** in Desktop/Web Studio to export a verification certificate).
2. **Audit Preserved Exclusions & Generate Methods Text:**
   Inspect the **Audit Log** pill in the Left Navigator to confirm every imported `Excluded="1"` or `OVRFLW` well is accounted for, then click **Copy Methods Paragraph** to verify exact test parameters and $n$.
3. **Cross-Check with Standalone R or Python Code:**
   ```bash
   sigcurve eject study.sigcurve.json --lang r --out verify.R
   sigcurve eject study.sigcurve.json --lang python --out verify.py
   ```
4. **Enable Semantic Git Diffs for Your Lab Repo:**
   ```bash
   sigcurve git-init .
   sigcurve diff baseline.sigcurve.json updated.sigcurve.json --json
   ```

---

## 6. Trademark & Independence Notice

GraphPad Prism, Adobe Illustrator, Notion, Benchling, Agilent (TapeStation, Seahorse), Thermo Fisher (Qubit, NanoDrop, QuantStudio), Bio-Rad (CFX), Sartorius (Incucyte), BMG LABTECH, Molecular Devices (SoftMax Pro), Tecan, and journal names (Nature, Cell, Science, PNAS, eLife) — as well as SigmaPlot, OriginPro, Microsoft Excel, Roche LightCycler, and BioTek Gen5 — are trademarks of their respective owners. SigCurve is an independent MIT open-source project and is not affiliated with or endorsed by any of them.

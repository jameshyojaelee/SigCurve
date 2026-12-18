# Switching to SigCurve — Zero-Friction Lab Migration Guide

Labs rarely stay locked into expensive seat-licensed statistics and graphing software because of the interface—they stay because of **years of archived GraphPad Prism `.pzfx` and `.prism` files, plate-reader spreadsheets, SigmaPlot/OriginPro workbooks, and FlowCyto population exports**.

SigCurve migrates **all of it** cleanly—locally on your own computer, with zero cloud uploads—either through the **3-Step GUI Migration & Plate Import Wizards** or via **`sigcurve convert` / `sigcurve batch`**.

---

## 1. What Gets Migrated

| Source Ecosystem | Supported File Formats | Preserved Scientific Details | SigCurve Target |
| :--- | :--- | :--- | :--- |
| **GraphPad Prism 5–9** | `.pzfx` XML | All 8 table archetypes, replicate & `Mean/SD/N` / `Mean/SEM/N` subcolumns, `Excluded="1"` flags, row titles, info notes | `.sigcurve.json` (plus lossless `.pzfx` / `.prism` re-export) |
| **GraphPad Prism 10+** | `.prism` ZIP/JSON/CSV | Multi-sheet tables, subcolumns, exclusions, metadata, and notes—**also converts back to `.pzfx` for Prism 9 collaborators** | `.sigcurve.json` (or `.pzfx` via `sigcurve convert`) |
| **SigmaPlot** | `.xlsx`, `.csv`, `.tsv` exports | Multi-sheet workbooks, XY curves, grouped replicates, summary error columns | `xy`, `column`, `grouped`, or `multiple_variables` tables |
| **OriginPro** | `.xlsx`, `.csv`, `.tsv` exports | Multi-column worksheets, units rows, replicate blocks, XY/error columns | `xy`, `column`, `grouped`, or `multiple_variables` tables |
| **Microsoft Excel** | `.xlsx`, `.csv`, `.tsv` | Multi-sheet workbooks, European comma-decimals, **zero gene-symbol date mangling** (`SEPT7`, `MARCH1`, `OCT4` preserved verbatim) | Native `DataTable` in `.sigcurve.json` |
| **Plate Readers & qPCR** | BioTek Gen5, Tecan Magellan / i-control, SoftMax Pro, Thermo QuantStudio | 96/384-well grids, multi-wavelength blocks, `OVRFLW` saturation flags as non-destructive exclusions, QuantStudio $\Delta\Delta C_t$ | Structured `xy` / `grouped` / `nested` tables + `ddCt` transform |
| **FlowCyto** | FlowCyto `.pzfx` population export | `PrismXMLVersion="5.00"`, `TableType="TwoWay"`, `<RowTitlesColumn>`, padded cohort `<YColumn Subcolumns="N">` | Ready-to-analyze `grouped` table for 2-way ANOVA / REML / SuperPlot |

---

## 2. Option A — 3-Step GUI Migration & Plate Import Wizards

Open the migration or instrument importer directly in SigCurve Desktop or Web Studio via **File → Import / Migrate Prism…** (or drag-and-drop files onto the studio window):

1. **Step 1 — Drop Files or Folders:**
   - Drop `.pzfx`, `.prism`, `.xlsx`, `.csv`, `.tsv`, or raw instrument exports (BioTek Gen5, SoftMax Pro, Tecan, QuantStudio).
   - SigCurve auto-detects the format, table archetype, delimiter/locale, and plate geometry 100% locally in your browser or desktop app.
2. **Step 2 — Inspect Preview & Exclusions:**
   - Preview detected tables, subcolumn counts, biological replicate nesting, and any preserved Prism `Excluded="1"` cells or plate-reader `OVRFLW` warnings before committing.
   - For qPCR files, select your reference housekeeping gene and calibrator group in the **Livak $\Delta\Delta C_t$ Wizard**.
   - For Prism files, inspect suggested analyses (e.g., 4PL curve fit, Type III 2-way ANOVA, Nested SuperPlot, Kaplan-Meier).
3. **Step 3 — Open in Studio (with Audit Trail):**
   - Click **Import**. Tables appear immediately in the Left Navigator with `sourceFile` provenance recorded, non-destructive exclusions intact, and default `Points + Mean ± SD` plots ready for publication export.

---

## 3. Option B — `sigcurve convert` & `sigcurve batch` CLI

Migrate entire project directories, bridge Prism v9 and v10 collaborators, or automate plate processing in Nextflow/Snakemake/CI:

```bash
# Convert a single GraphPad Prism 5–9 (.pzfx) or Prism 10+ (.prism) file to canonical .sigcurve.json
sigcurve convert dose_response.pzfx dose_response.sigcurve.json
sigcurve convert collaborator_v10.prism study.sigcurve.json

# Break the Prism v9 <-> v10 lock-in cleanly in either direction
sigcurve convert collaborator_v10.prism legacy_compatible.pzfx
sigcurve convert legacy_study.pzfx modern_v10.prism

# Convert Excel or plate-reader exports into structured .sigcurve.json
sigcurve convert assay_plate.xlsx assay_plate.sigcurve.json
sigcurve convert gen5_readout.txt assay_plate.sigcurve.json

# Batch-apply a saved analysis + journal figure template across an entire folder of plates
sigcurve batch templates/ic50_nature.sigcurve.json ./raw_plates/*.txt --out ./results --json
```

> **AI Agents:** Claude Code, Codex, Cursor, and Antigravity can invoke the exact same migration codecs via the `import_file` and `export_file` MCP tools (see [`AGENT_INTEGRATION.md`](AGENT_INTEGRATION.md)).

---

## 4. Source-Specific Migration Playbooks

### 4.1 Migrating from GraphPad Prism 5–10 (`.pzfx` & `.prism`)

- **No Prism license needed to migrate:** SigCurve parses both `.pzfx` XML and `.prism` ZIP/JSON/CSV directly—you do not need a running copy of GraphPad Prism to rescue historical lab archives.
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

### 4.4 Migrating Plate Readers & qPCR (BioTek, Tecan, SoftMax Pro, QuantStudio)

| Instrument | Recommended Export | What SigCurve Does Automatically |
| :--- | :--- | :--- |
| **BioTek Gen5** | `.txt` / `.csv` / `.xlsx` plate matrix | Detects `Read N:wavelength` blocks and 96/384-well grids; flags `OVRFLW` saturated wells as candidate non-destructive exclusions |
| **Molecular Devices SoftMax Pro** | Text export (`##BLOCKS=` / `~End`) | Splits multi-wavelength and kinetic blocks into clean `xy` / `grouped` tables |
| **Tecan Magellan / i-control** | `.xlsx` or `.csv` | Extracts endpoint plate maps and kinetic time-course tables cleanly |
| **Thermo Fisher QuantStudio** | `[Results]` / `[Amplification Data]` `.txt`/`.csv`/`.xlsx` | Parses `Undetermined` as `null` and launches the **Livak $\Delta\Delta C_t$** fold-change transform (`ddCt`) |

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
   Runs the deterministic 30-check NIST StRD + R/SciPy golden battery directly on your installed engine (or open **Tools → Verify Math** in Desktop/Web Studio to export a verification certificate).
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

*All third-party product names, file formats, and trademarks (including GraphPad Prism, SigmaPlot, OriginPro, Microsoft Excel, BioTek Gen5, Molecular Devices SoftMax Pro, Tecan Magellan, Thermo Fisher QuantStudio, and Notion) are the property of their respective owners. SigCurve is an independent MIT-licensed open-source project and is not affiliated with or endorsed by them.*

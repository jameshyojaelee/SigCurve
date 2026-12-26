<div align="center">
  <img src="assets/sigcurve-icon.svg" alt="SigCurve" width="88" height="88" />
  <h1>SigCurve</h1>
  <p><strong>Open-source statistics, curve fitting, and graphing for lab data.</strong><br/>
  SigCurve is a free alternative to GraphPad Prism that opens your existing Prism tables and runs on your own computer, with no account.</p>

  <p>
    <a href="https://jameshyojaelee.github.io/SigCurve/download/"><img src="assets/btn-download.svg" alt="Download Desktop" height="40" /></a>&nbsp;&nbsp;
    <a href="#cli-and-ai-agents"><img src="assets/btn-cli.svg" alt="CLI &amp; MCP Setup" height="40" /></a>&nbsp;&nbsp;
    <a href="https://jameshyojaelee.github.io/SigCurve/"><img src="assets/btn-web.svg" alt="Launch Web Studio" height="40" /></a>
  </p>

  <a href="https://openscienceinfra.com/sigcurve/demos">
    <picture>
      <source media="(prefers-reduced-motion: reduce)" srcset="assets/sigcurve-commercial-poster.png" />
      <img src="assets/sigcurve-commercial.webp" alt="SigCurve demo: editing a dose-response curve, plotting raw instrument files, arranging a multi-panel figure, and exporting R and Python code" width="100%" />
    </picture>
  </a>

  <p>
    <img src="https://img.shields.io/badge/license-MIT-1d4ed8.svg" alt="MIT License" />
    <img src="https://img.shields.io/badge/Prism-.pzfx%20%7C%20.prism-0f766e.svg" alt="Prism .pzfx and .prism table import and export" />
    <img src="https://img.shields.io/badge/Instruments-11%20Auto--Plot-1d4ed8.svg" alt="Imports files from 11 lab instruments" /><br/>
    <sub><a href="https://openscienceinfra.com/sigcurve/demos">Watch in 1440p</a> · <a href="https://openscienceinfra.com/sigcurve">Website</a> · <a href="https://github.com/jameshyojaelee/SigCurve/releases/latest">All releases</a></sub>
  </p>
</div>

## Install

| Platform | Download | Notes |
| :--- | :--- | :--- |
| macOS (Apple Silicon and Intel) | [SigCurve-macOS.dmg](https://github.com/jameshyojaelee/SigCurve/releases/latest/download/SigCurve-macOS.dmg) | On first launch, use System Settings → Privacy & Security → Open Anyway, or run `xattr -cr /Applications/SigCurve.app` |
| Windows 10/11 (x64) | [SigCurve-Windows-Setup.exe](https://github.com/jameshyojaelee/SigCurve/releases/latest/download/SigCurve-Windows-Setup.exe) | Also available as an [.msi](https://github.com/jameshyojaelee/SigCurve/releases/latest/download/SigCurve-Windows.msi) |
| Linux (x64) | [.deb](https://github.com/jameshyojaelee/SigCurve/releases/latest/download/SigCurve-Linux-x64.deb), [.AppImage](https://github.com/jameshyojaelee/SigCurve/releases/latest/download/SigCurve-Linux-x64.AppImage), or [.rpm](https://github.com/jameshyojaelee/SigCurve/releases/latest/download/SigCurve-Linux-x64.rpm) | ARM64 builds are on the [download page](https://jameshyojaelee.github.io/SigCurve/download/) |
| Browser | [Launch Web Studio](https://jameshyojaelee.github.io/SigCurve/) | Works in Chrome, Safari, Edge, and Firefox. Data isn't uploaded |

## What it does

- Imports and exports Prism `.pzfx` (v5–9) and `.prism` (v10) tables, and reads Excel `.xlsx` without turning gene names into dates.
- Plots raw exports from TapeStation, Qubit, NanoDrop, Bio-Rad CFX, QuantStudio, Seahorse XF, Incucyte, BMG LABTECH, BioTek Gen5, SoftMax Pro, and Tecan Magellan when you drop them in.
- Runs t-tests, nonparametric tests, one- and two-way ANOVA, repeated-measures and mixed-effects models, with post-hoc comparisons and outlier tests.
- Handles Kaplan-Meier survival, ROC curves, contingency tables, correlation, and PCA.
- Fits 43 built-in models, including 4PL, 5PL, and Michaelis-Menten, plus your own equations. It supports weighting, global fits, and profile-likelihood confidence intervals.
- Lays out multi-panel figures in millimeters with Nature, Cell, Science, PNAS, and eLife presets. Export to SVG, PDF, EPS, or 600 DPI PNG/TIFF.
- Exports analyses as standalone R or Python code, and sends results to Notion, Benchling, Jupyter, and other notebooks.

<table>
  <tr>
    <td width="50%" align="center">
      <img src="assets/screenshot-light.png" alt="SigCurve in light mode with a figure and significance brackets" width="100%" /><br/>
      <sub>Light mode with editable significance brackets</sub>
    </td>
    <td width="50%" align="center">
      <img src="assets/screenshot-dark.png" alt="SigCurve in dark mode with the curve-fit inspector" width="100%" /><br/>
      <sub>Dark mode with the 4PL/5PL fit inspector</sub>
    </td>
  </tr>
</table>

## PowerPoint export

Select a graph or layout and choose **Export → PowerPoint**. The slide holds a static PNG, so export again if the data changes.

You can also export the slide with an editable project as a `.zip`. That project contains the **entire workspace**, including excluded observations, notes, and source file paths, so review it before sharing. Extract both files into the same folder and keep the project filename unchanged. Clicking the figure in a desktop slide show can then open the project in SigCurve Desktop. If the link is blocked, use **Import** in SigCurve and pick the file named in the speaker notes.

## Checking the statistics

We test SigCurve against NIST reference datasets, R 4.4, and Python (`scipy`, `statsmodels`, `lifelines`). The [algorithm matrix](docs/ALGORITHM_PARITY_MATRIX.md) gives the formula and conventions for each of the 49 algorithms, and the [dataset list](docs/PUBLIC_DATASET_SOURCES.md) covers the public data we used. `sigcurve verify --parity` runs the built-in NIST self-test and compares results with your local R and Python installations.

<p align="center">
  <img src="assets/benchmark-coverage.png" alt="SigCurve validation across 319 public datasets and 49 statistical and curve-fitting algorithms" width="100%" />
</p>

<p align="center">
  <img src="assets/benchmark-hardening.png" alt="SigCurve edge-case stress testing, speedups, and parity checks across Prism files, 11 lab instruments, and R/Python scripts" width="100%" />
</p>

## CLI and AI agents

Run this from a clone of the repository:

```bash
# Install & build locally, then link `sigcurve` and `sigcurve-mcp`
npm install && npm run build && npm link -w @sigcurve/cli -w @sigcurve/mcp-server
# Fit a dose-response curve and save the figure
sigcurve fit ic50.sigcurve.json --model log_inhibitor_4pl --ci profile --rout 1 --json
sigcurve plot ic50.sigcurve.json --journal nature-1col --out fig1a.pdf
# Connect Claude, Codex, Cursor, and other MCP clients (preview first)
sigcurve install-agent all --dry-run && sigcurve install-agent all
```

Calculations run locally. A connected cloud assistant receives the tables and results it asks for; a local Ollama model keeps everything on your machine. See the [agent guide](docs/AGENT_INTEGRATION.md).

## Development

```bash
npm run typecheck && npm test    # Strict TS check + full Vitest suite (398 tests)
npm run dev:web                  # Launch local SigCurve Studio at http://localhost:5173
```

More detail is in the [migration guide](docs/MIGRATION_GUIDE.md), [file format spec](docs/FORMAT_SPEC.md), and [architecture notes](docs/ARCHITECTURE_PLAN.md).

## Citation

If you use SigCurve in your research, please cite it:

> Lee, J. H., & SigCurve Contributors. *SigCurve* [Computer software]. Zenodo. https://doi.org/10.5281/zenodo.25663070

This DOI covers all versions. To cite the exact version you used, take its DOI from the [Zenodo page](https://doi.org/10.5281/zenodo.25663070).

## License

[MIT](LICENSE), with [third-party notices](THIRD_PARTY_NOTICES.md). SigCurve is part of [Open Science Infra](https://openscienceinfra.com).

<sub>Product and journal names are trademarks of their respective owners. SigCurve is an independent project.</sub>

# Third-Party Notices

SigCurve is licensed under the [MIT License](LICENSE). It bundles or links against the open-source libraries, fonts, and crates summarized below. Full license texts for all JavaScript packages and Rust crates are preserved in `package-lock.json`, `node_modules/`, and `apps/desktop/src-tauri/Cargo.lock`.

---

## 1. Runtime JavaScript & TypeScript Dependencies

| Package | License | Role in SigCurve |
| :--- | :--- | :--- |
| `zod` (`^3.24.3`) | MIT | Runtime schema validation across `@sigcurve/stat-core`, `@sigcurve/stat-data`, MCP tools, and `sigcurve-patch-v1` AI patches |
| `fflate` (`^0.8.2`) | MIT | Pure-TypeScript ZIP/DEFLATE compression for `.prism`, `.xlsx`, RO-Crate 1.1 `.eln`, reproducible `.zip` bundles, and lossless PNG/TIFF export |
| `pptxgenjs` (`^4.0.1`) | MIT | PowerPoint slide generation, loaded only on export |
| `jszip` | MIT (selected from MIT or GPL-3.0-or-later) | PowerPoint package assembly with `pako` (MIT and Zlib), `lie`, `immediate`, `setimmediate` and `readable-stream` (MIT) |
| `react` / `react-dom` (`^19.1.0`) | MIT | SigCurve Studio UI rendering (`apps/web` & Desktop WebView) |

---

## 2. Native Desktop & Rust Runtime Dependencies (MIT / Apache-2.0)

The Tauri v2 desktop application (`apps/desktop/src-tauri`) links against permissive MIT / Apache-2.0 Rust crates, including:

- **`tauri`** (`2.x`, MIT OR Apache-2.0) — native windowing, IPC, asset bundling, and OS file-association shell (`tao`, `wry`, `webkit2gtk`).
- **`rfd` / native OS file dialogs** (MIT / Apache-2.0) — native macOS, Windows, and Linux "Save As..." destination-folder picking and file open dialogs.
- **`tokio`** / **`tokio-tungstenite`** / **`futures-util`** (MIT / Apache-2.0) — async runtime and localhost WebSocket canvas bridge (`ws://127.0.0.1:47841`).
- **`reqwest`** / **`url`** (MIT / Apache-2.0) — allowlisted HTTPS proxy for optional Notion, Benchling, eLabFTW, and local Ollama integrations.
- **`serde`** / **`serde_json`** / **`toml_edit`** / **`base64`** / **`thiserror`** (MIT / Apache-2.0) — serialization, atomic AI client config merging, and error handling.

---

## 3. Bundled Offline Typography (SIL Open Font License 1.1)

SigCurve bundles local font assets via `@fontsource/*` so the desktop app and Web Studio operate 100% offline with zero third-party font CDNs:

| Package | Font Family | Copyright / Upstream | License |
| :--- | :--- | :--- | :--- |
| `@fontsource/ibm-plex-sans` (`^5.3.1`) | IBM Plex Sans | Copyright © 2017 IBM Corp. (with Reserved Font Name "Plex") | SIL OFL-1.1 |
| `@fontsource/ibm-plex-mono` (`^5.3.2`) | IBM Plex Mono | Copyright © 2017 IBM Corp. (with Reserved Font Name "Plex") | SIL OFL-1.1 |
| `@fontsource/source-sans-3` (`^5.3.2`) | Source Sans 3 | Copyright 2010–2023 Adobe (with Reserved Font Name "Source") | SIL OFL-1.1 |
| `@fontsource/source-code-pro` (`^5.3.2`) | Source Code Pro | Copyright 2010–2023 Adobe (with Reserved Font Name "Source") | SIL OFL-1.1 |

> **SIL Open Font License 1.1 Notice:** These font families are licensed under the SIL Open Font License, Version 1.1 (<https://openfontlicense.org>). Bundled font files may not be sold by themselves, and modified versions may not use the Reserved Font Names unless explicit written permission is granted by the copyright holder.

---

## 4. Transitive Rust Crates under Mozilla Public License 2.0 (MPL-2.0)

The Tauri v2 desktop binary transitively links the following unmodified crates licensed under the **Mozilla Public License 2.0 (MPL-2.0)**:

| Crate | Version | License | Upstream Source |
| :--- | :--- | :--- | :--- |
| `cssparser` | `0.38.0` | MPL-2.0 | <https://crates.io/crates/cssparser> |
| `cssparser-macros` | `0.7.1` | MPL-2.0 | <https://crates.io/crates/cssparser-macros> |
| `dtoa-short` | `0.3.5` | MPL-2.0 | <https://crates.io/crates/dtoa-short> |
| `option-ext` | `0.2.0` | MPL-2.0 | <https://crates.io/crates/option-ext> |
| `selectors` | `0.41.0` | MPL-2.0 | <https://crates.io/crates/selectors> |

> **MPL-2.0 Source Availability (§3.2):** SigCurve uses these crates unmodified directly from crates.io as pinned in `apps/desktop/src-tauri/Cargo.lock`. Full source code for each exact version is publicly available from the upstream crates.io links above under the terms of the [Mozilla Public License 2.0](https://www.mozilla.org/en-US/MPL/2.0/).

---

## 5. License Hygiene Verification

No GPL, LGPL, or AGPL runtime dependencies are bundled in SigCurve's JavaScript packages or Tauri desktop installers.

---

## 6. Public Benchmark Dataset Attribution

Third-party scientific datasets used for differential validation and stress testing (NIST StRD, R/CRAN & Bioconductor packages, `lifelines`, `statsmodels`, UCI ML Repository, PubChem BioAssay, ChEMBL, Zenodo open biomedical archives, and Benchling `allotropy` / public instrument repositories) are **not** bundled or redistributed in this repository; full upstream citations and provenance are documented in [docs/PUBLIC_DATASET_SOURCES.md](docs/PUBLIC_DATASET_SOURCES.md).

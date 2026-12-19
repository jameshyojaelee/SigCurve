# Public Benchmark Dataset Sources & Attribution

SigCurve is audited against real, publicly available scientific datasets across biostatistics, nonlinear regression, clinical diagnostics, omics, GraphPad Prism archives, and laboratory bench instruments.

> **Redistribution & Clean-Room Notice:** SigCurve is MIT-licensed and does **not** bundle or redistribute third-party raw datasets in this repository. External public datasets are either loaded live from installed R / Python packages during verification or downloaded temporarily at audit time into gitignored directories. Committed Vitest regression suites use live package loaders, published reference vectors, or clean-room minimal fixtures.

---

## 1. NIST Statistical Reference Datasets (StRD)

- **Source:** National Institute of Standards and Technology (NIST), Information Technology Laboratory — <https://www.itl.nist.gov/div898/strd/>
- **License / Provenance:** Public domain (U.S. Federal Government work).
- **Datasets verified (all 58 certified benchmarks across 4 suites):**
  - **Nonlinear Regression (27/27):** 7 built-in (`Misra1a`, `Chwirut2`, `DanWood`, `Gauss1`, `Lanczos3`, `Hahn1`, `Thurber`) + 20 stress-tested (`Chwirut1`, `Gauss2`, `Gauss3`, `Kirby2`, `Lanczos1`, `Lanczos2`, `Misra1b`, `Misra1c`, `Misra1d`, `Roszman1`, `ENSO`, `Nelson`, `MGH09`, `MGH10`, `MGH17`, `Bennett5`, `BoxBOD`, `Eckerle4`, `Rat42`, `Rat43`).
  - **One-Way ANOVA (11/11):** `SiRstv`, `AtmWtAg`, `SmLs01`–`SmLs09` (catastrophic-cancellation benchmarks).
  - **Univariate Summary Statistics (9/9):** `PiDigits`, `Lottery`, `Lew`, `Mavro`, `Michelso`, `NumAcc1`–`NumAcc4`.
  - **Linear Least Squares (11/11):** `Norris`, `Pontius`, `NoInt1`, `NoInt2`, `Filip`, `Longley`, `Wampler1`–`Wampler5`.

---

## 2. R (CRAN) & Bioconductor Public Scientific Datasets

Loaded live via R 4.4 (`Rscript --vanilla`) and cross-verified against reference R packages (`stats`, `car`, `emmeans`, `lme4`, `nlme`, `survival`, `pROC`, `mvtnorm`):

| Package | Upstream / Citation | Datasets Benchmarked |
| :--- | :--- | :--- |
| **`datasets`** | R Core Team (<https://www.r-project.org/>) | `ToothGrowth`, `PlantGrowth`, `InsectSprays`, `warpbreaks`, `OrchardSprays`, `chickwts`, `npk`, `DNase`, `Puromycin`, `BOD`, `Loblolly`, `Orange`, `ChickWeight`, `uspop`, `CO2`, `sleep`, `anscombe`, `cars`, `iris`, `USArrests`, `mtcars`, `swiss`, `airquality`, `attitude`, `state.x77`, `longley`, `UCBAdmissions`, `HairEyeColor`, `Titanic`, `esoph`, `infert`, `occupationalStatus` |
| **`MASS`** | Venables & Ripley (2002), *Modern Applied Statistics with S* (<https://cran.r-project.org/package=MASS>) | `anorexia`, `shoes`, `immer`, `galaxies`, `michelson`, `chem`, `Animals`, `mammals`, `cabbages`, `genotype`, `quine`, `birthwt`, `cats`, `wtloss`, `muscle`, `gehan`, `Melanoma`, `Pima.tr`, `Pima.tr2`, `Pima.te`, `biopsy`, `caith`, `survey`, `crabs`, `fgl`, `Boston` |
| **`survival`** | Therneau (<https://cran.r-project.org/package=survival>) | `lung`, `aml`, `ovarian`, `veteran`, `pbc`, `mgus`, `colon`, `kidney`, `flchain` ($N=7{,}874$), `stanford2`, `diabetic` |
| **`lme4`** | Bates, Mächler, Bolker & Walker (2015) (<https://cran.r-project.org/package=lme4>) | `sleepstudy`, `Dyestuff`, `Dyestuff2`, `Penicillin`, `Pastes` |
| **`nlme`** | Pinheiro & Bates (2000) (<https://cran.r-project.org/package=nlme>) | `Orthodont`, `Machines`, `Pixel`, `RatPupWeight`, `Oats`, `ergoStool`, `Rail`, `BodyWeight`, `Soybean`, `Theoph`, `Indometh`, `Cefamandole`, `Phenobarb`, `Quinidine` |
| **`carData`** | Fox & Weisberg (2019) (<https://cran.r-project.org/package=carData>) | `Moore`, `Baumann`, `Ginzberg`, `Salaries`, `UN`, `Davis`, `Prestige`, `Arrests` |
| **`boot`** | Canty & Ripley (<https://cran.r-project.org/package=boot>) | `darwin`, `grav`, `melanoma` |
| **`pROC`** | Robin et al. (2011), *BMC Bioinformatics* 12:77 (<https://cran.r-project.org/package=pROC>) | `aSAH` (S100b vs. NDKA 2-curve DeLong benchmark) |
| **`drc`** | Ritz et al. (2015), *PLoS ONE* (<https://cran.r-project.org/package=drc>) | `ryegrass`, `S.alba`, `spinach`, `lettuce`, `M.bahia`, `O.mykiss`, `vinclozolin`, `heartrate`, `terbuthylazin`, `selenium` |
| **`ggplot2`** | Wickham (2016) (<https://cran.r-project.org/package=ggplot2>) | `diamonds` ($N=53{,}940$), `txhousing` ($N=8{,}602$), `msleep` |
| **`Biobase`** | Bioconductor (<https://bioconductor.org/packages/Biobase/>) | `sample.ExpressionSet` ($500\text{ genes} \times 26\text{ samples}$ microarray matrix) |
| **Clinical Method Comparison** | Bland & Altman (1986), *The Lancet* 327:307–310; Passing & Bablok (1983), *J. Clin. Chem. Clin. Biochem.* 21:709–720 | PEFR Wright vs. Mini-Wright; `mcr::creatinine`, `MethComp::glucose`, `deming::ferritin` |

---

## 3. Python Scientific Packages & Public Repositories

| Source | Upstream / Citation | Datasets Benchmarked |
| :--- | :--- | :--- |
| **`lifelines`** | Davidson-Pilon (2019), *JOSS* (<https://github.com/CamDavidsonPilon/lifelines>) | `rossi`, `waltons`, `leukemia`, `gbsg2`, `kidney_transplant`, `larynx`, `lymphoma` |
| **`statsmodels`** | Seabold & Perktold (2010) (<https://www.statsmodels.org/>) | `fair`, `heart`, `cancer`, `co2` |
| **UCI Machine Learning Repository** | Kelly, Longjohn & Nottingham (<https://archive.ics.uci.edu/>) | Breast Cancer Wisconsin Diagnostic (`wdbc`), Cleveland Heart Disease, Haberman's Survival, BUPA Liver Disorders, Indian Liver Patient (`ilpd`), Mammographic Mass, Wine, Air Quality |
| **NIH / NCGC PubChem BioAssay** | National Library of Medicine (<https://pubchem.ncbi.nlm.nih.gov/>) | qHTS dose-response titration assays `AID 588342`, `AID 1851`, `AID 504466` |
| **EMBL-EBI ChEMBL** | Zdrazil et al. (2024), *Nucleic Acids Res.* (<https://www.ebi.ac.uk/chembl/>) | `CHEMBL1909140` (D2L binding), `CHEMBL813433` (thrombin inhibition) |

---

## 4. Public Prism Archives & Bench Instrument Exports

Used strictly for clean-room format compatibility, codec hardening, and false-positive auto-detection testing (no raw vendor files committed):

| Source | Upstream Repository / Archive | Scope Tested |
| :--- | :--- | :--- |
| **CRAN `pzfx`** | <https://github.com/Yue-Jiang/pzfx> | Public `.pzfx` test corpus (XY, Column, Grouped, Contingency, Survival, `<HugeTable>`, comma-decimals, subcolumn error formats) |
| **`prism2R`** | <https://github.com/biomiha/prism2R> | Real multi-table GraphPad Prism `.pzfx` fixtures |
| **Zenodo Open Biomedical Archives** | <https://zenodo.org/> (incl. Zenodo `4926480` `Prism_Heat_Maps.pzfx` and open-access *Science* 2023 GPR158 `Figures_Glycine_Paper.pzfx`, plus 5 public Prism 10 `.prism` archives) | Real Prism 10 `.prism` ZIP/JSON schemas, `<Table1024>`, and European comma-decimal `.pzfx` exports |
| **Benchling `allotropy`** | <https://github.com/Benchling-Open-Source/allotropy> (Apache-2.0) | Real raw exports across Molecular Devices SoftMax Pro, BioTek Gen5, Qubit, NanoDrop, BMG, TapeStation, QuantStudio, plus unsupported negative controls (PerkinElmer EnVision, Vi-Cell BLU) |
| **CRAN `ceas` & `seahtrue`** | <https://cran.r-project.org/package=ceas> · <https://github.com/vcjdeboer/seahtrue> | Real Agilent Seahorse XFe96 Wave `.xlsx` Mito Stress Test workbooks (incl. `20191219_SciRep_PBMCs_donor_A.xlsx`) |
| **`incucyter`** | <https://github.com/uhlitz/incucyter> | Real Incucyte confluence exports (including native German decimal-comma tables) |
| **`tecantaloupe`** | <https://github.com/flamholz/tecantaloupe> | Real Tecan plate-reader exports |
| **`qpcrkit`** | <https://github.com/adrobi/qpcrkit> | Real QuantStudio / qPCR exports |
| **Negative Controls** | CRAN `plater` · `palmerpenguins` · `tidyverse/readxl` | Non-instrument CSV/XLSX tables confirming 0% false-positive instrument detection |

# `@sigcurve/stat-core`

Pure TypeScript, zero-DOM, zero-Node-builtin scientific engine for [SigCurve](https://github.com/jameshyojaelee/SigCurve).

## Highlights

- **Biostatistics & Mixed-Effects:** Student/Welch/Paired/Ratio-Paired *t*, Mann-Whitney, Wilcoxon, 1-way & Type III 2-way ANOVA, Geisser-Greenhouse/Huynh-Feldt RM-ANOVA, exact REML mixed-effects (missing RM cells, Satterthwaite df), Nested *t*-test & Nested ANOVA (ICC), all 9 post-hoc/FDR methods, ROUT ($Q = 1\%$) & Grubbs outliers, Kaplan-Meier survival + Log-rank / Gehan-Breslow-Wilcoxon, DeLong exact ROC, contingency (Fisher/χ²/Cochran-Armitage/Baptista-Pike), correlation matrices, and SVD PCA.
- **Nonlinear Regression:** QR-scaled damped Levenberg-Marquardt with deterministic multi-start initialization across 25+ pharmacology, enzyme-kinetics, receptor-binding, exponential, and growth models, safe AST custom equations (zero `eval`), weighting, Lorentzian/Huber robust fitting, global shared-parameter fits, extra sum-of-squares *F*-test / $\text{AIC}_c$, and asymmetric profile-likelihood 95% CIs.
- **Reactive DAG, Guardrails & Headless SceneGraph:** Canonical workspace schema (`@sigcurve/stat-core/schema`), methodological diagnostics, Reviewer #2 study-integrity audits, 1-click Methods paragraph generation, physical-millimeter SVG `SceneGraph` rendering, and built-in NIST StRD self-tests.

## License

MIT — see [LICENSE](./LICENSE).

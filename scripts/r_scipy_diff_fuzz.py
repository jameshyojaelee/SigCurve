#!/usr/bin/env python3
"""
Dual Gold-Standard Differential Math Oracle & Scientific Fuzzer for @sigcurve/stat-core.

Architecture (inspired by pStash/scripts/biopython_diff_fuzz.py):
  - Single-process batched `npx tsx -e` TypeScript worker over stdin/stdout JSON
  - Single-process batched `Rscript -` R 4.4.1 oracle over stdin/stdout JSON
    (stats, car, emmeans, survival, nlme, lme4, pROC, mvtnorm; optional drc)
  - Python SciPy / NumPy / Pandas oracle with optional statsmodels + lifelines
    (works with `.venv/bin/python` AND gracefully falls back on system `python3`
    when optional packages drc / statsmodels / lifelines are absent)

Coverage (>= 2,000 randomized + adversarial cases across 8 categories — 100% of stat-core):
  1. Special functions & distributions (t, F, chi2, normal, beta, gamma,
     studentized range, Dunnett multivariate-t, SMM)                        < 1e-10
  2. Descriptive (incl. skewness/kurtosis), Shapiro-Wilk, D'Agostino-Pearson,
     Anderson-Darling, Lognormal AICc, Brown-Forsythe, Levene, Bartlett,
     Grubbs, 1D ROUT                                                        < 1e-10 (ROUT < 1e-6)
  3. 1- & 2-sample tests: Unpaired/Welch/Paired/Ratio-Paired/1-sample t,
     Mann-Whitney (exact, asymp, HL CI), Wilcoxon signed-rank (both classic
     drop-zero & Pratt zero-handling with exact zeros + ties, paired & 1-samp),
     Cohen d / Hedges g / rank-biserial r                                   < 1e-10
  4. ANOVA & Post-hoc: 1-way (ordinary, Welch, BF, RM GG/HF Lecoutre eps),
     Kruskal-Wallis, Friedman (+ Dunn-Friedman), 2-way Ordinary Type III SS,
     2-way Mixed RM & Doubly-RM (GG/HF), all 10 post-hoc methods (Tukey HSD,
     Dunnett, Sidak, Holm-Sidak, Bonferroni, BH, BKY 2-stage FDR,
     Games-Howell, Dunnett T3, Dunn's w/ heavy ties & multi-adjustments)    < 1e-10 (post-hoc < 1e-8)
  5. REML Mixed-Effects (1-way RM, 2-way split-plot RM, 2-way doubly RM
     with missing cells & Fai-Cornelius Satterthwaite df vs nlme/lme4)
     & Nested t-test / Nested 1-way ANOVA                                   < 1e-6 (3-VC < 1e-3)
  6. Contingency (Fisher 2x2 & RxC, chi2, Yates, Cochran-Armitage trend,
     OR/RR + Woolf & Baptista-Pike exact CI, Wilson sens/spec CI),
     ROC (AUC, DeLong SE, paired & unpaired 2-curve DeLong vs pROC),
     Survival (KM S(t), Greenwood SE, log-log & plain CI, Brookmeyer-Crowley
     median 95% CI, Log-rank, GBW, trend, Mantel-Haenszel & Log-rank HR+CI
     vs survival/lifelines), Correlation (Pearson+CI/Spearman/Kendall), PCA < 1e-10 (BP < 1e-8)
  7. Nonlinear regression (4PL, 5PL true LogEC50 asymmetric parameterization,
     weighted 1/Y^2 & 1/SD^2, robust Lorentzian + Curve ROUT, Michaelis-Menten,
     1-phase decay, global shared fits, asymmetrical profile-likelihood 95% CIs
     across all params + exact F-threshold contour check, extra-SS F & AICc
     model compare, unknowns interpolation, Simple Linear + ANCOVA, Deming
     Type II w/ Linnet jackknife CI, Passing-Bablok w/ CI) + all 7 NIST StRD < 1e-6
  8. Adversarial edge-case battery: ties, Pratt vs drop-zero Wilcoxon,
     heavy-tie Dunn's, steep asymmetric 4PL profile-CI vs Wald, n=2/3,
     extreme scales (1e-12 to 1e9), zero-variance arms, all-censored KM,
     unbalanced missing RM cells, singular boundaries, gross outliers,
     flat/unbounded plateaus, boundary-zero OR.

Usage:
  .venv/bin/python scripts/r_scipy_diff_fuzz.py --seed 42 --cases 2000
  python3 scripts/r_scipy_diff_fuzz.py --seed 42 --cases 2000
  .venv/bin/python scripts/r_scipy_diff_fuzz.py --oracle-self-check --cases 400
"""

from __future__ import annotations

import argparse
import base64
import json
import math
import os
import pathlib
import random
import shutil
import subprocess
import sys
import tempfile
import time
import warnings
import zlib
from collections import defaultdict
from typing import Any

import numpy as np
import pandas as pd
from scipy import optimize, special, stats

warnings.filterwarnings("ignore", category=FutureWarning)
warnings.filterwarnings("ignore", category=RuntimeWarning)

# Optional Python oracle packages (graceful fallback when absent)
try:
    import statsmodels.api as sm
    from statsmodels.formula.api import ols as sm_ols
    from statsmodels.stats.anova import anova_lm as sm_anova_lm
    from statsmodels.stats.multitest import multipletests as sm_multipletests

    HAS_STATSMODELS = True
except ImportError:
    HAS_STATSMODELS = False

try:
    from lifelines import KaplanMeierFitter
    from lifelines.statistics import logrank_test as ll_logrank_test
    from lifelines.statistics import multivariate_logrank_test as ll_mv_logrank_test

    HAS_LIFELINES = True
except ImportError:
    HAS_LIFELINES = False

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent


# ---------------------------------------------------------------------------
# Official NIST StRD Certified Nonlinear Regression Datasets (128-bit ref)
# Embedded verbatim from https://www.itl.nist.gov/div898/strd/nls/data/
# ---------------------------------------------------------------------------
NIST_STRD_B64 = (
    "eNqlmkuvHEdyhf8L181GRuR7tjZgL+ydAS8MwaBmBGgWlgxSgh8D/Xef70RfkZQHtgcmeCurqzOyMiNPnHhk/+nd"
    "3//x08cP8eHd7/707l8/fPzwL5/e/e6f3n0b7x7vvs133zzeffrpw8efQg9na8/20F9r8fY89Tznr8+nnv/+u48/"
    "8bSf5x0ZeeO8vpwt5ho9Try6/fOnP9Dzudtubc8c8djPXOusc0Zf371vSz0/ftKU2jNyzBn9nDse7/5dcns/1yNi"
    "PO8jRjzjEbc9zyP71ZM8V5PqPfWk7/Mcj9GH7oek+mP2pft5u6SWeuq9S3PUy/5DA4dut8Z87v6IrVVozOftj7zP"
    "FY8+n1rRUJ98DA2ZD61/r8eczzYfK55NYy69cM/n2I8Tz32++eXx7q8//PCPP/74h/9dzxrhMT2ZX1WsFzyGH720"
    "yxvPWZkr9Or+PKsNKfjsr1WrScbJE3f3s9iFGVv6jXajf9Zsa9qU3dsZ7fTSbTx7k1q1gODK7VxT1xU8WOelqnxq"
    "R/R+bbSu8zLNLl0/D3p5rsXK/+r7f/vjx59ZyJ9bui79q/Vrq5mqL/m1FmIaSgZUfKmNWGvupUvf7jFDt4Je1rIj"
    "Q+gVyu76rX766a2r24lCqQbJWBogLSnI9jayj732m8aEwmcbp+UVYK2u9kQ3TX97Sg+6TC6Co675TB4mD5OHe1bH"
    "5DKq40oe5qv3qI6ItRLoHl34AtX6W6/P1QGxBkKqcxaC3j7kl3Pqn5/PLyX+7IfP76t37JoVs38B4KaMbW5tWQ/w"
    "H5oUiz7aO0l3mWgKQFhT8nRsP5WZYoEhO2Hlkqc3pjnQo0SC3sFILFMaDwHq2talrEf3e59DI2u6q247C1fXOzE+"
    "vQNikjUPi06GXbLI59S76KrvU++2BW3PXSiY2hEMfnsttmjTAIJ7MFAy766PmscJK/7s17wwd3qHLV+cIRbEBv7u"
    "ww+//88fP/X/wQZ0GVwml/UbSkgpvmNR+mNX0Nn62jgMrQcal669gZrll0bSQPkaMe7GSu4c94QA3ozUMWQge4+l"
    "Seu7mPo7PUHZybnOvDJJke1ZXVQgsvhvTLPFM7cd9cRy7m4jVo5h0Oh+iLCWTI2lRJO1dm16K1o6fYcMOMsK+xD7"
    "jybDnG82Z+bRC/q8Q37hvNmdHQ8vQND0wPC2ns4fN4O/Qm5jR2Vt/JW+2stQ+ePmWjMvawbQOBaN/CvhyfoHFqY5"
    "woTrCILPvhZNZOf1NxfDiDJoVj80s3deIn3wqe/NJLpUxny3Z90977h+JqZmBdotN92EGOFBrKVz+KLtatY1K0rh"
    "wO1vPvz86VP838Gmy+ZyvoLd3S/HLquz81+zrKY9tk1LjrVhDPNLJN7ijhbS3sULLwgkEd1W62mvUT6D88q29slo"
    "8mAlK5DmXvJXfvU497bVOxwxTuifvsRKFV/s3fti6HvHFGja8MTuPW02+aU4T+2A/ouRfoPZqaBjC4a7v+KaGNKg"
    "egY7MKXh2JtOhuyQW7h9hD/t0a8sJIaxlHLF+3a51Ycjla7t0HK8t02A0TtkS7+CuYfoKVP98s3fNrN2f9H4fFE8"
    "G4CObxFZg5MalGeea5COLrN2gQ2xfrnct51Kj2268z6Mt81IJBKJRCIdMCEBkxeXdiQ6Eh2Jbm+AREeiI0EgVKQ9"
    "7IO8AiQGEgOJgcRAYiDhcHE6yrGjQmJ60UhMJCYSE4lpABl7SJi2jac13vC4kFhILCTWfYOn0baR2EhsJLZhaNUi"
    "YQBvJAxKs/lB4iBxkDhIHCSOdwMJB5cXiYvEReIiYexfJC4SNqDrDawdLIfkPWzexOZdbN7G5n1s3sjmnWzeymbZ"
    "1/ZbtgBQCCgIFAYKBIWCgoFxEOUIs7BjWWMhDIYwGsJwCOMhDIgwIsKQCGMiXg7WsoZFGBdhYISREYZGGBthcITR"
    "EYZHjEKtZY2QMETCGAmDJIySMEzCOAkDJYyUmAV5yxosYbSE4RLGSxgwYcSEIRPGTBg0scpeLGvcxCoes+yL2Sxr"
    "8ITRE4ZPGD+xy9j2Zw40horZ4hTLWdY4CgMpjKQwlOKUpVrWaArDKYynMKDCiApDKoypMKjCqIpbZl52XoxqS28V"
    "2djWjatsxdo2d+Mqjas0rjKKJCrssqxxlcZVGldpXKVxlcZVFr8UwbwYxrLFMUUyxTJFM8UzRTTGVRpXaVxlL3qy"
    "rHGVxlUaV2lcpXGVxlUaV1mhonGVo7jNssZVGldpXKVxlcaVs9W34FUxlOa9sdPTdg6sVk+UtmkHFPBkYuB6tfy5"
    "dqCnYhrsvk+12jYFr4ow1GWnfIQeqGMs2OJovAV3XPkCmGM1pbV8kwp2LnSz5eKWiaYrsYVY+Gqbf2Rvi5s9mvy6"
    "+sitKewQsnIfx8RnEjsxzBQ4TF93yo8Bvo2nFC6PjCW56YrJFjx3O4mgbsYZCmZ5ooAqYUQRzw13vsfDjN48B+I2"
    "R7NrDiJcYsWu2EQTXkR00ORWNHS87n6Zp9Ytt3ytvTMVP0jD0quSR4FaTl3zE64JPq/58JLGCtFylBIPx+wxTIPK"
    "x455b+c5pjh53WlOU9J+TWV3zm42Ew62KWtfLRimSreN8OIUgTmRFZrWJHQTfC6bx81OBhaINNQ1J2m4bVrKJVCY"
    "h6RufyVFdnOVbGq4zyX7RFwZ0PITkW3dtCBTEUiPIhHzIoGyn0hzw3wpzR0T6j37mFP7FTYhZiXt6fWNQaYhUzue"
    "jyxVOKib3Xi7rFxp/C4HAmTwM9q2a4d00YYUr5BGcbC2iyhlsIEKeabxJQ7T3goPQ9HQtl+9iRdditAnLlZeaRy+"
    "uF6DmLULpQMvPWdqI8TKYjlNVIS9NOPkRtPTtFDFRgXStthmHsIERXmK+2XNSzHf4UbqV1wlnYiLtBMigC12XgQg"
    "SwibPFF2oHE6e5TaJG6mEn0ClzWWZihqEVClJt04ViPiWedWH01U6xQtraCgIKRM6ZTCEcmJsCfMaNM1H0grGFC8"
    "JWQqooTkxJ6XOEqpkMxGfRRramJ6Ir5qfpdAljVyFwwknTZVqPDK/Ogy89YwU5xWE7xiWKI06VKskyx9k5NpYL1h"
    "+52ClJ+IU24tAl1I6I7DOhVdriPrTaw36KutVmDs+UkXQFj71zSQU90lXVrqakCPN8TMD+Msal5jC07uLDM89Jmj"
    "d6tJEz3OdEWhFMg0DSVykyepVw2eyLFV7Uzhc/NutUvYjiUcsYH2egrunWDxaBt9o1xUOQQhgDLJRZA4tapJeDhF"
    "iEFMOOTMLnGhUk9F08LnVGAxiQDlYoRG+e2RZFvC9NTSw1SWfHUoXEkeHpR/LxKeCt0nDLbWTBuJbKUltL/kEjbW"
    "onzt0mXLezCKEKMe4sqgcglFDlJm2FQxCvZzNT/z6waUsm9NS8mK7FuRxpROL8GsvIbUTnwi7EwsSoA5rl6sJeUS"
    "MSttl7gs6ux9XYIUosVAeENZ5LUhSYUHtSvpVLpJ5VN5/wWLoi5ZpsCo7EY5q/YxL7SekLByGmcOB14GTkIcD468"
    "cpBiwBvOqCjGHkAkBwhXiqzGNZEJr6J8l0/nggdFz1gvWYvMablSgse7lF5ad6GRzRq8gmppDxd8tD6pkDXAcKT5"
    "ghUlJLnzhNhYnYxZupGjZssR0e4/7GQV7qqz8sazXl/tWdUiBcWB+AIFpFlaghoBaMGKzEDv1JtXa/gcvVIpcDCK"
    "IqG5LKwU0eVqpqD9wJT3ce3kCJLNfZTPw3mMfPHRZP2Y04JZxnBFTflmUEvqCiUAFeYgz6RMUE+my68KJfdYrjJp"
    "Xi4n/e2H73/4S9P7rwpKBFDv46188j6+e0/zqqUwfT/6qsJE7/ev2sObzLLMS+hNan/O6wlGxF7l8RGWQ8QJieQs"
    "Mpp0thXJIKqdVSKtVcf4Ymic/JWDaa8CrYhSflYAEh29JziTaxXx3/vFm9/y++BkQY5tj6wyMPLyAC7IcK8NEtyE"
    "3O3q5pb9UUZmqLe3AWdyeWrgbdBVXY71RZU8tTLx+6Yo9blYpScD9p+vswpct5nx2GKx0skhw6SghsHLqjaAJkHd"
    "RJLCvIKncEg6CJ+YAFXU5dCHcjGO5DjImdMNyFQahIltYkenMfC4YgCYPl3+crxejVlfDKxmHTcSOL7K0/S0NM2C"
    "OyhGqSFgdYNrHURWanCEYnXxS7jZ8FB4ueIPrU7xnOhXTfrgBM+03WjSsnyXwqF8Ph2OO7QCbdPYuETxnvvTiKsm"
    "6lScMZbL2gPfIacgD0kt2uUAXOqkAFJ+aNt7zwoTAm8TPrcRj1DfPRQRqEPjEIj0CQgVQVH+ZMKj0t3uPJKNUDOO"
    "s8Ht3O8sp1Cic7Ik3qZVo3I5Jo2Fdu1GXTOW33NNvsOeahT6ERARUqqRB1JDFCOWT+/KJEvSHPWJ2qO4P2FuTaW7"
    "kW9MnI/2YfkFw3DpwwuX9fnEamK7XOE2PcN5KI2meC63IkemILo+TbAj78eGie8oeA+/q1l51LW1/XJ0mrpjutPt"
    "nHFYkGKCie3TDlKCQcgpHjWSqU44Rr8Gr2bKKRuo7c7YicmVfEU4Y6XIR5q6nZVqO0gnx3BOSBzXKdh2SW992IVF"
    "Xq9PelviFZdhRwau9V6fyU2ck7QbRq08kR/KLmlwuqLo9GDydIRch+M/LVl+g9SzY8NSuoBHlDvl9ln6dbHpEBgI"
    "dWTpywUYVkYmsisDGF4nLkhxArZK3jO8MmDEKSNx2jGaMKVtjGjIzhZqIssnMZ0aBZGTFYPVTKKmXksLIzw5zJjg"
    "QOvUnsvjz21VyN0UahVl4eq7FzgciaVJSpihypLsHvmaFU9Z6aQrRBiADFfxHXUYoQm2Ibe67VUJIOrlNcd5vha1"
    "fEYqF+AF77ClYHQK7WVgRIhACuhe7IadJZBR1CSa7JrIhjSulS9jYqLKrXN7E0W2M81OS25edrOU5QHhQYFeK06f"
    "0HoqylvZWWUKbBsJHg0Jh4BroluUDoZ7HL576zgIKTdG5P7bHTVzHhLXSZpAUsomlx9kwmoIl9WQgfs7CfCJ8y0I"
    "WKBhDv1VmNAQ4EMy+CVFYYQVl3PVzeqepFKbhSqukazx65zekcmGvITJTji1nCvbRxOAkVlqRG8hMyM6c46q7Mlm"
    "PiC7aZIzhXIlAZfhXMd50R0Jku8T9ZGPysQqBjzbZ2MHU65xyTvc42rLokwC0wUtci7hhteQ6Dug3HZfSgLq1G3N"
    "auq7bvFToefZ7klCR1FKIKIh9nTi4cL/tA2P9HdO+I/d5PGRneyCsx7yOqKLvnwedCnpHwCtyRPRYXokp4+J1PJp"
    "9yZ1kNKvjeJJ0oy/IzsXDKzRtkq/Lg+QhFdj/fYT1imqmoCUEhtnkATSVhg5MXoLK6C10ukuPczSQys9oBzsMapZ"
    "juFryFWHlX3XyPWCYzHXXtREbQnzYmfqNw+7MsRthbVWiqZ0IS2mm0VIjzJhMGE93PgghZOohB6e5GZiGDJaKleo"
    "EVKWJx4cZGoZ/OADMC9thPZBG+yalK8+gnUGES6NyDuNygzCir1W7HVlRtC2Ksl3+FTQvc0ojfDi2jbeolulnESC"
    "voKWdwKgecXxQtGuZKevavaX689dapiVMgEaalaNkh+LFqNo0fKHPk7liJloiCiTc9zGyTNp0TF1EnmXoXY3Z3mJ"
    "FA/xvZU17VpULNvjmoYQqYGWmOFm1BbfMhtyIFZaVpd+1ru3dtdmRi1meC/n8jrX8OJ386dLrnUd9ncfldZvQqiA"
    "anm+HjmlYVOVQ2T+zSETvmE543INjopN8U0ZQm1eLcLKnJQxaA7bJZxGwbWPIhxfC58ta0NbQfi12u6HVIzUzF02"
    "Mmwc7dZ+eknmOAoFTm7lm72D2+vMSoGhvEuB0qi+/uQy4cUbUPduxv2tBDmXe3TiMhbvLkHY4jPZamYNbPO8ux4e"
    "/0phDwdXx9fb/UsFgOBP/qDJ0ZzXs0kS+A/f//zx2+8+/r/SwNeJlJvxutbvQF4n6K1/lQP2EqjfgtW1jkQsNJxO"
    "fpH+KXWSfi/aGRxt7Juk1vN0quoyvQoUKe+MAWc3HEXeqTRtMVoXE23lUdtn4nUqnHdrj79K9QjHhohbWHFUqsRZ"
    "QQlGqUBl3bPuisYvkuZSDr2VtXlp2npJNGqVpIfjyifzc6n6xRoFYsoSK3/9sZQIiJz9CCW7Mrv33Tz/HqcabrIa"
    "eaX3FAO4Mnua5mdLjpSGlNgFOpq+/KnLON5jXZUQL6e42nya8Ff+Amen9BjnoIZypRrMl2b4oR9RXCHtfmv62y+r"
    "FJfWrxDs8Kx2SKth80/X16lKPYjHw792IBDJV3hymgmcQpisiwBMe3XIOaaPRjnWoCpz6kjkUDvDlBTXD34UIAun"
    "FCP0UNT1eSiVQH6dQ+CuGcmOtFMKaBWAdZG6yG2TeE5+VgfbkiMPE9ulP3Tdbi002kEzEBDpIrzBIV2HaZIiNQEM"
    "USelIiPUlNirpEkFnsiYKn1Qo6Pa7+IrGCYj9qkBxwZ26ItiFi2E6dOD7VAtxuR06Xzzyy//BVduY2U="
)


def load_nist_strd() -> dict[str, Any]:
    raw = zlib.decompress(base64.b64decode(NIST_STRD_B64.encode("ascii")))
    return json.loads(raw.decode("utf-8"))


# ---------------------------------------------------------------------------
# Single-Process Batched R 4.4.1 Oracle Script (reads stdin JSON, writes JSON)
# ---------------------------------------------------------------------------
R_ORACLE_SCRIPT = r"""
suppressPackageStartupMessages({
  library(jsonlite)
  library(stats)
  has_car      <- requireNamespace("car", quietly = TRUE)
  has_emmeans  <- requireNamespace("emmeans", quietly = TRUE)
  has_survival <- requireNamespace("survival", quietly = TRUE)
  has_nlme     <- requireNamespace("nlme", quietly = TRUE)
  has_lme4     <- requireNamespace("lme4", quietly = TRUE)
  has_proc     <- requireNamespace("pROC", quietly = TRUE)
  has_mvtnorm  <- requireNamespace("mvtnorm", quietly = TRUE)
  has_drc      <- requireNamespace("drc", quietly = TRUE)
  if (has_car)      library(car)
  if (has_emmeans)  library(emmeans)
  if (has_survival) library(survival)
  if (has_nlme)     library(nlme)
  if (has_lme4)     library(lme4)
  if (has_proc)     library(pROC)
  if (has_mvtnorm)  library(mvtnorm)
})

options(contrasts = c("contr.sum", "contr.poly"), warn = -1)

raw_in <- paste(readLines(file("stdin"), warn = FALSE), collapse = "\n")
inp <- fromJSON(raw_in, simplifyVector = FALSE)

num_vec <- function(x) as.numeric(unlist(x))
safe_num <- function(x) {
  v <- as.numeric(x)
  if (length(v) == 0 || is.na(v) || is.nan(v)) return(NA_real_)
  if (is.infinite(v)) return(if (v > 0) "Inf" else "-Inf")
  v
}
safe_vec <- function(x) {
  v <- as.numeric(x)
  v[!is.finite(v)] <- NA_real_
  as.numeric(v)
}

out <- list(
  capabilities = list(
    r_version = R.version.string,
    car = has_car, emmeans = has_emmeans, survival = has_survival,
    nlme = has_nlme, lme4 = has_lme4, pROC = has_proc,
    mvtnorm = has_mvtnorm, drc = has_drc
  ),
  cat1 = list(),
  cat2 = list(),
  cat3 = list(),
  cat4 = list(),
  cat5 = list(),
  cat6 = list(),
  cat7 = list()
)

# --- Cat 1: Special functions & distributions ---
for (tc in inp$cat1) {
  k <- tc$kind
  res <- list(id = tc$id, kind = k)
  if (k == "lngamma") {
    res$val <- safe_num(lgamma(tc$z))
  } else if (k == "beta") {
    res$cdf <- safe_num(pbeta(tc$x, tc$a, tc$b))
    res$inv <- safe_num(qbeta(tc$p, tc$a, tc$b))
  } else if (k == "gamma") {
    res$p <- safe_num(pgamma(tc$x, shape = tc$a, scale = 1))
    res$q <- safe_num(pgamma(tc$x, shape = tc$a, scale = 1, lower.tail = FALSE))
    res$inv <- safe_num(qgamma(tc$prob, shape = tc$a, scale = 1))
  } else if (k == "normal") {
    res$cdf <- safe_num(pnorm(tc$z))
    res$pdf <- safe_num(dnorm(tc$z))
    res$inv <- safe_num(qnorm(tc$p))
  } else if (k == "t") {
    res$cdf <- safe_num(pt(tc$x, df = tc$df))
    res$inv <- safe_num(qt(tc$p, df = tc$df))
  } else if (k == "f") {
    res$cdf <- safe_num(pf(tc$x, df1 = tc$df1, df2 = tc$df2))
    res$inv <- safe_num(qf(tc$p, df1 = tc$df1, df2 = tc$df2))
  } else if (k == "chi2") {
    res$cdf <- safe_num(pchisq(tc$x, df = tc$df))
    res$inv <- safe_num(qchisq(tc$p, df = tc$df))
  } else if (k == "erfc") {
    res$erfc <- safe_num(2 * pnorm(tc$x * sqrt(2), lower.tail = FALSE))
    res$erf <- safe_num(2 * pnorm(tc$x * sqrt(2)) - 1)
  } else if (k == "binom") {
    res$cdf <- safe_num(pbinom(tc$k, size = tc$n, prob = tc$p))
    res$pmf <- safe_num(dbinom(tc$k, size = tc$n, prob = tc$p))
  } else if (k == "ptukey") {
    res$cdf <- safe_num(ptukey(tc$q, nmeans = tc$k, df = tc$df))
    res$q95 <- safe_num(qtukey(0.95, nmeans = tc$k, df = tc$df))
  } else if (k == "dunnett" && has_mvtnorm) {
    ns <- num_vec(tc$ns)
    n0 <- tc$n0
    lams <- ns / (n0 + ns)
    R <- sqrt(outer(lams, lams))
    diag(R) <- 1.0
    m <- length(ns)
    set.seed(12345)
    val <- tryCatch(
      mvtnorm::pmvt(
        lower = rep(-tc$q, m), upper = rep(tc$q, m),
        df = as.integer(tc$df), corr = R,
        algorithm = mvtnorm::GenzBretz(abseps = 1e-11, maxpts = 200000)
      )[1],
      error = function(e) NA_real_
    )
    res$cdf <- safe_num(val)
    res$sf <- if (!is.na(val)) safe_num(1.0 - val) else NULL
  }
  out$cat1[[length(out$cat1) + 1]] <- res
}

# --- Cat 2: Normality & Homoscedasticity ---
for (tc in inp$cat2) {
  k <- tc$kind
  res <- list(id = tc$id, kind = k)
  if (k == "normality") {
    x <- num_vec(tc$x)
    sw <- tryCatch(shapiro.test(x), error = function(e) NULL)
    if (!is.null(sw)) {
      res$sw_w <- safe_num(sw$statistic)
      res$sw_p <- safe_num(sw$p.value)
    }
  } else if (k == "homoscedasticity") {
    grps <- lapply(tc$groups, num_vec)
    y <- unlist(grps)
    g <- factor(rep(seq_along(grps), times = sapply(grps, length)))
    bt <- tryCatch(bartlett.test(y ~ g), error = function(e) NULL)
    if (!is.null(bt)) {
      res$bartlett_k2 <- safe_num(bt$statistic)
      res$bartlett_p <- safe_num(bt$p.value)
    }
    if (has_car) {
      bf <- tryCatch(car::leveneTest(y ~ g, center = median), error = function(e) NULL)
      lv <- tryCatch(car::leveneTest(y ~ g, center = mean), error = function(e) NULL)
      if (!is.null(bf)) {
        res$bf_f <- safe_num(bf$`F value`[1])
        res$bf_p <- safe_num(bf$`Pr(>F)`[1])
      }
      if (!is.null(lv)) {
        res$lev_f <- safe_num(lv$`F value`[1])
        res$lev_p <- safe_num(lv$`Pr(>F)`[1])
      }
    }
  }
  out$cat2[[length(out$cat2) + 1]] <- res
}

# --- Cat 3: 1- & 2-Sample Tests ---
for (tc in inp$cat3) {
  k <- tc$kind
  res <- list(id = tc$id, kind = k)
  if (k == "two_sample") {
    a <- num_vec(tc$a); b <- num_vec(tc$b)
    ts_res <- tryCatch(t.test(a, b, var.equal = TRUE), error = function(e) NULL)
    tw_res <- tryCatch(t.test(a, b, var.equal = FALSE), error = function(e) NULL)
    if (!is.null(ts_res)) {
      res$student_t <- safe_num(ts_res$statistic)
      res$student_df <- safe_num(ts_res$parameter)
      res$student_p <- safe_num(ts_res$p.value)
      res$student_ci <- safe_vec(ts_res$conf.int)
    }
    if (!is.null(tw_res)) {
      res$welch_t <- safe_num(tw_res$statistic)
      res$welch_df <- safe_num(tw_res$parameter)
      res$welch_p <- safe_num(tw_res$p.value)
      res$welch_ci <- safe_vec(tw_res$conf.int)
    }
    has_ties <- length(unique(c(a, b))) < length(c(a, b))
    use_exact <- !has_ties && length(a) <= 20 && length(b) <= 20
    mw_exact <- if (use_exact) tryCatch(wilcox.test(a, b, exact = TRUE, conf.int = TRUE), error = function(e) NULL) else NULL
    mw_asymp_cc <- tryCatch(wilcox.test(a, b, exact = FALSE, correct = TRUE, conf.int = TRUE), error = function(e) NULL)
    mw_asymp_nocc <- tryCatch(wilcox.test(a, b, exact = FALSE, correct = FALSE, conf.int = FALSE), error = function(e) NULL)
    if (!is.null(mw_exact)) {
      res$mw_u <- safe_num(mw_exact$statistic)
      res$mw_p_exact <- safe_num(mw_exact$p.value)
      res$hl_est <- safe_num(mw_exact$estimate)
      res$hl_ci <- safe_vec(mw_exact$conf.int)
    }
    if (!is.null(mw_asymp_cc)) {
      res$mw_u_asymp <- safe_num(mw_asymp_cc$statistic)
      res$mw_p_asymp_cc <- safe_num(mw_asymp_cc$p.value)
      if (is.null(res$hl_est)) {
        res$hl_est <- safe_num(mw_asymp_cc$estimate)
        res$hl_ci <- safe_vec(mw_asymp_cc$conf.int)
      }
    }
    if (!is.null(mw_asymp_nocc)) {
      res$mw_p_asymp_nocc <- safe_num(mw_asymp_nocc$p.value)
    }
  } else if (k == "paired") {
    a <- num_vec(tc$a); b <- num_vec(tc$b)
    tp <- tryCatch(t.test(b, a, paired = TRUE), error = function(e) NULL)
    if (!is.null(tp)) {
      res$paired_t <- safe_num(tp$statistic)
      res$paired_df <- safe_num(tp$parameter)
      res$paired_p <- safe_num(tp$p.value)
      res$paired_ci <- safe_vec(tp$conf.int)
    }
    if (all(a > 0) && all(b > 0)) {
      tr <- tryCatch(t.test(log(b), log(a), paired = TRUE), error = function(e) NULL)
      if (!is.null(tr)) {
        res$ratio_t <- safe_num(tr$statistic)
        res$ratio_df <- safe_num(tr$parameter)
        res$ratio_p <- safe_num(tr$p.value)
        res$ratio_gmr <- safe_num(exp(tr$estimate))
        res$ratio_ci <- safe_vec(exp(tr$conf.int))
      }
    }
    d <- b - a
    d_nz <- d[d != 0]
    has_ties <- length(unique(abs(d_nz))) < length(d_nz)
    use_exact <- !has_ties && length(d_nz) == length(d) && length(d_nz) > 0 && length(d_nz) <= 20
    wx_exact <- if (use_exact) tryCatch(wilcox.test(b, a, paired = TRUE, exact = TRUE), error = function(e) NULL) else NULL
    wx_cc <- tryCatch(wilcox.test(b, a, paired = TRUE, exact = FALSE, correct = TRUE), error = function(e) NULL)
    wx_nocc <- tryCatch(wilcox.test(b, a, paired = TRUE, exact = FALSE, correct = FALSE), error = function(e) NULL)
    if (!is.null(wx_exact)) {
      res$wilcox_w <- safe_num(wx_exact$statistic)
      res$wilcox_p_exact <- safe_num(wx_exact$p.value)
    }
    if (!is.null(wx_cc)) {
      res$wilcox_w_asymp <- safe_num(wx_cc$statistic)
      res$wilcox_p_cc <- safe_num(wx_cc$p.value)
    }
    if (!is.null(wx_nocc)) {
      res$wilcox_p_nocc <- safe_num(wx_nocc$p.value)
    }
  } else if (k == "one_sample") {
    x <- num_vec(tc$x); mu <- tc$mu
    t1 <- tryCatch(t.test(x, mu = mu), error = function(e) NULL)
    if (!is.null(t1)) {
      res$t <- safe_num(t1$statistic)
      res$df <- safe_num(t1$parameter)
      res$p <- safe_num(t1$p.value)
      res$ci <- safe_vec(t1$conf.int)
    }
    wx1_cc <- tryCatch(wilcox.test(x, mu = mu, exact = FALSE, correct = TRUE), error = function(e) NULL)
    wx1_nocc <- tryCatch(wilcox.test(x, mu = mu, exact = FALSE, correct = FALSE), error = function(e) NULL)
    if (!is.null(wx1_cc)) {
      res$wilcox_w <- safe_num(wx1_cc$statistic)
      res$wilcox_p_cc <- safe_num(wx1_cc$p.value)
    }
    if (!is.null(wx1_nocc)) {
      res$wilcox_p_nocc <- safe_num(wx1_nocc$p.value)
    }
  }
  out$cat3[[length(out$cat3) + 1]] <- res
}

# --- Cat 4: ANOVA & Post-Hoc ---
for (tc in inp$cat4) {
  k <- tc$kind
  res <- list(id = tc$id, kind = k)
  if (k == "oneway") {
    grps <- lapply(tc$groups, num_vec)
    y <- unlist(grps)
    g <- factor(rep(paste0("G", seq_along(grps)), times = sapply(grps, length)),
                levels = paste0("G", seq_along(grps)))
    fit <- aov(y ~ g)
    smry <- summary(fit)[[1]]
    res$ss_b <- safe_num(smry$`Sum Sq`[1])
    res$ss_w <- safe_num(smry$`Sum Sq`[2])
    res$df_b <- safe_num(smry$Df[1])
    res$df_w <- safe_num(smry$Df[2])
    res$f <- safe_num(smry$`F value`[1])
    res$p <- safe_num(smry$`Pr(>F)`[1])

    wf <- tryCatch(oneway.test(y ~ g, var.equal = FALSE), error = function(e) NULL)
    if (!is.null(wf)) {
      res$welch_f <- safe_num(wf$statistic)
      res$welch_df1 <- safe_num(wf$parameter[1])
      res$welch_df2 <- safe_num(wf$parameter[2])
      res$welch_p <- safe_num(wf$p.value)
    }
    kw <- tryCatch(kruskal.test(y ~ g), error = function(e) NULL)
    if (!is.null(kw)) {
      res$kw_h <- safe_num(kw$statistic)
      res$kw_df <- safe_num(kw$parameter)
      res$kw_p <- safe_num(kw$p.value)
    }
    tk <- tryCatch(TukeyHSD(fit)$g, error = function(e) NULL)
    if (!is.null(tk)) {
      res$tukey_names <- rownames(tk)
      res$tukey_diff <- safe_vec(tk[, "diff"])
      res$tukey_lwr <- safe_vec(tk[, "lwr"])
      res$tukey_upr <- safe_vec(tk[, "upr"])
      res$tukey_padj <- safe_vec(tk[, "p adj"])
    }
    if (has_emmeans) {
      set.seed(12345)
      dn <- tryCatch(
        as.data.frame(emmeans::contrast(emmeans::emmeans(fit, ~ g), method = "trt.vs.ctrl", ref = 1, adjust = "mvt")),
        error = function(e) NULL
      )
      if (!is.null(dn)) {
        res$dunnett_diff <- safe_vec(dn$estimate)
        res$dunnett_t <- safe_vec(dn$t.ratio)
        res$dunnett_padj <- safe_vec(dn$p.value)
      }
    }
  } else if (k == "rm_twoway" && has_car) {
    mat <- do.call(rbind, lapply(tc$matrix, num_vec))
    colnames(mat) <- paste0("W", seq_len(ncol(mat)))
    grp_b <- factor(unlist(tc$between))
    idata <- data.frame(within = factor(colnames(mat), levels = colnames(mat)))
    mod <- lm(mat ~ grp_b)
    av <- tryCatch(car::Anova(mod, idata = idata, idesign = ~within, type = "III"), error = function(e) NULL)
    if (!is.null(av)) {
      s <- summary(av, multivariate = FALSE)
      ut <- s$univariate.tests
      pa <- s$pval.adjustments
      res$b_f <- safe_num(ut["grp_b", "F value"])
      res$b_p <- safe_num(ut["grp_b", "Pr(>F)"])
      res$w_f <- safe_num(ut["within", "F value"])
      res$w_p <- safe_num(ut["within", "Pr(>F)"])
      res$bw_f <- safe_num(ut["grp_b:within", "F value"])
      res$bw_p <- safe_num(ut["grp_b:within", "Pr(>F)"])
      if (!is.null(pa) && "within" %in% rownames(pa)) {
        res$gg_eps <- safe_num(pa["within", "GG eps"])
        res$gg_w_p <- safe_num(pa["within", "Pr(>F[GG])"])
        res$hf_eps <- safe_num(pa["within", "HF eps"])
        res$hf_w_p <- safe_num(pa["within", "Pr(>F[HF])"])
      }
    }
  } else if (k == "rm_oneway") {
    mat <- do.call(rbind, lapply(tc$matrix, num_vec))
    colnames(mat) <- paste0("C", seq_len(ncol(mat)))
    fr <- tryCatch(friedman.test(mat), error = function(e) NULL)
    if (!is.null(fr)) {
      res$friedman_q <- safe_num(fr$statistic)
      res$friedman_df <- safe_num(fr$parameter)
      res$friedman_p <- safe_num(fr$p.value)
    }
    if (has_car) {
      idata <- data.frame(cond = factor(colnames(mat), levels = colnames(mat)))
      mod <- lm(mat ~ 1)
      av <- tryCatch(car::Anova(mod, idata = idata, idesign = ~cond, type = "III"), error = function(e) NULL)
      if (!is.null(av)) {
        s <- summary(av, multivariate = FALSE)
        ut <- s$univariate.tests
        pa <- s$pval.adjustments
        res$rm_ss <- safe_num(ut["cond", "Sum Sq"])
        res$rm_err_ss <- safe_num(ut["cond", "Error SS"])
        res$rm_df1 <- safe_num(ut["cond", "num Df"])
        res$rm_df2 <- safe_num(ut["cond", "den Df"])
        res$rm_f <- safe_num(ut["cond", "F value"])
        res$rm_p <- safe_num(ut["cond", "Pr(>F)"])
        if (!is.null(pa) && "cond" %in% rownames(pa)) {
          res$gg_eps <- safe_num(pa["cond", "GG eps"])
          res$gg_p <- safe_num(pa["cond", "Pr(>F[GG])"])
          res$hf_eps <- safe_num(pa["cond", "HF eps"])
          res$hf_p <- safe_num(pa["cond", "Pr(>F[HF])"])
        }
      }
    }
  } else if (k == "rm_twoway_both" && has_car) {
    nR <- as.integer(tc$nR); nC <- as.integer(tc$nC)
    mat <- do.call(rbind, lapply(tc$matrix, num_vec))
    idata <- expand.grid(
      C = factor(paste0("C", seq_len(nC)), levels = paste0("C", seq_len(nC))),
      R = factor(paste0("R", seq_len(nR)), levels = paste0("R", seq_len(nR)))
    )
    mod <- lm(mat ~ 1)
    av <- tryCatch(car::Anova(mod, idata = idata, idesign = ~R * C, type = "III"), error = function(e) NULL)
    if (!is.null(av)) {
      s <- summary(av, multivariate = FALSE)
      ut <- s$univariate.tests
      pa <- s$pval.adjustments
      for (nm in c("R", "C", "R:C")) {
        pfx <- if (nm == "R:C") "rc" else tolower(nm)
        res[[paste0(pfx, "_f")]] <- safe_num(ut[nm, "F value"])
        res[[paste0(pfx, "_p")]] <- safe_num(ut[nm, "Pr(>F)"])
        if (!is.null(pa) && nm %in% rownames(pa)) {
          res[[paste0(pfx, "_gg_eps")]] <- safe_num(pa[nm, "GG eps"])
          res[[paste0(pfx, "_gg_p")]] <- safe_num(pa[nm, "Pr(>F[GG])"])
          res[[paste0(pfx, "_hf_eps")]] <- safe_num(pa[nm, "HF eps"])
          res[[paste0(pfx, "_hf_p")]] <- safe_num(pa[nm, "Pr(>F[HF])"])
        }
      }
    }
  } else if (k == "twoway_type3" && has_car) {
    df2 <- data.frame(
      y = num_vec(tc$y),
      A = factor(unlist(tc$A)),
      B = factor(unlist(tc$B))
    )
    m2 <- lm(y ~ A * B, data = df2)
    a3 <- tryCatch(car::Anova(m2, type = 3), error = function(e) NULL)
    if (!is.null(a3)) {
      res$ss_A <- safe_num(a3["A", "Sum Sq"])
      res$df_A <- safe_num(a3["A", "Df"])
      res$f_A <- safe_num(a3["A", "F value"])
      res$p_A <- safe_num(a3["A", "Pr(>F)"])
      res$ss_B <- safe_num(a3["B", "Sum Sq"])
      res$df_B <- safe_num(a3["B", "Df"])
      res$f_B <- safe_num(a3["B", "F value"])
      res$p_B <- safe_num(a3["B", "Pr(>F)"])
      res$ss_AB <- safe_num(a3["A:B", "Sum Sq"])
      res$df_AB <- safe_num(a3["A:B", "Df"])
      res$f_AB <- safe_num(a3["A:B", "F value"])
      res$p_AB <- safe_num(a3["A:B", "Pr(>F)"])
      res$ss_err <- safe_num(a3["Residuals", "Sum Sq"])
      res$df_err <- safe_num(a3["Residuals", "Df"])
    }
  } else if (k == "padjust") {
    pv <- num_vec(tc$pvals)
    res$bonf <- safe_vec(p.adjust(pv, method = "bonferroni"))
    res$holm <- safe_vec(p.adjust(pv, method = "holm"))
    res$bh <- safe_vec(p.adjust(pv, method = "BH"))
  }
  out$cat4[[length(out$cat4) + 1]] <- res
}

# --- Cat 5: REML Mixed-Effects & Nested Models ---
for (tc in inp$cat5) {
  k <- tc$kind
  res <- list(id = tc$id, kind = k)
  if (k == "reml_rm1" && has_lme4) {
    df_rm <- data.frame(
      y = num_vec(tc$y),
      subj = factor(unlist(tc$subj)),
      cond = factor(unlist(tc$cond), levels = unique(unlist(tc$cond)))
    )
    fit <- tryCatch(lme4::lmer(y ~ cond + (1 | subj), data = df_rm, REML = TRUE), error = function(e) NULL)
    if (!is.null(fit)) {
      vc <- as.data.frame(lme4::VarCorr(fit))
      res$loglik <- safe_num(as.numeric(logLik(fit)))
      res$var_subj <- safe_num(vc$vcov[1])
      res$var_res <- safe_num(vc$vcov[2])
      res$singular <- isTRUE(lme4::isSingular(fit, tol = 1e-6))
      res$fixef <- safe_vec(lme4::fixef(fit))
      # marginal means per cond
      if (has_emmeans) {
        em <- tryCatch(as.data.frame(emmeans::emmeans(fit, ~ cond)), error = function(e) NULL)
        if (!is.null(em)) {
          res$emmeans <- safe_vec(em$emmean)
          res$emmeans_se <- safe_vec(em$SE)
        }
      }
    }
    if (has_nlme) {
      fit_lme <- tryCatch(nlme::lme(y ~ cond, random = ~ 1 | subj, data = df_rm, method = "REML"), error = function(e) NULL)
      if (!is.null(fit_lme)) {
        an <- anova(fit_lme, type = "marginal")
        res$lme_f <- safe_num(an["cond", "F-value"])
        res$lme_numdf <- safe_num(an["cond", "numDF"])
        res$lme_dendf <- safe_num(an["cond", "denDF"])
        res$lme_p <- safe_num(an["cond", "p-value"])
        res$lme_loglik <- safe_num(as.numeric(logLik(fit_lme)))
      }
    }
  } else if (k == "reml_rm2" && has_lme4) {
    df_rm2 <- data.frame(
      y = num_vec(tc$y),
      subj = factor(unlist(tc$subj)),
      A = factor(unlist(tc$A), levels = unique(unlist(tc$A))),
      B = factor(unlist(tc$B), levels = unique(unlist(tc$B)))
    )
    fit <- tryCatch(lme4::lmer(y ~ A * B + (1 | subj), data = df_rm2, REML = TRUE), error = function(e) NULL)
    if (!is.null(fit)) {
      vc <- as.data.frame(lme4::VarCorr(fit))
      res$loglik <- safe_num(as.numeric(logLik(fit)))
      res$var_subj <- safe_num(vc$vcov[1])
      res$var_res <- safe_num(vc$vcov[2])
      res$singular <- isTRUE(lme4::isSingular(fit, tol = 1e-6))
    }
    if (has_nlme) {
      fit_lme <- tryCatch(nlme::lme(y ~ A * B, random = ~ 1 | subj, data = df_rm2, method = "REML"), error = function(e) NULL)
      if (!is.null(fit_lme)) {
        an <- anova(fit_lme, type = "marginal")
        res$lme_f_A <- safe_num(an["A", "F-value"])
        res$lme_f_B <- safe_num(an["B", "F-value"])
        res$lme_f_AB <- safe_num(an["A:B", "F-value"])
        res$lme_p_A <- safe_num(an["A", "p-value"])
        res$lme_p_B <- safe_num(an["B", "p-value"])
        res$lme_p_AB <- safe_num(an["A:B", "p-value"])
      }
    }
  } else if (k == "nested" && has_lme4) {
    df_n <- data.frame(
      y = num_vec(tc$y),
      grp = factor(unlist(tc$grp), levels = unique(unlist(tc$grp))),
      bio = factor(unlist(tc$bio))
    )
    fit <- tryCatch(lme4::lmer(y ~ grp + (1 | bio), data = df_n, REML = TRUE), error = function(e) NULL)
    if (!is.null(fit)) {
      vc <- as.data.frame(lme4::VarCorr(fit))
      res$loglik <- safe_num(as.numeric(logLik(fit)))
      res$var_bio <- safe_num(vc$vcov[1])
      res$var_tech <- safe_num(vc$vcov[2])
      res$singular <- isTRUE(lme4::isSingular(fit, tol = 1e-6))
      if (has_emmeans) {
        em <- tryCatch(as.data.frame(emmeans::emmeans(fit, ~ grp)), error = function(e) NULL)
        if (!is.null(em)) {
          res$emmeans <- safe_vec(em$emmean)
          res$emmeans_se <- safe_vec(em$SE)
        }
      }
    }
    if (has_nlme) {
      fit_lme <- tryCatch(nlme::lme(y ~ grp, random = ~ 1 | bio, data = df_n, method = "REML"), error = function(e) NULL)
      if (!is.null(fit_lme)) {
        an <- anova(fit_lme, type = "marginal")
        res$lme_f <- safe_num(an["grp", "F-value"])
        res$lme_numdf <- safe_num(an["grp", "numDF"])
        res$lme_dendf <- safe_num(an["grp", "denDF"])
        res$lme_p <- safe_num(an["grp", "p-value"])
      }
    }
  } else if (k == "reml_rm2_both" && has_lme4) {
    df_b <- data.frame(
      y = num_vec(tc$y),
      subj = factor(unlist(tc$subj)),
      A = factor(unlist(tc$A), levels = unique(unlist(tc$A))),
      B = factor(unlist(tc$B), levels = unique(unlist(tc$B)))
    )
    fit <- tryCatch(
      lme4::lmer(y ~ A * B + (1 | subj) + (1 | subj:A) + (1 | subj:B), data = df_b, REML = TRUE),
      error = function(e) NULL
    )
    if (!is.null(fit)) {
      vc <- as.data.frame(lme4::VarCorr(fit))
      vc_map <- setNames(vc$vcov, vc$grp)
      res$var_subj <- safe_num(vc_map[["subj"]])
      res$var_subj_A <- safe_num(vc_map[["subj:A"]])
      res$var_subj_B <- safe_num(vc_map[["subj:B"]])
      res$var_res <- safe_num(vc_map[["Residual"]])
      res$singular <- isTRUE(lme4::isSingular(fit, tol = 1e-6))
    }
  }
  out$cat5[[length(out$cat5) + 1]] <- res
}

# --- Cat 6: Contingency, ROC, Survival, Correlation, PCA ---
for (tc in inp$cat6) {
  k <- tc$kind
  res <- list(id = tc$id, kind = k)
  if (k == "contingency_2x2") {
    m <- matrix(num_vec(tc$table), nrow = 2, byrow = TRUE)
    ft <- tryCatch(fisher.test(m), error = function(e) NULL)
    c_no <- tryCatch(chisq.test(m, correct = FALSE), error = function(e) NULL)
    c_yes <- tryCatch(chisq.test(m, correct = TRUE), error = function(e) NULL)
    if (!is.null(ft)) {
      res$fisher_p <- safe_num(ft$p.value)
      res$fisher_or <- safe_num(ft$estimate)
      res$fisher_ci <- safe_vec(ft$conf.int)
    }
    if (!is.null(c_no)) {
      res$chi2 <- safe_num(c_no$statistic)
      res$chi2_p <- safe_num(c_no$p.value)
    }
    if (!is.null(c_yes)) {
      res$chi2_yates <- safe_num(c_yes$statistic)
      res$chi2_yates_p <- safe_num(c_yes$p.value)
    }
  } else if (k == "contingency_rxc") {
    m <- do.call(rbind, lapply(tc$table, num_vec))
    c_no <- tryCatch(chisq.test(m, correct = FALSE), error = function(e) NULL)
    ft <- tryCatch(fisher.test(m, workspace = 2e6), error = function(e) NULL)
    if (!is.null(c_no)) {
      res$chi2 <- safe_num(c_no$statistic)
      res$chi2_df <- safe_num(c_no$parameter)
      res$chi2_p <- safe_num(c_no$p.value)
    }
    if (!is.null(ft)) {
      res$fisher_p <- safe_num(ft$p.value)
    }
    if (nrow(m) == 2 || ncol(m) == 2) {
      if (nrow(m) == 2) {
        tr <- tryCatch(prop.trend.test(m[1, ], colSums(m)), error = function(e) NULL)
      } else {
        tr <- tryCatch(prop.trend.test(m[, 1], rowSums(m)), error = function(e) NULL)
      }
      if (!is.null(tr)) {
        res$trend_chi2 <- safe_num(tr$statistic)
        res$trend_p <- safe_num(tr$p.value)
      }
    }
  } else if (k == "roc" && has_proc) {
    lbl <- as.integer(unlist(tc$labels))
    s1 <- num_vec(tc$scores1)
    r1 <- pROC::roc(lbl, s1, direction = "<", quiet = TRUE)
    res$auc1 <- safe_num(as.numeric(pROC::auc(r1)))
    res$delong_se1 <- safe_num(sqrt(as.numeric(pROC::var(r1, method = "delong"))))
    if (!is.null(tc$scores2)) {
      s2 <- num_vec(tc$scores2)
      r2 <- pROC::roc(lbl, s2, direction = "<", quiet = TRUE)
      res$auc2 <- safe_num(as.numeric(pROC::auc(r2)))
      res$delong_se2 <- safe_num(sqrt(as.numeric(pROC::var(r2, method = "delong"))))
      rt <- tryCatch(pROC::roc.test(r1, r2, method = "delong", paired = TRUE), error = function(e) NULL)
      if (!is.null(rt)) {
        res$delong_paired_z <- safe_num(rt$statistic)
        res$delong_paired_p <- safe_num(rt$p.value)
      }
    }
    if (!is.null(tc$labels2) && !is.null(tc$scores2_unp)) {
      lbl2 <- as.integer(unlist(tc$labels2))
      s2u <- num_vec(tc$scores2_unp)
      r2u <- pROC::roc(lbl2, s2u, direction = "<", quiet = TRUE)
      res$auc2_unp <- safe_num(as.numeric(pROC::auc(r2u)))
      res$delong_se2_unp <- safe_num(sqrt(as.numeric(pROC::var(r2u, method = "delong"))))
      rtu <- tryCatch(pROC::roc.test(r1, r2u, method = "delong", paired = FALSE), error = function(e) NULL)
      if (!is.null(rtu)) {
        res$delong_unpaired_z <- safe_num(rtu$statistic)
        res$delong_unpaired_p <- safe_num(rtu$p.value)
      }
    }
  } else if (k == "survival" && has_survival) {
    t_all <- num_vec(tc$time)
    e_all <- as.integer(unlist(tc$event))
    g_all <- factor(unlist(tc$group), levels = unique(unlist(tc$group)))
    # KM for group 1
    g1_idx <- which(g_all == levels(g_all)[1])
    sf1 <- survival::survfit(Surv(t_all[g1_idx], e_all[g1_idx]) ~ 1, conf.type = "log-log")
    sf1_plain <- survival::survfit(Surv(t_all[g1_idx], e_all[g1_idx]) ~ 1, conf.type = "plain")
    res$km_time <- safe_vec(sf1$time)
    res$km_n_risk <- safe_vec(sf1$n.risk)
    res$km_n_event <- safe_vec(sf1$n.event)
    res$km_surv <- safe_vec(sf1$surv)
    # Note: sf1$std.err in R survival is SE(log(S(t))); Greenwood SE(S(t)) = S(t) * std.err
    res$km_greenwood_se <- safe_vec(sf1$surv * sf1$std.err)
    res$km_lower <- safe_vec(sf1$lower)
    res$km_upper <- safe_vec(sf1$upper)
    res$km_plain_lower <- safe_vec(sf1_plain$lower)
    res$km_plain_upper <- safe_vec(sf1_plain$upper)
    sf1_tbl <- summary(sf1)$table
    res$km_median <- safe_num(sf1_tbl[["median"]])
    res$km_med_lcl <- safe_num(sf1_tbl[["0.95LCL"]])
    res$km_med_ucl <- safe_num(sf1_tbl[["0.95UCL"]])
    if (length(levels(g_all)) >= 2) {
      sd_lr <- tryCatch(survival::survdiff(Surv(t_all, e_all) ~ g_all, rho = 0), error = function(e) NULL)
      if (!is.null(sd_lr)) {
        df_lr <- length(levels(g_all)) - 1
        res$logrank_chi2 <- safe_num(sd_lr$chisq)
        res$logrank_df <- df_lr
        res$logrank_p <- safe_num(pchisq(sd_lr$chisq, df = df_lr, lower.tail = FALSE))
      }
    }
  } else if (k == "correlation") {
    x <- num_vec(tc$x); y <- num_vec(tc$y)
    cp <- tryCatch(cor.test(x, y, method = "pearson"), error = function(e) NULL)
    cs <- tryCatch(cor.test(x, y, method = "spearman", exact = FALSE), error = function(e) NULL)
    ck <- tryCatch(cor.test(x, y, method = "kendall", exact = FALSE), error = function(e) NULL)
    if (!is.null(cp)) {
      res$pearson_r <- safe_num(cp$estimate)
      res$pearson_p <- safe_num(cp$p.value)
      res$pearson_ci <- safe_vec(cp$conf.int)
    }
    if (!is.null(cs)) {
      res$spearman_rho <- safe_num(cs$estimate)
      res$spearman_p <- safe_num(cs$p.value)
    }
    if (!is.null(ck)) {
      res$kendall_tau <- safe_num(ck$estimate)
      res$kendall_p <- safe_num(ck$p.value)
    }
  } else if (k == "pca") {
    mat <- do.call(rbind, lapply(tc$matrix, num_vec))
    pr <- prcomp(mat, center = TRUE, scale. = isTRUE(tc$standardize))
    eig <- pr$sdev^2
    res$eigenvalues <- safe_vec(eig)
    res$prop_var <- safe_vec(eig / sum(eig))
    res$scores <- lapply(seq_len(nrow(pr$x)), function(i) safe_vec(pr$x[i, ]))
    res$loadings <- lapply(seq_len(nrow(pr$rotation)), function(i) safe_vec(pr$rotation[i, ]))
  }
  out$cat6[[length(out$cat6) + 1]] <- res
}

# --- Cat 7: Nonlinear Regression via R nls (optional drc fallback) ---
for (tc in inp$cat7) {
  kind7 <- tc$kind
  res <- list(id = tc$id, kind = kind7)
  if (kind7 == "nlreg_4pl") {
    df_nl <- data.frame(x = num_vec(tc$x), y = num_vec(tc$y))
    p0 <- num_vec(tc$init)
    fit <- tryCatch(
      stats::nls(y ~ bottom + (top - bottom) / (1 + 10^((logec50 - x) * hill)),
          data = df_nl,
          start = list(bottom = p0[1], top = p0[2], logec50 = p0[3], hill = p0[4]),
          control = nls.control(maxiter = 500, tol = 1e-10, minFactor = 1e-10, warnOnly = TRUE)),
      error = function(e) NULL
    )
    if (!is.null(fit)) {
      res$params <- safe_vec(coef(fit))
      res$rss <- safe_num(sum(residuals(fit)^2))
    }
  } else if (kind7 == "nlreg_5pl") {
    df_nl <- data.frame(x = num_vec(tc$x), y = num_vec(tc$y))
    p0 <- num_vec(tc$init)
    fit <- tryCatch(
      stats::nls(y ~ bottom + (top - bottom) / ((1 + 10^(((logec50 + log10(2^(1 / sasym) - 1) / hill) - x) * hill))^sasym),
          data = df_nl,
          start = list(bottom = p0[1], top = p0[2], logec50 = p0[3], hill = p0[4], sasym = p0[5]),
          control = nls.control(maxiter = 500, tol = 1e-9, minFactor = 1e-10, warnOnly = TRUE)),
      error = function(e) NULL
    )
    if (!is.null(fit)) {
      res$params <- safe_vec(coef(fit))
      res$rss <- safe_num(sum(residuals(fit)^2))
    }
  } else if (kind7 == "linear_ancova") {
    xs <- unlist(lapply(tc$datasets, function(d) num_vec(d$x)))
    ys <- unlist(lapply(tc$datasets, function(d) num_vec(d$y)))
    gs <- factor(unlist(lapply(seq_along(tc$datasets), function(i) rep(paste0("D", i), length(tc$datasets[[i]]$x)))))
    m1 <- lm(ys ~ xs)
    m2 <- lm(ys ~ xs + gs)
    m3 <- lm(ys ~ xs * gs)
    a_slope <- anova(m2, m3)
    a_int <- anova(m1, m2)
    res$slope_f <- safe_num(a_slope$F[2])
    res$slope_p <- safe_num(a_slope$`Pr(>F)`[2])
    res$intercept_f <- safe_num(a_int$F[2])
    res$intercept_p <- safe_num(a_int$`Pr(>F)`[2])
    res$pooled_slope <- safe_num(coef(m2)[["xs"]])
  } else if (kind7 == "nlreg_mm") {
    df_nl <- data.frame(x = num_vec(tc$x), y = num_vec(tc$y))
    p0 <- num_vec(tc$init)
    fit <- tryCatch(
      stats::nls(y ~ vmax * x / (km + x),
          data = df_nl,
          start = list(vmax = p0[1], km = p0[2]),
          control = nls.control(maxiter = 500, tol = 1e-10, warnOnly = TRUE)),
      error = function(e) NULL
    )
    if (!is.null(fit)) {
      res$params <- safe_vec(coef(fit))
      res$rss <- safe_num(sum(residuals(fit)^2))
    }
  } else if (kind7 == "nlreg_decay1") {
    df_nl <- data.frame(x = num_vec(tc$x), y = num_vec(tc$y))
    p0 <- num_vec(tc$init)
    fit <- tryCatch(
      stats::nls(y ~ plateau + (y0 - plateau) * exp(-rate * x),
          data = df_nl,
          start = list(y0 = p0[1], plateau = p0[2], rate = p0[3]),
          control = nls.control(maxiter = 500, tol = 1e-10, warnOnly = TRUE)),
      error = function(e) NULL
    )
    if (!is.null(fit)) {
      res$params <- safe_vec(coef(fit))
      res$rss <- safe_num(sum(residuals(fit)^2))
    }
  }
  out$cat7[[length(out$cat7) + 1]] <- res
}

cat(toJSON(out, auto_unbox = TRUE, digits = NA, na = "null"))
"""


# ---------------------------------------------------------------------------
# Independent Python Gold-Standard Oracle Math Functions
# ---------------------------------------------------------------------------

def py_dunnett_sf(q: float, n0: int, ns: list[int], df: float, two_sided: bool = True) -> float:
    """Exact Dunnett multivariate-t tail probability 1 - P(max_i |T_i| <= q) via
    piecewise s-space Gauss-Legendre + 80-point Gauss-Hermite quadrature (<1e-14)."""
    q = float(q)
    if q <= 0.0:
        return 1.0
    lams = np.array([n / (n0 + n) for n in ns], dtype=np.float64)
    sl = np.sqrt(lams)[:, None, None]
    sq = np.sqrt(1.0 - lams)[:, None, None]

    gh_x, gh_w = np.polynomial.hermite.hermgauss(200)
    z = np.sqrt(2.0) * gh_x[None, :, None]
    wz = (gh_w / np.sqrt(np.pi))[:, None]

    s_mode = math.sqrt(max(df - 1.0, 0.5))
    s_hi = s_mode + 14.0
    knots = sorted(
        {
            0.0,
            max(0.0, s_mode - 8.0),
            max(0.0, s_mode - 3.0),
            s_mode,
            s_mode + 3.0,
            s_mode + 8.0,
            s_hi,
        }
    )
    gl_x, gl_w = np.polynomial.legendre.leggauss(48)

    total_sf = 0.0
    for a, b in zip(knots[:-1], knots[1:]):
        if b <= a:
            continue
        s = (0.5 * (b - a) * gl_x + 0.5 * (b + a))[None, None, :]
        ws = (0.5 * (b - a) * gl_w) * stats.chi.pdf(s[0, 0, :], df)
        t_scaled = q * s / math.sqrt(df)
        if two_sided:
            hi = special.ndtr((t_scaled + sl * z) / sq)
            lo = special.ndtr((-t_scaled + sl * z) / sq)
            prod = np.prod(np.maximum(hi - lo, 0.0), axis=0)
        else:
            prod = np.prod(special.ndtr((t_scaled + sl * z) / sq), axis=0)
        total_sf += float(np.sum(wz * (1.0 - prod) * ws[None, :]))
    return max(0.0, min(1.0, total_sf))


def py_smm_sf(c: float, m: int, df: float) -> float:
    """Exact Studentized Maximum Modulus survival probability P(max_{1<=i<=m} |Z_i/S| > c)
    via piecewise Gauss-Legendre quadrature in s-space (<1e-14)."""
    c = float(c)
    if c <= 0.0:
        return 1.0
    if not math.isfinite(df) or df > 1e8:
        q = 2.0 * float(special.ndtr(-c))
        return 1.0 if q >= 1.0 else (0.0 if q <= 0.0 else float(-math.expm1(m * math.log1p(-q))))
    s_mode = math.sqrt(max(df - 1.0, 0.5))
    s_hi = s_mode + 14.0
    knots = sorted({0.0, max(0.0, s_mode - 8.0), max(0.0, s_mode - 3.0), s_mode, s_mode + 3.0, s_mode + 8.0, s_hi})
    gl_x, gl_w = np.polynomial.legendre.leggauss(48)
    total = 0.0
    for a, b in zip(knots[:-1], knots[1:]):
        if b <= a:
            continue
        s = 0.5 * (b - a) * gl_x + 0.5 * (b + a)
        ws = 0.5 * (b - a) * gl_w * stats.chi.pdf(s, df)
        q = 2.0 * special.ndtr(-c * s / math.sqrt(df))
        # 1 - (1 - q)^m without cancellation
        inner = np.where(q >= 1.0, 1.0, -np.expm1(m * np.log1p(-np.minimum(q, 1.0 - 1e-16))))
        total += float(np.sum(ws * inner))
    return max(0.0, min(1.0, total))


def py_descriptive(x: np.ndarray, alpha: float = 0.05) -> dict[str, Any]:
    """Exact descriptive statistics oracle."""
    x = np.asarray(x, dtype=np.float64)
    n = len(x)
    mean = float(np.mean(x))
    sd = float(np.std(x, ddof=1)) if n > 1 else 0.0
    sem = sd / math.sqrt(n) if n > 1 else 0.0
    q25, med, q75 = [float(v) for v in np.percentile(x, [25.0, 50.0, 75.0])]
    t_crit = float(stats.t.ppf(1.0 - alpha / 2.0, df=n - 1)) if n > 1 else float("nan")
    ci = [mean - t_crit * sem, mean + t_crit * sem] if n > 1 else [float("nan"), float("nan")]
    cv_pct = (sd / abs(mean)) * 100.0 if mean != 0 else float("nan")
    out: dict[str, Any] = {
        "n": n,
        "mean": mean,
        "sd": sd,
        "sem": sem,
        "median": med,
        "q25": q25,
        "q75": q75,
        "iqr": q75 - q25,
        "min": float(np.min(x)),
        "max": float(np.max(x)),
        "ci": ci,
        "cv_pct": cv_pct,
    }
    if np.all(x > 0):
        lx = np.log(x)
        out["geomean"] = float(math.exp(float(np.mean(lx))))
        out["geosdf"] = float(math.exp(float(np.std(lx, ddof=1)))) if n > 1 else 1.0
    if n >= 3 and sd > 0:
        out["skewness"] = float(stats.skew(x, bias=False))
    if n >= 4 and sd > 0:
        out["kurtosis"] = float(stats.kurtosis(x, bias=False, fisher=True))
    return out


def py_norm_vs_lognorm_aicc(x: np.ndarray) -> dict[str, float]:
    """Normal vs Lognormal exact log-likelihood and AICc comparison (for x > 0, n >= 4)."""
    x = np.asarray(x, dtype=np.float64)
    n = len(x)
    k = 2
    s2_n = float(np.mean((x - np.mean(x)) ** 2))
    ll_n = -0.5 * n * (math.log(2.0 * math.pi) + 1.0 + math.log(max(s2_n, 1e-300)))
    lx = np.log(x)
    s2_l = float(np.mean((lx - np.mean(lx)) ** 2))
    ll_l = -0.5 * n * (math.log(2.0 * math.pi) + 1.0 + math.log(max(s2_l, 1e-300))) - float(np.sum(lx))
    corr = 2.0 * k * (k + 1) / (n - k - 1) if n > k + 1 else float("inf")
    aicc_n = -2.0 * ll_n + 2.0 * k + corr
    aicc_l = -2.0 * ll_l + 2.0 * k + corr
    return {"ll_norm": ll_n, "ll_lognorm": ll_l, "aicc_norm": aicc_n, "aicc_lognorm": aicc_l}


def py_effect_sizes(a: np.ndarray, b: np.ndarray) -> dict[str, float]:
    """Exact Cohen's d (pooled), Hedges' g (exact J and approx J), and rank-biserial r."""
    na, nb = len(a), len(b)
    df = na + nb - 2
    va = float(np.var(a, ddof=1))
    vb = float(np.var(b, ddof=1))
    sp = math.sqrt(((na - 1) * va + (nb - 1) * vb) / df)
    d = (float(np.mean(a)) - float(np.mean(b))) / sp if sp > 0 else 0.0
    j_exact = math.exp(special.gammaln(df / 2.0) - math.log(math.sqrt(df / 2.0)) - special.gammaln((df - 1.0) / 2.0)) if df > 1 else 1.0
    j_approx = 1.0 - 3.0 / (4.0 * df - 1.0) if df > 1 else 1.0
    u_stat = float(stats.mannwhitneyu(a, b, method="asymptotic").statistic)
    r_rb = (2.0 * u_stat) / (na * nb) - 1.0
    return {"cohens_d": d, "hedges_g_exact": d * j_exact, "hedges_g_approx": d * j_approx, "rank_biserial_r": r_rb}


def py_brown_forsythe_oneway(groups: list[np.ndarray]) -> dict[str, float]:
    """Brown-Forsythe (1974) heteroscedastic 1-way ANOVA F-test."""
    ns = np.array([len(g) for g in groups], dtype=np.float64)
    means = np.array([float(np.mean(g)) for g in groups], dtype=np.float64)
    vars_ = np.array([float(np.var(g, ddof=1)) for g in groups], dtype=np.float64)
    N = float(np.sum(ns))
    k = len(groups)
    grand = float(np.sum(ns * means) / N)
    num = float(np.sum(ns * (means - grand) ** 2))
    w = (1.0 - ns / N) * vars_
    den = float(np.sum(w))
    f_val = num / den if den > 0 else float("inf")
    c = w / den if den > 0 else np.zeros_like(w)
    df1 = float(k - 1)
    df2 = float(1.0 / np.sum((c * c) / (ns - 1.0))) if den > 0 else float("nan")
    p_val = float(stats.f.sf(f_val, df1, df2)) if math.isfinite(f_val) and math.isfinite(df2) else 0.0
    return {"f": f_val, "df1": df1, "df2": df2, "p": p_val}


def py_twoway_type3(y: list[float], A: list[str], B: list[str]) -> dict[str, float]:
    """Pure NumPy/SciPy exact Type III 2-way ANOVA using sum-to-zero (contr.sum) coding
    and QR projection — matches car::Anova(..., type=3) and Prism with zero statsmodels dep."""
    yv = np.asarray(y, dtype=np.float64)
    N = len(yv)
    lvA = sorted(set(A))
    lvB = sorted(set(B))
    nA, nB = len(lvA), len(lvB)
    idxA = np.array([lvA.index(v) for v in A])
    idxB = np.array([lvB.index(v) for v in B])

    # contr.sum basis: last level gets -1 across all columns
    XA = np.zeros((N, nA - 1), dtype=np.float64)
    for j in range(nA - 1):
        XA[idxA == j, j] = 1.0
        XA[idxA == nA - 1, j] = -1.0
    XB = np.zeros((N, nB - 1), dtype=np.float64)
    for j in range(nB - 1):
        XB[idxB == j, j] = 1.0
        XB[idxB == nB - 1, j] = -1.0
    XAB_cols = [XA[:, i] * XB[:, j] for i in range(nA - 1) for j in range(nB - 1)]
    XAB = np.column_stack(XAB_cols) if XAB_cols else np.zeros((N, 0), dtype=np.float64)
    X_full = np.column_stack([np.ones((N, 1), dtype=np.float64), XA, XB, XAB])

    def rss_of(X: np.ndarray) -> float:
        q, _ = np.linalg.qr(X, mode="reduced")
        proj = q @ (q.T @ yv)
        r = yv - proj
        return float(r @ r)

    rss_full = rss_of(X_full)
    df_err = N - X_full.shape[1]
    ms_err = rss_full / df_err

    cA = list(range(1, 1 + (nA - 1)))
    cB = list(range(1 + (nA - 1), 1 + (nA - 1) + (nB - 1)))
    cAB = list(range(1 + (nA - 1) + (nB - 1), X_full.shape[1]))

    def term_stats(drop_cols: list[int]) -> tuple[float, int, float, float]:
        keep = [i for i in range(X_full.shape[1]) if i not in drop_cols]
        ss = max(0.0, rss_of(X_full[:, keep]) - rss_full)
        df = len(drop_cols)
        f_val = (ss / df) / ms_err if ms_err > 0 else float("inf")
        p_val = float(stats.f.sf(f_val, df, df_err)) if math.isfinite(f_val) else 0.0
        return ss, df, f_val, p_val

    ss_A, df_A, f_A, p_A = term_stats(cA)
    ss_B, df_B, f_B, p_B = term_stats(cB)
    ss_AB, df_AB, f_AB, p_AB = term_stats(cAB)
    return {
        "ss_A": ss_A, "df_A": float(df_A), "f_A": f_A, "p_A": p_A,
        "ss_B": ss_B, "df_B": float(df_B), "f_B": f_B, "p_B": p_B,
        "ss_AB": ss_AB, "df_AB": float(df_AB), "f_AB": f_AB, "p_AB": p_AB,
        "ss_err": rss_full, "df_err": float(df_err),
    }


def py_posthoc_all(groups: list[np.ndarray], alpha: float = 0.05) -> dict[str, Any]:
    """Exact Python oracles for all 9 post-hoc methods: Tukey HSD, Dunnett, Games-Howell,
    Dunnett T3, Dunn's, plus pooled pairwise t-tests with Bonferroni/Sidak/Holm-Sidak/BH/BKY."""
    k = len(groups)
    ns = [len(g) for g in groups]
    means = [float(np.mean(g)) for g in groups]
    vars_ = [float(np.var(g, ddof=1)) for g in groups]
    N = sum(ns)
    df_w = N - k
    ss_w = sum((ns[i] - 1) * vars_[i] for i in range(k))
    ms_w = ss_w / df_w
    m_pairs = k * (k - 1) // 2

    # Tukey HSD, Games-Howell, Dunnett T3, and pooled raw pairwise p-values
    tukey, games_howell, dunnett_t3 = [], [], []
    raw_pvals, pair_ids = [], []
    q_crit_tk = float(stats.studentized_range.ppf(1.0 - alpha, k, df_w))

    for i in range(k):
        for j in range(i + 1, k):
            diff = means[i] - means[j]
            pair_ids.append((i, j))
            # Pooled SE
            se_pool = math.sqrt(ms_w * (1.0 / ns[i] + 1.0 / ns[j]))
            t_pool = abs(diff) / se_pool if se_pool > 0 else float("inf")
            raw_pvals.append(float(2.0 * stats.t.sf(t_pool, df_w)) if math.isfinite(t_pool) else 0.0)

            # Tukey HSD (q = |diff| / sqrt(MS_w/2 * (1/n_i + 1/n_j)))
            se_tk = math.sqrt(0.5 * ms_w * (1.0 / ns[i] + 1.0 / ns[j]))
            q_tk = abs(diff) / se_tk if se_tk > 0 else float("inf")
            p_tk = float(stats.studentized_range.sf(q_tk, k, df_w)) if math.isfinite(q_tk) else 0.0
            half_tk = q_crit_tk * se_tk
            tukey.append({"i": i, "j": j, "diff": diff, "q": q_tk, "p_adj": p_tk, "ci": [diff - half_tk, diff + half_tk]})

            # Welch-Satterthwaite terms for Games-Howell & Dunnett T3
            vi = vars_[i] / ns[i]
            vj = vars_[j] / ns[j]
            df_w_ij = ((vi + vj) ** 2) / ((vi ** 2) / (ns[i] - 1) + (vj ** 2) / (ns[j] - 1)) if (vi + vj) > 0 else float(ns[i] + ns[j] - 2)
            se_gh = math.sqrt(0.5 * (vi + vj))
            q_gh = abs(diff) / se_gh if se_gh > 0 else float("inf")
            p_gh = float(stats.studentized_range.sf(q_gh, k, df_w_ij)) if math.isfinite(q_gh) else 0.0
            q_crit_gh = float(stats.studentized_range.ppf(1.0 - alpha, k, df_w_ij))
            half_gh = q_crit_gh * se_gh
            games_howell.append({"i": i, "j": j, "diff": diff, "q": q_gh, "df": df_w_ij, "p_adj": p_gh, "ci": [diff - half_gh, diff + half_gh]})

            se_t3 = math.sqrt(vi + vj)
            t_t3 = abs(diff) / se_t3 if se_t3 > 0 else float("inf")
            p_t3 = py_smm_sf(t_t3, m_pairs, df_w_ij) if math.isfinite(t_t3) else 0.0
            dunnett_t3.append({"i": i, "j": j, "diff": diff, "t": t_t3, "df": df_w_ij, "p_adj": p_t3})

    # Dunnett vs control (group 0)
    dunnett = []
    trt_ns = ns[1:]
    for j in range(1, k):
        diff = means[j] - means[0]
        se = math.sqrt(ms_w * (1.0 / ns[j] + 1.0 / ns[0]))
        t_val = diff / se if se > 0 else float("inf")
        p_adj = py_dunnett_sf(abs(t_val), ns[0], trt_ns, df_w, two_sided=True) if math.isfinite(t_val) else 0.0
        dunnett.append({"i": j, "ctrl": 0, "diff": diff, "t": t_val, "p_adj": p_adj})

    # Dunn's test (post-Kruskal-Wallis, tie-adjusted, all adjustments)
    all_vals = np.concatenate(groups)
    ranks = stats.rankdata(all_vals, method="average")
    _, counts = np.unique(all_vals, return_counts=True)
    tie_corr = float(np.sum(counts ** 3 - counts) / (12.0 * (N - 1.0))) if N > 1 else 0.0
    sigma2 = N * (N + 1.0) / 12.0 - tie_corr
    mean_ranks = []
    offset = 0
    for n_i in ns:
        mean_ranks.append(float(np.mean(ranks[offset : offset + n_i])))
        offset += n_i
    dunn = []
    dunn_raw_p = []
    for i in range(k):
        for j in range(i + 1, k):
            se_d = math.sqrt(max(0.0, sigma2 * (1.0 / ns[i] + 1.0 / ns[j])))
            z_d = (mean_ranks[i] - mean_ranks[j]) / se_d if se_d > 0 else 0.0
            p_raw = float(2.0 * stats.norm.sf(abs(z_d)))
            dunn_raw_p.append(p_raw)
            dunn.append({"i": i, "j": j, "rank_diff": mean_ranks[i] - mean_ranks[j], "z": z_d, "p_raw": p_raw, "p_bonf": min(1.0, p_raw * m_pairs)})

    dunn_padj = py_padjust_all(dunn_raw_p, q=alpha)
    for idx_d, d_item in enumerate(dunn):
        d_item["p_sidak"] = dunn_padj["sidak"][idx_d]
        d_item["p_bh"] = dunn_padj["bh"][idx_d]
    # Holm step-down for Dunn
    d_order = np.argsort(dunn_raw_p)
    d_holm = [0.0] * len(dunn_raw_p)
    rmax = 0.0
    for pos, idx_d in enumerate(d_order):
        rmax = max(rmax, min(1.0, (len(dunn_raw_p) - pos) * dunn_raw_p[idx_d]))
        d_holm[idx_d] = rmax
    for idx_d, d_item in enumerate(dunn):
        d_item["p_holm"] = d_holm[idx_d]

    padj = py_padjust_all(raw_pvals, q=alpha)
    return {
        "pairs": pair_ids,
        "tukey": tukey,
        "dunnett": dunnett,
        "games_howell": games_howell,
        "dunnett_t3": dunnett_t3,
        "dunn": dunn,
        "raw_pvals": raw_pvals,
        "padj": padj,
    }


def py_dunn_friedman(mat: np.ndarray) -> list[dict[str, Any]]:
    """Exact tie-adjusted Dunn's post-hoc for Friedman repeated-measures designs."""
    n_subj, k = mat.shape
    rank_sums = np.zeros(k, dtype=np.float64)
    tie_sum = 0.0
    for i in range(n_subj):
        row = mat[i]
        r = stats.rankdata(row, method="average")
        rank_sums += r
        _, cnts = np.unique(row, return_counts=True)
        tie_sum += float(np.sum(cnts ** 3 - cnts))
    se = math.sqrt(max(0.0, (n_subj * k * (k + 1.0) - tie_sum / (k - 1.0)) / 6.0))
    m_pairs = k * (k - 1) // 2
    out = []
    for i in range(k):
        for j in range(i + 1, k):
            z = float((rank_sums[i] - rank_sums[j]) / se) if se > 0 else 0.0
            p_raw = float(2.0 * stats.norm.sf(abs(z)))
            out.append({"i": i, "j": j, "z": z, "p_raw": p_raw, "p_bonf": min(1.0, p_raw * m_pairs)})
    return out


def py_deming(x: np.ndarray, y: np.ndarray, lam: float = 1.0, alpha: float = 0.05) -> dict[str, Any]:
    """Exact closed-form Deming Type II linear regression + Linnet leave-one-out jackknife SE & CI."""
    x = np.asarray(x, dtype=np.float64)
    y = np.asarray(y, dtype=np.float64)
    n = len(x)

    def core(xv: np.ndarray, yv: np.ndarray) -> tuple[float, float]:
        mx, my = float(np.mean(xv)), float(np.mean(yv))
        sxx = float(np.var(xv, ddof=1))
        syy = float(np.var(yv, ddof=1))
        sxy = float(np.cov(xv, yv, ddof=1)[0, 1])
        diff = syy - lam * sxx
        slope = (diff + math.sqrt(diff * diff + 4.0 * lam * sxy * sxy)) / (2.0 * sxy) if sxy != 0 else 0.0
        return slope, my - slope * mx

    slope, intercept = core(x, y)
    j_slopes = np.empty(n, dtype=np.float64)
    j_ints = np.empty(n, dtype=np.float64)
    mask = np.ones(n, dtype=bool)
    for leave in range(n):
        mask[leave] = False
        j_slopes[leave], j_ints[leave] = core(x[mask], y[mask])
        mask[leave] = True
    fac = (n - 1.0) / n
    slope_se = math.sqrt(max(0.0, fac * float(np.sum((j_slopes - np.mean(j_slopes)) ** 2))))
    int_se = math.sqrt(max(0.0, fac * float(np.sum((j_ints - np.mean(j_ints)) ** 2))))
    t_crit = float(stats.t.ppf(1.0 - alpha / 2.0, df=n - 2))
    return {
        "slope": slope,
        "intercept": intercept,
        "slope_se": slope_se,
        "intercept_se": int_se,
        "slope_ci": [slope - t_crit * slope_se, slope + t_crit * slope_se],
        "intercept_ci": [intercept - t_crit * int_se, intercept + t_crit * int_se],
    }


def py_passing_bablok(x: np.ndarray, y: np.ndarray, alpha: float = 0.05) -> dict[str, Any]:
    """Exact Passing-Bablok (1983) nonparametric regression slope, intercept, and 95% CIs."""
    pts = sorted(zip(np.asarray(x, dtype=np.float64).tolist(), np.asarray(y, dtype=np.float64).tolist()))
    n = len(pts)
    slopes = []
    k_neg = 0
    for i in range(n):
        xi, yi = pts[i]
        for j in range(i + 1, n):
            dx = pts[j][0] - xi
            dy = pts[j][1] - yi
            if dx == 0.0 and dy == 0.0:
                continue
            if dx == 0.0:
                s = float("inf") if dy > 0 else float("-inf")
            else:
                s = dy / dx
            if s == -1.0:
                continue
            if s < -1.0:
                k_neg += 1
            slopes.append(s)
    slopes.sort()
    m = len(slopes)
    if m % 2 == 1:
        slope = slopes[(m - 1) // 2 + k_neg]
    else:
        idx = m // 2 - 1 + k_neg
        slope = 0.5 * (slopes[idx] + slopes[idx + 1])
    xv = np.asarray(x, dtype=np.float64)
    yv = np.asarray(y, dtype=np.float64)
    intercept = float(np.median(yv - slope * xv))
    z_crit = float(stats.norm.ppf(1.0 - alpha / 2.0))
    c_gamma = z_crit * math.sqrt(n * (n - 1) * (2 * n + 5) / 18.0)
    m1 = int(math.floor((m - c_gamma) / 2.0 + 0.5))
    m2 = m - m1 + 1
    idx_lo = m1 + k_neg - 1
    idx_hi = m2 + k_neg - 1
    s_lo = slopes[idx_lo] if (0 <= idx_lo < m and math.isfinite(slopes[idx_lo])) else None
    s_hi = slopes[idx_hi] if (0 <= idx_hi < m and math.isfinite(slopes[idx_hi])) else None
    if s_lo is not None and s_hi is not None:
        a1 = float(np.median(yv - s_hi * xv))
        a2 = float(np.median(yv - s_lo * xv))
        int_ci: list[float | None] = [min(a1, a2), max(a1, a2)]
    else:
        int_ci = [None, None]
    return {"slope": float(slope), "intercept": intercept, "slope_ci": [s_lo, s_hi], "intercept_ci": int_ci}


def py_global_4pl(x: np.ndarray, y1: np.ndarray, y2: np.ndarray) -> dict[str, Any]:
    """Global shared-parameter 4PL fit (shared Bottom, Top, Hill; separate LogEC50_1, LogEC50_2)."""
    def resid(p: np.ndarray) -> np.ndarray:
        bot, top, hill, ec1, ec2 = p
        f1 = bot + (top - bot) / (1.0 + 10.0 ** ((ec1 - x) * hill))
        f2 = bot + (top - bot) / (1.0 + 10.0 ** ((ec2 - x) * hill))
        return np.concatenate([f1 - y1, f2 - y2])

    p0 = np.array([min(float(np.min(y1)), float(np.min(y2))), max(float(np.max(y1)), float(np.max(y2))), 1.0, float(np.median(x)) - 0.5, float(np.median(x)) + 0.5])
    res = optimize.least_squares(resid, p0, method="lm", xtol=1e-13, ftol=1e-13, gtol=1e-13, max_nfev=10000)
    return {"params": res.x.tolist(), "rss": float(np.sum(res.fun ** 2))}


def py_anderson_darling(x: np.ndarray) -> tuple[float, float]:
    """Anderson-Darling A^2 and Stephens (1986) modified A*^2 p-value."""
    n = len(x)
    a2 = float(stats.anderson(x, dist="norm").statistic)
    a2_star = a2 * (1.0 + 0.75 / n + 2.25 / (n * n))
    if a2_star >= 0.6:
        p = math.exp(1.2937 - 5.709 * a2_star + 0.0186 * a2_star * a2_star)
    elif a2_star >= 0.34:
        p = math.exp(0.9177 - 4.279 * a2_star - 1.38 * a2_star * a2_star)
    elif a2_star > 0.2:
        p = 1.0 - math.exp(-8.318 + 42.796 * a2_star - 59.938 * a2_star * a2_star)
    else:
        p = 1.0 - math.exp(-13.436 + 101.14 * a2_star - 223.73 * a2_star * a2_star)
    return a2, max(0.0, min(1.0, p))


def py_grubbs(x: np.ndarray, alpha: float = 0.05) -> dict[str, Any]:
    n = len(x)
    mean = float(np.mean(x))
    sd = float(np.std(x, ddof=1))
    if sd == 0.0 or n < 3:
        return {"g": 0.0, "idx": -1, "p": 1.0, "is_outlier": False}
    abs_dev = np.abs(x - mean)
    idx = int(np.argmax(abs_dev))
    g = float(abs_dev[idx] / sd)
    t_crit = float(stats.t.ppf(1.0 - alpha / (2.0 * n), df=n - 2))
    g_crit = ((n - 1.0) / math.sqrt(n)) * math.sqrt(t_crit * t_crit / (n - 2.0 + t_crit * t_crit))
    # Exact two-sided p-value inversion
    denom = max(1e-300, (n - 1.0) ** 2 / n - g * g)
    t_obs = math.sqrt(max(0.0, (n - 2.0) * g * g / denom))
    p = min(1.0, 2.0 * n * float(stats.t.sf(t_obs, df=n - 2)))
    return {"g": g, "g_crit": g_crit, "idx": idx, "p": p, "is_outlier": g > g_crit}


def py_rout_1d(x: np.ndarray, q_percent: float = 1.0) -> dict[str, Any]:
    """Motulsky & Brown (2006) ROUT outlier detection for 1D location (K=1)."""
    x = np.asarray(x, dtype=np.float64)
    n = len(x)
    if n < 3:
        return {"location": float(np.median(x)), "rsdr": 0.0, "outlier_indices": []}
    med = float(np.median(x))
    mad = float(np.median(np.abs(x - med)))
    scale = mad / 0.6744897501960817 if mad > 0 else float(np.std(x, ddof=1))
    if scale == 0.0:
        return {"location": med, "rsdr": 0.0, "outlier_indices": []}

    # Minimize Lorentzian loss sum(log(1 + ((x - mu)/scale)^2))
    def loss(mu_arr: np.ndarray) -> float:
        r = (x - mu_arr[0]) / scale
        return float(np.sum(np.log1p(r * r)))

    res = optimize.minimize(loss, x0=[med], method="BFGS", options={"gtol": 1e-12})
    loc = float(res.x[0])
    abs_res = np.abs(x - loc)
    # 68.268949% percentile of |residuals| * N / (N - K)
    p68 = float(np.percentile(abs_res, 68.26894921370858))
    rsdr = p68 * (n / (n - 1.0))
    if rsdr <= 1e-15:
        return {"location": loc, "rsdr": rsdr, "outlier_indices": []}

    # Sort descending by |r|, evaluate p-values in upper 30% (Motulsky & Brown 2006)
    order = np.argsort(abs_res)  # ascending
    t_vals = abs_res[order] / rsdr
    p_vals = 2.0 * stats.t.sf(t_vals, df=n - 1)
    q = q_percent / 100.0
    # BH step-up starting from top 30% (rank i from floor(0.7*n) to n-1)
    start_idx = max(0, int(math.floor(0.7 * n)))
    first_outlier_pos = None
    for pos in range(n - 1, start_idx - 1, -1):
        rank_from_top = n - pos  # 1 for largest
        alpha_i = q * rank_from_top / n
        if p_vals[pos] <= alpha_i:
            first_outlier_pos = pos
    if first_outlier_pos is None:
        outliers: list[int] = []
    else:
        outliers = sorted(int(order[k]) for k in range(first_outlier_pos, n))
    return {"location": loc, "rsdr": rsdr, "outlier_indices": outliers}


def py_rm_oneway_sphericity(mat: np.ndarray) -> dict[str, float]:
    """Exact 1-way RM-ANOVA with Geisser-Greenhouse and Huynh-Feldt epsilon."""
    n, k = mat.shape
    grand = float(np.mean(mat))
    subj_means = np.mean(mat, axis=1)
    cond_means = np.mean(mat, axis=0)
    ss_cond = float(n * np.sum((cond_means - grand) ** 2))
    ss_subj = float(k * np.sum((subj_means - grand) ** 2))
    ss_tot = float(np.sum((mat - grand) ** 2))
    ss_err = max(0.0, ss_tot - ss_cond - ss_subj)
    df1 = k - 1
    df2 = (n - 1) * (k - 1)
    f_val = (ss_cond / df1) / (ss_err / df2) if ss_err > 0 else float("inf")
    p_val = float(stats.f.sf(f_val, df1, df2)) if math.isfinite(f_val) else 0.0

    # Orthonormal Helmert contrast matrix C ((k-1) x k)
    S = np.cov(mat, rowvar=False, ddof=1)
    C = np.zeros((k - 1, k), dtype=np.float64)
    for i in range(k - 1):
        C[i, : i + 1] = 1.0
        C[i, i + 1] = -(i + 1.0)
        C[i] /= np.linalg.norm(C[i])
    CSC = C @ S @ C.T
    tr = float(np.trace(CSC))
    tr2 = float(np.sum(CSC * CSC))
    gg_eps = (tr * tr) / ((k - 1) * tr2) if tr2 > 0 else 1.0
    gg_eps = max(1.0 / (k - 1), min(1.0, gg_eps))
    hf_num = n * (k - 1) * gg_eps - 2.0
    hf_den = (k - 1) * (n - 1 - (k - 1) * gg_eps)
    hf_eps = (hf_num / hf_den) if hf_den > 0 else 1.0
    hf_eps = max(gg_eps, min(1.0, hf_eps))
    gg_p = float(stats.f.sf(f_val, df1 * gg_eps, df2 * gg_eps)) if math.isfinite(f_val) else 0.0
    hf_p = float(stats.f.sf(f_val, df1 * hf_eps, df2 * hf_eps)) if math.isfinite(f_val) else 0.0
    return {
        "ss_cond": ss_cond,
        "ss_err": ss_err,
        "df1": float(df1),
        "df2": float(df2),
        "f": f_val,
        "p": p_val,
        "gg_eps": gg_eps,
        "gg_p": gg_p,
        "hf_eps": hf_eps,
        "hf_p": hf_p,
    }


def py_padjust_all(pvals: list[float], q: float = 0.05) -> dict[str, list[float]]:
    """Exact Bonferroni, Sidak, Holm-Sidak, BH FDR, and BKY 2-stage adaptive FDR."""
    p = np.asarray(pvals, dtype=np.float64)
    m = len(p)
    bonf = np.minimum(1.0, p * m)
    sidak = 1.0 - (1.0 - p) ** m

    # Holm-Sidak step-down
    order = np.argsort(p)
    hs_sorted = np.empty(m, dtype=np.float64)
    running_max = 0.0
    for i, idx in enumerate(order):
        val = 1.0 - (1.0 - p[idx]) ** (m - i)
        running_max = max(running_max, val)
        hs_sorted[idx] = min(1.0, running_max)

    # BH step-up q-values
    bh = stats.false_discovery_control(p, method="bh")

    # Benjamini-Krieger-Yekutieli (2006) 2-stage adaptive q-values:
    # Stage 1: run BH at q' = q/(1+q) to estimate r1; m0_hat = m - r1;
    # exact q-values: for each threshold q*, solve q* = bh_i * (m0(q*)/m) * (1 + q*)
    # Also compute statsmodels tsbh rejection for cross-check when available
    bky_q = np.empty(m, dtype=np.float64)
    # Standard two-stage q-value using fixed stage-1 at q' = q/(1+q):
    q_prime = q / (1.0 + q)
    bh_order = np.argsort(p)
    r1 = 0
    for rank_0, idx in enumerate(bh_order):
        if p[idx] <= (rank_0 + 1) / m * q_prime:
            r1 = rank_0 + 1
    m0_hat = m - r1
    # Stage-2 BH q-values scaled by (m0_hat / m) * (1 + q); per BKY (2006) Def. 6
    # and statsmodels fdr_tsbky, when r1 == m (m0_hat == 0) stop after Stage 1 and
    # return min(1.0, bh * (1 + q)).
    bky_stage2 = (
        np.minimum(1.0, bh * (m0_hat / m) * (1.0 + q))
        if m0_hat > 0
        else np.minimum(1.0, bh * (1.0 + q))
    )
    bky_q[:] = bky_stage2

    out: dict[str, Any] = {
        "bonferroni": bonf.tolist(),
        "sidak": sidak.tolist(),
        "holm_sidak": hs_sorted.tolist(),
        "bh": bh.tolist(),
        "bky_stage2": bky_q.tolist(),
    }
    if HAS_STATSMODELS:
        out["sm_sidak"] = sm_multipletests(p, method="sidak")[1].tolist()
        out["sm_holm_sidak"] = sm_multipletests(p, method="holm-sidak")[1].tolist()
        out["sm_bh"] = sm_multipletests(p, method="fdr_bh")[1].tolist()
        out["sm_bky_reject"] = sm_multipletests(p, alpha=q, method="fdr_tsbky")[0].tolist()
    return out


def py_baptista_pike_or_ci(a: int, b: int, c: int, d: int, alpha: float = 0.05) -> tuple[float, float]:
    """Exact Baptista-Pike (1977) conditional two-sided OR CI via Fisher noncentral
    hypergeometric tail inversion in log-space."""
    n1 = a + b
    n2 = c + d
    m1 = a + c
    lo_k = max(0, m1 - n2)
    hi_k = min(n1, m1)
    ks = np.arange(lo_k, hi_k + 1, dtype=np.float64)
    log_comb = (
        special.gammaln(n1 + 1)
        - special.gammaln(ks + 1)
        - special.gammaln(n1 - ks + 1)
        + special.gammaln(n2 + 1)
        - special.gammaln(m1 - ks + 1)
        - special.gammaln(n2 - (m1 - ks) + 1)
    )
    a_idx = a - lo_k

    def two_sided_p(log_psi: float) -> float:
        lw = log_comb + ks * log_psi
        lw -= np.max(lw)
        probs = np.exp(lw)
        probs /= np.sum(probs)
        p_obs = probs[a_idx]
        return float(np.sum(probs[probs <= p_obs * (1.0 + 1e-12)]))

    # Lower bound: 0 if a == lo_k
    if a == lo_k:
        ci_lo = 0.0
    else:
        or_hat = (a * d) / (b * c) if (b > 0 and c > 0) else 1.0
        hi_lp = math.log(max(or_hat, 1e-12))
        lo_lp = hi_lp - 1.0
        while two_sided_p(lo_lp) > alpha and lo_lp > -60.0:
            lo_lp -= 2.0
        if two_sided_p(lo_lp) > alpha:
            ci_lo = 0.0
        else:
            # Bisection (safe even with tiny BP discontinuities)
            for _ in range(80):
                mid = 0.5 * (lo_lp + hi_lp)
                if two_sided_p(mid) < alpha:
                    lo_lp = mid
                else:
                    hi_lp = mid
            ci_lo = math.exp(0.5 * (lo_lp + hi_lp))

    # Upper bound: inf if a == hi_k
    if a == hi_k:
        ci_hi = float("inf")
    else:
        or_hat = (a * d) / (b * c) if (b > 0 and c > 0) else 1.0
        lo_lp = math.log(max(or_hat, 1e-12))
        hi_lp = lo_lp + 1.0
        while two_sided_p(hi_lp) > alpha and hi_lp < 60.0:
            hi_lp += 2.0
        if two_sided_p(hi_lp) > alpha:
            ci_hi = float("inf")
        else:
            for _ in range(80):
                mid = 0.5 * (lo_lp + hi_lp)
                if two_sided_p(mid) < alpha:
                    hi_lp = mid
                else:
                    lo_lp = mid
            ci_hi = math.exp(0.5 * (lo_lp + hi_lp))

    return ci_lo, ci_hi


def py_contingency_2x2(a: int, b: int, c: int, d: int, alpha: float = 0.05) -> dict[str, Any]:
    """Exact 2x2 OR (Woolf + Baptista-Pike CI) and RR (Katz log CI)."""
    z = float(stats.norm.ppf(1.0 - alpha / 2.0))
    or_val = (a * d) / (b * c) if (b > 0 and c > 0) else (float("inf") if (a > 0 and d > 0) else 0.0)
    if a > 0 and b > 0 and c > 0 and d > 0:
        se_log_or = math.sqrt(1.0 / a + 1.0 / b + 1.0 / c + 1.0 / d)
        woolf = [math.exp(math.log(or_val) - z * se_log_or), math.exp(math.log(or_val) + z * se_log_or)]
    else:
        woolf = [float("nan"), float("nan")]
    bp_lo, bp_hi = py_baptista_pike_or_ci(a, b, c, d, alpha=alpha)
    r1 = a / (a + b) if (a + b) > 0 else float("nan")
    r2 = c / (c + d) if (c + d) > 0 else float("nan")
    rr_val = r1 / r2 if (r2 > 0) else (float("inf") if r1 > 0 else float("nan"))
    if a > 0 and c > 0 and (a + b) > 0 and (c + d) > 0:
        se_log_rr = math.sqrt(b / (a * (a + b)) + d / (c * (c + d)))
        rr_ci = [math.exp(math.log(rr_val) - z * se_log_rr), math.exp(math.log(rr_val) + z * se_log_rr)]
    else:
        rr_ci = [float("nan"), float("nan")]
    return {"or": or_val, "woolf_ci": woolf, "bp_ci": [bp_lo, bp_hi], "rr": rr_val, "rr_ci": rr_ci}


def py_delong_roc(labels: np.ndarray, scores1: np.ndarray, scores2: np.ndarray | None = None) -> dict[str, float]:
    """Exact DeLong (1988) / Sun & Xu (2014) ROC AUC, SE, Hanley-McNeil SE, Youden J, and paired 2-curve test."""
    pos_mask = labels == 1
    neg_mask = labels == 0
    m = int(np.sum(pos_mask))
    n = int(np.sum(neg_mask))

    def placements(scores: np.ndarray) -> tuple[float, np.ndarray, np.ndarray, float]:
        x = scores[pos_mask][:, None]  # (m, 1)
        y = scores[neg_mask][None, :]  # (1, n)
        psi = (x > y).astype(np.float64) + 0.5 * (x == y).astype(np.float64)
        v10 = np.mean(psi, axis=1)
        v01 = np.mean(psi, axis=0)
        auc = float(np.mean(v10))
        s10 = float(np.var(v10, ddof=1)) if m > 1 else 0.0
        s01 = float(np.var(v01, ddof=1)) if n > 1 else 0.0
        var = s10 / m + s01 / n
        return auc, v10, v01, var

    auc1, v10_1, v01_1, var1 = placements(scores1)
    q1 = auc1 / (2.0 - auc1)
    q2 = (2.0 * auc1 * auc1) / (1.0 + auc1)
    hm_se1 = math.sqrt(max(0.0, (auc1 * (1.0 - auc1) + (m - 1) * (q1 - auc1 * auc1) + (n - 1) * (q2 - auc1 * auc1)) / (m * n)))
    # Best Youden J over unique thresholds
    uniq_s = np.unique(scores1)
    best_j = -1.0
    for thr in uniq_s:
        sens = float(np.mean(scores1[pos_mask] >= thr))
        spec = float(np.mean(scores1[neg_mask] < thr))
        j_val = sens + spec - 1.0
        if j_val > best_j:
            best_j = j_val
    out = {"auc1": auc1, "delong_se1": math.sqrt(max(0.0, var1)), "hm_se1": hm_se1, "youden_j1": best_j}
    if scores2 is not None:
        auc2, v10_2, v01_2, var2 = placements(scores2)
        cov10 = float(np.cov(v10_1, v10_2, ddof=1)[0, 1]) if m > 1 else 0.0
        cov01 = float(np.cov(v01_1, v01_2, ddof=1)[0, 1]) if n > 1 else 0.0
        cov12 = cov10 / m + cov01 / n
        var_diff = max(0.0, var1 + var2 - 2.0 * cov12)
        z = (auc1 - auc2) / math.sqrt(var_diff) if var_diff > 0 else 0.0
        p = float(2.0 * stats.norm.sf(abs(z)))
        out.update(
            {
                "auc2": auc2,
                "delong_se2": math.sqrt(max(0.0, var2)),
                "delong_paired_z": z,
                "delong_paired_p": p,
            }
        )
    return out


def py_wilson_ci(k: int, n: int, alpha: float = 0.05) -> tuple[float, float, float]:
    if n <= 0:
        return float("nan"), float("nan"), float("nan")
    p = k / n
    z = float(stats.norm.ppf(1.0 - alpha / 2.0))
    z2 = z * z
    denom = 1.0 + z2 / n
    center = (p + z2 / (2.0 * n)) / denom
    half = (z / denom) * math.sqrt((p * (1.0 - p)) / n + z2 / (4.0 * n * n))
    return p, max(0.0, center - half), min(1.0, center + half)


def py_delong_unpaired(
    labels_a: np.ndarray, scores_a: np.ndarray, labels_b: np.ndarray, scores_b: np.ndarray
) -> dict[str, float]:
    """Exact unpaired 2-curve DeLong test on independent cohorts."""
    da = py_delong_roc(labels_a, scores_a)
    db = py_delong_roc(labels_b, scores_b)
    se_diff = math.sqrt(da["delong_se1"] ** 2 + db["delong_se1"] ** 2)
    z = (da["auc1"] - db["auc1"]) / se_diff if se_diff > 0 else 0.0
    p = float(2.0 * stats.norm.sf(abs(z)))
    return {"auc_a": da["auc1"], "auc_b": db["auc1"], "z": z, "p": p}


def py_survival_km_and_tests(
    times: np.ndarray, events: np.ndarray, groups: list[str]
) -> dict[str, Any]:
    """Exact Kaplan-Meier (Greenwood SE, log-log 95% CI), Log-rank (Mantel-Cox),
    and Gehan-Breslow-Wilcoxon tests (plus Lifelines cross-check when installed)."""
    uniq_groups = list(dict.fromkeys(groups))
    g_arr = np.array(groups)

    # KM on first group
    m1 = g_arr == uniq_groups[0]
    t1 = times[m1]
    e1 = events[m1]
    uniq_t = np.sort(np.unique(t1))
    s = 1.0
    gw_sum = 0.0
    z95 = float(stats.norm.ppf(0.975))
    km_t, km_n, km_d, km_s, km_se, km_lo, km_hi = [], [], [], [], [], [], []
    for ut in uniq_t:
        n_risk = int(np.sum(t1 >= ut))
        d_ev = int(np.sum((t1 == ut) & (e1 == 1)))
        if d_ev > 0:
            s *= (n_risk - d_ev) / n_risk
            if n_risk > d_ev:
                gw_sum += d_ev / (n_risk * (n_risk - d_ev))
            else:
                gw_sum = float("inf")
        se = s * math.sqrt(gw_sum) if (s > 0 and math.isfinite(gw_sum)) else (0.0 if s == 1.0 else float("nan"))
        if 0.0 < s < 1.0 and math.isfinite(gw_sum) and gw_sum > 0:
            se_log_s = math.sqrt(gw_sum)
            se_ll = se_log_s / abs(math.log(s))
            lo = s ** math.exp(z95 * se_ll)
            hi = s ** math.exp(-z95 * se_ll)
        elif s == 1.0:
            lo, hi = 1.0, 1.0
        else:
            lo, hi = float("nan"), float("nan")
        km_t.append(float(ut))
        km_n.append(n_risk)
        km_d.append(d_ev)
        km_s.append(s)
        km_se.append(se)
        km_lo.append(lo)
        km_hi.append(hi)

    # Exact median survival (R survival::survfit midpoint rule) & Brookmeyer-Crowley 95% CI
    km_median: float | None = None
    for idx_m, sv_m in enumerate(km_s):
        if abs(sv_m - 0.5) <= 1e-14:
            next_t = None
            for j_m in range(idx_m + 1, len(km_s)):
                if km_s[j_m] < 0.5 - 1e-14:
                    next_t = km_t[j_m]
                    break
            km_median = 0.5 * (km_t[idx_m] + next_t) if next_t is not None else km_t[idx_m]
            break
        if sv_m < 0.5:
            km_median = km_t[idx_m]
            break

    km_med_lcl: float | None = None
    km_med_ucl: float | None = None
    for idx_m in range(len(km_t)):
        if km_s[idx_m] <= 0.0:
            continue
        if km_med_lcl is None and math.isfinite(km_lo[idx_m]) and km_lo[idx_m] <= 0.5 + 1e-14:
            km_med_lcl = km_t[idx_m]
        if km_med_ucl is None and math.isfinite(km_hi[idx_m]) and km_hi[idx_m] <= 0.5 + 1e-14:
            km_med_ucl = km_t[idx_m]

    out: dict[str, Any] = {
        "km_time": km_t,
        "km_n_risk": km_n,
        "km_n_event": km_d,
        "km_surv": km_s,
        "km_greenwood_se": km_se,
        "km_lower": km_lo,
        "km_upper": km_hi,
        "km_median": km_median,
        "km_med_lcl": km_med_lcl,
        "km_med_ucl": km_med_ucl,
    }

    # Weighted k-arm Log-rank (w=1) & Gehan-Breslow-Wilcoxon (w=N_j)
    K = len(uniq_groups)
    if K >= 2:
        event_times = np.sort(np.unique(times[events == 1]))
        for label, weight_mode in [("logrank", "ones"), ("gbw", "n_risk")]:
            U = np.zeros(K, dtype=np.float64)
            V = np.zeros((K, K), dtype=np.float64)
            for et in event_times:
                n_g = np.array([int(np.sum((g_arr == g) & (times >= et))) for g in uniq_groups], dtype=np.float64)
                d_g = np.array([int(np.sum((g_arr == g) & (times == et) & (events == 1))) for g in uniq_groups], dtype=np.float64)
                N = float(np.sum(n_g))
                D = float(np.sum(d_g))
                if N <= 1 or D == 0:
                    continue
                w = 1.0 if weight_mode == "ones" else N
                U += w * (d_g - n_g * (D / N))
                factor = (w * w) * D * (N - D) / (N * N * (N - 1.0))
                for a in range(K):
                    for b in range(K):
                        V[a, b] += factor * n_g[a] * ((N if a == b else 0.0) - n_g[b])
            U_red = U[:-1]
            V_red = V[:-1, :-1]
            try:
                chi2 = float(U_red @ np.linalg.pinv(V_red) @ U_red)
            except np.linalg.LinAlgError:
                chi2 = 0.0
            p = float(stats.chi2.sf(max(0.0, chi2), df=K - 1))
            out[f"{label}_chi2"] = chi2
            out[f"{label}_p"] = p
            if label == "logrank":
                # Trend test with linear scores 1..K
                c_vec = np.arange(1, K + 1, dtype=np.float64)
                u_tr = float(c_vec @ U)
                v_tr = float(c_vec @ V @ c_vec)
                tr_chi2 = (u_tr * u_tr) / v_tr if v_tr > 0 else 0.0
                out["logrank_trend_chi2"] = tr_chi2
                out["logrank_trend_p"] = float(stats.chi2.sf(max(0.0, tr_chi2), df=1))
                if K == 2 and V[0, 0] > 0:
                    # Mantel-Haenszel & Log-rank Hazard Ratios (Arm0 vs Arm1)
                    mh_log_hr = U[0] / V[0, 0]
                    mh_se = 1.0 / math.sqrt(V[0, 0])
                    out["hr_mh"] = math.exp(mh_log_hr)
                    out["hr_mh_ci"] = [math.exp(mh_log_hr - z95 * mh_se), math.exp(mh_log_hr + z95 * mh_se)]
                    o0 = float(np.sum(events[g_arr == uniq_groups[0]]))
                    o1 = float(np.sum(events[g_arr == uniq_groups[1]]))
                    e0 = o0 - U[0]
                    e1 = o1 - U[1]
                    if e0 > 0 and e1 > 0 and o0 > 0 and o1 > 0:
                        lr_hr = (o0 / e0) / (o1 / e1)
                        lr_se = math.sqrt(1.0 / e0 + 1.0 / e1)
                        out["hr_logrank"] = lr_hr
                        out["hr_logrank_ci"] = [math.exp(math.log(lr_hr) - z95 * lr_se), math.exp(math.log(lr_hr) + z95 * lr_se)]

        if HAS_LIFELINES and K == 2:
            m2 = g_arr == uniq_groups[1]
            lr_ll = ll_logrank_test(times[m1], times[m2], events[m1], events[m2])
            gbw_ll = ll_logrank_test(times[m1], times[m2], events[m1], events[m2], weightings="wilcoxon")
            out["ll_logrank_chi2"] = float(lr_ll.test_statistic)
            out["ll_logrank_p"] = float(lr_ll.p_value)
            out["ll_gbw_chi2"] = float(gbw_ll.test_statistic)
            out["ll_gbw_p"] = float(gbw_ll.p_value)
        elif HAS_LIFELINES and K > 2:
            mv_lr = ll_mv_logrank_test(times, g_arr, events)
            mv_gbw = ll_mv_logrank_test(times, g_arr, events, weightings="wilcoxon")
            out["ll_logrank_chi2"] = float(mv_lr.test_statistic)
            out["ll_logrank_p"] = float(mv_lr.p_value)
            out["ll_gbw_chi2"] = float(mv_gbw.test_statistic)
            out["ll_gbw_p"] = float(mv_gbw.p_value)
    return out


def py_profiled_reml_random_intercept(
    y: np.ndarray, X: np.ndarray, group_ids: np.ndarray
) -> dict[str, Any]:
    """Independent exact profiled REML for y = X beta + u_g + e (handles missing RM cells
    and nested 1-way ANOVA cleanly with zero external mixed-model dependencies)."""
    y = np.asarray(y, dtype=np.float64)
    X = np.asarray(X, dtype=np.float64)
    N, p = X.shape
    uniq_g = np.unique(group_ids)
    blocks = [np.where(group_ids == g)[0] for g in uniq_g]

    def neg_reml(ratio: float) -> tuple[float, np.ndarray, float]:
        # V_i = I + ratio * 1 1^T (Sherman-Morrison closed form!)
        XtViX = np.zeros((p, p), dtype=np.float64)
        XtViy = np.zeros(p, dtype=np.float64)
        ytViy = 0.0
        logdetV = 0.0
        for idx in blocks:
            m = len(idx)
            Xi = X[idx]
            yi = y[idx]
            c = ratio / (1.0 + m * ratio)
            logdetV += math.log1p(m * ratio)
            sx = np.sum(Xi, axis=0)
            sy = float(np.sum(yi))
            XtViX += Xi.T @ Xi - c * np.outer(sx, sx)
            XtViy += Xi.T @ yi - c * sy * sx
            ytViy += float(yi @ yi) - c * sy * sy
        beta = np.linalg.solve(XtViX, XtViy)
        rtr = max(1e-300, ytViy - float(beta @ XtViy))
        sigma2_e = rtr / (N - p)
        sign, logdet_xvx = np.linalg.slogdet(XtViX)
        if sign <= 0:
            return 1e30, beta, sigma2_e
        # Exact REML log-likelihood (matching lme4/nlme):
        # -0.5 * [ (N-p)*log(2*pi) + log|V| + log|X'V^-1X| + (N-p)*log(sigma2_e) + (N-p) ]
        # Wait: note lme4/nlme profile formula matches up to constant; let's include exact constant!
        nll = 0.5 * (
            (N - p) * math.log(2.0 * math.pi)
            + logdetV
            + logdet_xvx
            + (N - p) * math.log(sigma2_e)
            + (N - p)
        )
        return nll, beta, sigma2_e

    # Multi-start bounded optimization over ratio >= 0 (including boundary ratio = 0)
    grid = [0.0, 1e-4, 1e-2, 0.1, 0.5, 1.0, 5.0, 25.0, 100.0, 1000.0]
    best_r = 0.0
    best_val = neg_reml(0.0)[0]
    for r0 in grid[1:]:
        v = neg_reml(r0)[0]
        if v < best_val:
            best_val = v
            best_r = r0
    # Refine around best_r using Brent in log1p space
    lo = 0.0
    hi = max(100.0, best_r * 20.0)
    opt = optimize.minimize_scalar(lambda r: neg_reml(r)[0], bounds=(lo, hi), method="bounded", options={"xatol": 1e-12})
    if opt.fun < best_val:
        best_r = float(opt.x)
        best_val = float(opt.fun)
    # Check boundary 0 explicitly
    val0 = neg_reml(0.0)[0]
    if val0 <= best_val + 1e-12:
        best_r = 0.0
        best_val = val0
    nll, beta, sigma2_e = neg_reml(best_r)
    sigma2_u = best_r * sigma2_e
    # Compute exact Cov(beta) = sigma2_e * (X^T V^{-1} X)^{-1}
    XtViX = np.zeros((p, p), dtype=np.float64)
    for idx in blocks:
        m = len(idx)
        Xi = X[idx]
        c = best_r / (1.0 + m * best_r)
        sx = np.sum(Xi, axis=0)
        XtViX += Xi.T @ Xi - c * np.outer(sx, sx)
    cov_beta = sigma2_e * np.linalg.inv(XtViX)
    return {
        "loglik": -nll,
        "var_u": sigma2_u,
        "var_e": sigma2_e,
        "singular": best_r < 1e-7,
        "beta": beta.tolist(),
        "cov_beta": cov_beta,
    }


def py_wald_f(beta: np.ndarray, cov_beta: np.ndarray, L: np.ndarray) -> float:
    Lb = L @ beta
    V = L @ cov_beta @ L.T
    return float(Lb.T @ np.linalg.solve(V, Lb) / L.shape[0])


def py_reml_satterthwaite_df(
    X: np.ndarray, group_ids: np.ndarray, var_u: float, var_e: float, L: np.ndarray
) -> float:
    """Independent dense-matrix Fai-Cornelius (1996) Satterthwaite denominator df oracle
    for y = X beta + u_g + e, verifying SigCurve's O(N) Sherman-Morrison analytical Fisher info."""
    N, p = X.shape
    uniq_g = np.unique(group_ids)
    G0 = np.zeros((N, N), dtype=np.float64)
    for g in uniq_g:
        idx = np.where(group_ids == g)[0]
        G0[np.ix_(idx, idx)] = 1.0
    G1 = np.eye(N, dtype=np.float64)
    V = var_u * G0 + var_e * G1
    Vinv = np.linalg.inv(V)
    C = np.linalg.inv(X.T @ Vinv @ X)  # Cov(beta)
    P = Vinv - Vinv @ X @ C @ X.T @ Vinv
    if var_u < 1e-12 * max(1.0, var_e):
        return float(N - p)
    PG0 = P @ G0
    PG1 = P @ G1
    I_mat = 0.5 * np.array(
        [[float(np.sum(PG0 * PG0.T)), float(np.sum(PG0 * PG1.T))],
         [float(np.sum(PG1 * PG0.T)), float(np.sum(PG1 * PG1.T))]],
        dtype=np.float64,
    )
    if np.linalg.det(I_mat) <= 1e-18:
        return float(N - p)
    A = np.linalg.inv(I_mat)
    W = Vinv @ X
    dC0 = C @ (W.T @ G0 @ W) @ C
    dC1 = C @ (W.T @ G1 @ W) @ C

    def df_1d(c: np.ndarray) -> float:
        v = float(c @ C @ c)
        if v <= 0:
            return float(N - p)
        g = np.array([float(c @ dC0 @ c), float(c @ dC1 @ c)], dtype=np.float64)
        den = float(g @ A @ g)
        if den <= 0:
            return float(N - p)
        return max(1.0, min(float(N - p), (2.0 * v * v) / den))

    q = L.shape[0]
    if q == 1:
        return df_1d(L[0])
    # Orthonormalize the rows of L so Fai-Cornelius Satterthwaite df is strictly
    # invariant to factor level ordering (matching lmerTest / Kuznetsova et al. 2017).
    Q_orth, _ = np.linalg.qr(L.T, mode="reduced")
    L_orth = Q_orth.T
    LCL = L_orth @ C @ L_orth.T
    _, vecs = np.linalg.eigh(LCL)
    PtL = vecs.T @ L_orth
    nus = [df_1d(PtL[m]) for m in range(q)]
    if all(nu > 2.0 for nu in nus):
        esum = sum(nu / (nu - 2.0) for nu in nus)
        if esum > q:
            return max(1.0, min(float(N - p), (2.0 * esum) / (esum - q)))
    return max(1.0, min(float(N - p), float(np.mean(nus))))


def py_5pl_logec50(b: np.ndarray, x: np.ndarray) -> np.ndarray:
    """Exact Prism/SigCurve 5PL parameterized in true LogEC50 where f(LogEC50) == (Bottom + Top)/2."""
    bottom, top, logec50, hill, s = b
    log_xb = logec50 + math.log10(math.expm1(math.log(2.0) / s)) / hill
    t = (log_xb - x) * hill * math.log(10.0)
    # overflow-safe exp(-s * log1p(exp(t)))
    lp = np.where(t > 35.0, t, np.where(t < -35.0, np.exp(t), np.logaddexp(0.0, t)))
    return bottom + (top - bottom) * np.exp(-s * lp)


def py_nlreg_fit_and_profile_ci(
    model_fn,
    x: np.ndarray,
    y: np.ndarray,
    p0: list[float],
    compute_profile_idx: int | list[int] | None = None,
    weights: np.ndarray | None = None,
) -> dict[str, Any]:
    sqrt_w = np.sqrt(weights) if weights is not None else np.ones_like(x, dtype=np.float64)
    res = optimize.least_squares(
        lambda b: sqrt_w * (model_fn(b, x) - y),
        np.asarray(p0, dtype=np.float64),
        method="lm",
        xtol=1e-13,
        ftol=1e-13,
        gtol=1e-13,
        max_nfev=10000,
    )
    b_hat = res.x
    rss = float(np.sum(res.fun ** 2))
    n, p = len(x), len(b_hat)
    df = max(1, n - p)
    out: dict[str, Any] = {"params": b_hat.tolist(), "rss": rss}

    if compute_profile_idx is not None and df >= 1 and rss > 0:
        idx_list = [compute_profile_idx] if isinstance(compute_profile_idx, int) else list(compute_profile_idx)
        f_crit = float(stats.f.ppf(0.95, 1, df))
        ss_thresh = rss * (1.0 + f_crit / df)
        out["ss_target"] = ss_thresh
        try:
            jtj_inv = np.linalg.pinv(res.jac.T @ res.jac)
        except Exception:
            jtj_inv = np.eye(p)

        profile_map: dict[int, list[float | None]] = {}
        for j in idx_list:
            se_j = math.sqrt(max(1e-16, (rss / df) * max(float(jtj_inv[j, j]), 1e-16)))

            def profile_rss(val_j: float, warm: np.ndarray, _j: int = j) -> tuple[float, np.ndarray]:
                free_idx = [i for i in range(p) if i != _j]
                def sub_res(sub_b: np.ndarray) -> np.ndarray:
                    full = np.empty(p, dtype=np.float64)
                    full[_j] = val_j
                    full[free_idx] = sub_b
                    return sqrt_w * (model_fn(full, x) - y)
                r_sub = optimize.least_squares(sub_res, warm, method="lm", xtol=1e-11, ftol=1e-11, gtol=1e-11, max_nfev=2000)
                return float(np.sum(r_sub.fun ** 2)), r_sub.x

            def trace_side(direction: float, _j: int = j, _se: float = se_j) -> float | None:
                free_idx = [i for i in range(p) if i != _j]
                warm = b_hat[free_idx].copy()
                step = max(_se * 0.5, 1e-4)
                prev_v = float(b_hat[_j])
                cur_v = prev_v
                for _ in range(40):
                    cur_v = prev_v + direction * step
                    cur_rss, warm = profile_rss(cur_v, warm)
                    if cur_rss >= ss_thresh:
                        lo_v, hi_v = (prev_v, cur_v) if prev_v < cur_v else (cur_v, prev_v)
                        root = optimize.brentq(
                            lambda v: profile_rss(v, warm)[0] - ss_thresh,
                            lo_v,
                            hi_v,
                            xtol=1e-10,
                            rtol=1e-10,
                        )
                        return float(root)
                    prev_v = cur_v
                    step *= 1.6
                return None

            profile_map[j] = [trace_side(-1.0), trace_side(1.0)]

        if isinstance(compute_profile_idx, int):
            out["profile_ci"] = profile_map[compute_profile_idx]
        else:
            out["profile_cis"] = profile_map
    return out


def py_profile_ss_at_bound(
    model_fn, x: np.ndarray, y: np.ndarray, b_hat: np.ndarray, j: int, bound_val: float
) -> float:
    """Direct exact F-threshold contour verification: fix theta_j = bound_val and minimize RSS over theta_{-j}."""
    p = len(b_hat)
    free_idx = [i for i in range(p) if i != j]
    warm = b_hat[free_idx].copy()
    def sub_res(sub_b: np.ndarray) -> np.ndarray:
        full = np.empty(p, dtype=np.float64)
        full[j] = bound_val
        full[free_idx] = sub_b
        return model_fn(full, x) - y
    r_sub = optimize.least_squares(sub_res, warm, method="lm", xtol=1e-12, ftol=1e-12, gtol=1e-12, max_nfev=3000)
    return float(np.sum(r_sub.fun ** 2))


def py_model_compare(
    ss_null: float, df_null: int, k_null: int, ss_alt: float, df_alt: int, k_alt: int, n: int
) -> dict[str, float]:
    """Exact extra sum-of-squares F-test and Burnham-Anderson AICc Akaike weights."""
    df_num = df_null - df_alt
    f_stat = ((ss_null - ss_alt) / df_num) / (ss_alt / df_alt)
    p_val = float(stats.f.sf(f_stat, df_num, df_alt))
    def aicc_of(ss: float, n_free: int) -> float:
        k = n_free + 1
        aic = n * math.log(ss / n) + 2.0 * k
        return aic + (2.0 * k * (k + 1.0)) / (n - k - 1.0)
    aicc_null = aicc_of(ss_null, k_null)
    aicc_alt = aicc_of(ss_alt, k_alt)
    min_a = min(aicc_null, aicc_alt)
    w_null = math.exp(-0.5 * (aicc_null - min_a))
    w_alt = math.exp(-0.5 * (aicc_alt - min_a))
    prob_alt = w_alt / (w_null + w_alt)
    return {
        "f_stat": f_stat,
        "p_val": p_val,
        "aicc_null": aicc_null,
        "aicc_alt": aicc_alt,
        "delta_aicc": aicc_alt - aicc_null,
        "prob_alt": prob_alt,
    }


# ---------------------------------------------------------------------------
# Randomized + Adversarial Case Builder (>= 2,000 cases across all 8 domains)
# ---------------------------------------------------------------------------

def build_cases(seed: int, total_cases: int) -> dict[str, Any]:
    rng = random.Random(seed)
    np_rng = np.random.default_rng(seed)

    # Distribute total_cases across all 8 domains cleanly
    weights = [0.15, 0.14, 0.16, 0.17, 0.08, 0.17, 0.08, 0.05]
    counts = [max(10, int(round(total_cases * w))) for w in weights]
    counts[0] += max(0, total_cases - sum(counts))
    n1, n2, n3, n4, n5, n6, n7, n8 = counts

    cat1: list[dict[str, Any]] = []
    cat2: list[dict[str, Any]] = []
    cat3: list[dict[str, Any]] = []
    cat4: list[dict[str, Any]] = []
    cat5: list[dict[str, Any]] = []
    cat6: list[dict[str, Any]] = []
    cat7: list[dict[str, Any]] = []
    cat8: list[dict[str, Any]] = []

    # --- Category 1: Special functions & distributions ---
    kinds1 = ["lngamma", "erfc", "binom", "beta", "gamma", "normal", "t", "f", "chi2", "ptukey", "dunnett", "smm"]
    for i in range(n1):
        k = kinds1[i % len(kinds1)]
        cid = f"c1_{k}_{i}"
        if k == "lngamma":
            z = rng.choice([1e-5, 0.5, 1.0, 2.5, 10.0, 100.5, 1000.0]) if i < 20 else 10.0 ** rng.uniform(-3, 3)
            cat1.append({"id": cid, "kind": k, "z": z})
        elif k == "erfc":
            x = rng.choice([-5.0, -2.0, -0.5, 0.0, 0.5, 2.0, 5.0]) if i < 30 else rng.uniform(-5.5, 5.5)
            cat1.append({"id": cid, "kind": k, "x": x})
        elif k == "binom":
            n_b = rng.randint(2, 60)
            k_b = rng.randint(0, n_b)
            p_b = rng.uniform(0.02, 0.98)
            cat1.append({"id": cid, "kind": k, "k": k_b, "n": n_b, "p": p_b})
        elif k == "beta":
            a = 10.0 ** rng.uniform(-1, 2)
            b = 10.0 ** rng.uniform(-1, 2)
            x = rng.uniform(1e-4, 1.0 - 1e-4)
            p = rng.choice([1e-10, 1e-4, 0.5, 1 - 1e-4, 1 - 1e-10]) if i < 30 else rng.uniform(1e-6, 1 - 1e-6)
            cat1.append({"id": cid, "kind": k, "x": x, "a": a, "b": b, "p": p})
        elif k == "gamma":
            a = 10.0 ** rng.uniform(-1, 2)
            x = 10.0 ** rng.uniform(-2, 2)
            prob = rng.uniform(1e-6, 1.0 - 1e-6)
            cat1.append({"id": cid, "kind": k, "a": a, "x": x, "prob": prob})
        elif k == "normal":
            z = rng.choice([-7.5, -5.0, -1.96, 0.0, 1.96, 5.0, 7.5]) if i < 30 else rng.uniform(-6.5, 6.5)
            p = rng.choice([1e-12, 1e-6, 0.025, 0.5, 0.975, 1 - 1e-6, 1 - 1e-12]) if i < 30 else rng.uniform(1e-10, 1 - 1e-10)
            cat1.append({"id": cid, "kind": k, "z": z, "p": p})
        elif k == "t":
            df = rng.choice([1, 2, 3, 5, 15, 50, 500, 10000])
            x = rng.uniform(-8.0, 8.0)
            p = rng.uniform(1e-5, 1.0 - 1e-5)
            cat1.append({"id": cid, "kind": k, "x": x, "df": df, "p": p})
        elif k == "f":
            df1 = rng.choice([1, 2, 4, 10, 30])
            df2 = rng.choice([1, 2, 5, 20, 100, 500])
            x = 10.0 ** rng.uniform(-2, 1.5)
            p = rng.uniform(1e-4, 1.0 - 1e-4)
            cat1.append({"id": cid, "kind": k, "x": x, "df1": df1, "df2": df2, "p": p})
        elif k == "chi2":
            df = rng.choice([1, 2, 3, 5, 15, 60, 200])
            x = rng.uniform(0.05, df * 3.0)
            p = rng.uniform(1e-6, 1.0 - 1e-6)
            cat1.append({"id": cid, "kind": k, "x": x, "df": df, "p": p})
        elif k == "ptukey":
            k_g = rng.randint(2, 10)
            df = rng.choice([3, 5, 10, 20, 60, 150])
            q = rng.uniform(1.0, 9.0)
            cat1.append({"id": cid, "kind": k, "q": q, "k": k_g, "df": df})
        elif k == "dunnett":
            m = rng.randint(2, 6)
            n0 = rng.randint(4, 15)
            ns = [rng.randint(3, 15) for _ in range(m)]
            df = n0 + sum(ns) - (m + 1)
            q = rng.uniform(1.2, 6.0)
            cat1.append({"id": cid, "kind": k, "q": q, "n0": n0, "ns": ns, "df": df})
        else:  # smm
            m = rng.randint(2, 10)
            df = rng.choice([4.5, 8.0, 15.3, 40.0, 120.0])
            c = rng.uniform(1.2, 5.5)
            cat1.append({"id": cid, "kind": k, "c": c, "m": m, "df": df})

    # --- Category 2: Descriptive, Normality, Homoscedasticity, Outliers/ROUT ---
    kinds2 = ["normality", "homoscedasticity", "outliers"]
    for i in range(n2):
        k = kinds2[i % len(kinds2)]
        cid = f"c2_{k}_{i}"
        if k == "normality":
            n = rng.choice([3, 4, 8, 12, 25, 60, 150])
            scale = rng.choice([1e-9, 1.0, 1e6]) if i % 7 == 0 else 1.0
            if i % 4 == 0:
                x = np.exp(np_rng.normal(1.0, 0.5, size=n)) * scale  # lognormal (strictly positive)
            else:
                x = (np_rng.normal(10.0, 2.0, size=n)) * scale
            if i % 9 == 0 and scale == 1.0:  # introduce ties without collapsing tiny scale to 0
                x = np.round(x, 1)
            cat2.append({"id": cid, "kind": k, "x": x.tolist()})
        elif k == "homoscedasticity":
            kg = rng.randint(2, 5)
            groups = [np_rng.normal(rng.uniform(-5, 5), rng.uniform(0.5, 4.0), size=rng.randint(4, 18)).tolist() for _ in range(kg)]
            cat2.append({"id": cid, "kind": k, "groups": groups})
        else:  # outliers (Grubbs + ROUT)
            n = rng.randint(8, 25)
            base = np_rng.normal(50.0, 2.0, size=n)
            n_out = i % 4  # 0, 1, 2, or 3 gross pipetting outliers
            injected = []
            for j in range(n_out):
                base[j] = 50.0 + (1 if j % 2 == 0 else -1) * rng.uniform(18.0, 40.0)
                injected.append(j)
            cat2.append({"id": cid, "kind": k, "x": base.tolist(), "q_percent": rng.choice([0.1, 1.0, 5.0]), "injected": injected})

    # --- Category 3: 1- & 2-sample tests + nonparametrics + effect sizes ---
    kinds3 = ["two_sample", "paired", "one_sample"]
    for i in range(n3):
        k = kinds3[i % len(kinds3)]
        cid = f"c3_{k}_{i}"
        scale = rng.choice([1e-10, 1.0, 1e7]) if i % 11 == 0 else 1.0
        if k == "two_sample":
            na = rng.randint(3, 22)
            nb = rng.randint(3, 22)
            a = np_rng.normal(10.0, 2.0, size=na) * scale
            b = np_rng.normal(10.0 + rng.uniform(-3, 3), rng.uniform(0.5, 4.0), size=nb) * scale
            if i % 5 == 0:
                a = np.round(a, 1)
                b = np.round(b, 1)
            cat3.append({"id": cid, "kind": k, "a": a.tolist(), "b": b.tolist()})
        elif k == "paired":
            n = rng.randint(5, 22)
            a = np_rng.lognormal(2.0, 0.3, size=n)
            b = a * np.exp(np_rng.normal(rng.uniform(-0.4, 0.4), 0.15, size=n))
            if i % 2 == 0:  # vigorously fuzz Pratt vs drop-zero Wilcoxon + ties!
                a = np.round(a, 1)
                b = np.round(b, 1)
                n_zeros = rng.randint(1, min(3, n - 3))
                for z_i in range(n_zeros):
                    b[z_i] = a[z_i]
                # Inject tied nonzero difference
                if n >= 6:
                    b[n - 1] = a[n - 1] + (b[n - 2] - a[n - 2])
                    if b[n - 1] <= 0:
                        b[n - 1] = a[n - 1] + 0.5
            cat3.append({"id": cid, "kind": k, "a": a.tolist(), "b": b.tolist()})
        else:
            n = rng.randint(4, 30)
            mu = rng.uniform(-5, 5) * scale
            x = np_rng.normal(mu + rng.uniform(-2, 2) * scale, 1.5 * scale, size=n)
            if i % 3 == 0 and scale == 1.0:  # inject exact zeros (x == mu) & ties for 1-sample Wilcoxon Pratt
                x = np.round(x, 1)
                mu = round(mu, 1)
                x[0] = mu
                if n >= 6:
                    x[1] = mu
            cat3.append({"id": cid, "kind": k, "x": x.tolist(), "mu": mu})

    # --- Category 4: ANOVA & Post-Hoc ---
    kinds4 = ["oneway", "rm_oneway", "rm_twoway", "rm_twoway_both", "twoway_type3", "padjust"]
    for i in range(n4):
        k = kinds4[i % len(kinds4)]
        cid = f"c4_{k}_{i}"
        if k == "oneway":
            kg = rng.randint(3, 6)
            groups = [np_rng.normal(rng.uniform(0, 10), rng.uniform(0.8, 3.0), size=rng.randint(4, 14)).tolist() for _ in range(kg)]
            if i % 3 == 0:  # heavy discrete ties for Kruskal-Wallis & Dunn's tie-corrected SE
                groups = [np.round(np.asarray(g) * 2.0) / 2.0 for g in groups]
                groups = [g.tolist() for g in groups]
            cat4.append({"id": cid, "kind": k, "groups": groups})
        elif k == "rm_oneway":
            n_subj = rng.randint(5, 16)
            n_cond = rng.randint(3, 5)
            subj_eff = np_rng.normal(0.0, 3.0, size=(n_subj, 1))
            cond_eff = np_rng.normal(0.0, 2.0, size=(1, n_cond))
            mat = 20.0 + subj_eff + cond_eff + np_rng.normal(0.0, 1.2, size=(n_subj, n_cond))
            if i % 3 == 0:  # inject within-subject ties for Friedman & Dunn-Friedman
                mat = np.round(mat, 0)
            cat4.append({"id": cid, "kind": k, "matrix": mat.tolist()})
        elif k == "rm_twoway":
            n_grp = rng.choice([2, 3])
            n_per_grp = rng.randint(4, 7)
            n_within = rng.choice([3, 4])
            mat_rows, bet = [], []
            for g_i in range(n_grp):
                for _ in range(n_per_grp):
                    s_eff = float(np_rng.normal(0.0, 2.5))
                    row = [float(20.0 + 3.0 * g_i + 1.5 * w_i + 0.8 * g_i * w_i + s_eff + np_rng.normal(0.0, 1.0)) for w_i in range(n_within)]
                    mat_rows.append(row)
                    bet.append(f"G{g_i}")
            cat4.append({"id": cid, "kind": k, "matrix": mat_rows, "between": bet})
        elif k == "rm_twoway_both":
            n_subj = rng.randint(6, 12)
            nR = rng.choice([2, 3])
            nC = rng.choice([2, 3])
            s_eff = np_rng.normal(0.0, 2.5, size=(n_subj, 1, 1))
            r_eff = np_rng.normal(0.0, 1.5, size=(1, nR, 1))
            c_eff = np_rng.normal(0.0, 1.2, size=(1, 1, nC))
            tensor = 20.0 + s_eff + r_eff + c_eff + np_rng.normal(0.0, 0.9, size=(n_subj, nR, nC))
            cat4.append({
                "id": cid,
                "kind": k,
                "nR": nR,
                "nC": nC,
                "tensor": tensor.tolist(),
                "matrix": tensor.reshape(n_subj, nR * nC).tolist(),
            })
        elif k == "twoway_type3":
            nA = rng.choice([2, 3])
            nB = rng.choice([2, 3])
            ys, As, Bs = [], [], []
            for a_i in range(nA):
                for b_i in range(nB):
                    # Explicitly unbalanced cell counts!
                    cell_n = rng.randint(2, 7)
                    mu = 10.0 + 3.0 * a_i - 2.0 * b_i + 1.5 * a_i * b_i
                    vals = np_rng.normal(mu, 1.5, size=cell_n)
                    ys.extend(vals.tolist())
                    As.extend([f"A{a_i}"] * cell_n)
                    Bs.extend([f"B{b_i}"] * cell_n)
            cat4.append({"id": cid, "kind": k, "y": ys, "A": As, "B": Bs})
        else:  # padjust
            m = rng.randint(3, 25)
            pvals = sorted([10.0 ** rng.uniform(-5, 0) for _ in range(m)])
            rng.shuffle(pvals)
            cat4.append({"id": cid, "kind": k, "pvals": pvals, "q": rng.choice([0.01, 0.05, 0.1])})

    # --- Category 5: REML Mixed-Effects & Nested Models ---
    for i in range(n5):
        mode5 = i % 4
        if mode5 == 0:
            cid = f"c5_reml_rm1_{i}"
            n_subj = rng.randint(6, 14)
            n_cond = rng.randint(3, 4)
            singular_case = (i % 9 == 0)
            sd_subj = 0.0 if singular_case else rng.uniform(1.5, 4.0)
            subj_eff = np_rng.normal(0.0, sd_subj, size=n_subj)
            cond_eff = np_rng.normal(0.0, 2.0, size=n_cond)
            ys, subjs, conds = [], [], []
            for s in range(n_subj):
                # Drop up to 1 observation randomly (ensure >= 2 obs per subject & every cond observed)
                drop_c = rng.randint(0, n_cond - 1) if (s >= 2 and rng.random() < 0.45) else -1
                for c in range(n_cond):
                    if c == drop_c:
                        continue
                    ys.append(float(20.0 + subj_eff[s] + cond_eff[c] + np_rng.normal(0.0, 1.0)))
                    subjs.append(f"S{s}")
                    conds.append(f"C{c}")
            cat5.append({"id": cid, "kind": "reml_rm1", "y": ys, "subj": subjs, "cond": conds})
        elif mode5 == 1:
            cid = f"c5_reml_rm2_{i}"
            nA = 2
            nB = 3
            n_per_A = rng.randint(4, 6)
            sd_subj = rng.uniform(1.2, 3.0)
            ys, subjs, As, Bs = [], [], [], []
            s_id = 0
            for a_i in range(nA):
                for idx_s in range(n_per_A):
                    s_id += 1
                    s_eff = float(np_rng.normal(0.0, sd_subj))
                    drop_b = rng.randint(0, nB - 1) if (idx_s >= 2 and rng.random() < 0.4) else -1
                    for b_i in range(nB):
                        if b_i == drop_b:
                            continue
                        ys.append(float(15.0 + 3.0 * a_i + 2.0 * b_i + 1.0 * a_i * b_i + s_eff + np_rng.normal(0.0, 1.0)))
                        subjs.append(f"S{s_id}")
                        As.append(f"A{a_i}")
                        Bs.append(f"B{b_i}")
            cat5.append({"id": cid, "kind": "reml_rm2", "y": ys, "subj": subjs, "A": As, "B": Bs})
        elif mode5 == 2:
            cid = f"c5_reml_rm2_both_{i}"
            n_subj = rng.randint(7, 10)
            nA, nB = 2, 3
            sd_s = rng.uniform(1.5, 3.0)
            sd_sa = rng.uniform(0.7, 1.4)
            sd_sb = rng.uniform(0.6, 1.2)
            ys, subjs, As, Bs = [], [], [], []
            for s in range(n_subj):
                s_e = float(np_rng.normal(0.0, sd_s))
                sa_e = np_rng.normal(0.0, sd_sa, size=nA)
                sb_e = np_rng.normal(0.0, sd_sb, size=nB)
                drop_cell = (rng.randint(0, nA - 1), rng.randint(0, nB - 1)) if (s >= 3 and rng.random() < 0.35) else (-1, -1)
                for a_i in range(nA):
                    for b_i in range(nB):
                        if (a_i, b_i) == drop_cell:
                            continue
                        ys.append(float(20.0 + 2.5 * a_i + 1.5 * b_i + 0.8 * a_i * b_i + s_e + sa_e[a_i] + sb_e[b_i] + np_rng.normal(0.0, 0.5)))
                        subjs.append(f"S{s}")
                        As.append(f"A{a_i}")
                        Bs.append(f"B{b_i}")
            cat5.append({"id": cid, "kind": "reml_rm2_both", "y": ys, "subj": subjs, "A": As, "B": Bs})
        else:
            cid = f"c5_nested_{i}"
            n_grp = rng.choice([2, 3, 4])  # 2 => Nested t-test, >=3 => Nested 1-way ANOVA
            singular_case = (i % 9 == 0)
            sd_bio = 0.0 if singular_case else rng.uniform(1.0, 3.0)
            ys, grps, bios = [], [], []
            bio_id = 0
            for g in range(n_grp):
                n_bio = rng.randint(3, 5)
                for _ in range(n_bio):
                    bio_id += 1
                    b_eff = float(np_rng.normal(0.0, sd_bio))
                    n_tech = rng.randint(2, 5)  # unbalanced technical replicates!
                    for _ in range(n_tech):
                        ys.append(float(10.0 + 4.0 * g + b_eff + np_rng.normal(0.0, 0.6)))
                        grps.append(f"G{g}")
                        bios.append(f"B{bio_id}")
            cat5.append({"id": cid, "kind": "nested", "y": ys, "grp": grps, "bio": bios})

    # --- Category 6: Contingency, ROC, Survival, Correlation, PCA ---
    kinds6 = ["contingency_2x2", "contingency_rxc", "roc", "survival", "correlation", "pca"]
    for i in range(n6):
        k = kinds6[i % len(kinds6)]
        cid = f"c6_{k}_{i}"
        if k == "contingency_2x2":
            if i % 6 == 0:  # boundary zero cell
                tbl = [0, rng.randint(4, 15), rng.randint(3, 15), rng.randint(5, 20)]
            elif i % 6 == 1:  # small counts where Baptista-Pike diverges sharply from Woolf
                tbl = [rng.randint(1, 7) for _ in range(4)]
            else:
                tbl = [rng.randint(1, 35) for _ in range(4)]
            cat6.append({"id": cid, "kind": k, "table": tbl})
        elif k == "contingency_rxc":
            r_dim = 2 if i % 2 == 0 else 3
            c_dim = rng.choice([3, 4])
            hi_cnt = 15 if r_dim == 2 else (6 if i % 4 == 1 else 12)
            tbl = [[rng.randint(1, hi_cnt) for _ in range(c_dim)] for _ in range(r_dim)]
            cat6.append({"id": cid, "kind": k, "table": tbl})
        elif k == "roc":
            n_pos = rng.randint(10, 40)
            n_neg = rng.randint(10, 40)
            lbl = [0] * n_neg + [1] * n_pos
            s1 = np.concatenate([np_rng.normal(0.0, 1.0, n_neg), np_rng.normal(1.2, 1.1, n_pos)])
            s2 = 0.6 * s1 + 0.8 * np.concatenate([np_rng.normal(0.0, 1.0, n_neg), np_rng.normal(0.7, 1.0, n_pos)])
            n_pos2 = rng.randint(10, 35)
            n_neg2 = rng.randint(10, 35)
            lbl2 = [0] * n_neg2 + [1] * n_pos2
            s2u = np.concatenate([np_rng.normal(0.0, 1.0, n_neg2), np_rng.normal(0.9, 1.0, n_pos2)])
            if i % 4 == 0:
                s1 = np.round(s1, 1)
                s2 = np.round(s2, 1)
                s2u = np.round(s2u, 1)
            cat6.append({"id": cid, "kind": k, "labels": lbl, "scores1": s1.tolist(), "scores2": s2.tolist(), "labels2": lbl2, "scores2_unp": s2u.tolist()})
        elif k == "survival":
            n_arms = rng.choice([2, 3])
            times_l, events_l, groups_l = [], [], []
            for a in range(n_arms):
                na = rng.randint(8, 25)
                rate = 0.12 * (1.0 + 0.6 * a)
                t_raw = np.round(np_rng.exponential(1.0 / rate, size=na), 1) + 0.1
                ev = (np_rng.random(na) < 0.72).astype(int)
                if np.sum(ev) == 0:
                    ev[0] = 1
                times_l.extend(t_raw.tolist())
                events_l.extend(ev.tolist())
                groups_l.extend([f"Arm{a}"] * na)
            cat6.append({"id": cid, "kind": k, "time": times_l, "event": events_l, "group": groups_l})
        elif k == "correlation":
            n = rng.randint(8, 50)
            x = np_rng.normal(0, 1, size=n)
            rho = rng.uniform(-0.9, 0.9)
            y = rho * x + math.sqrt(1 - rho * rho) * np_rng.normal(0, 1, size=n)
            if i % 4 == 0:  # ties
                x = np.round(x, 1)
                y = np.round(y, 1)
            cat6.append({"id": cid, "kind": k, "x": x.tolist(), "y": y.tolist()})
        else:  # pca
            n_obs = rng.randint(10, 30)
            n_var = rng.randint(3, 6)
            mat = np_rng.normal(0, 1, size=(n_obs, n_var)) @ np_rng.normal(0, 1, size=(n_var, n_var))
            cat6.append({"id": cid, "kind": k, "matrix": mat.tolist(), "standardize": (i % 2 == 0)})

    # --- Category 7: Nonlinear Regression + Profile CIs + Weighted/ROUT/Compare/ANCOVA + NIST StRD ---
    kinds7 = [
        "nlreg_4pl", "nlreg_5pl", "nlreg_weighted_4pl", "nlreg_rout_4pl",
        "nlreg_mm", "nlreg_decay1", "nlreg_global_4pl", "nlreg_compare",
        "linear_ancova", "deming",
    ]
    n4pl_seen = 0
    for i in range(n7):
        k = kinds7[i % len(kinds7)]
        cid = f"c7_{k}_{i}"
        if k == "nlreg_4pl":
            n4pl_seen += 1
            x = np.linspace(-9.0, -3.0, 12)
            bottom, top, logec50, hill = rng.uniform(2, 15), rng.uniform(80, 120), rng.uniform(-7.0, -5.0), rng.uniform(0.7, 2.5)
            y = bottom + (top - bottom) / (1.0 + 10.0 ** ((logec50 - x) * hill)) + np_rng.normal(0, 1.2, size=len(x))
            prof_idxs = [0, 1, 2, 3] if n4pl_seen <= 6 else [2]
            cat7.append({
                "id": cid, "kind": k, "x": x.tolist(), "y": y.tolist(),
                "init": [bottom + 1.0, top - 1.0, logec50 + 0.1, hill * 0.9],
                "profile_idxs": prof_idxs,
                "unk_x": [logec50 - 0.5, logec50 + 0.5],
                "unk_y": [bottom + 0.35 * (top - bottom), bottom + 0.65 * (top - bottom)],
            })
        elif k == "nlreg_5pl":
            # Strongly asymmetric 5PL generated directly in true LogEC50 parameterization!
            x = np.linspace(-9.5, -2.5, 18)
            bottom, top, logec50, hill = 5.0, 100.0, rng.uniform(-6.6, -5.4), rng.uniform(0.9, 1.8)
            s_asym = rng.uniform(0.35, 0.6) if (i % 2 == 0) else rng.uniform(1.8, 3.0)
            y = py_5pl_logec50(np.array([bottom, top, logec50, hill, s_asym]), x) + np_rng.normal(0, 0.35, size=len(x))
            cat7.append({"id": cid, "kind": k, "x": x.tolist(), "y": y.tolist(), "init": [bottom + 0.5, top - 0.5, logec50 + 0.05, hill, s_asym]})
        elif k == "nlreg_weighted_4pl":
            x = np.linspace(-9.0, -3.0, 12)
            bottom, top, logec50, hill = rng.uniform(8, 18), rng.uniform(90, 130), rng.uniform(-6.8, -5.2), rng.uniform(0.8, 2.0)
            y_true = bottom + (top - bottom) / (1.0 + 10.0 ** ((logec50 - x) * hill))
            # Heteroscedastic proportional noise (SD proportional to Y -> 1/Y^2 weighting!)
            y = np.maximum(2.0, y_true * (1.0 + np_rng.normal(0, 0.03, size=len(x))))
            sd_vec = np.maximum(0.5, y_true * 0.05)
            cat7.append({"id": cid, "kind": k, "x": x.tolist(), "y": y.tolist(), "sd": sd_vec.tolist(), "init": [bottom, top, logec50, hill]})
        elif k == "nlreg_rout_4pl":
            x = np.linspace(-9.0, -3.0, 14)
            bottom, top, logec50, hill = 5.0, 100.0, rng.uniform(-6.8, -5.2), rng.uniform(0.9, 1.8)
            y = bottom + (top - bottom) / (1.0 + 10.0 ** ((logec50 - x) * hill)) + np_rng.normal(0, 0.8, size=len(x))
            # Inject 1 or 2 gross pipetting outliers cleanly away from endpoints
            out_idxs = [4] if (i % 2 == 0) else [3, 9]
            for oi in out_idxs:
                y[oi] = y[oi] + (65.0 if y[oi] < 50.0 else -65.0)
            cat7.append({"id": cid, "kind": k, "x": x.tolist(), "y": y.tolist(), "true_logec50": logec50, "outliers": out_idxs})
        elif k == "nlreg_mm":
            x = np.array([0.5, 1.0, 2.0, 5.0, 10.0, 20.0, 50.0, 100.0, 200.0])
            vmax, km = rng.uniform(40, 150), rng.uniform(5, 35)
            y = vmax * x / (km + x) + np_rng.normal(0, 0.8, size=len(x))
            cat7.append({"id": cid, "kind": k, "x": x.tolist(), "y": y.tolist(), "init": [vmax * 0.9, km * 1.1]})
        elif k == "nlreg_decay1":
            x = np.linspace(0.0, 10.0, 14)
            y0, plateau, rate = rng.uniform(80, 120), rng.uniform(5, 20), rng.uniform(0.2, 1.2)
            y = plateau + (y0 - plateau) * np.exp(-rate * x) + np_rng.normal(0, 0.7, size=len(x))
            cat7.append({"id": cid, "kind": k, "x": x.tolist(), "y": y.tolist(), "init": [y0 * 0.95, plateau + 1.0, rate * 1.1]})
        elif k == "nlreg_global_4pl":
            x = np.linspace(-9.0, -3.0, 10)
            bottom, top, hill = 5.0, 100.0, 1.3
            ec1, ec2 = -6.8, -5.4
            y1 = bottom + (top - bottom) / (1.0 + 10.0 ** ((ec1 - x) * hill)) + np_rng.normal(0, 1.0, size=len(x))
            y2 = bottom + (top - bottom) / (1.0 + 10.0 ** ((ec2 - x) * hill)) + np_rng.normal(0, 1.0, size=len(x))
            cat7.append({"id": cid, "kind": k, "x": x.tolist(), "y1": y1.tolist(), "y2": y2.tolist()})
        elif k == "nlreg_compare":
            x = np.linspace(-9.0, -3.0, 14)
            bottom, top, logec50 = 5.0, 100.0, rng.uniform(-6.5, -5.5)
            hill = 1.0 if (i % 2 == 0) else rng.uniform(1.8, 2.6)
            y = bottom + (top - bottom) / (1.0 + 10.0 ** ((logec50 - x) * hill)) + np_rng.normal(0, 1.0, size=len(x))
            cat7.append({"id": cid, "kind": k, "x": x.tolist(), "y": y.tolist()})
        elif k == "linear_ancova":
            k_ds = rng.choice([2, 3])
            ds_list = []
            for d_i in range(k_ds):
                n_pts = rng.randint(8, 16)
                xd = np.linspace(1.0, 20.0, n_pts)
                sl = 1.5 + (0.6 * d_i if (i % 2 == 0) else 0.0)
                ic = 3.0 + 2.5 * d_i
                yd = ic + sl * xd + np_rng.normal(0, 1.2, size=n_pts)
                ds_list.append({"id": f"D{d_i}", "x": xd.tolist(), "y": yd.tolist()})
            cat7.append({"id": cid, "kind": k, "datasets": ds_list})
        else:  # deming
            n = rng.randint(10, 30)
            x_true = np.linspace(1.0, 50.0, n)
            slope, intercept = rng.uniform(0.5, 2.5), rng.uniform(-5, 10)
            lam = rng.choice([0.5, 1.0, 2.0])
            x_obs = x_true + np_rng.normal(0, 1.0, size=n)
            y_obs = intercept + slope * x_true + np_rng.normal(0, math.sqrt(lam), size=n)
            cat7.append({"id": cid, "kind": k, "x": x_obs.tolist(), "y": y_obs.tolist(), "lambda": lam})

    # --- Category 8: Dedicated Adversarial Stress Battery ---
    adv_kinds = [
        "zero_var_t", "all_censored_km", "n2_ttest", "extreme_scale_1e_12",
        "extreme_scale_1e9", "heavy_ties_mw", "zero_diffs_wilcoxon",
        "pratt_zeros_ties_wilcoxon", "heavy_ties_dunn", "steep_asymmetric_profile_ci",
        "flat_plateau_4pl", "gross_outliers_rout", "boundary_zero_or",
    ]
    for i in range(n8):
        ak = adv_kinds[i % len(adv_kinds)]
        cid = f"c8_{ak}_{i}"
        if ak == "zero_var_t":
            cat8.append({"id": cid, "kind": ak, "a": [5.0, 5.0, 5.0, 5.0], "b": [5.0, 5.0, 5.0, 5.0]})
        elif ak == "all_censored_km":
            cat8.append({"id": cid, "kind": ak, "time": [1.0, 2.0, 3.0, 4.0, 1.0, 2.0, 3.0, 5.0], "event": [0, 0, 0, 0, 1, 0, 1, 0], "group": ["Cens"] * 4 + ["Ctrl"] * 4})
        elif ak == "n2_ttest":
            cat8.append({"id": cid, "kind": ak, "a": [1.0 + i * 0.01, 2.0], "b": [3.5, 4.5 + i * 0.01]})
        elif ak == "extreme_scale_1e_12":
            cat8.append({"id": cid, "kind": ak, "a": [1e-12, 2e-12, 3e-12, 4e-12, 5e-12], "b": [4e-12, 5e-12, 6e-12, 7e-12, 8e-12]})
        elif ak == "extreme_scale_1e9":
            cat8.append({"id": cid, "kind": ak, "a": [1e9, 1e9 + 1e6, 1e9 + 2e6, 1e9 + 3e6], "b": [1e9 + 5e6, 1e9 + 6e6, 1e9 + 7e6, 1e9 + 8e6]})
        elif ak == "heavy_ties_mw":
            cat8.append({"id": cid, "kind": ak, "a": [1.0, 1.0, 2.0, 2.0, 2.0, 3.0], "b": [2.0, 2.0, 3.0, 3.0, 4.0, 4.0]})
        elif ak == "zero_diffs_wilcoxon":
            cat8.append({"id": cid, "kind": ak, "a": [1.0, 2.0, 3.0, 4.0, 5.0, 6.0], "b": [1.0, 2.0, 3.5, 4.0, 6.0, 8.0]})
        elif ak == "pratt_zeros_ties_wilcoxon":
            cat8.append({"id": cid, "kind": ak, "a": [10.0, 12.0, 14.0, 15.0, 18.0, 20.0, 22.0, 25.0, 28.0, 30.0], "b": [10.0, 12.0, 15.0, 16.0, 19.0, 22.0, 25.0, 24.0, 31.0, 35.0]})
        elif ak == "heavy_ties_dunn":
            cat8.append({"id": cid, "kind": ak, "groups": [[1.0, 1.0, 1.0, 2.0, 2.0, 2.0], [2.0, 2.0, 3.0, 3.0, 3.0, 3.0], [3.0, 3.0, 4.0, 4.0, 5.0, 5.0], [5.0, 5.0, 5.0, 5.0, 6.0, 6.0]]})
        elif ak == "steep_asymmetric_profile_ci":
            # Steep HillSlope + sparse upper transition where profile CI is strongly asymmetric vs Wald!
            x = [-9.0, -8.0, -7.0, -6.5, -6.2, -5.9, -5.6, -5.2, -4.5]
            y = [4.8, 5.4, 5.9, 11.2, 29.0, 64.5, 86.2, 95.1, 98.4]
            cat8.append({"id": cid, "kind": ak, "x": x, "y": y})
        elif ak == "flat_plateau_4pl":
            x = [-9.0, -8.0, -7.0, -6.0, -5.0, -4.0]
            y = [5.1, 4.9, 5.2, 6.2, 9.5, 19.0]  # mathematically unbounded upper plateau!
            cat8.append({"id": cid, "kind": ak, "x": x, "y": y})
        elif ak == "gross_outliers_rout":
            vals = [10.1, 9.8, 10.2, 10.0, 9.9, 10.3, 9.7, 10.0, 10.1, 9.9, 85.0, -40.0]
            cat8.append({"id": cid, "kind": ak, "x": vals, "q_percent": 1.0})
        else:  # boundary_zero_or
            cat8.append({"id": cid, "kind": ak, "table": [0, 12, 8, 15]})

    return {
        "cat1": cat1,
        "cat2": cat2,
        "cat3": cat3,
        "cat4": cat4,
        "cat5": cat5,
        "cat6": cat6,
        "cat7": cat7,
        "cat8": cat8,
    }


def run_r_oracle(cases: dict[str, Any]) -> dict[str, Any]:
    rscript = shutil.which("Rscript")
    if not rscript:
        raise RuntimeError("Rscript not found in PATH")
    payload = json.dumps(cases).encode("utf-8")
    with tempfile.NamedTemporaryFile(mode="w", suffix=".R", encoding="utf-8", delete=False) as tf:
        tf.write(R_ORACLE_SCRIPT)
        script_path = tf.name
    try:
        proc = subprocess.run(
            [rscript, "--vanilla", script_path],
            input=payload,
            capture_output=True,
        )
    finally:
        try:
            os.unlink(script_path)
        except OSError:
            pass
    if proc.returncode != 0:
        raise RuntimeError(f"R oracle failed (rc={proc.returncode}):\n{proc.stderr.decode('utf-8', errors='replace')}")
    return json.loads(proc.stdout.decode("utf-8"))


def rel_or_abs_err(a: float, b: float) -> float:
    if math.isnan(a) and math.isnan(b):
        return 0.0
    if math.isinf(a) and math.isinf(b) and (a > 0) == (b > 0):
        return 0.0
    if not (math.isfinite(a) and math.isfinite(b)):
        return float("inf")
    denom = max(1.0, abs(a), abs(b))
    return abs(a - b) / denom


def run_oracle_self_check(seed: int, total_cases: int, verbose: bool) -> int:
    """Cross-verify R 4.4.1 oracle vs Python SciPy/Statsmodels/Lifelines oracle directly."""
    t0 = time.monotonic()
    cases = build_cases(seed, total_cases)
    r_out = run_r_oracle(cases)
    caps = r_out["capabilities"]

    max_err: dict[str, float] = defaultdict(float)
    checks: dict[str, int] = defaultdict(int)
    failures: list[str] = []

    def check(cat: str, cid: str, field: str, py_val: float | None, r_val: Any, tol: float) -> None:
        if py_val is None or not isinstance(r_val, (int, float)):
            return
        if not math.isfinite(float(py_val)) or not math.isfinite(float(r_val)):
            return
        err = rel_or_abs_err(float(py_val), float(r_val))
        checks[cat] += 1
        if err > max_err[cat]:
            max_err[cat] = err
        if err > tol:
            failures.append(f"[{cat}] {cid}.{field}: py={py_val:.12g} vs R={float(r_val):.12g} (err={err:.3e} > {tol:.1e})")

    # Cat 1: Special functions
    r1_map = {x["id"]: x for x in r_out["cat1"]}
    for tc in cases["cat1"]:
        rr = r1_map[tc["id"]]
        k = tc["kind"]
        if k == "lngamma":
            check("cat1_special", tc["id"], "lngamma", float(special.gammaln(tc["z"])), rr.get("val"), 1e-12)
        elif k == "erfc":
            check("cat1_special", tc["id"], "erfc", float(special.erfc(tc["x"])), rr.get("erfc"), 1e-12)
            check("cat1_special", tc["id"], "erf", float(special.erf(tc["x"])), rr.get("erf"), 1e-12)
        elif k == "binom":
            check("cat1_special", tc["id"], "binom_cdf", float(stats.binom.cdf(tc["k"], tc["n"], tc["p"])), rr.get("cdf"), 1e-12)
            check("cat1_special", tc["id"], "binom_pmf", float(stats.binom.pmf(tc["k"], tc["n"], tc["p"])), rr.get("pmf"), 1e-12)
        elif k == "beta":
            check("cat1_special", tc["id"], "betainc", float(special.betainc(tc["a"], tc["b"], tc["x"])), rr.get("cdf"), 1e-11)
            check("cat1_special", tc["id"], "betaincinv", float(special.betaincinv(tc["a"], tc["b"], tc["p"])), rr.get("inv"), 1e-10)
        elif k == "gamma":
            check("cat1_special", tc["id"], "gammainc", float(special.gammainc(tc["a"], tc["x"])), rr.get("p"), 1e-11)
            check("cat1_special", tc["id"], "gammaincc", float(special.gammaincc(tc["a"], tc["x"])), rr.get("q"), 1e-11)
            check("cat1_special", tc["id"], "gammaincinv", float(special.gammaincinv(tc["a"], tc["prob"])), rr.get("inv"), 1e-10)
        elif k == "normal":
            check("cat1_special", tc["id"], "norm_cdf", float(stats.norm.cdf(tc["z"])), rr.get("cdf"), 1e-13)
            check("cat1_special", tc["id"], "norm_pdf", float(stats.norm.pdf(tc["z"])), rr.get("pdf"), 1e-13)
            check("cat1_special", tc["id"], "norm_inv", float(stats.norm.ppf(tc["p"])), rr.get("inv"), 1e-12)
        elif k == "t":
            check("cat1_special", tc["id"], "t_cdf", float(stats.t.cdf(tc["x"], tc["df"])), rr.get("cdf"), 1e-12)
            check("cat1_special", tc["id"], "t_inv", float(stats.t.ppf(tc["p"], tc["df"])), rr.get("inv"), 1e-10)
        elif k == "f":
            check("cat1_special", tc["id"], "f_cdf", float(stats.f.cdf(tc["x"], tc["df1"], tc["df2"])), rr.get("cdf"), 1e-11)
            check("cat1_special", tc["id"], "f_inv", float(stats.f.ppf(tc["p"], tc["df1"], tc["df2"])), rr.get("inv"), 1e-10)
        elif k == "chi2":
            check("cat1_special", tc["id"], "chi2_cdf", float(stats.chi2.cdf(tc["x"], tc["df"])), rr.get("cdf"), 1e-12)
            check("cat1_special", tc["id"], "chi2_inv", float(stats.chi2.ppf(tc["p"], tc["df"])), rr.get("inv"), 1e-11)
        elif k == "ptukey":
            # R ptukey/qtukey (AS 190) has ~5e-9 CDF / ~2e-6 quantile limit vs SciPy (1e-12)
            check("cat1_special", tc["id"], "ptukey", float(stats.studentized_range.cdf(tc["q"], tc["k"], tc["df"])), rr.get("cdf"), 1e-8)
            check("cat1_special", tc["id"], "qtukey95", float(stats.studentized_range.ppf(0.95, tc["k"], tc["df"])), rr.get("q95"), 5e-6)
        elif k == "dunnett":
            py_sf = py_dunnett_sf(tc["q"], tc["n0"], tc["ns"], tc["df"])
            # R mvtnorm GenzBretz QMC has ~1e-5 MC jitter in 4-6D whereas py_dunnett_sf is exact to 1e-14
            check("cat1_special", tc["id"], "dunnett_sf", py_sf, rr.get("sf"), 2e-5)
        elif k == "smm":
            py_s = py_smm_sf(tc["c"], tc["m"], tc["df"])
            checks["cat1_special"] += 1
            if not (0.0 <= py_s <= 1.0):
                failures.append(f"[cat1] {tc['id']}: invalid SMM sf={py_s}")

    # Cat 2: Normality & Homoscedasticity
    r2_map = {x["id"]: x for x in r_out["cat2"]}
    for tc in cases["cat2"]:
        rr = r2_map[tc["id"]]
        if tc["kind"] == "normality":
            x = np.asarray(tc["x"], dtype=np.float64)
            sw = stats.shapiro(x)
            check("cat2_desc_diag", tc["id"], "shapiro_w", float(sw.statistic), rr.get("sw_w"), 1e-6)
            check("cat2_desc_diag", tc["id"], "shapiro_p", float(sw.pvalue), rr.get("sw_p"), 1e-5)
        elif tc["kind"] == "homoscedasticity":
            grps = [np.asarray(g, dtype=np.float64) for g in tc["groups"]]
            bt = stats.bartlett(*grps)
            bf = stats.levene(*grps, center="median")
            lv = stats.levene(*grps, center="mean")
            check("cat2_desc_diag", tc["id"], "bartlett_k2", float(bt.statistic), rr.get("bartlett_k2"), 1e-11)
            check("cat2_desc_diag", tc["id"], "bf_f", float(bf.statistic), rr.get("bf_f"), 1e-11)
            check("cat2_desc_diag", tc["id"], "lev_f", float(lv.statistic), rr.get("lev_f"), 1e-11)
        elif tc["kind"] == "outliers":
            res_rout = py_rout_1d(np.asarray(tc["x"]), tc["q_percent"])
            checks["cat2_desc_diag"] += 1
            if tc["injected"] and not set(tc["injected"]).issubset(set(res_rout["outlier_indices"])):
                if verbose:
                    print(f"  [info] ROUT {tc['id']} detected {res_rout['outlier_indices']} vs injected {tc['injected']}")

    # Cat 3: 1- & 2-sample tests
    r3_map = {x["id"]: x for x in r_out["cat3"]}
    for tc in cases["cat3"]:
        rr = r3_map[tc["id"]]
        if tc["kind"] == "two_sample":
            a, b = np.asarray(tc["a"]), np.asarray(tc["b"])
            ts = stats.ttest_ind(a, b, equal_var=True)
            tw = stats.ttest_ind(a, b, equal_var=False)
            check("cat3_twosample", tc["id"], "student_t", float(ts.statistic), rr.get("student_t"), 1e-11)
            check("cat3_twosample", tc["id"], "welch_t", float(tw.statistic), rr.get("welch_t"), 1e-11)
            check("cat3_twosample", tc["id"], "welch_df", float(tw.df), rr.get("welch_df"), 1e-11)
            mw_cc = stats.mannwhitneyu(a, b, method="asymptotic", use_continuity=True)
            check("cat3_twosample", tc["id"], "mw_u", float(mw_cc.statistic), rr.get("mw_u_asymp"), 1e-11)
            check("cat3_twosample", tc["id"], "mw_p_cc", float(mw_cc.pvalue), rr.get("mw_p_asymp_cc"), 1e-11)
        elif tc["kind"] == "paired":
            a, b = np.asarray(tc["a"]), np.asarray(tc["b"])
            tp = stats.ttest_rel(b, a)
            tr = stats.ttest_rel(np.log(b), np.log(a))
            check("cat3_twosample", tc["id"], "paired_t", float(tp.statistic), rr.get("paired_t"), 1e-11)
            check("cat3_twosample", tc["id"], "ratio_t", float(tr.statistic), rr.get("ratio_t"), 1e-11)
        elif tc["kind"] == "one_sample":
            t1 = stats.ttest_1samp(np.asarray(tc["x"]), tc["mu"])
            check("cat3_twosample", tc["id"], "one_sample_t", float(t1.statistic), rr.get("t"), 1e-11)

    # Cat 4: ANOVA & Post-Hoc
    r4_map = {x["id"]: x for x in r_out["cat4"]}
    for tc in cases["cat4"]:
        rr = r4_map[tc["id"]]
        if tc["kind"] == "oneway":
            grps = [np.asarray(g) for g in tc["groups"]]
            f1 = stats.f_oneway(*grps)
            kw = stats.kruskal(*grps)
            check("cat4_anova_posthoc", tc["id"], "oneway_f", float(f1.statistic), rr.get("f"), 1e-11)
            check("cat4_anova_posthoc", tc["id"], "kw_h", float(kw.statistic), rr.get("kw_h"), 1e-11)
            ph = py_posthoc_all(grps)
            if isinstance(rr.get("dunnett_padj"), list):
                for j_d, (d_py, d_r) in enumerate(zip(ph["dunnett"], rr["dunnett_padj"])):
                    # emmeans adjust="mvt" uses mvtnorm::pmvt with default abseps=1e-3 (Monte Carlo)
                    check("cat4_anova_posthoc", tc["id"], f"dunnett_p_{j_d}", d_py["p_adj"], d_r, 5e-4)
        elif tc["kind"] == "rm_oneway":
            mat = np.asarray(tc["matrix"], dtype=np.float64)
            rm = py_rm_oneway_sphericity(mat)
            fr = stats.friedmanchisquare(*[mat[:, j] for j in range(mat.shape[1])])
            check("cat4_anova_posthoc", tc["id"], "rm_f", rm["f"], rr.get("rm_f"), 1e-11)
            check("cat4_anova_posthoc", tc["id"], "gg_eps", rm["gg_eps"], rr.get("gg_eps"), 1e-11)
            check("cat4_anova_posthoc", tc["id"], "gg_p", rm["gg_p"], rr.get("gg_p"), 1e-11)
            r_hf_clamped = min(1.0, float(rr["hf_eps"])) if isinstance(rr.get("hf_eps"), (int, float)) else None
            check("cat4_anova_posthoc", tc["id"], "hf_eps", rm["hf_eps"], r_hf_clamped, 1e-11)
            check("cat4_anova_posthoc", tc["id"], "hf_p", rm["hf_p"], rr.get("hf_p"), 1e-11)
            check("cat4_anova_posthoc", tc["id"], "friedman_q", float(fr.statistic), rr.get("friedman_q"), 1e-11)
        elif tc["kind"] == "twoway_type3":
            py_t3 = py_twoway_type3(tc["y"], tc["A"], tc["B"])
            check("cat4_anova_posthoc", tc["id"], "t3_ss_A", py_t3["ss_A"], rr.get("ss_A"), 1e-10)
            check("cat4_anova_posthoc", tc["id"], "t3_ss_B", py_t3["ss_B"], rr.get("ss_B"), 1e-10)
            check("cat4_anova_posthoc", tc["id"], "t3_ss_AB", py_t3["ss_AB"], rr.get("ss_AB"), 1e-10)
            if HAS_STATSMODELS:
                df2 = pd.DataFrame({"y": tc["y"], "A": tc["A"], "B": tc["B"]})
                mod = sm_ols("y ~ C(A, Sum) * C(B, Sum)", data=df2).fit()
                t3 = sm_anova_lm(mod, typ=3)
                check("cat4_anova_posthoc", tc["id"], "sm_t3_ss_A", float(t3.loc["C(A, Sum)", "sum_sq"]), rr.get("ss_A"), 1e-10)
                check("cat4_anova_posthoc", tc["id"], "sm_t3_ss_B", float(t3.loc["C(B, Sum)", "sum_sq"]), rr.get("ss_B"), 1e-10)
                check("cat4_anova_posthoc", tc["id"], "sm_t3_ss_AB", float(t3.loc["C(A, Sum):C(B, Sum)", "sum_sq"]), rr.get("ss_AB"), 1e-10)
        elif tc["kind"] == "padjust":
            pa = py_padjust_all(tc["pvals"], tc["q"])
            for j, (pv_py, pv_r) in enumerate(zip(pa["bh"], rr.get("bh", []))):
                check("cat4_anova_posthoc", tc["id"], f"bh_{j}", pv_py, pv_r, 1e-12)

    # Cat 5: REML Mixed-Effects & Nested Models
    r5_map = {x["id"]: x for x in r_out["cat5"]}
    for tc in cases["cat5"]:
        rr = r5_map[tc["id"]]
        if tc["kind"] == "reml_rm2_both":
            continue
        y = np.asarray(tc["y"], dtype=np.float64)
        if tc["kind"] == "reml_rm2":
            lvA = list(dict.fromkeys(tc["A"]))
            lvB = list(dict.fromkeys(tc["B"]))
            X = np.zeros((len(y), len(lvA) * len(lvB)), dtype=np.float64)
            for idx_r, (a_v, b_v) in enumerate(zip(tc["A"], tc["B"])):
                X[idx_r, lvA.index(a_v) * len(lvB) + lvB.index(b_v)] = 1.0
            grp = tc["subj"]
            u_key, e_key = "var_subj", "var_res"
        else:
            fac = tc["cond"] if tc["kind"] == "reml_rm1" else tc["grp"]
            grp = tc["subj"] if tc["kind"] == "reml_rm1" else tc["bio"]
            levels = list(dict.fromkeys(fac))
            X = np.zeros((len(y), len(levels)), dtype=np.float64)
            for idx_r, lv in enumerate(fac):
                X[idx_r, levels.index(lv)] = 1.0
            u_key = "var_subj" if tc["kind"] == "reml_rm1" else "var_bio"
            e_key = "var_res" if tc["kind"] == "reml_rm1" else "var_tech"
        reml = py_profiled_reml_random_intercept(y, X, np.asarray(grp))
        check("cat5_reml_nested", tc["id"], "var_u", reml["var_u"], rr.get(u_key), 1e-5)
        check("cat5_reml_nested", tc["id"], "var_e", reml["var_e"], rr.get(e_key), 1e-5)

    # Cat 6: Contingency, ROC, Survival, Correlation, PCA
    r6_map = {x["id"]: x for x in r_out["cat6"]}
    for tc in cases["cat6"]:
        rr = r6_map[tc["id"]]
        k = tc["kind"]
        if k == "contingency_2x2":
            m = np.array(tc["table"], dtype=np.int64).reshape(2, 2)
            ft = stats.fisher_exact(m)
            c_no = stats.chi2_contingency(m, correction=False)
            check("cat6_cont_roc_surv_mv", tc["id"], "fisher_p", float(ft.pvalue), rr.get("fisher_p"), 1e-11)
            check("cat6_cont_roc_surv_mv", tc["id"], "chi2", float(c_no.statistic), rr.get("chi2"), 1e-11)
            bp_lo, bp_hi = py_baptista_pike_or_ci(int(m[0, 0]), int(m[0, 1]), int(m[1, 0]), int(m[1, 1]))
            checks["cat6_cont_roc_surv_mv"] += 1
            if not (bp_lo >= 0.0 and (math.isinf(bp_hi) or bp_hi >= bp_lo)):
                failures.append(f"[cat6] {tc['id']}: invalid BP CI ({bp_lo}, {bp_hi})")
        elif k == "roc":
            dl = py_delong_roc(np.asarray(tc["labels"]), np.asarray(tc["scores1"]), np.asarray(tc["scores2"]))
            check("cat6_cont_roc_surv_mv", tc["id"], "roc_auc1", dl["auc1"], rr.get("auc1"), 1e-12)
            check("cat6_cont_roc_surv_mv", tc["id"], "delong_se1", dl["delong_se1"], rr.get("delong_se1"), 1e-11)
            check("cat6_cont_roc_surv_mv", tc["id"], "delong_paired_z", dl["delong_paired_z"], rr.get("delong_paired_z"), 1e-11)
            check("cat6_cont_roc_surv_mv", tc["id"], "delong_paired_p", dl["delong_paired_p"], rr.get("delong_paired_p"), 1e-11)
        elif k == "survival":
            sv = py_survival_km_and_tests(np.asarray(tc["time"]), np.asarray(tc["event"]), tc["group"])
            for j, (s_py, s_r) in enumerate(zip(sv["km_surv"], rr.get("km_surv", []))):
                check("cat6_cont_roc_surv_mv", tc["id"], f"km_s_{j}", s_py, s_r, 1e-12)
            for j, (se_py, se_r) in enumerate(zip(sv["km_greenwood_se"], rr.get("km_greenwood_se", []))):
                if math.isfinite(se_py):
                    check("cat6_cont_roc_surv_mv", tc["id"], f"km_gw_se_{j}", se_py, se_r, 1e-11)
            for j, (lo_py, lo_r) in enumerate(zip(sv["km_lower"], rr.get("km_lower", []))):
                if math.isfinite(lo_py):
                    check("cat6_cont_roc_surv_mv", tc["id"], f"km_lo_{j}", lo_py, lo_r, 1e-11)
            check("cat6_cont_roc_surv_mv", tc["id"], "logrank_chi2", sv["logrank_chi2"], rr.get("logrank_chi2"), 1e-11)
            if HAS_LIFELINES:
                check("cat6_cont_roc_surv_mv", tc["id"], "ll_logrank_chi2", sv["logrank_chi2"], sv["ll_logrank_chi2"], 1e-11)
                check("cat6_cont_roc_surv_mv", tc["id"], "ll_gbw_chi2", sv["gbw_chi2"], sv["ll_gbw_chi2"], 1e-11)
        elif k == "correlation":
            x, y = np.asarray(tc["x"]), np.asarray(tc["y"])
            check("cat6_cont_roc_surv_mv", tc["id"], "pearson_r", float(stats.pearsonr(x, y).statistic), rr.get("pearson_r"), 1e-12)
            check("cat6_cont_roc_surv_mv", tc["id"], "spearman_rho", float(stats.spearmanr(x, y).statistic), rr.get("spearman_rho"), 1e-12)
            check("cat6_cont_roc_surv_mv", tc["id"], "kendall_tau", float(stats.kendalltau(x, y).statistic), rr.get("kendall_tau"), 1e-12)
        elif k == "pca":
            mat = np.asarray(tc["matrix"], dtype=np.float64)
            Xc = mat - np.mean(mat, axis=0)
            if tc["standardize"]:
                Xc = Xc / np.std(mat, axis=0, ddof=1)
            _, s_vals, _ = np.linalg.svd(Xc, full_matrices=False)
            eigs = (s_vals ** 2) / (mat.shape[0] - 1)
            for j, (e_py, e_r) in enumerate(zip(eigs.tolist(), rr.get("eigenvalues", []))):
                check("cat6_cont_roc_surv_mv", tc["id"], f"pca_eig_{j}", e_py, e_r, 1e-11)

    # Cat 7: NLReg + NIST StRD
    r7_map = {x["id"]: x for x in r_out["cat7"]}
    for tc in cases["cat7"]:
        rr = r7_map[tc["id"]]
        k = tc["kind"]
        if k == "nlreg_4pl" and isinstance(rr.get("rss"), (int, float)):
            fn = lambda b, x: b[0] + (b[1] - b[0]) / (1.0 + 10.0 ** ((b[2] - x) * b[3]))
            fit = py_nlreg_fit_and_profile_ci(fn, np.asarray(tc["x"]), np.asarray(tc["y"]), tc["init"], None)
            check("cat7_nlreg", tc["id"], "4pl_rss", fit["rss"], rr["rss"], 1e-6)
        elif k == "nlreg_5pl" and isinstance(rr.get("rss"), (int, float)):
            fit = py_nlreg_fit_and_profile_ci(py_5pl_logec50, np.asarray(tc["x"]), np.asarray(tc["y"]), tc["init"])
            check("cat7_nlreg", tc["id"], "5pl_rss", fit["rss"], rr["rss"], 1e-5)
        elif k == "nlreg_mm" and isinstance(rr.get("rss"), (int, float)):
            fn = lambda b, x: b[0] * x / (b[1] + x)
            fit = py_nlreg_fit_and_profile_ci(fn, np.asarray(tc["x"]), np.asarray(tc["y"]), tc["init"])
            check("cat7_nlreg", tc["id"], "mm_rss", fit["rss"], rr["rss"], 1e-7)
        elif k == "nlreg_decay1" and isinstance(rr.get("rss"), (int, float)):
            fn = lambda b, x: b[1] + (b[0] - b[1]) * np.exp(-b[2] * x)
            fit = py_nlreg_fit_and_profile_ci(fn, np.asarray(tc["x"]), np.asarray(tc["y"]), tc["init"])
            check("cat7_nlreg", tc["id"], "decay1_rss", fit["rss"], rr["rss"], 1e-7)

    # NIST StRD certified benchmark self-check
    if NIST_STRD_B64:
        nist = load_nist_strd()
        nist_fns = {
            "Misra1a": lambda b, x: b[0] * (1.0 - np.exp(-b[1] * x)),
            "DanWood": lambda b, x: b[0] * (x ** b[1]),
            "Chwirut2": lambda b, x: np.exp(-b[0] * x) / (b[1] + b[2] * x),
            "Lanczos3": lambda b, x: b[0] * np.exp(-b[1] * x) + b[2] * np.exp(-b[3] * x) + b[4] * np.exp(-b[5] * x),
            "Gauss1": lambda b, x: b[0] * np.exp(-b[1] * x) + b[2] * np.exp(-((x - b[3]) ** 2) / (b[4] ** 2)) + b[5] * np.exp(-((x - b[6]) ** 2) / (b[7] ** 2)),
            "Hahn1": lambda b, x: (b[0] + b[1] * x + b[2] * x ** 2 + b[3] * x ** 3) / (1.0 + b[4] * x + b[5] * x ** 2 + b[6] * x ** 3),
            "Thurber": lambda b, x: (b[0] + b[1] * x + b[2] * x ** 2 + b[3] * x ** 3) / (1.0 + b[4] * x + b[5] * x ** 2 + b[6] * x ** 3),
        }
        for name, d in nist.items():
            x, y, cert = np.asarray(d["x"]), np.asarray(d["y"]), np.asarray(d["cert"])
            rss_cert_eval = float(np.sum((y - nist_fns[name](cert, x)) ** 2))
            check("cat7_nist_strd", name, "cert_rss", rss_cert_eval, d["rss"], 1e-9)

    elapsed = time.monotonic() - t0
    print(f"Dual-Oracle Self-Check (seed={seed}, cases={total_cases}, elapsed={elapsed:.2f}s)")
    print(f"  Python: {sys.version.split()[0]} | statsmodels={HAS_STATSMODELS} | lifelines={HAS_LIFELINES}")
    print(f"  R: {caps['r_version']} | car={caps['car']} emmeans={caps['emmeans']} survival={caps['survival']} nlme={caps['nlme']} lme4={caps['lme4']} pROC={caps['pROC']} drc={caps['drc']}")
    for cat in sorted(checks):
        print(f"  {cat:24s}: {checks[cat]:5d} checks | max_err = {max_err[cat]:.3e}")
    print(f"  Total failures: {len(failures)}")
    for f in failures[:25]:
        print("   FAIL:", f)
    return 1 if failures else 0


# ---------------------------------------------------------------------------
# Single-Process Batched TypeScript Worker (`npx tsx -e` over stdin/stdout)
# ---------------------------------------------------------------------------
TS_WORKER = r"""
import fs from "node:fs";
import {
  // Math special & distributions
  lnGamma,
  erf,
  erfc,
  regularizedIncompleteBeta,
  inverseRegularizedIncompleteBeta,
  regularizedIncompleteGammaP,
  regularizedIncompleteGammaQ,
  inverseRegularizedIncompleteGammaP,
  normalPdf,
  normalCdf,
  normalQuantile,
  tCdf,
  tQuantile,
  fCdf,
  fQuantile,
  chi2Cdf,
  chi2Quantile,
  binomialPmf,
  binomialCdf,
  studentizedRangeCdf,
  studentizedRangeQuantile,
  dunnettSf,
  dunnettCdf,
  smmSf,
  smmCdf,
  // Stats
  computeDescriptive,
  shapiroWilk,
  dagostinoPearson,
  andersonDarling,
  lognormalityComparison,
  leveneTest,
  brownForsytheTest,
  bartlettTest,
  grubbsTest,
  routOutliers,
  oneSampleTTest,
  oneSampleWilcoxon,
  studentTTest,
  welchTTest,
  pairedTTest,
  ratioPairedTTest,
  mannWhitneyU,
  wilcoxonSignedRank,
  oneWayAnova,
  welchOneWayAnova,
  brownForsytheOneWayAnova,
  kruskalWallis,
  friedmanTest,
  rmOneWayAnova,
  rmTwoWayMixedAnova,
  rmTwoWayBothAnova,
  twoWayAnovaType3,
  adjustBonferroni,
  adjustSidak,
  adjustHolm,
  adjustHolmSidak,
  adjustBenjaminiHochberg,
  adjustBenjaminiKriegerYekutieli,
  tukeyHsd,
  dunnettTest,
  gamesHowell,
  dunnettT3,
  dunnTest,
  dunnFriedmanTest,
  bonferroniPostHoc,
  sidakPostHoc,
  holmSidakPostHoc,
  fdrPostHoc,
  fitRemlOneWayRM,
  fitRemlTwoWayRM,
  nestedModelFromTidy,
  fisherExact2x2,
  fisherExactRxC,
  pearsonChiSquare,
  cochranArmitageTrend,
  baptistaPikeOrCI,
  woolfOrCI,
  relativeRiskCI,
  computeRocCurve,
  hanleyMcNeilSE,
  compareRocCurvesDeLongPaired,
  compareRocCurvesDeLongUnpaired,
  wilsonCI,
  kaplanMeier,
  compareSurvivalCurves,
  survivalHazardRatios,
  pearsonCorrelation,
  spearmanCorrelation,
  kendallTauB,
  pca,
  // NLReg + SelfTest
  fitNonlinear,
  fitGlobalNonlinear,
  computeProfileLikelihoodCIs,
  compareModelsFTest,
  compareModelsAICc,
  fitSimpleLinearRegression,
  compareLinearSlopesAncova,
  interpolateYFromX,
  interpolateXFromY,
  demingRegression,
  passingBablokRegression,
  compileCustomEquation,
  runScientificSelfTest,
} from "./packages/stat-core/src/index";

const inp = JSON.parse(fs.readFileSync(0, "utf8"));

const sn = (v: unknown): number | string | null => {
  if (typeof v !== "number") return null;
  if (Number.isNaN(v)) return "NaN";
  if (v === Infinity) return "Inf";
  if (v === -Infinity) return "-Inf";
  return v;
};
const sa = (arr: ArrayLike<number> | undefined | null) =>
  arr ? Array.from(arr, (v) => sn(v)) : null;

const out: Record<string, unknown[]> & { selftest?: unknown } = {
  cat1: [],
  cat2: [],
  cat3: [],
  cat4: [],
  cat5: [],
  cat6: [],
  cat7: [],
  cat7_nist: [],
  cat8: [],
};

// --- Cat 1: Special functions & distributions ---
for (const tc of inp.cat1) {
  const k = tc.kind;
  const r: Record<string, unknown> = { id: tc.id, kind: k };
  try {
    if (k === "lngamma") {
      r.val = sn(lnGamma(tc.z));
    } else if (k === "erfc") {
      r.erfc = sn(erfc(tc.x));
      r.erf = sn(erf(tc.x));
    } else if (k === "binom") {
      r.cdf = sn(binomialCdf(tc.k, tc.n, tc.p));
      r.pmf = sn(binomialPmf(tc.k, tc.n, tc.p));
    } else if (k === "beta") {
      r.cdf = sn(regularizedIncompleteBeta(tc.x, tc.a, tc.b));
      r.inv = sn(inverseRegularizedIncompleteBeta(tc.p, tc.a, tc.b));
    } else if (k === "gamma") {
      r.p = sn(regularizedIncompleteGammaP(tc.a, tc.x));
      r.q = sn(regularizedIncompleteGammaQ(tc.a, tc.x));
      r.inv = sn(inverseRegularizedIncompleteGammaP(tc.a, tc.prob));
    } else if (k === "normal") {
      r.cdf = sn(normalCdf(tc.z));
      r.pdf = sn(normalPdf(tc.z));
      r.inv = sn(normalQuantile(tc.p));
    } else if (k === "t") {
      r.cdf = sn(tCdf(tc.x, tc.df));
      r.inv = sn(tQuantile(tc.p, tc.df));
    } else if (k === "f") {
      r.cdf = sn(fCdf(tc.x, tc.df1, tc.df2));
      r.inv = sn(fQuantile(tc.p, tc.df1, tc.df2));
    } else if (k === "chi2") {
      r.cdf = sn(chi2Cdf(tc.x, tc.df));
      r.inv = sn(chi2Quantile(tc.p, tc.df));
    } else if (k === "ptukey") {
      r.cdf = sn(studentizedRangeCdf(tc.q, tc.k, tc.df));
      r.q95 = sn(studentizedRangeQuantile(0.95, tc.k, tc.df));
    } else if (k === "dunnett") {
      const lams = (tc.ns as number[]).map((n) => Math.sqrt(n / (tc.n0 + n)));
      r.sf = sn(dunnettSf(tc.q, lams, tc.df, true));
      r.cdf = sn(dunnettCdf(tc.q, lams, tc.df, true));
    } else if (k === "smm") {
      r.sf = sn(smmSf(tc.c, tc.m, tc.df));
      r.cdf = sn(smmCdf(tc.c, tc.m, tc.df));
    }
  } catch (err) {
    r.error = String(err);
  }
  out.cat1.push(r);
}

// --- Cat 2: Descriptive, Normality, Homoscedasticity, Outliers ---
for (const tc of inp.cat2) {
  const k = tc.kind;
  const r: Record<string, unknown> = { id: tc.id, kind: k };
  try {
    if (k === "normality") {
      const desc = computeDescriptive(tc.x);
      r.mean = sn(desc.mean);
      r.sd = sn(desc.sd);
      r.sem = sn(desc.sem);
      r.median = sn(desc.median);
      r.iqr = sn(desc.iqr);
      r.ci = [sn(desc.ciLower), sn(desc.ciUpper)];
      r.geomean = sn(desc.geometricMean);
      r.geosdf = sn(desc.geometricSdFactor);
      r.cv_pct = sn(desc.cvPercent);
      r.skewness = sn(desc.skewness);
      r.kurtosis = sn(desc.kurtosis);
      const sw = shapiroWilk(tc.x);
      r.sw_w = sn(sw.w);
      r.sw_p = sn(sw.pValue);
      if (tc.x.length >= 8) {
        const dp = dagostinoPearson(tc.x);
        r.dp_k2 = sn(dp.k2);
        r.dp_p = sn(dp.pValue);
      }
      const ad = andersonDarling(tc.x);
      r.ad_a2 = sn(ad.a2);
      r.ad_p = sn(ad.pValue);
      const ln = lognormalityComparison(tc.x);
      if (ln) {
        r.aicc_norm = sn(ln.aiccNormal);
        r.aicc_lognorm = sn(ln.aiccLognormal);
      }
    } else if (k === "homoscedasticity") {
      const bt = bartlettTest(tc.groups);
      const bf = brownForsytheTest(tc.groups);
      const lv = leveneTest(tc.groups, "mean");
      r.bartlett_k2 = sn(bt.chi2);
      r.bartlett_p = sn(bt.pValue);
      r.bf_f = sn(bf.f);
      r.bf_p = sn(bf.pValue);
      r.lev_f = sn(lv.f);
      r.lev_p = sn(lv.pValue);
    } else if (k === "outliers") {
      const gr = grubbsTest(tc.x, 0.05);
      r.grubbs_g = sn(gr.g);
      r.grubbs_gcrit = sn(gr.gCrit);
      r.grubbs_p = sn(gr.pValue);
      r.grubbs_idx = gr.outlierIndex;
      r.grubbs_is = gr.isOutlier;
      const rt = routOutliers(tc.x, tc.q_percent);
      r.rout_loc = sn(rt.location);
      r.rout_rsdr = sn(rt.rsdr);
      r.rout_indices = [...rt.outlierIndices].sort((a, b) => a - b);
    }
  } catch (err) {
    r.error = String(err);
  }
  out.cat2.push(r);
}

// --- Cat 3: 1- & 2-sample tests ---
for (const tc of inp.cat3) {
  const k = tc.kind;
  const r: Record<string, unknown> = { id: tc.id, kind: k };
  try {
    if (k === "two_sample") {
      const ts = studentTTest(tc.a, tc.b);
      const tw = welchTTest(tc.a, tc.b);
      r.student_t = sn(ts.statistic);
      r.student_df = sn(ts.df);
      r.student_p = sn(ts.pValue);
      r.student_ci = [sn(ts.ciLower), sn(ts.ciUpper)];
      r.cohens_d = sn(ts.effectSize.cohensD);
      r.hedges_g = sn(ts.effectSize.hedgesG);
      r.welch_t = sn(tw.statistic);
      r.welch_df = sn(tw.df);
      r.welch_p = sn(tw.pValue);
      r.welch_ci = [sn(tw.ciLower), sn(tw.ciUpper)];
      const mwAuto = mannWhitneyU(tc.a, tc.b, { continuityCorrection: true });
      const mwAsympCc = mannWhitneyU(tc.a, tc.b, { exact: false, continuityCorrection: true });
      const mwAsympNoCc = mannWhitneyU(tc.a, tc.b, { exact: false, continuityCorrection: false });
      r.mw_u = sn(mwAuto.statistic);
      r.mw_exact = Boolean(mwAuto.exact);
      r.mw_p_auto = sn(mwAuto.pValue);
      r.mw_p_cc = sn(mwAsympCc.pValue);
      r.mw_p_nocc = sn(mwAsympNoCc.pValue);
      r.hl_est = sn(mwAuto.difference);
      r.hl_ci = [sn(mwAuto.ciLower), sn(mwAuto.ciUpper)];
      r.rank_biserial_r = sn(mwAuto.effectSize.rankBiserialR);
    } else if (k === "paired") {
      const tp = pairedTTest(tc.a, tc.b);
      r.paired_t = sn(tp.statistic);
      r.paired_df = sn(tp.df);
      r.paired_p = sn(tp.pValue);
      r.paired_ci = [sn(tp.ciLower), sn(tp.ciUpper)];
      const tr = ratioPairedTTest(tc.a, tc.b);
      r.ratio_t = sn(tr.statistic);
      r.ratio_df = sn(tr.df);
      r.ratio_p = sn(tr.pValue);
      r.ratio_gmr = sn(tr.effectSize.geometricMeanRatio);
      r.ratio_ci = [sn(tr.effectSize.geometricCiLower), sn(tr.effectSize.geometricCiUpper)];
      const wxAuto = wilcoxonSignedRank(tc.a, tc.b, { continuityCorrection: true });
      const wxCc = wilcoxonSignedRank(tc.a, tc.b, { exact: false, continuityCorrection: true });
      const wxNoCc = wilcoxonSignedRank(tc.a, tc.b, { exact: false, continuityCorrection: false });
      const wxPrattCc = wilcoxonSignedRank(tc.a, tc.b, { exact: false, continuityCorrection: true, zeroHandling: "pratt" });
      const wxPrattNoCc = wilcoxonSignedRank(tc.a, tc.b, { exact: false, continuityCorrection: false, zeroHandling: "pratt" });
      r.wilcox_w = sn(wxAuto.statistic);
      r.wilcox_exact = Boolean(wxAuto.exact);
      r.wilcox_p_auto = sn(wxAuto.pValue);
      r.wilcox_p_cc = sn(wxCc.pValue);
      r.wilcox_p_nocc = sn(wxNoCc.pValue);
      r.pratt_w = sn(wxPrattCc.statistic);
      r.pratt_p_cc = sn(wxPrattCc.pValue);
      r.pratt_p_nocc = sn(wxPrattNoCc.pValue);
    } else if (k === "one_sample") {
      const t1 = oneSampleTTest(tc.x, tc.mu);
      r.t = sn(t1.statistic);
      r.df = sn(t1.df);
      r.p = sn(t1.pValue);
      r.ci = [sn(t1.ciLower), sn(t1.ciUpper)];
      const wx1Cc = oneSampleWilcoxon(tc.x, tc.mu, { exact: false, continuityCorrection: true, zeroHandling: "wilcoxon" });
      const wx1NoCc = oneSampleWilcoxon(tc.x, tc.mu, { exact: false, continuityCorrection: false, zeroHandling: "wilcoxon" });
      const wx1PrattCc = oneSampleWilcoxon(tc.x, tc.mu, { exact: false, continuityCorrection: true, zeroHandling: "pratt" });
      const wx1PrattNoCc = oneSampleWilcoxon(tc.x, tc.mu, { exact: false, continuityCorrection: false, zeroHandling: "pratt" });
      r.wx1_p_cc = sn(wx1Cc.pValue);
      r.wx1_p_nocc = sn(wx1NoCc.pValue);
      r.wx1_pratt_p_cc = sn(wx1PrattCc.pValue);
      r.wx1_pratt_p_nocc = sn(wx1PrattNoCc.pValue);
    }
  } catch (err) {
    r.error = String(err);
  }
  out.cat3.push(r);
}

// --- Cat 4: ANOVA & All 9 Post-Hoc Methods ---
for (const tc of inp.cat4) {
  const k = tc.kind;
  const r: Record<string, unknown> = { id: tc.id, kind: k };
  try {
    if (k === "oneway") {
      const named = (tc.groups as number[][]).map((vals, i) => ({
        id: `G${i}`,
        name: `G${i}`,
        values: vals,
      }));
      const aov = oneWayAnova(named);
      r.ss_b = sn(aov.table[0]?.ss);
      r.ss_w = sn(aov.table[1]?.ss);
      r.df_b = sn(aov.omnibus.df1);
      r.df_w = sn(aov.omnibus.df2);
      r.f = sn(aov.omnibus.statistic);
      r.p = sn(aov.omnibus.pValue);
      r.eta2 = sn(aov.effectSize?.etaSquared);
      r.omega2 = sn(aov.effectSize?.omegaSquared);

      const wf = welchOneWayAnova(named);
      r.welch_f = sn(wf.omnibus.statistic);
      r.welch_df1 = sn(wf.omnibus.df1);
      r.welch_df2 = sn(wf.omnibus.df2);
      r.welch_p = sn(wf.omnibus.pValue);

      const bf = brownForsytheOneWayAnova(named);
      r.bf_f = sn(bf.omnibus.statistic);
      r.bf_df1 = sn(bf.omnibus.df1);
      r.bf_df2 = sn(bf.omnibus.df2);
      r.bf_p = sn(bf.omnibus.pValue);

      const kw = kruskalWallis(named);
      r.kw_h = sn(kw.omnibus.statistic);
      r.kw_df = sn(kw.omnibus.df1);
      r.kw_p = sn(kw.omnibus.pValue);

      const tk = tukeyHsd(named);
      r.tukey = tk.comparisons.map((c) => ({
        a: c.groupAId, b: c.groupBId, diff: sn(c.meanDiff), q: sn(c.statistic), p: sn(c.adjustedPValue), ci: [sn(c.ciLower), sn(c.ciUpper)],
      }));
      const dn = dunnettTest(named, "G0");
      r.dunnett = dn.comparisons.map((c) => ({
        a: c.groupAId, b: c.groupBId, diff: sn(c.meanDiff), t: sn(c.statistic), p: sn(c.adjustedPValue),
      }));
      const gh = gamesHowell(named);
      r.games_howell = gh.comparisons.map((c) => ({
        a: c.groupAId, b: c.groupBId, diff: sn(c.meanDiff), q: sn(c.statistic), df: sn(c.df), p: sn(c.adjustedPValue), ci: [sn(c.ciLower), sn(c.ciUpper)],
      }));
      const t3 = dunnettT3(named);
      r.dunnett_t3 = t3.comparisons.map((c) => ({
        a: c.groupAId, b: c.groupBId, diff: sn(c.meanDiff), t: sn(c.statistic), df: sn(c.df), p: sn(c.adjustedPValue),
      }));
      const dunn = dunnTest(named, { adjustment: "bonferroni" });
      const dunnHolm = dunnTest(named, { adjustment: "holm" });
      const dunnBh = dunnTest(named, { adjustment: "bh" });
      const dunnSidak = dunnTest(named, { adjustment: "sidak" });
      r.dunn = dunn.comparisons.map((c, idx) => ({
        a: c.groupAId,
        b: c.groupBId,
        z: sn(c.statistic),
        p_raw: sn(c.rawPValue),
        p_bonf: sn(c.adjustedPValue),
        p_holm: sn(dunnHolm.comparisons[idx]?.adjustedPValue),
        p_bh: sn(dunnBh.comparisons[idx]?.adjustedPValue),
        p_sidak: sn(dunnSidak.comparisons[idx]?.adjustedPValue),
      }));
      const phBonf = bonferroniPostHoc(named);
      const phSidak = sidakPostHoc(named);
      const phHs = holmSidakPostHoc(named);
      const phBh = fdrPostHoc(named, "bh_fdr");
      const phBky = fdrPostHoc(named, "bky_fdr");
      r.ph_bonf = phBonf.comparisons.map((c) => sn(c.adjustedPValue));
      r.ph_sidak = phSidak.comparisons.map((c) => sn(c.adjustedPValue));
      r.ph_hs = phHs.comparisons.map((c) => sn(c.adjustedPValue));
      r.ph_bh = phBh.comparisons.map((c) => sn(c.adjustedPValue));
      r.ph_bky = phBky.comparisons.map((c) => sn(c.adjustedPValue));
    } else if (k === "rm_oneway") {
      const rmGG = rmOneWayAnova(tc.matrix, { sphericityCorrection: "geisser_greenhouse" });
      const rmHF = rmOneWayAnova(tc.matrix, { sphericityCorrection: "huynh_feldt" });
      const rmNo = rmOneWayAnova(tc.matrix, { sphericityCorrection: "none" });
      r.rm_ss = sn(rmNo.table[0]?.ss);
      r.rm_err_ss = sn(rmNo.table[2]?.ss);
      r.rm_f = sn(rmNo.omnibus.statistic);
      r.rm_p = sn(rmNo.omnibus.pValue);
      r.gg_eps = sn(rmGG.sphericity?.epsilonGG);
      r.gg_p = sn(rmGG.omnibus.pValue);
      r.hf_eps = sn(rmHF.sphericity?.epsilonHF);
      r.hf_p = sn(rmHF.omnibus.pValue);
      const fr = friedmanTest(tc.matrix);
      r.friedman_q = sn(fr.omnibus.statistic);
      r.friedman_df = sn(fr.omnibus.df1);
      r.friedman_p = sn(fr.omnibus.pValue);
      const nCond = (tc.matrix[0] as number[]).length;
      const cIds = Array.from({ length: nCond }, (_, j) => `C${j}`);
      const dfr = dunnFriedmanTest(tc.matrix, cIds, cIds);
      r.dunn_friedman = dfr.comparisons.map((c) => ({
        a: c.groupAId, b: c.groupBId, z: sn(c.statistic), p_raw: sn(c.rawPValue), p_bonf: sn(c.adjustedPValue),
      }));
    } else if (k === "rm_twoway") {
      const mat = tc.matrix as number[][];
      const bet = tc.between as string[];
      const W = mat[0]!.length;
      const withinLevels = Array.from({ length: W }, (_, j) => `W${j}`);
      const subjects = mat.map((row, idx) => ({
        subjectId: `S${idx}`,
        betweenGroup: bet[idx]!,
        withinValues: row,
      }));
      const rmNo = rmTwoWayMixedAnova({ subjects, withinLevels, method: "rm_column", sphericityCorrection: "none" });
      const rmGG = rmTwoWayMixedAnova({ subjects, withinLevels, method: "rm_column", sphericityCorrection: "geisser_greenhouse" });
      const rmHF = rmTwoWayMixedAnova({ subjects, withinLevels, method: "rm_column", sphericityCorrection: "huynh_feldt" });
      const effBy = (res: typeof rmNo, src: string) => res.effects.find((e) => e.source === src);
      r.b_f = sn(effBy(rmNo, "row_factor")?.f);
      r.b_p = sn(effBy(rmNo, "row_factor")?.pValue);
      r.w_f = sn(effBy(rmNo, "column_factor")?.f);
      r.w_p = sn(effBy(rmNo, "column_factor")?.pValue);
      r.bw_f = sn(effBy(rmNo, "interaction")?.f);
      r.bw_p = sn(effBy(rmNo, "interaction")?.pValue);
      r.gg_eps = sn(effBy(rmGG, "column_factor")?.epsilonGG);
      r.gg_w_p = sn(effBy(rmGG, "column_factor")?.pValue);
      r.hf_eps = sn(effBy(rmHF, "column_factor")?.epsilonHF);
      r.hf_w_p = sn(effBy(rmHF, "column_factor")?.pValue);
    } else if (k === "rm_twoway_both") {
      const rowLevels = Array.from({ length: tc.nR }, (_, i) => `R${i}`);
      const colLevels = Array.from({ length: tc.nC }, (_, j) => `C${j}`);
      const rmNo = rmTwoWayBothAnova({ subjects: tc.tensor, rowLevels, colLevels, sphericityCorrection: "none" });
      const rmGG = rmTwoWayBothAnova({ subjects: tc.tensor, rowLevels, colLevels, sphericityCorrection: "geisser_greenhouse" });
      const rmHF = rmTwoWayBothAnova({ subjects: tc.tensor, rowLevels, colLevels, sphericityCorrection: "huynh_feldt" });
      const effBy = (res: typeof rmNo, src: string) => res.effects.find((e) => e.source === src);
      for (const [src, pfx] of [["row_factor", "r"], ["column_factor", "c"], ["interaction", "rc"]] as const) {
        r[`${pfx}_f`] = sn(effBy(rmNo, src)?.f);
        r[`${pfx}_p`] = sn(effBy(rmNo, src)?.pValue);
        r[`${pfx}_gg_eps`] = sn(effBy(rmGG, src)?.epsilonGG);
        r[`${pfx}_gg_p`] = sn(effBy(rmGG, src)?.pValue);
        r[`${pfx}_hf_eps`] = sn(effBy(rmHF, src)?.epsilonHF);
        r[`${pfx}_hf_p`] = sn(effBy(rmHF, src)?.pValue);
      }
    } else if (k === "twoway_type3") {
      const obs = (tc.y as number[]).map((y, idx) => ({
        y,
        row: tc.A[idx] as string,
        col: tc.B[idx] as string,
      }));
      const t3 = twoWayAnovaType3(obs);
      const eff = (src: string) => t3.effects.find((e) => e.source === src);
      r.ss_A = sn(eff("row_factor")?.ss);
      r.df_A = sn(eff("row_factor")?.df);
      r.f_A = sn(eff("row_factor")?.f);
      r.p_A = sn(eff("row_factor")?.pValue);
      r.ss_B = sn(eff("column_factor")?.ss);
      r.df_B = sn(eff("column_factor")?.df);
      r.f_B = sn(eff("column_factor")?.f);
      r.p_B = sn(eff("column_factor")?.pValue);
      r.ss_AB = sn(eff("interaction")?.ss);
      r.df_AB = sn(eff("interaction")?.df);
      r.f_AB = sn(eff("interaction")?.f);
      r.p_AB = sn(eff("interaction")?.pValue);
      r.ss_err = sn(eff("residual")?.ss);
      r.df_err = sn(eff("residual")?.df);
    } else if (k === "padjust") {
      r.bonf = sa(adjustBonferroni(tc.pvals));
      r.sidak = sa(adjustSidak(tc.pvals));
      r.holm = sa(adjustHolm(tc.pvals));
      r.holm_sidak = sa(adjustHolmSidak(tc.pvals));
      r.bh = sa(adjustBenjaminiHochberg(tc.pvals));
      const bky = adjustBenjaminiKriegerYekutieli(tc.pvals, tc.q);
      r.bky_q = sa(bky.qValues);
      r.bky_reject = bky.discoveries;
    }
  } catch (err) {
    r.error = String(err);
  }
  out.cat4.push(r);
}

// --- Cat 5: REML Mixed-Effects & Nested Models ---
for (const tc of inp.cat5) {
  const k = tc.kind;
  const r: Record<string, unknown> = { id: tc.id, kind: k };
  try {
    if (k === "reml_rm1") {
      const obs = (tc.y as number[]).map((y, i) => ({
        y,
        subject: tc.subj[i] as string,
        condition: tc.cond[i] as string,
      }));
      const levels = Array.from(new Set<string>(tc.cond));
      const fit = fitRemlOneWayRM(obs, { conditionLevels: levels });
      r.converged = fit.converged;
      r.singular = fit.singularBoundary;
      r.loglik = sn(fit.remlLogLik);
      r.var_subj = sn(fit.varianceComponents[0]?.variance);
      r.var_res = sn(fit.varianceComponents[1]?.variance);
      r.f = sn(fit.fixedEffects[0]?.f);
      r.df_den = sn(fit.fixedEffects[0]?.dfDen);
      r.p = sn(fit.fixedEffects[0]?.pValue);
      r.emmeans = fit.marginalMeans.map((m) => sn(m.estimate));
      r.emmeans_se = fit.marginalMeans.map((m) => sn(m.se));
    } else if (k === "reml_rm2") {
      const obs = (tc.y as number[]).map((y, i) => ({
        y,
        subject: tc.subj[i] as string,
        row: tc.A[i] as string,
        col: tc.B[i] as string,
      }));
      const fit = fitRemlTwoWayRM(obs, { design: "two_way_rm_column", rowFactorName: "A", colFactorName: "B" });
      r.converged = fit.converged;
      r.singular = fit.singularBoundary;
      r.loglik = sn(fit.remlLogLik);
      r.var_subj = sn(fit.varianceComponents[0]?.variance);
      r.var_res = sn(fit.varianceComponents[1]?.variance);
      r.f_A = sn(fit.fixedEffects.find((e) => e.source === "A")?.f);
      r.f_B = sn(fit.fixedEffects.find((e) => e.source === "B")?.f);
      r.f_AB = sn(fit.fixedEffects.find((e) => e.source.includes("×"))?.f);
    } else if (k === "reml_rm2_both") {
      const obs = (tc.y as number[]).map((y, i) => ({
        y,
        subject: tc.subj[i] as string,
        row: tc.A[i] as string,
        col: tc.B[i] as string,
      }));
      const fit = fitRemlTwoWayRM(obs, { design: "two_way_rm_both", rowFactorName: "A", colFactorName: "B" });
      r.converged = fit.converged;
      r.singular = fit.singularBoundary;
      r.var_subj = sn(fit.varianceComponents[0]?.variance);
      r.var_subj_A = sn(fit.varianceComponents[1]?.variance);
      r.var_subj_B = sn(fit.varianceComponents[2]?.variance);
      r.var_res = sn(fit.varianceComponents[3]?.variance);
    } else if (k === "nested") {
      const uniqG = Array.from(new Set<string>(tc.grp));
      const fit = nestedModelFromTidy(tc.y, tc.grp, tc.bio, {
        method: uniqG.length === 2 ? "nested_t" : "nested_one_way_anova",
      });
      r.converged = fit.converged;
      r.singular = fit.singularBoundary;
      r.var_bio = sn(fit.betweenBioVariance);
      r.var_tech = sn(fit.withinTechVariance);
      r.icc = sn(fit.icc);
      r.stat = sn(fit.fixedEffect.statistic);
      r.stat_name = fit.fixedEffect.statisticName;
      r.df_den = sn(fit.fixedEffect.dfDen);
      r.p = sn(fit.fixedEffect.pValue);
      r.emmeans = fit.groupSummaries.map((g) => sn(g.grandMean));
    }
  } catch (err) {
    r.error = String(err);
  }
  out.cat5.push(r);
}

// --- Cat 6: Contingency, ROC, Survival, Correlation, PCA ---
for (const tc of inp.cat6) {
  const k = tc.kind;
  const r: Record<string, unknown> = { id: tc.id, kind: k };
  try {
    if (k === "contingency_2x2") {
      const [a, b, c, d] = tc.table as [number, number, number, number];
      const ft = fisherExact2x2(a, b, c, d);
      const cNo = pearsonChiSquare([[a, b], [c, d]], { yatesCorrection: false });
      const cYes = pearsonChiSquare([[a, b], [c, d]], { yatesCorrection: true });
      const bp = baptistaPikeOrCI(a, b, c, d, 0.05);
      const wf = woolfOrCI(a, b, c, d, 0.05);
      const rr = relativeRiskCI(a, b, c, d, 0.05);
      r.fisher_p = sn(ft.pValue);
      r.chi2 = sn(cNo.chi2);
      r.chi2_p = sn(cNo.pValue);
      r.chi2_yates = sn(cYes.chi2);
      r.chi2_yates_p = sn(cYes.pValue);
      r.bp_or = sn(bp.estimate);
      r.bp_ci = [sn(bp.ciLower), sn(bp.ciUpper)];
      r.woolf_ci = [sn(wf.ciLower), sn(wf.ciUpper)];
      r.rr = sn(rr.estimate);
      r.rr_ci = [sn(rr.ciLower), sn(rr.ciUpper)];
      const wSens = wilsonCI(a, a + c, 0.05);
      r.wilson_sens = [sn(wSens.proportion), sn(wSens.ciLower), sn(wSens.ciUpper)];
    } else if (k === "contingency_rxc") {
      const cNo = pearsonChiSquare(tc.table, { yatesCorrection: false });
      const ft = fisherExactRxC(tc.table);
      r.chi2 = sn(cNo.chi2);
      r.chi2_df = sn(cNo.df);
      r.chi2_p = sn(cNo.pValue);
      r.fisher_p = sn(ft.pValue);
      r.fisher_exact = Boolean(ft.exact);
      if (tc.table.length === 2 || tc.table[0].length === 2) {
        const tr = cochranArmitageTrend(tc.table);
        r.trend_chi2 = sn(tr.chi2);
        r.trend_p = sn(tr.pValue);
      }
    } else if (k === "roc") {
      const lbl = tc.labels as number[];
      const s1 = tc.scores1 as number[];
      const s2 = tc.scores2 as number[];
      const ctrl1 = s1.filter((_, i) => lbl[i] === 0);
      const case1 = s1.filter((_, i) => lbl[i] === 1);
      const rc1 = computeRocCurve(ctrl1, case1, { seMethod: "delong", direction: "higher_is_positive" });
      r.auc1 = sn(rc1.auc);
      r.delong_se1 = sn(rc1.se);
      r.hm_se1 = sn(hanleyMcNeilSE(rc1.auc, ctrl1.length, case1.length));
      r.youden_j1 = sn(rc1.optimalCutoff.youdenJ);
      const cmp = compareRocCurvesDeLongPaired(lbl, s1, s2);
      r.auc2 = sn(cmp.aucB);
      r.delong_paired_z = sn(cmp.z);
      r.delong_paired_p = sn(cmp.pValue);
      if (tc.labels2 && tc.scores2_unp) {
        const lbl2 = tc.labels2 as number[];
        const s2u = tc.scores2_unp as number[];
        const ctrl2 = s2u.filter((_, i) => lbl2[i] === 0);
        const case2 = s2u.filter((_, i) => lbl2[i] === 1);
        const cmpU = compareRocCurvesDeLongUnpaired(ctrl1, case1, ctrl2, case2);
        r.auc2_unp = sn(cmpU.aucB);
        r.delong_unpaired_z = sn(cmpU.z);
        r.delong_unpaired_p = sn(cmpU.pValue);
      }
    } else if (k === "survival") {
      const tAll = tc.time as number[];
      const eAll = tc.event as number[];
      const gAll = tc.group as string[];
      const armsNames = Array.from(new Set(gAll));
      const arms = armsNames.map((gn) => {
        const times: number[] = [];
        const status: number[] = [];
        for (let i = 0; i < gAll.length; i++) {
          if (gAll[i] === gn) {
            times.push(tAll[i]!);
            status.push(eAll[i]!);
          }
        }
        return { id: gn, name: gn, times, status };
      });
      const km1 = kaplanMeier(arms[0]!.times, arms[0]!.status, { ciType: "log_log" });
      const km1Plain = kaplanMeier(arms[0]!.times, arms[0]!.status, { ciType: "asymptotic" });
      r.km_time = km1.points.map((p) => sn(p.time));
      r.km_surv = km1.points.map((p) => sn(p.survival));
      r.km_se = km1.points.map((p) => sn(p.se));
      r.km_lower = km1.points.map((p) => sn(p.ciLower));
      r.km_upper = km1.points.map((p) => sn(p.ciUpper));
      r.km_plain_lower = km1Plain.points.map((p) => sn(p.ciLower));
      r.km_plain_upper = km1Plain.points.map((p) => sn(p.ciUpper));
      r.km_median = sn(km1.medianSurvival);
      r.km_med_lcl = sn(km1.medianCiLower);
      r.km_med_ucl = sn(km1.medianCiUpper);
      const lr = compareSurvivalCurves(arms, { test: "log_rank" });
      const gbw = compareSurvivalCurves(arms, { test: "gehan_breslow_wilcoxon" });
      const tr = compareSurvivalCurves(arms, { test: "log_rank_trend" });
      r.logrank_chi2 = sn(lr.chi2);
      r.logrank_p = sn(lr.pValue);
      r.gbw_chi2 = sn(gbw.chi2);
      r.gbw_p = sn(gbw.pValue);
      r.trend_chi2 = sn(tr.chi2);
      r.trend_p = sn(tr.pValue);
      if (arms.length === 2) {
        const hr = survivalHazardRatios(arms[0]!, arms[1]!);
        r.hr_mh = sn(hr.mantelHaenszel.hr);
        r.hr_mh_ci = [sn(hr.mantelHaenszel.ciLower), sn(hr.mantelHaenszel.ciUpper)];
        r.hr_lr = sn(hr.logRank.hr);
        r.hr_lr_ci = [sn(hr.logRank.ciLower), sn(hr.logRank.ciUpper)];
      }
    } else if (k === "correlation") {
      const cp = pearsonCorrelation(tc.x, tc.y);
      const cs = spearmanCorrelation(tc.x, tc.y);
      const ck = kendallTauB(tc.x, tc.y);
      r.pearson_r = sn(cp.r);
      r.pearson_p = sn(cp.pValue);
      r.pearson_ci = [sn(cp.ciLower), sn(cp.ciUpper)];
      r.spearman_rho = sn(cs.r);
      r.spearman_p = sn(cs.pValue);
      r.kendall_tau = sn(ck.r);
      r.kendall_p = sn(ck.pValue);
    } else if (k === "pca") {
      const res = pca(tc.matrix, { standardize: Boolean(tc.standardize) });
      r.eigenvalues = sa(res.eigenvalues);
      r.prop_var = sa(res.varianceExplained);
    }
  } catch (err) {
    r.error = String(err);
  }
  out.cat6.push(r);
}

// --- Cat 7: Nonlinear Regression + Profile CIs + Deming + NIST StRD ---
for (const tc of inp.cat7) {
  const k = tc.kind;
  const r: Record<string, unknown> = { id: tc.id, kind: k };
  try {
    if (k === "nlreg_4pl") {
      const fit = fitNonlinear(tc.x, tc.y, "dose_response_4pl_log_agonist", {
        initialValues: { Bottom: tc.init[0], Top: tc.init[1], LogEC50: tc.init[2], HillSlope: tc.init[3] },
        useDefaultBounds: false,
      });
      r.converged = fit.converged;
      r.rss = sn(fit.ssUnweighted);
      r.params = [sn(fit.parameters.Bottom), sn(fit.parameters.Top), sn(fit.parameters.LogEC50), sn(fit.parameters.HillSlope)];
      const pNames = ["Bottom", "Top", "LogEC50", "HillSlope"];
      const reqIdxs = (tc.profile_idxs ?? []) as number[];
      if (reqIdxs.length > 0) {
        const pci = computeProfileLikelihoodCIs(tc.x, tc.y, "dose_response_4pl_log_agonist", fit, {
          parameters: reqIdxs.map((idx) => pNames[idx]!),
          useDefaultBounds: false,
        });
        const pcMap: Record<string, unknown> = {};
        for (const idx of reqIdxs) {
          const nm = pNames[idx]!;
          const entry = pci.parameters[nm];
          pcMap[String(idx)] = entry ? { lo: sn(entry.lower), hi: sn(entry.upper), status: entry.status, wald_lo: sn(entry.waldLower), wald_hi: sn(entry.waldUpper) } : null;
        }
        r.profile_cis = pcMap;
        r.ss_target = sn(pci.ssTarget);
      }
      if (tc.unk_x && tc.unk_y) {
        const iy = interpolateYFromX(tc.unk_x, "dose_response_4pl_log_agonist", fit, [-9, -3]);
        const ix = interpolateXFromY(tc.unk_y, "dose_response_4pl_log_agonist", fit, [-9, -3]);
        r.interp_y = iy.map((p) => ({ v: sn(p.interpolated), se: sn(p.se), lo: sn(p.ciLower), hi: sn(p.ciUpper) }));
        r.interp_x = ix.map((p) => ({ v: sn(p.interpolated), se: sn(p.se), lo: sn(p.ciLower), hi: sn(p.ciUpper) }));
      }
    } else if (k === "nlreg_5pl") {
      // tc.init is already [Bottom, Top, LogEC50, HillSlope, S] in true LogEC50 parameterization!
      const fit = fitNonlinear(tc.x, tc.y, "dose_response_5pl", {
        initialValues: { Bottom: tc.init[0], Top: tc.init[1], LogEC50: tc.init[2], HillSlope: tc.init[3], S: tc.init[4] },
      });
      r.converged = fit.converged;
      r.rss = sn(fit.ssUnweighted);
      r.params = [sn(fit.parameters.Bottom), sn(fit.parameters.Top), sn(fit.parameters.LogEC50), sn(fit.parameters.HillSlope), sn(fit.parameters.S)];
      r.derived_logxb = sn(fit.derivedParameters.LogXb);
    } else if (k === "nlreg_weighted_4pl") {
      const fY2 = fitNonlinear(tc.x, tc.y, "dose_response_4pl_log_agonist", {
        initialValues: { Bottom: tc.init[0], Top: tc.init[1], LogEC50: tc.init[2], HillSlope: tc.init[3] },
        weighting: "1/Y^2",
        useDefaultBounds: false,
      });
      const fSD2 = fitNonlinear(tc.x, tc.y, "dose_response_4pl_log_agonist", {
        initialValues: { Bottom: tc.init[0], Top: tc.init[1], LogEC50: tc.init[2], HillSlope: tc.init[3] },
        weighting: "1/SD^2",
        sd: tc.sd,
        useDefaultBounds: false,
      });
      r.y2_rss = sn(fY2.ssWeighted);
      r.y2_params = [sn(fY2.parameters.Bottom), sn(fY2.parameters.Top), sn(fY2.parameters.LogEC50), sn(fY2.parameters.HillSlope)];
      r.sd2_rss = sn(fSD2.ssWeighted);
      r.sd2_params = [sn(fSD2.parameters.Bottom), sn(fSD2.parameters.Top), sn(fSD2.parameters.LogEC50), sn(fSD2.parameters.HillSlope)];
    } else if (k === "nlreg_rout_4pl") {
      const fRob = fitNonlinear(tc.x, tc.y, "dose_response_4pl_log_agonist", {
        robustLoss: "lorentzian",
        routQ: 0.01,
      });
      r.converged = fRob.converged;
      r.logec50 = sn(fRob.parameters.LogEC50);
      r.outlier_indices = [...(fRob.routOutliers?.outlierIndices ?? [])].sort((a, b) => a - b);
    } else if (k === "nlreg_compare") {
      const f3 = fitNonlinear(tc.x, tc.y, "dose_response_3pl_log_agonist", { useDefaultBounds: false });
      const f4 = fitNonlinear(tc.x, tc.y, "dose_response_4pl_log_agonist", { useDefaultBounds: false });
      const cmpF = compareModelsFTest(
        { ssWeighted: f3.ssWeighted, df: f3.df },
        { ssWeighted: f4.ssWeighted, df: f4.df },
      );
      const cmpA = compareModelsAICc([
        { id: "3pl", name: "3PL", n: f3.n, nFreeParams: f3.nFreeParams, ssWeighted: f3.ssWeighted },
        { id: "4pl", name: "4PL", n: f4.n, nFreeParams: f4.nFreeParams, ssWeighted: f4.ssWeighted },
      ]);
      r.ss3 = sn(f3.ssWeighted);
      r.df3 = f3.df;
      r.k3 = f3.nFreeParams;
      r.ss4 = sn(f4.ssWeighted);
      r.df4 = f4.df;
      r.k4 = f4.nFreeParams;
      r.n = f4.n;
      r.f_stat = sn(cmpF.fStat);
      r.f_p = sn(cmpF.pValue);
      r.aicc_null = sn(cmpA.models[0]?.aicc);
      r.aicc_alt = sn(cmpA.models[1]?.aicc);
      r.prob_alt = sn(cmpA.models[1]?.akaikeWeight);
    } else if (k === "linear_ancova") {
      const anc = compareLinearSlopesAncova(tc.datasets);
      const sl0 = fitSimpleLinearRegression(tc.datasets[0].x, tc.datasets[0].y);
      r.slope0 = sn(sl0.slope);
      r.slope0_se = sn(sl0.slopeSE);
      r.slope_f = sn(anc.slopeTest.fStat);
      r.slope_p = sn(anc.slopeTest.pValue);
      r.intercept_f = sn(anc.interceptTest?.fStat);
      r.intercept_p = sn(anc.interceptTest?.pValue);
      r.pooled_slope = sn(anc.interceptTest?.pooledSlope);
    } else if (k === "nlreg_mm") {
      const fit = fitNonlinear(tc.x, tc.y, "michaelis_menten", {
        initialValues: { Vmax: tc.init[0], Km: tc.init[1] },
        useDefaultBounds: false,
      });
      r.converged = fit.converged;
      r.rss = sn(fit.ssUnweighted);
      r.params = [sn(fit.parameters.Vmax), sn(fit.parameters.Km)];
    } else if (k === "nlreg_decay1") {
      const fit = fitNonlinear(tc.x, tc.y, "one_phase_decay", {
        initialValues: { Y0: tc.init[0], Plateau: tc.init[1], K: tc.init[2] },
        useDefaultBounds: false,
      });
      r.converged = fit.converged;
      r.rss = sn(fit.ssUnweighted);
      r.params = [sn(fit.parameters.Y0), sn(fit.parameters.Plateau), sn(fit.parameters.K)];
    } else if (k === "nlreg_global_4pl") {
      const gfit = fitGlobalNonlinear(
        [
          { id: "D1", name: "D1", x: tc.x, y: tc.y1 },
          { id: "D2", name: "D2", x: tc.x, y: tc.y2 },
        ],
        "dose_response_4pl_log_agonist",
        { sharedParameters: ["Bottom", "Top", "HillSlope"], useDefaultBounds: false },
      );
      r.converged = gfit.converged;
      r.rss = sn(gfit.ssUnweighted);
      r.params = [
        sn(gfit.datasets[0]?.parameters.Bottom),
        sn(gfit.datasets[0]?.parameters.Top),
        sn(gfit.datasets[0]?.parameters.HillSlope),
        sn(gfit.datasets[0]?.parameters.LogEC50),
        sn(gfit.datasets[1]?.parameters.LogEC50),
      ];
    } else if (k === "deming") {
      const dm = demingRegression(tc.x, tc.y, { lambda: tc.lambda });
      const pb = passingBablokRegression(tc.x, tc.y);
      r.deming_slope = sn(dm.slope);
      r.deming_intercept = sn(dm.intercept);
      r.deming_slope_se = sn(dm.slopeSE);
      r.deming_int_se = sn(dm.interceptSE);
      r.deming_slope_ci = [sn(dm.slopeCI[0]), sn(dm.slopeCI[1])];
      r.deming_int_ci = [sn(dm.interceptCI[0]), sn(dm.interceptCI[1])];
      r.pb_slope = sn(pb.slope);
      r.pb_intercept = sn(pb.intercept);
      r.pb_slope_ci = [sn(pb.slopeCI[0]), sn(pb.slopeCI[1])];
      r.pb_int_ci = [sn(pb.interceptCI[0]), sn(pb.interceptCI[1])];
    }
  } catch (err) {
    r.error = String(err);
  }
  out.cat7.push(r);
}

// --- Cat 7b: All 7 Official NIST StRD Benchmarks via Safe Custom AST + LM ---
for (const tc of inp.cat7_nist ?? []) {
  const r: Record<string, unknown> = { id: tc.id };
  try {
    const eq = compileCustomEquation({
      id: `nist_${tc.id}`,
      name: tc.id,
      expression: tc.expr,
      parameterNames: tc.params,
    });
    const init: Record<string, number> = {};
    for (let i = 0; i < tc.params.length; i++) init[tc.params[i]] = tc.start2[i];
    const fit = fitNonlinear(tc.x, tc.y, eq, {
      initialValues: init,
      useDefaultBounds: false,
      multiStart: false,
      maxIterations: 1000,
      tolerance: 1e-13,
    });
    r.converged = fit.converged;
    r.rss = sn(fit.ssUnweighted);
    r.params = (tc.params as string[]).map((p) => sn(fit.parameters[p]));
  } catch (err) {
    r.error = String(err);
  }
  out.cat7_nist.push(r);
}

// --- Cat 8: Dedicated Adversarial Stress Battery ---
for (const tc of inp.cat8) {
  const k = tc.kind;
  const r: Record<string, unknown> = { id: tc.id, kind: k };
  try {
    if (k === "zero_var_t") {
      const ts = studentTTest(tc.a, tc.b);
      const tw = welchTTest(tc.a, tc.b);
      r.student_t = sn(ts.statistic);
      r.student_p = sn(ts.pValue);
      r.welch_p = sn(tw.pValue);
    } else if (k === "all_censored_km") {
      const tAll = tc.time as number[];
      const eAll = tc.event as number[];
      const gAll = tc.group as string[];
      const tC = tAll.filter((_, i) => gAll[i] === "Cens");
      const eC = eAll.filter((_, i) => gAll[i] === "Cens");
      const tCtrl = tAll.filter((_, i) => gAll[i] === "Ctrl");
      const eCtrl = eAll.filter((_, i) => gAll[i] === "Ctrl");
      const km = kaplanMeier(tC, eC);
      const lr = compareSurvivalCurves([
        { id: "Cens", name: "Cens", times: tC, status: eC },
        { id: "Ctrl", name: "Ctrl", times: tCtrl, status: eCtrl },
      ]);
      r.all_surv_one = km.points.every((p) => p.survival === 1);
      r.median_is_null = km.medianSurvival === null;
      r.lr_p_finite = Number.isFinite(lr.pValue);
    } else if (k === "n2_ttest" || k === "extreme_scale_1e_12" || k === "extreme_scale_1e9") {
      const ts = studentTTest(tc.a, tc.b);
      const tw = welchTTest(tc.a, tc.b);
      r.student_t = sn(ts.statistic);
      r.student_p = sn(ts.pValue);
      r.welch_t = sn(tw.statistic);
      r.welch_df = sn(tw.df);
      r.welch_p = sn(tw.pValue);
    } else if (k === "heavy_ties_mw") {
      const mw = mannWhitneyU(tc.a, tc.b, { exact: false, continuityCorrection: true });
      r.u = sn(mw.statistic);
      r.p = sn(mw.pValue);
    } else if (k === "zero_diffs_wilcoxon") {
      const wx = wilcoxonSignedRank(tc.a, tc.b, { exact: false, continuityCorrection: true });
      r.w = sn(wx.statistic);
      r.p = sn(wx.pValue);
    } else if (k === "pratt_zeros_ties_wilcoxon") {
      const wxP = wilcoxonSignedRank(tc.a, tc.b, { exact: false, continuityCorrection: true, zeroHandling: "pratt" });
      const wxW = wilcoxonSignedRank(tc.a, tc.b, { exact: false, continuityCorrection: true, zeroHandling: "wilcoxon" });
      r.pratt_p = sn(wxP.pValue);
      r.wilc_p = sn(wxW.pValue);
    } else if (k === "heavy_ties_dunn") {
      const named = (tc.groups as number[][]).map((vals, i) => ({ id: `G${i}`, name: `G${i}`, values: vals }));
      const dn = dunnTest(named, { adjustment: "bonferroni" });
      r.dunn = dn.comparisons.map((c) => ({ a: c.groupAId, b: c.groupBId, z: sn(c.statistic), p: sn(c.adjustedPValue) }));
    } else if (k === "steep_asymmetric_profile_ci") {
      const fit = fitNonlinear(tc.x, tc.y, "dose_response_4pl_log_agonist", { useDefaultBounds: false });
      const pci = computeProfileLikelihoodCIs(tc.x, tc.y, "dose_response_4pl_log_agonist", fit, {
        parameters: ["LogEC50", "HillSlope"],
        useDefaultBounds: false,
      });
      r.params = [sn(fit.parameters.Bottom), sn(fit.parameters.Top), sn(fit.parameters.LogEC50), sn(fit.parameters.HillSlope)];
      r.rss = sn(fit.ssUnweighted);
      r.ss_target = sn(pci.ssTarget);
      r.ec50_ci = [sn(pci.parameters.LogEC50?.lower), sn(pci.parameters.LogEC50?.upper)];
      r.hill_ci = [sn(pci.parameters.HillSlope?.lower), sn(pci.parameters.HillSlope?.upper)];
      r.hill_wald = [sn(pci.parameters.HillSlope?.waldLower), sn(pci.parameters.HillSlope?.waldUpper)];
    } else if (k === "flat_plateau_4pl") {
      const fit = fitNonlinear(tc.x, tc.y, "dose_response_4pl_log_agonist", { useDefaultBounds: false });
      const pci = computeProfileLikelihoodCIs(tc.x, tc.y, "dose_response_4pl_log_agonist", fit, {
        parameters: ["Top", "LogEC50"],
        useDefaultBounds: false,
      });
      r.has_unbounded = pci.hasUnbounded;
      r.top_status = pci.parameters.Top?.status ?? null;
      r.ec50_status = pci.parameters.LogEC50?.status ?? null;
    } else if (k === "gross_outliers_rout") {
      const rt = routOutliers(tc.x, tc.q_percent);
      r.indices = [...rt.outlierIndices].sort((a, b) => a - b);
    } else if (k === "boundary_zero_or") {
      const [a, b, c, d] = tc.table as [number, number, number, number];
      const bp = baptistaPikeOrCI(a, b, c, d, 0.05);
      const ft = fisherExact2x2(a, b, c, d);
      r.bp_ci = [sn(bp.ciLower), sn(bp.ciUpper)];
      r.fisher_p = sn(ft.pValue);
    }
  } catch (err) {
    r.error = String(err);
  }
  out.cat8.push(r);
}

// Also run built-in scientific self-test certificate
const st = runScientificSelfTest();
out.selftest = {
  passed: st.passed,
  totalChecks: st.totalChecks,
  passedChecks: st.passedChecks,
  failedChecks: st.failedChecks,
  durationMs: st.durationMs,
};

process.stdout.write(JSON.stringify(out));
"""


NIST_STRD_EXPRS: dict[str, str] = {
    "Misra1a": "b1 * (1 - exp(-b2 * x))",
    "DanWood": "b1 * x ^ b2",
    "Chwirut2": "exp(-b1 * x) / (b2 + b3 * x)",
    "Lanczos3": "b1 * exp(-b2 * x) + b3 * exp(-b4 * x) + b5 * exp(-b6 * x)",
    "Gauss1": "b1 * exp(-b2 * x) + b3 * exp(-(x - b4)^2 / b5^2) + b6 * exp(-(x - b7)^2 / b8^2)",
    "Hahn1": "(b1 + b2*x + b3*x^2 + b4*x^3) / (1 + b5*x + b6*x^2 + b7*x^3)",
    "Thurber": "(b1 + b2*x + b3*x^2 + b4*x^3) / (1 + b5*x + b6*x^2 + b7*x^3)",
}


def run_ts_worker(payload: dict[str, Any]) -> dict[str, Any]:
    raw = json.dumps(payload).encode("utf-8")
    proc = subprocess.run(
        ["npx", "tsx", "-e", TS_WORKER],
        cwd=str(REPO_ROOT),
        input=raw,
        capture_output=True,
    )
    if proc.returncode != 0:
        raise RuntimeError(
            f"TS worker failed (rc={proc.returncode}):\n{proc.stderr.decode('utf-8', errors='replace')}"
        )
    return json.loads(proc.stdout.decode("utf-8"))


def to_float(v: Any) -> float | None:
    if v is None:
        return None
    if isinstance(v, (int, float)):
        return float(v)
    if isinstance(v, str):
        if v == "Inf":
            return float("inf")
        if v == "-Inf":
            return float("-inf")
        if v == "NaN":
            return float("nan")
    return None


def run_diff_fuzz(seed: int, total_cases: int, verbose: bool) -> int:
    """Full dual-oracle (R 4.4.1 + Python SciPy/Statsmodels/Lifelines) differential
    verification of @sigcurve/stat-core across >= 2,000 randomized + adversarial cases."""
    t0 = time.monotonic()
    cases = build_cases(seed, total_cases)

    # Attach all 7 official NIST StRD certified benchmarks
    nist = load_nist_strd()
    cases["cat7_nist"] = [
        {
            "id": name,
            "expr": NIST_STRD_EXPRS[name],
            "params": d["params"],
            "start1": d["start1"],
            "start2": d["start2"],
            "x": d["x"],
            "y": d["y"],
        }
        for name, d in nist.items()
    ]

    t_r0 = time.monotonic()
    r_out = run_r_oracle(cases)
    t_r = time.monotonic() - t_r0

    t_ts0 = time.monotonic()
    ts_out = run_ts_worker(cases)
    t_ts = time.monotonic() - t_ts0

    caps = r_out["capabilities"]
    max_err: dict[str, float] = defaultdict(float)
    checks: dict[str, int] = defaultdict(int)
    failures: list[str] = []

    def check_val(cat: str, cid: str, field: str, actual: Any, expected: Any, tol: float) -> None:
        a = to_float(actual)
        b = to_float(expected)
        if b is None or (math.isnan(b) and a is not None and math.isnan(a)):
            return
        if a is None:
            failures.append(f"[{cat}] {cid}.{field}: actual=None vs expected={b}")
            checks[cat] += 1
            return
        err = rel_or_abs_err(a, b)
        checks[cat] += 1
        if math.isfinite(err) and err > max_err[cat]:
            max_err[cat] = err
        if err > tol:
            failures.append(
                f"[{cat}] {cid}.{field}: ts={a:.12g} vs oracle={b:.12g} (err={err:.3e} > {tol:.1e})"
            )

    def check_bool(cat: str, cid: str, field: str, actual: Any, expected: bool) -> None:
        checks[cat] += 1
        if bool(actual) != bool(expected):
            failures.append(f"[{cat}] {cid}.{field}: ts={actual} vs expected={expected}")

    def check_no_err(cat: str, tr: dict[str, Any]) -> bool:
        if "error" in tr:
            checks[cat] += 1
            failures.append(f"[{cat}] {tr['id']}: TS EXCEPTION {tr['error']}")
            return False
        return True

    # ---------------- Cat 1: Special functions & distributions (<1e-10; ptukey/dunnett/smm <1e-8)
    ts1_map = {x["id"]: x for x in ts_out["cat1"]}
    r1_map = {x["id"]: x for x in r_out["cat1"]}
    for tc in cases["cat1"]:
        tr = ts1_map[tc["id"]]
        rr = r1_map[tc["id"]]
        if not check_no_err("cat1_special", tr):
            continue
        k = tc["kind"]
        if k == "lngamma":
            check_val("cat1_special", tc["id"], "lngamma", tr.get("val"), float(special.gammaln(tc["z"])), 1e-10)
        elif k == "erfc":
            check_val("cat1_special", tc["id"], "erfc", tr.get("erfc"), float(special.erfc(tc["x"])), 1e-10)
            check_val("cat1_special", tc["id"], "erf", tr.get("erf"), float(special.erf(tc["x"])), 1e-10)
        elif k == "binom":
            check_val("cat1_special", tc["id"], "binom_cdf", tr.get("cdf"), float(stats.binom.cdf(tc["k"], tc["n"], tc["p"])), 1e-10)
            check_val("cat1_special", tc["id"], "binom_pmf", tr.get("pmf"), float(stats.binom.pmf(tc["k"], tc["n"], tc["p"])), 1e-10)
        elif k == "beta":
            check_val("cat1_special", tc["id"], "betainc", tr.get("cdf"), float(special.betainc(tc["a"], tc["b"], tc["x"])), 1e-10)
            check_val("cat1_special", tc["id"], "betaincinv", tr.get("inv"), float(special.betaincinv(tc["a"], tc["b"], tc["p"])), 1e-10)
        elif k == "gamma":
            check_val("cat1_special", tc["id"], "gammainc_p", tr.get("p"), float(special.gammainc(tc["a"], tc["x"])), 1e-10)
            check_val("cat1_special", tc["id"], "gammainc_q", tr.get("q"), float(special.gammaincc(tc["a"], tc["x"])), 1e-10)
            check_val("cat1_special", tc["id"], "gammaincinv", tr.get("inv"), float(special.gammaincinv(tc["a"], tc["prob"])), 1e-10)
        elif k == "normal":
            check_val("cat1_special", tc["id"], "norm_cdf", tr.get("cdf"), float(stats.norm.cdf(tc["z"])), 1e-10)
            check_val("cat1_special", tc["id"], "norm_pdf", tr.get("pdf"), float(stats.norm.pdf(tc["z"])), 1e-10)
            check_val("cat1_special", tc["id"], "norm_inv", tr.get("inv"), float(stats.norm.ppf(tc["p"])), 1e-10)
        elif k == "t":
            check_val("cat1_special", tc["id"], "t_cdf", tr.get("cdf"), float(stats.t.cdf(tc["x"], tc["df"])), 1e-10)
            check_val("cat1_special", tc["id"], "t_inv", tr.get("inv"), float(stats.t.ppf(tc["p"], tc["df"])), 1e-10)
        elif k == "f":
            check_val("cat1_special", tc["id"], "f_cdf", tr.get("cdf"), float(stats.f.cdf(tc["x"], tc["df1"], tc["df2"])), 1e-10)
            check_val("cat1_special", tc["id"], "f_inv", tr.get("inv"), float(stats.f.ppf(tc["p"], tc["df1"], tc["df2"])), 1e-10)
        elif k == "chi2":
            check_val("cat1_special", tc["id"], "chi2_cdf", tr.get("cdf"), float(stats.chi2.cdf(tc["x"], tc["df"])), 1e-10)
            check_val("cat1_special", tc["id"], "chi2_inv", tr.get("inv"), float(stats.chi2.ppf(tc["p"], tc["df"])), 1e-10)
        elif k == "ptukey":
            check_val("cat1_special", tc["id"], "ptukey", tr.get("cdf"), float(stats.studentized_range.cdf(tc["q"], tc["k"], tc["df"])), 1e-8)
            check_val("cat1_special", tc["id"], "qtukey95", tr.get("q95"), float(stats.studentized_range.ppf(0.95, tc["k"], tc["df"])), 1e-8)
        elif k == "dunnett":
            py_sf = py_dunnett_sf(tc["q"], tc["n0"], tc["ns"], tc["df"])
            check_val("cat1_special", tc["id"], "dunnett_sf", tr.get("sf"), py_sf, 1e-8)
            check_val("cat1_special", tc["id"], "dunnett_cdf", tr.get("cdf"), 1.0 - py_sf, 1e-8)
        elif k == "smm":
            py_sf = py_smm_sf(tc["c"], tc["m"], tc["df"])
            check_val("cat1_special", tc["id"], "smm_sf", tr.get("sf"), py_sf, 1e-8)
            check_val("cat1_special", tc["id"], "smm_cdf", tr.get("cdf"), 1.0 - py_sf, 1e-8)

    # ---------------- Cat 2: Descriptive, Normality, Homoscedasticity, Outliers
    ts2_map = {x["id"]: x for x in ts_out["cat2"]}
    r2_map = {x["id"]: x for x in r_out["cat2"]}
    for tc in cases["cat2"]:
        tr = ts2_map[tc["id"]]
        rr = r2_map[tc["id"]]
        if not check_no_err("cat2_desc_diag", tr):
            continue
        k = tc["kind"]
        if k == "normality":
            x = np.asarray(tc["x"], dtype=np.float64)
            desc = py_descriptive(x)
            check_val("cat2_desc_diag", tc["id"], "mean", tr.get("mean"), desc["mean"], 1e-10)
            check_val("cat2_desc_diag", tc["id"], "sd", tr.get("sd"), desc["sd"], 1e-10)
            check_val("cat2_desc_diag", tc["id"], "sem", tr.get("sem"), desc["sem"], 1e-10)
            check_val("cat2_desc_diag", tc["id"], "median", tr.get("median"), desc["median"], 1e-10)
            check_val("cat2_desc_diag", tc["id"], "iqr", tr.get("iqr"), desc["iqr"], 1e-10)
            if isinstance(tr.get("ci"), list):
                check_val("cat2_desc_diag", tc["id"], "ci_lo", tr["ci"][0], desc["ci"][0], 1e-10)
                check_val("cat2_desc_diag", tc["id"], "ci_hi", tr["ci"][1], desc["ci"][1], 1e-10)
            if "geomean" in desc:
                check_val("cat2_desc_diag", tc["id"], "geomean", tr.get("geomean"), desc["geomean"], 1e-10)
                check_val("cat2_desc_diag", tc["id"], "geosdf", tr.get("geosdf"), desc["geosdf"], 1e-10)
            if "skewness" in desc:
                check_val("cat2_desc_diag", tc["id"], "skewness", tr.get("skewness"), desc["skewness"], 1e-10)
            if "kurtosis" in desc:
                check_val("cat2_desc_diag", tc["id"], "kurtosis", tr.get("kurtosis"), desc["kurtosis"], 1e-10)
            # Shapiro-Wilk vs R Royston AS R94
            if rr.get("sw_w") is not None:
                check_val("cat2_desc_diag", tc["id"], "shapiro_w", tr.get("sw_w"), rr["sw_w"], 1e-10)
                check_val("cat2_desc_diag", tc["id"], "shapiro_p", tr.get("sw_p"), rr["sw_p"], 1e-10)
            # D'Agostino-Pearson vs SciPy normaltest (n >= 8)
            if len(x) >= 8 and float(np.std(x)) > 0:
                dp = stats.normaltest(x)
                check_val("cat2_desc_diag", tc["id"], "dp_k2", tr.get("dp_k2"), float(dp.statistic), 1e-10)
                check_val("cat2_desc_diag", tc["id"], "dp_p", tr.get("dp_p"), float(dp.pvalue), 1e-10)
            # Anderson-Darling + Stephens p
            if len(x) >= 3 and float(np.std(x)) > 0:
                ad_a2, ad_p = py_anderson_darling(x)
                check_val("cat2_desc_diag", tc["id"], "ad_a2", tr.get("ad_a2"), ad_a2, 1e-10)
                check_val("cat2_desc_diag", tc["id"], "ad_p", tr.get("ad_p"), ad_p, 1e-10)
            # Lognormal vs Normal AICc (strictly positive, n >= 4)
            if len(x) >= 4 and np.all(x > 0) and float(np.std(x)) > 0:
                ln = py_norm_vs_lognorm_aicc(x)
                check_val("cat2_desc_diag", tc["id"], "aicc_norm", tr.get("aicc_norm"), ln["aicc_norm"], 1e-10)
                check_val("cat2_desc_diag", tc["id"], "aicc_lognorm", tr.get("aicc_lognorm"), ln["aicc_lognorm"], 1e-10)
        elif k == "homoscedasticity":
            check_val("cat2_desc_diag", tc["id"], "bartlett_k2", tr.get("bartlett_k2"), rr.get("bartlett_k2"), 1e-10)
            check_val("cat2_desc_diag", tc["id"], "bartlett_p", tr.get("bartlett_p"), rr.get("bartlett_p"), 1e-10)
            check_val("cat2_desc_diag", tc["id"], "bf_f", tr.get("bf_f"), rr.get("bf_f"), 1e-10)
            check_val("cat2_desc_diag", tc["id"], "bf_p", tr.get("bf_p"), rr.get("bf_p"), 1e-10)
            check_val("cat2_desc_diag", tc["id"], "lev_f", tr.get("lev_f"), rr.get("lev_f"), 1e-10)
            check_val("cat2_desc_diag", tc["id"], "lev_p", tr.get("lev_p"), rr.get("lev_p"), 1e-10)
        elif k == "outliers":
            x = np.asarray(tc["x"], dtype=np.float64)
            gr = py_grubbs(x, 0.05)
            check_val("cat2_desc_diag", tc["id"], "grubbs_g", tr.get("grubbs_g"), gr["g"], 1e-10)
            check_val("cat2_desc_diag", tc["id"], "grubbs_gcrit", tr.get("grubbs_gcrit"), gr["g_crit"], 1e-10)
            check_val("cat2_desc_diag", tc["id"], "grubbs_p", tr.get("grubbs_p"), gr["p"], 1e-10)
            check_bool("cat2_desc_diag", tc["id"], "grubbs_is", tr.get("grubbs_is"), gr["is_outlier"])
            rt = py_rout_1d(x, tc["q_percent"])
            check_val("cat2_rout", tc["id"], "rout_loc", tr.get("rout_loc"), rt["location"], 1e-6)
            check_val("cat2_rout", tc["id"], "rout_rsdr", tr.get("rout_rsdr"), rt["rsdr"], 1e-6)
            checks["cat2_rout"] += 1
            if tr.get("rout_indices") != rt["outlier_indices"]:
                failures.append(
                    f"[cat2_rout] {tc['id']}.rout_indices: ts={tr.get('rout_indices')} vs py={rt['outlier_indices']}"
                )

    # ---------------- Cat 3: 1- & 2-sample tests (< 1e-10)
    ts3_map = {x["id"]: x for x in ts_out["cat3"]}
    r3_map = {x["id"]: x for x in r_out["cat3"]}
    for tc in cases["cat3"]:
        tr = ts3_map[tc["id"]]
        rr = r3_map[tc["id"]]
        if not check_no_err("cat3_twosample", tr):
            continue
        k = tc["kind"]
        if k == "two_sample":
            a, b = np.asarray(tc["a"], dtype=np.float64), np.asarray(tc["b"], dtype=np.float64)
            check_val("cat3_twosample", tc["id"], "student_t", tr.get("student_t"), rr.get("student_t"), 1e-10)
            check_val("cat3_twosample", tc["id"], "student_df", tr.get("student_df"), rr.get("student_df"), 1e-10)
            check_val("cat3_twosample", tc["id"], "student_p", tr.get("student_p"), rr.get("student_p"), 1e-10)
            if isinstance(rr.get("student_ci"), list) and isinstance(tr.get("student_ci"), list):
                check_val("cat3_twosample", tc["id"], "student_ci_lo", tr["student_ci"][0], rr["student_ci"][0], 1e-10)
                check_val("cat3_twosample", tc["id"], "student_ci_hi", tr["student_ci"][1], rr["student_ci"][1], 1e-10)
            check_val("cat3_twosample", tc["id"], "welch_t", tr.get("welch_t"), rr.get("welch_t"), 1e-10)
            check_val("cat3_twosample", tc["id"], "welch_df", tr.get("welch_df"), rr.get("welch_df"), 1e-10)
            check_val("cat3_twosample", tc["id"], "welch_p", tr.get("welch_p"), rr.get("welch_p"), 1e-10)
            es = py_effect_sizes(a, b)
            check_val("cat3_twosample", tc["id"], "cohens_d", tr.get("cohens_d"), es["cohens_d"], 1e-10)
            # Check Hedges' g (exact Gamma J or approx J)
            g_ts = to_float(tr.get("hedges_g"))
            if g_ts is not None:
                best_g = es["hedges_g_exact"] if abs(g_ts - es["hedges_g_exact"]) <= abs(g_ts - es["hedges_g_approx"]) else es["hedges_g_approx"]
                check_val("cat3_twosample", tc["id"], "hedges_g", g_ts, best_g, 1e-10)
            check_val("cat3_twosample", tc["id"], "mw_p_cc", tr.get("mw_p_cc"), rr.get("mw_p_asymp_cc"), 1e-10)
            check_val("cat3_twosample", tc["id"], "mw_p_nocc", tr.get("mw_p_nocc"), rr.get("mw_p_asymp_nocc"), 1e-10)
            if rr.get("mw_p_exact") is not None and tr.get("mw_exact"):
                check_val("cat3_twosample", tc["id"], "mw_p_exact", tr.get("mw_p_auto"), rr["mw_p_exact"], 1e-10)
            hl_exact = float(np.median(a[:, None] - b[None, :]))
            check_val("cat3_twosample", tc["id"], "hl_est", tr.get("hl_est"), hl_exact, 1e-10)
            check_val("cat3_twosample", tc["id"], "rank_biserial_r", tr.get("rank_biserial_r"), es["rank_biserial_r"], 1e-10)
        elif k == "paired":
            check_val("cat3_twosample", tc["id"], "paired_t", tr.get("paired_t"), rr.get("paired_t"), 1e-10)
            check_val("cat3_twosample", tc["id"], "paired_df", tr.get("paired_df"), rr.get("paired_df"), 1e-10)
            check_val("cat3_twosample", tc["id"], "paired_p", tr.get("paired_p"), rr.get("paired_p"), 1e-10)
            if isinstance(rr.get("paired_ci"), list) and isinstance(tr.get("paired_ci"), list):
                check_val("cat3_twosample", tc["id"], "paired_ci_lo", tr["paired_ci"][0], rr["paired_ci"][0], 1e-10)
                check_val("cat3_twosample", tc["id"], "paired_ci_hi", tr["paired_ci"][1], rr["paired_ci"][1], 1e-10)
            check_val("cat3_twosample", tc["id"], "ratio_t", tr.get("ratio_t"), rr.get("ratio_t"), 1e-10)
            check_val("cat3_twosample", tc["id"], "ratio_p", tr.get("ratio_p"), rr.get("ratio_p"), 1e-10)
            check_val("cat3_twosample", tc["id"], "ratio_gmr", tr.get("ratio_gmr"), rr.get("ratio_gmr"), 1e-10)
            if isinstance(rr.get("ratio_ci"), list) and isinstance(tr.get("ratio_ci"), list):
                check_val("cat3_twosample", tc["id"], "ratio_ci_lo", tr["ratio_ci"][0], rr["ratio_ci"][0], 1e-10)
                check_val("cat3_twosample", tc["id"], "ratio_ci_hi", tr["ratio_ci"][1], rr["ratio_ci"][1], 1e-10)
            if rr.get("wilcox_p_exact") is not None and tr.get("wilcox_exact"):
                check_val("cat3_twosample", tc["id"], "wilcox_p_exact", tr.get("wilcox_p_auto"), rr["wilcox_p_exact"], 1e-10)
            check_val("cat3_twosample", tc["id"], "wilcox_p_cc", tr.get("wilcox_p_cc"), rr.get("wilcox_p_cc"), 1e-10)
            check_val("cat3_twosample", tc["id"], "wilcox_p_nocc", tr.get("wilcox_p_nocc"), rr.get("wilcox_p_nocc"), 1e-10)
            # Pratt zero-handling paired Wilcoxon vs SciPy zero_method='pratt'
            d_pair = np.asarray(tc["b"], dtype=np.float64) - np.asarray(tc["a"], dtype=np.float64)
            if np.any(d_pair != 0):
                sp_pratt_cc = stats.wilcoxon(d_pair, zero_method="pratt", method="approx", correction=True)
                sp_pratt_nocc = stats.wilcoxon(d_pair, zero_method="pratt", method="approx", correction=False)
                check_val("cat3_twosample", tc["id"], "pratt_p_cc", tr.get("pratt_p_cc"), float(sp_pratt_cc.pvalue), 1e-10)
                check_val("cat3_twosample", tc["id"], "pratt_p_nocc", tr.get("pratt_p_nocc"), float(sp_pratt_nocc.pvalue), 1e-10)
        elif k == "one_sample":
            check_val("cat3_twosample", tc["id"], "one_sample_t", tr.get("t"), rr.get("t"), 1e-10)
            check_val("cat3_twosample", tc["id"], "one_sample_df", tr.get("df"), rr.get("df"), 1e-10)
            check_val("cat3_twosample", tc["id"], "one_sample_p", tr.get("p"), rr.get("p"), 1e-10)
            d1 = np.asarray(tc["x"], dtype=np.float64) - float(tc["mu"])
            if np.any(d1 != 0):
                check_val("cat3_twosample", tc["id"], "wx1_p_cc", tr.get("wx1_p_cc"), rr.get("wilcox_p_cc"), 1e-10)
                check_val("cat3_twosample", tc["id"], "wx1_p_nocc", tr.get("wx1_p_nocc"), rr.get("wilcox_p_nocc"), 1e-10)
                sp1_pratt_cc = stats.wilcoxon(d1, zero_method="pratt", method="approx", correction=True)
                sp1_pratt_nocc = stats.wilcoxon(d1, zero_method="pratt", method="approx", correction=False)
                check_val("cat3_twosample", tc["id"], "wx1_pratt_p_cc", tr.get("wx1_pratt_p_cc"), float(sp1_pratt_cc.pvalue), 1e-10)
                check_val("cat3_twosample", tc["id"], "wx1_pratt_p_nocc", tr.get("wx1_pratt_p_nocc"), float(sp1_pratt_nocc.pvalue), 1e-10)

    # ---------------- Cat 4: ANOVA & All 9 Post-Hoc Methods
    ts4_map = {x["id"]: x for x in ts_out["cat4"]}
    r4_map = {x["id"]: x for x in r_out["cat4"]}
    for tc in cases["cat4"]:
        tr = ts4_map[tc["id"]]
        rr = r4_map[tc["id"]]
        if not check_no_err("cat4_anova", tr):
            continue
        k = tc["kind"]
        if k == "oneway":
            grps = [np.asarray(g, dtype=np.float64) for g in tc["groups"]]
            check_val("cat4_anova", tc["id"], "ss_b", tr.get("ss_b"), rr.get("ss_b"), 1e-10)
            check_val("cat4_anova", tc["id"], "ss_w", tr.get("ss_w"), rr.get("ss_w"), 1e-10)
            check_val("cat4_anova", tc["id"], "f", tr.get("f"), rr.get("f"), 1e-10)
            check_val("cat4_anova", tc["id"], "p", tr.get("p"), rr.get("p"), 1e-10)
            # eta2 & omega2
            ss_b_r, ss_w_r = float(rr["ss_b"]), float(rr["ss_w"])
            df_b_r, df_w_r = float(rr["df_b"]), float(rr["df_w"])
            ss_tot_r = ss_b_r + ss_w_r
            ms_w_r = ss_w_r / df_w_r
            check_val("cat4_anova", tc["id"], "eta2", tr.get("eta2"), ss_b_r / ss_tot_r, 1e-10)
            omega2_r = max(0.0, (ss_b_r - df_b_r * ms_w_r) / (ss_tot_r + ms_w_r))
            check_val("cat4_anova", tc["id"], "omega2", tr.get("omega2"), omega2_r, 1e-10)

            check_val("cat4_anova", tc["id"], "welch_f", tr.get("welch_f"), rr.get("welch_f"), 1e-10)
            check_val("cat4_anova", tc["id"], "welch_df2", tr.get("welch_df2"), rr.get("welch_df2"), 1e-10)
            check_val("cat4_anova", tc["id"], "welch_p", tr.get("welch_p"), rr.get("welch_p"), 1e-10)

            bf_py = py_brown_forsythe_oneway(grps)
            check_val("cat4_anova", tc["id"], "bf_f", tr.get("bf_f"), bf_py["f"], 1e-10)
            check_val("cat4_anova", tc["id"], "bf_df2", tr.get("bf_df2"), bf_py["df2"], 1e-10)
            check_val("cat4_anova", tc["id"], "bf_p", tr.get("bf_p"), bf_py["p"], 1e-10)

            check_val("cat4_anova", tc["id"], "kw_h", tr.get("kw_h"), rr.get("kw_h"), 1e-10)
            check_val("cat4_anova", tc["id"], "kw_p", tr.get("kw_p"), rr.get("kw_p"), 1e-10)

            # Post-hoc checks (Tukey, Dunnett, Games-Howell, Dunnett T3, Dunn's)
            ph = py_posthoc_all(grps)
            tk_by_pair = {(c["a"], c["b"]): c for c in tr.get("tukey", [])}
            for pt in ph["tukey"]:
                c = tk_by_pair.get((f"G{pt['i']}", f"G{pt['j']}")) or tk_by_pair.get((f"G{pt['j']}", f"G{pt['i']}"))
                if c:
                    check_val("cat4_posthoc", tc["id"], f"tukey_p_{pt['i']}_{pt['j']}", c["p"], pt["p_adj"], 1e-8)
                    check_val("cat4_posthoc", tc["id"], f"tukey_q_{pt['i']}_{pt['j']}", c["q"], pt["q"], 1e-10)
                    if isinstance(c.get("ci"), list) and c["a"] == f"G{pt['i']}":
                        check_val("cat4_posthoc", tc["id"], f"tukey_ci_lo_{pt['i']}_{pt['j']}", c["ci"][0], pt["ci"][0], 1e-8)
                        check_val("cat4_posthoc", tc["id"], f"tukey_ci_hi_{pt['i']}_{pt['j']}", c["ci"][1], pt["ci"][1], 1e-8)
            dn_list = tr.get("dunnett", [])
            dn_by_trt = {}
            for c in dn_list:
                trt = c["a"] if c["b"] == "G0" else c["b"]
                dn_by_trt[trt] = c
            for pd_item in ph["dunnett"]:
                c = dn_by_trt.get(f"G{pd_item['i']}")
                if c:
                    check_val("cat4_posthoc", tc["id"], f"dunnett_p_{pd_item['i']}", c["p"], pd_item["p_adj"], 1e-8)
            gh_by_pair = {(c["a"], c["b"]): c for c in tr.get("games_howell", [])}
            for pg in ph["games_howell"]:
                c = gh_by_pair.get((f"G{pg['i']}", f"G{pg['j']}")) or gh_by_pair.get((f"G{pg['j']}", f"G{pg['i']}"))
                if c:
                    check_val("cat4_posthoc", tc["id"], f"gh_p_{pg['i']}_{pg['j']}", c["p"], pg["p_adj"], 1e-8)
                    check_val("cat4_posthoc", tc["id"], f"gh_df_{pg['i']}_{pg['j']}", c["df"], pg["df"], 1e-10)
                    if isinstance(c.get("ci"), list) and c["a"] == f"G{pg['i']}":
                        check_val("cat4_posthoc", tc["id"], f"gh_ci_lo_{pg['i']}_{pg['j']}", c["ci"][0], pg["ci"][0], 1e-8)
                        check_val("cat4_posthoc", tc["id"], f"gh_ci_hi_{pg['i']}_{pg['j']}", c["ci"][1], pg["ci"][1], 1e-8)
            t3_by_pair = {(c["a"], c["b"]): c for c in tr.get("dunnett_t3", [])}
            for pt3 in ph["dunnett_t3"]:
                c = t3_by_pair.get((f"G{pt3['i']}", f"G{pt3['j']}")) or t3_by_pair.get((f"G{pt3['j']}", f"G{pt3['i']}"))
                if c:
                    check_val("cat4_posthoc", tc["id"], f"t3_p_{pt3['i']}_{pt3['j']}", c["p"], pt3["p_adj"], 1e-8)
            dunn_by_pair = {(c["a"], c["b"]): c for c in tr.get("dunn", [])}
            for pdunn in ph["dunn"]:
                key_fwd = (f"G{pdunn['i']}", f"G{pdunn['j']}")
                key_rev = (f"G{pdunn['j']}", f"G{pdunn['i']}")
                if key_fwd in dunn_by_pair:
                    c = dunn_by_pair[key_fwd]
                    check_val("cat4_posthoc", tc["id"], f"dunn_z_{pdunn['i']}_{pdunn['j']}", c["z"], pdunn["z"], 1e-10)
                    check_val("cat4_posthoc", tc["id"], f"dunn_p_{pdunn['i']}_{pdunn['j']}", c["p_bonf"], pdunn["p_bonf"], 1e-10)
                    check_val("cat4_posthoc", tc["id"], f"dunn_holm_{pdunn['i']}_{pdunn['j']}", c["p_holm"], pdunn["p_holm"], 1e-10)
                    check_val("cat4_posthoc", tc["id"], f"dunn_bh_{pdunn['i']}_{pdunn['j']}", c["p_bh"], pdunn["p_bh"], 1e-10)
                    check_val("cat4_posthoc", tc["id"], f"dunn_sidak_{pdunn['i']}_{pdunn['j']}", c["p_sidak"], pdunn["p_sidak"], 1e-10)
                elif key_rev in dunn_by_pair:
                    c = dunn_by_pair[key_rev]
                    check_val("cat4_posthoc", tc["id"], f"dunn_z_{pdunn['i']}_{pdunn['j']}", c["z"], -pdunn["z"], 1e-10)
                    check_val("cat4_posthoc", tc["id"], f"dunn_p_{pdunn['i']}_{pdunn['j']}", c["p_bonf"], pdunn["p_bonf"], 1e-10)
            for idx_p in range(len(ph["raw_pvals"])):
                check_val("cat4_posthoc", tc["id"], f"ph_bonf_{idx_p}", tr["ph_bonf"][idx_p], ph["padj"]["bonferroni"][idx_p], 1e-10)
                check_val("cat4_posthoc", tc["id"], f"ph_sidak_{idx_p}", tr["ph_sidak"][idx_p], ph["padj"]["sidak"][idx_p], 1e-10)
                check_val("cat4_posthoc", tc["id"], f"ph_hs_{idx_p}", tr["ph_hs"][idx_p], ph["padj"]["holm_sidak"][idx_p], 1e-10)
                check_val("cat4_posthoc", tc["id"], f"ph_bh_{idx_p}", tr["ph_bh"][idx_p], ph["padj"]["bh"][idx_p], 1e-10)
                check_val("cat4_posthoc", tc["id"], f"ph_bky_{idx_p}", tr["ph_bky"][idx_p], ph["padj"]["bky_stage2"][idx_p], 1e-10)
        elif k == "rm_oneway":
            check_val("cat4_anova", tc["id"], "rm_ss", tr.get("rm_ss"), rr.get("rm_ss"), 1e-10)
            check_val("cat4_anova", tc["id"], "rm_err_ss", tr.get("rm_err_ss"), rr.get("rm_err_ss"), 1e-10)
            check_val("cat4_anova", tc["id"], "rm_f", tr.get("rm_f"), rr.get("rm_f"), 1e-10)
            check_val("cat4_anova", tc["id"], "rm_p", tr.get("rm_p"), rr.get("rm_p"), 1e-10)
            check_val("cat4_anova", tc["id"], "gg_eps", tr.get("gg_eps"), rr.get("gg_eps"), 1e-10)
            check_val("cat4_anova", tc["id"], "gg_p", tr.get("gg_p"), rr.get("gg_p"), 1e-10)
            r_hf_c = min(1.0, float(rr["hf_eps"])) if isinstance(rr.get("hf_eps"), (int, float)) else None
            check_val("cat4_anova", tc["id"], "hf_eps", tr.get("hf_eps"), r_hf_c, 1e-10)
            check_val("cat4_anova", tc["id"], "hf_p", tr.get("hf_p"), rr.get("hf_p"), 1e-10)
            check_val("cat4_anova", tc["id"], "friedman_q", tr.get("friedman_q"), rr.get("friedman_q"), 1e-10)
            check_val("cat4_anova", tc["id"], "friedman_p", tr.get("friedman_p"), rr.get("friedman_p"), 1e-10)
            dfr_py = py_dunn_friedman(np.asarray(tc["matrix"], dtype=np.float64))
            dfr_map = {(c["a"], c["b"]): c for c in tr.get("dunn_friedman", [])}
            for pdfr in dfr_py:
                c = dfr_map.get((f"C{pdfr['i']}", f"C{pdfr['j']}"))
                if c:
                    check_val("cat4_posthoc", tc["id"], f"dunn_fr_z_{pdfr['i']}_{pdfr['j']}", c["z"], pdfr["z"], 1e-10)
                    check_val("cat4_posthoc", tc["id"], f"dunn_fr_p_{pdfr['i']}_{pdfr['j']}", c["p_bonf"], pdfr["p_bonf"], 1e-10)
        elif k == "rm_twoway":
            check_val("cat4_anova", tc["id"], "rm2_b_f", tr.get("b_f"), rr.get("b_f"), 1e-10)
            check_val("cat4_anova", tc["id"], "rm2_b_p", tr.get("b_p"), rr.get("b_p"), 1e-10)
            check_val("cat4_anova", tc["id"], "rm2_w_f", tr.get("w_f"), rr.get("w_f"), 1e-10)
            check_val("cat4_anova", tc["id"], "rm2_w_p", tr.get("w_p"), rr.get("w_p"), 1e-10)
            check_val("cat4_anova", tc["id"], "rm2_bw_f", tr.get("bw_f"), rr.get("bw_f"), 1e-10)
            check_val("cat4_anova", tc["id"], "rm2_bw_p", tr.get("bw_p"), rr.get("bw_p"), 1e-10)
            check_val("cat4_anova", tc["id"], "rm2_gg_eps", tr.get("gg_eps"), rr.get("gg_eps"), 1e-10)
            check_val("cat4_anova", tc["id"], "rm2_gg_w_p", tr.get("gg_w_p"), rr.get("gg_w_p"), 1e-10)
            r_hf_c = min(1.0, float(rr["hf_eps"])) if isinstance(rr.get("hf_eps"), (int, float)) else None
            check_val("cat4_anova", tc["id"], "rm2_hf_eps", tr.get("hf_eps"), r_hf_c, 1e-10)
            check_val("cat4_anova", tc["id"], "rm2_hf_w_p", tr.get("hf_w_p"), rr.get("hf_w_p"), 1e-10)
        elif k == "rm_twoway_both":
            for pfx in ("r", "c", "rc"):
                check_val("cat4_anova", tc["id"], f"rm2b_{pfx}_f", tr.get(f"{pfx}_f"), rr.get(f"{pfx}_f"), 1e-10)
                check_val("cat4_anova", tc["id"], f"rm2b_{pfx}_p", tr.get(f"{pfx}_p"), rr.get(f"{pfx}_p"), 1e-10)
                if isinstance(rr.get(f"{pfx}_gg_eps"), (int, float)):
                    check_val("cat4_anova", tc["id"], f"rm2b_{pfx}_gg_eps", tr.get(f"{pfx}_gg_eps"), rr.get(f"{pfx}_gg_eps"), 1e-10)
                    check_val("cat4_anova", tc["id"], f"rm2b_{pfx}_gg_p", tr.get(f"{pfx}_gg_p"), rr.get(f"{pfx}_gg_p"), 1e-10)
                if isinstance(rr.get(f"{pfx}_hf_eps"), (int, float)):
                    r_hf_c = min(1.0, float(rr[f"{pfx}_hf_eps"]))
                    check_val("cat4_anova", tc["id"], f"rm2b_{pfx}_hf_eps", tr.get(f"{pfx}_hf_eps"), r_hf_c, 1e-10)
                    check_val("cat4_anova", tc["id"], f"rm2b_{pfx}_hf_p", tr.get(f"{pfx}_hf_p"), rr.get(f"{pfx}_hf_p"), 1e-10)
        elif k == "twoway_type3":
            py_t3 = py_twoway_type3(tc["y"], tc["A"], tc["B"])
            for fld in ["ss_A", "df_A", "f_A", "p_A", "ss_B", "df_B", "f_B", "p_B", "ss_AB", "df_AB", "f_AB", "p_AB", "ss_err", "df_err"]:
                ref = rr.get(fld) if isinstance(rr.get(fld), (int, float)) else py_t3[fld]
                check_val("cat4_anova", tc["id"], f"t3_{fld}", tr.get(fld), ref, 1e-10)
        elif k == "padjust":
            pa = py_padjust_all(tc["pvals"], tc["q"])
            for j in range(len(tc["pvals"])):
                check_val("cat4_posthoc", tc["id"], f"bonf_{j}", tr["bonf"][j], pa["bonferroni"][j], 1e-10)
                check_val("cat4_posthoc", tc["id"], f"sidak_{j}", tr["sidak"][j], pa["sidak"][j], 1e-10)
                check_val("cat4_posthoc", tc["id"], f"holm_{j}", tr["holm"][j], rr["holm"][j], 1e-10)
                check_val("cat4_posthoc", tc["id"], f"holm_sidak_{j}", tr["holm_sidak"][j], pa["holm_sidak"][j], 1e-10)
                check_val("cat4_posthoc", tc["id"], f"bh_{j}", tr["bh"][j], pa["bh"][j], 1e-10)
                check_val("cat4_posthoc", tc["id"], f"bky_{j}", tr["bky_q"][j], pa["bky_stage2"][j], 1e-10)
                if HAS_STATSMODELS and "sm_bky_reject" in pa:
                    check_bool("cat4_posthoc", tc["id"], f"bky_rej_{j}", tr["bky_reject"][j], pa["sm_bky_reject"][j])

    # ---------------- Cat 5: REML Mixed-Effects & Nested Models (< 1e-6)
    ts5_map = {x["id"]: x for x in ts_out["cat5"]}
    r5_map = {x["id"]: x for x in r_out["cat5"]}
    for tc in cases["cat5"]:
        tr = ts5_map[tc["id"]]
        rr = r5_map[tc["id"]]
        if not check_no_err("cat5_reml_nested", tr):
            continue
        y = np.asarray(tc["y"], dtype=np.float64)
        k = tc["kind"]
        if k == "reml_rm2":
            lvA = list(dict.fromkeys(tc["A"]))
            lvB = list(dict.fromkeys(tc["B"]))
            X = np.zeros((len(y), len(lvA) * len(lvB)), dtype=np.float64)
            for idx_r, (a_v, b_v) in enumerate(zip(tc["A"], tc["B"])):
                X[idx_r, lvA.index(a_v) * len(lvB) + lvB.index(b_v)] = 1.0
            py_reml = py_profiled_reml_random_intercept(y, X, np.asarray(tc["subj"]))
            check_val("cat5_reml_nested", tc["id"], "rm2_var_subj", tr.get("var_subj"), py_reml["var_u"], 1e-6)
            check_val("cat5_reml_nested", tc["id"], "rm2_var_res", tr.get("var_res"), py_reml["var_e"], 1e-6)
            check_val("cat5_reml_nested", tc["id"], "rm2_loglik", tr.get("loglik"), py_reml["loglik"], 1e-6)
            if not py_reml["singular"]:
                nA_r, nB_r = len(lvA), len(lvB)
                beta_v = np.asarray(py_reml["beta"], dtype=np.float64)
                cov_b = py_reml["cov_beta"]
                # Marginal Type-III contrasts for A, B, and A:B
                LA = np.zeros((nA_r - 1, nA_r * nB_r))
                for i_a in range(nA_r - 1):
                    LA[i_a, i_a * nB_r : (i_a + 1) * nB_r] = 1.0 / nB_r
                    LA[i_a, (nA_r - 1) * nB_r : nA_r * nB_r] = -1.0 / nB_r
                LB = np.zeros((nB_r - 1, nA_r * nB_r))
                for i_b in range(nB_r - 1):
                    for i_a in range(nA_r):
                        LB[i_b, i_a * nB_r + i_b] = 1.0 / nA_r
                        LB[i_b, i_a * nB_r + (nB_r - 1)] = -1.0 / nA_r
                LAB_rows = []
                for i_a in range(nA_r - 1):
                    for i_b in range(nB_r - 1):
                        row = np.zeros(nA_r * nB_r)
                        row[i_a * nB_r + i_b] = 1.0
                        row[i_a * nB_r + (nB_r - 1)] = -1.0
                        row[(nA_r - 1) * nB_r + i_b] = -1.0
                        row[(nA_r - 1) * nB_r + (nB_r - 1)] = 1.0
                        LAB_rows.append(row)
                LAB = np.vstack(LAB_rows)
                check_val("cat5_reml_nested", tc["id"], "rm2_f_A", tr.get("f_A"), py_wald_f(beta_v, cov_b, LA), 1e-6)
                check_val("cat5_reml_nested", tc["id"], "rm2_f_B", tr.get("f_B"), py_wald_f(beta_v, cov_b, LB), 1e-6)
                check_val("cat5_reml_nested", tc["id"], "rm2_f_AB", tr.get("f_AB"), py_wald_f(beta_v, cov_b, LAB), 1e-6)
            if isinstance(rr.get("var_subj"), (int, float)):
                check_val("cat5_reml_nested", tc["id"], "rm2_r_var_subj", tr.get("var_subj"), rr["var_subj"], 1e-4)
                check_val("cat5_reml_nested", tc["id"], "rm2_r_var_res", tr.get("var_res"), rr["var_res"], 1e-4)
        elif k == "reml_rm2_both":
            if isinstance(rr.get("var_subj"), (int, float)):
                check_val("cat5_reml_3vc", tc["id"], "rm2b_var_subj", tr.get("var_subj"), rr["var_subj"], 5e-3)
                check_val("cat5_reml_3vc", tc["id"], "rm2b_var_subj_A", tr.get("var_subj_A"), rr["var_subj_A"], 5e-3)
                check_val("cat5_reml_3vc", tc["id"], "rm2b_var_subj_B", tr.get("var_subj_B"), rr["var_subj_B"], 5e-3)
                check_val("cat5_reml_3vc", tc["id"], "rm2b_var_res", tr.get("var_res"), rr["var_res"], 5e-3)
        elif k == "reml_rm1":
            levels = list(dict.fromkeys(tc["cond"]))
            X = np.zeros((len(y), len(levels)), dtype=np.float64)
            for idx_r, lv in enumerate(tc["cond"]):
                X[idx_r, levels.index(lv)] = 1.0
            py_reml = py_profiled_reml_random_intercept(y, X, np.asarray(tc["subj"]))
            check_val("cat5_reml_nested", tc["id"], "rm1_var_subj", tr.get("var_subj"), py_reml["var_u"], 1e-6)
            check_val("cat5_reml_nested", tc["id"], "rm1_var_res", tr.get("var_res"), py_reml["var_e"], 1e-6)
            check_val("cat5_reml_nested", tc["id"], "rm1_loglik", tr.get("loglik"), py_reml["loglik"], 1e-6)
            for j, (em_ts, em_py) in enumerate(zip(tr.get("emmeans", []), py_reml["beta"])):
                check_val("cat5_reml_nested", tc["id"], f"rm1_emmean_{j}", em_ts, em_py, 1e-6)
            if not py_reml["singular"]:
                K_c = len(levels)
                L_c = np.zeros((K_c - 1, K_c), dtype=np.float64)
                for j_c in range(K_c - 1):
                    L_c[j_c, 0] = -1.0
                    L_c[j_c, j_c + 1] = 1.0
                satt_df = py_reml_satterthwaite_df(X, np.asarray(tc["subj"]), py_reml["var_u"], py_reml["var_e"], L_c)
                check_val("cat5_reml_nested", tc["id"], "rm1_satt_df", tr.get("df_den"), satt_df, 1e-4)
            if isinstance(rr.get("lme_f"), (int, float)) and not py_reml["singular"]:
                check_val("cat5_reml_nested", tc["id"], "rm1_f", tr.get("f"), rr["lme_f"], 1e-5)
        else:  # nested
            levels = list(dict.fromkeys(tc["grp"]))
            X = np.zeros((len(y), len(levels)), dtype=np.float64)
            for idx_r, lv in enumerate(tc["grp"]):
                X[idx_r, levels.index(lv)] = 1.0
            py_reml = py_profiled_reml_random_intercept(y, X, np.asarray(tc["bio"]))
            check_val("cat5_reml_nested", tc["id"], "nested_var_bio", tr.get("var_bio"), py_reml["var_u"], 1e-6)
            check_val("cat5_reml_nested", tc["id"], "nested_var_tech", tr.get("var_tech"), py_reml["var_e"], 1e-6)
            icc_py = py_reml["var_u"] / (py_reml["var_u"] + py_reml["var_e"]) if (py_reml["var_u"] + py_reml["var_e"]) > 0 else 0.0
            check_val("cat5_reml_nested", tc["id"], "nested_icc", tr.get("icc"), icc_py, 1e-6)
            for j, (em_ts, em_py) in enumerate(zip(tr.get("emmeans", []), py_reml["beta"])):
                check_val("cat5_reml_nested", tc["id"], f"nested_emmean_{j}", em_ts, em_py, 1e-6)
            if not py_reml["singular"]:
                K_g = len(levels)
                L_g = np.zeros((K_g - 1, K_g), dtype=np.float64)
                for j_g in range(K_g - 1):
                    L_g[j_g, 0] = -1.0
                    L_g[j_g, j_g + 1] = 1.0
                satt_df_n = py_reml_satterthwaite_df(X, np.asarray(tc["bio"]), py_reml["var_u"], py_reml["var_e"], L_g)
                check_val("cat5_reml_nested", tc["id"], "nested_satt_df", tr.get("df_den"), satt_df_n, 1e-4)
            if isinstance(rr.get("lme_f"), (int, float)) and not py_reml["singular"]:
                ts_f = to_float(tr.get("stat"))
                if tr.get("stat_name") == "t" and ts_f is not None:
                    ts_f = ts_f * ts_f
                check_val("cat5_reml_nested", tc["id"], "nested_f", ts_f, rr["lme_f"], 1e-5)

    # ---------------- Cat 6: Contingency, ROC, Survival, Correlation, PCA
    ts6_map = {x["id"]: x for x in ts_out["cat6"]}
    r6_map = {x["id"]: x for x in r_out["cat6"]}
    for tc in cases["cat6"]:
        tr = ts6_map[tc["id"]]
        rr = r6_map[tc["id"]]
        if not check_no_err("cat6_cont_roc_surv_mv", tr):
            continue
        k = tc["kind"]
        if k == "contingency_2x2":
            a, b, c, d = tc["table"]
            py_c = py_contingency_2x2(a, b, c, d)
            check_val("cat6_cont_roc_surv_mv", tc["id"], "fisher_p", tr.get("fisher_p"), rr.get("fisher_p"), 1e-10)
            check_val("cat6_cont_roc_surv_mv", tc["id"], "chi2", tr.get("chi2"), rr.get("chi2"), 1e-10)
            check_val("cat6_cont_roc_surv_mv", tc["id"], "chi2_p", tr.get("chi2_p"), rr.get("chi2_p"), 1e-10)
            check_val("cat6_cont_roc_surv_mv", tc["id"], "chi2_yates", tr.get("chi2_yates"), rr.get("chi2_yates"), 1e-10)
            check_val("cat6_cont_roc_surv_mv", tc["id"], "chi2_yates_p", tr.get("chi2_yates_p"), rr.get("chi2_yates_p"), 1e-10)
            if isinstance(tr.get("bp_ci"), list):
                check_val("cat6_baptista_pike", tc["id"], "bp_lo", tr["bp_ci"][0], py_c["bp_ci"][0], 1e-8)
                check_val("cat6_baptista_pike", tc["id"], "bp_hi", tr["bp_ci"][1], py_c["bp_ci"][1], 1e-8)
            if a > 0 and b > 0 and c > 0 and d > 0 and isinstance(tr.get("woolf_ci"), list):
                check_val("cat6_cont_roc_surv_mv", tc["id"], "woolf_lo", tr["woolf_ci"][0], py_c["woolf_ci"][0], 1e-10)
                check_val("cat6_cont_roc_surv_mv", tc["id"], "woolf_hi", tr["woolf_ci"][1], py_c["woolf_ci"][1], 1e-10)
            if a > 0 and c > 0 and isinstance(tr.get("rr_ci"), list):
                check_val("cat6_cont_roc_surv_mv", tc["id"], "rr", tr.get("rr"), py_c["rr"], 1e-10)
                check_val("cat6_cont_roc_surv_mv", tc["id"], "rr_lo", tr["rr_ci"][0], py_c["rr_ci"][0], 1e-10)
                check_val("cat6_cont_roc_surv_mv", tc["id"], "rr_hi", tr["rr_ci"][1], py_c["rr_ci"][1], 1e-10)
            if isinstance(tr.get("wilson_sens"), list):
                wp, wlo, whi = py_wilson_ci(a, a + c, 0.05)
                check_val("cat6_cont_roc_surv_mv", tc["id"], "wilson_p", tr["wilson_sens"][0], wp, 1e-10)
                check_val("cat6_cont_roc_surv_mv", tc["id"], "wilson_lo", tr["wilson_sens"][1], wlo, 1e-10)
                check_val("cat6_cont_roc_surv_mv", tc["id"], "wilson_hi", tr["wilson_sens"][2], whi, 1e-10)
        elif k == "contingency_rxc":
            check_val("cat6_cont_roc_surv_mv", tc["id"], "rxc_chi2", tr.get("chi2"), rr.get("chi2"), 1e-10)
            check_val("cat6_cont_roc_surv_mv", tc["id"], "rxc_chi2_p", tr.get("chi2_p"), rr.get("chi2_p"), 1e-10)
            if rr.get("fisher_p") is not None:
                if tr.get("fisher_exact"):
                    check_val("cat6_cont_roc_surv_mv", tc["id"], "rxc_fisher_p", tr.get("fisher_p"), rr["fisher_p"], 1e-10)
                else:
                    # Deterministic Monte Carlo fallback when exact network exceeds maxNodes
                    check_val("cat6_rxc_mc", tc["id"], "rxc_fisher_mc_p", tr.get("fisher_p"), rr["fisher_p"], 3e-3)
            if rr.get("trend_chi2") is not None:
                check_val("cat6_cont_roc_surv_mv", tc["id"], "trend_chi2", tr.get("trend_chi2"), rr["trend_chi2"], 1e-10)
                check_val("cat6_cont_roc_surv_mv", tc["id"], "trend_p", tr.get("trend_p"), rr["trend_p"], 1e-10)
        elif k == "roc":
            dl = py_delong_roc(np.asarray(tc["labels"]), np.asarray(tc["scores1"]), np.asarray(tc["scores2"]))
            check_val("cat6_cont_roc_surv_mv", tc["id"], "roc_auc1", tr.get("auc1"), dl["auc1"], 1e-10)
            check_val("cat6_cont_roc_surv_mv", tc["id"], "delong_se1", tr.get("delong_se1"), dl["delong_se1"], 1e-10)
            check_val("cat6_cont_roc_surv_mv", tc["id"], "hm_se1", tr.get("hm_se1"), dl["hm_se1"], 1e-10)
            check_val("cat6_cont_roc_surv_mv", tc["id"], "youden_j1", tr.get("youden_j1"), dl["youden_j1"], 1e-10)
            check_val("cat6_cont_roc_surv_mv", tc["id"], "delong_paired_z", tr.get("delong_paired_z"), dl["delong_paired_z"], 1e-10)
            check_val("cat6_cont_roc_surv_mv", tc["id"], "delong_paired_p", tr.get("delong_paired_p"), dl["delong_paired_p"], 1e-10)
            if isinstance(rr.get("delong_paired_p"), (int, float)):
                check_val("cat6_cont_roc_surv_mv", tc["id"], "r_proc_auc1", tr.get("auc1"), rr.get("auc1"), 1e-10)
                check_val("cat6_cont_roc_surv_mv", tc["id"], "r_proc_se1", tr.get("delong_se1"), rr.get("delong_se1"), 1e-10)
                check_val("cat6_cont_roc_surv_mv", tc["id"], "r_proc_paired_p", tr.get("delong_paired_p"), rr.get("delong_paired_p"), 1e-10)
            if "labels2" in tc and "scores2_unp" in tc:
                dlu = py_delong_unpaired(np.asarray(tc["labels"]), np.asarray(tc["scores1"]), np.asarray(tc["labels2"]), np.asarray(tc["scores2_unp"]))
                check_val("cat6_cont_roc_surv_mv", tc["id"], "delong_unp_z", tr.get("delong_unpaired_z"), dlu["z"], 1e-10)
                check_val("cat6_cont_roc_surv_mv", tc["id"], "delong_unp_p", tr.get("delong_unpaired_p"), dlu["p"], 1e-10)
                if isinstance(rr.get("delong_unpaired_z"), (int, float)):
                    # Note: R pROC::roc.test(..., paired=FALSE) computes the exact same DeLong statistic D = Z,
                    # then evaluates a finite-sample t(df) heuristic p-value; SigCurve uses standard normal Z (DeLong 1988).
                    check_val("cat6_cont_roc_surv_mv", tc["id"], "r_proc_unp_z", tr.get("delong_unpaired_z"), rr.get("delong_unpaired_z"), 1e-10)
        elif k == "survival":
            sv = py_survival_km_and_tests(np.asarray(tc["time"]), np.asarray(tc["event"]), tc["group"])
            # Align KM points by time (TS may include t=0 initial point)
            ts_by_t = {round(float(t_v), 8): idx for idx, t_v in enumerate(tr.get("km_time", [])) if isinstance(t_v, (int, float))}
            for j, ut in enumerate(sv["km_time"]):
                idx_ts = ts_by_t.get(round(ut, 8))
                if idx_ts is not None:
                    check_val("cat6_cont_roc_surv_mv", tc["id"], f"km_s_{j}", tr["km_surv"][idx_ts], sv["km_surv"][j], 1e-10)
                    if math.isfinite(sv["km_greenwood_se"][j]):
                        check_val("cat6_cont_roc_surv_mv", tc["id"], f"km_se_{j}", tr["km_se"][idx_ts], sv["km_greenwood_se"][j], 1e-10)
                    if math.isfinite(sv["km_lower"][j]):
                        check_val("cat6_cont_roc_surv_mv", tc["id"], f"km_lo_{j}", tr["km_lower"][idx_ts], sv["km_lower"][j], 1e-10)
                        check_val("cat6_cont_roc_surv_mv", tc["id"], f"km_hi_{j}", tr["km_upper"][idx_ts], sv["km_upper"][j], 1e-10)
            # Brookmeyer-Crowley median survival & 95% CI vs Python oracle AND R survival::survfit
            if sv["km_median"] is not None:
                check_val("cat6_cont_roc_surv_mv", tc["id"], "km_median", tr.get("km_median"), sv["km_median"], 1e-10)
                if isinstance(rr.get("km_median"), (int, float)):
                    check_val("cat6_cont_roc_surv_mv", tc["id"], "r_km_median", tr.get("km_median"), rr["km_median"], 1e-10)
            if sv["km_med_lcl"] is not None:
                check_val("cat6_cont_roc_surv_mv", tc["id"], "km_med_lcl", tr.get("km_med_lcl"), sv["km_med_lcl"], 1e-10)
                if isinstance(rr.get("km_med_lcl"), (int, float)):
                    check_val("cat6_cont_roc_surv_mv", tc["id"], "r_km_med_lcl", tr.get("km_med_lcl"), rr["km_med_lcl"], 1e-10)
            if sv["km_med_ucl"] is not None:
                check_val("cat6_cont_roc_surv_mv", tc["id"], "km_med_ucl", tr.get("km_med_ucl"), sv["km_med_ucl"], 1e-10)
                if isinstance(rr.get("km_med_ucl"), (int, float)):
                    check_val("cat6_cont_roc_surv_mv", tc["id"], "r_km_med_ucl", tr.get("km_med_ucl"), rr["km_med_ucl"], 1e-10)
            # Asymptotic (plain) CI cross-check vs R survival::survfit(conf.type="plain")
            if isinstance(rr.get("km_plain_lower"), list):
                for j, ut in enumerate(rr.get("km_time", [])):
                    idx_ts = ts_by_t.get(round(float(ut), 8))
                    if idx_ts is not None and isinstance(rr["km_plain_lower"][j], (int, float)) and tr["km_surv"][idx_ts] > 0:
                        check_val("cat6_cont_roc_surv_mv", tc["id"], f"km_plain_lo_{j}", tr["km_plain_lower"][idx_ts], rr["km_plain_lower"][j], 1e-10)
                        check_val("cat6_cont_roc_surv_mv", tc["id"], f"km_plain_hi_{j}", tr["km_plain_upper"][idx_ts], rr["km_plain_upper"][j], 1e-10)
            check_val("cat6_cont_roc_surv_mv", tc["id"], "logrank_chi2", tr.get("logrank_chi2"), sv["logrank_chi2"], 1e-10)
            check_val("cat6_cont_roc_surv_mv", tc["id"], "logrank_p", tr.get("logrank_p"), sv["logrank_p"], 1e-10)
            if isinstance(rr.get("logrank_chi2"), (int, float)):
                check_val("cat6_cont_roc_surv_mv", tc["id"], "r_logrank_chi2", tr.get("logrank_chi2"), rr["logrank_chi2"], 1e-10)
            check_val("cat6_cont_roc_surv_mv", tc["id"], "gbw_chi2", tr.get("gbw_chi2"), sv["gbw_chi2"], 1e-10)
            check_val("cat6_cont_roc_surv_mv", tc["id"], "gbw_p", tr.get("gbw_p"), sv["gbw_p"], 1e-10)
            check_val("cat6_cont_roc_surv_mv", tc["id"], "trend_chi2", tr.get("trend_chi2"), sv["logrank_trend_chi2"], 1e-10)
            if "hr_mh" in sv and tr.get("hr_mh") is not None:
                check_val("cat6_cont_roc_surv_mv", tc["id"], "hr_mh", tr["hr_mh"], sv["hr_mh"], 1e-10)
                check_val("cat6_cont_roc_surv_mv", tc["id"], "hr_mh_lo", tr["hr_mh_ci"][0], sv["hr_mh_ci"][0], 1e-10)
                check_val("cat6_cont_roc_surv_mv", tc["id"], "hr_mh_hi", tr["hr_mh_ci"][1], sv["hr_mh_ci"][1], 1e-10)
            if "hr_logrank" in sv and tr.get("hr_lr") is not None:
                check_val("cat6_cont_roc_surv_mv", tc["id"], "hr_lr", tr["hr_lr"], sv["hr_logrank"], 1e-10)
                check_val("cat6_cont_roc_surv_mv", tc["id"], "hr_lr_lo", tr["hr_lr_ci"][0], sv["hr_logrank_ci"][0], 1e-10)
                check_val("cat6_cont_roc_surv_mv", tc["id"], "hr_lr_hi", tr["hr_lr_ci"][1], sv["hr_logrank_ci"][1], 1e-10)
        elif k == "correlation":
            x, y = np.asarray(tc["x"]), np.asarray(tc["y"])
            pr = stats.pearsonr(x, y)
            sr = stats.spearmanr(x, y)
            kr = stats.kendalltau(x, y, method="asymptotic")
            check_val("cat6_cont_roc_surv_mv", tc["id"], "pearson_r", tr.get("pearson_r"), float(pr.statistic), 1e-10)
            check_val("cat6_cont_roc_surv_mv", tc["id"], "pearson_p", tr.get("pearson_p"), float(pr.pvalue), 1e-10)
            if isinstance(rr.get("pearson_ci"), list) and isinstance(tr.get("pearson_ci"), list):
                check_val("cat6_cont_roc_surv_mv", tc["id"], "pearson_ci_lo", tr["pearson_ci"][0], rr["pearson_ci"][0], 1e-10)
                check_val("cat6_cont_roc_surv_mv", tc["id"], "pearson_ci_hi", tr["pearson_ci"][1], rr["pearson_ci"][1], 1e-10)
            check_val("cat6_cont_roc_surv_mv", tc["id"], "spearman_rho", tr.get("spearman_rho"), float(sr.statistic), 1e-10)
            check_val("cat6_cont_roc_surv_mv", tc["id"], "spearman_p", tr.get("spearman_p"), float(sr.pvalue), 1e-10)
            check_val("cat6_cont_roc_surv_mv", tc["id"], "kendall_tau", tr.get("kendall_tau"), float(kr.statistic), 1e-10)
            check_val("cat6_cont_roc_surv_mv", tc["id"], "kendall_p", tr.get("kendall_p"), float(kr.pvalue), 1e-10)
        elif k == "pca":
            for j, (e_ts, e_r) in enumerate(zip(tr.get("eigenvalues", []), rr.get("eigenvalues", []))):
                check_val("cat6_cont_roc_surv_mv", tc["id"], f"pca_eig_{j}", e_ts, e_r, 1e-10)
            for j, (p_ts, p_r) in enumerate(zip(tr.get("prop_var", []), rr.get("prop_var", []))):
                check_val("cat6_cont_roc_surv_mv", tc["id"], f"pca_prop_{j}", p_ts, p_r, 1e-10)

    # ---------------- Cat 7: Nonlinear Regression + Profile CIs + Deming + NIST StRD (< 1e-6)
    ts7_map = {x["id"]: x for x in ts_out["cat7"]}
    r7_map = {x["id"]: x for x in r_out["cat7"]}
    for tc in cases["cat7"]:
        tr = ts7_map[tc["id"]]
        rr = r7_map[tc["id"]]
        if not check_no_err("cat7_nlreg", tr):
            continue
        k = tc["kind"]
        if k == "nlreg_4pl":
            fn = lambda b, x: b[0] + (b[1] - b[0]) / (1.0 + 10.0 ** ((b[2] - x) * b[3]))
            xv, yv = np.asarray(tc["x"], dtype=np.float64), np.asarray(tc["y"], dtype=np.float64)
            prof_idxs = tc.get("profile_idxs") or []
            fit = py_nlreg_fit_and_profile_ci(fn, xv, yv, tc["init"], prof_idxs if prof_idxs else None)
            check_val("cat7_nlreg", tc["id"], "4pl_rss", tr.get("rss"), fit["rss"], 1e-6)
            for j, (pt_ts, pt_py) in enumerate(zip(tr.get("params", []), fit["params"])):
                check_val("cat7_nlreg", tc["id"], f"4pl_p{j}", pt_ts, pt_py, 1e-6)
            if "profile_cis" in fit and isinstance(tr.get("profile_cis"), dict):
                b_hat = np.asarray(fit["params"], dtype=np.float64)
                ss_target = float(fit["ss_target"])
                check_val("cat7_profile_ci", tc["id"], "4pl_ss_target", tr.get("ss_target"), ss_target, 1e-8)
                for j_idx, py_ci in fit["profile_cis"].items():
                    ts_entry = tr["profile_cis"].get(str(j_idx))
                    if not isinstance(ts_entry, dict):
                        continue
                    if py_ci[0] is not None and ts_entry.get("lo") is not None:
                        check_val("cat7_profile_ci", tc["id"], f"4pl_p{j_idx}_pci_lo", ts_entry["lo"], py_ci[0], 1e-5)
                        # Exact F-threshold contour verification!
                        ss_lo = py_profile_ss_at_bound(fn, xv, yv, b_hat, j_idx, float(ts_entry["lo"]))
                        check_val("cat7_profile_ci", tc["id"], f"4pl_p{j_idx}_fthresh_lo", ss_lo, ss_target, 1e-5)
                    if py_ci[1] is not None and ts_entry.get("hi") is not None:
                        check_val("cat7_profile_ci", tc["id"], f"4pl_p{j_idx}_pci_hi", ts_entry["hi"], py_ci[1], 1e-5)
                        ss_hi = py_profile_ss_at_bound(fn, xv, yv, b_hat, j_idx, float(ts_entry["hi"]))
                        check_val("cat7_profile_ci", tc["id"], f"4pl_p{j_idx}_fthresh_hi", ss_hi, ss_target, 1e-5)
            # Unknowns interpolation round-trip accuracy
            if isinstance(tr.get("interp_y"), list) and isinstance(tr.get("interp_x"), list):
                b_hat = np.asarray(fit["params"], dtype=np.float64)
                for iu, (ux, pt_y) in enumerate(zip(tc["unk_x"], tr["interp_y"])):
                    check_val("cat7_nlreg", tc["id"], f"interp_y_{iu}", pt_y["v"], float(fn(b_hat, np.array([ux]))[0]), 1e-6)
                for iu, (uy, pt_x) in enumerate(zip(tc["unk_y"], tr["interp_x"])):
                    xh = to_float(pt_x["v"])
                    if xh is not None and math.isfinite(xh):
                        check_val("cat7_nlreg", tc["id"], f"interp_x_rt_{iu}", float(fn(b_hat, np.array([xh]))[0]), uy, 1e-6)
        elif k == "nlreg_5pl":
            xv, yv = np.asarray(tc["x"], dtype=np.float64), np.asarray(tc["y"], dtype=np.float64)
            fit = py_nlreg_fit_and_profile_ci(py_5pl_logec50, xv, yv, tc["init"])
            ts_rss = to_float(tr.get("rss"))
            ref_rss = min(fit["rss"], float(rr["rss"])) if isinstance(rr.get("rss"), (int, float)) else fit["rss"]
            if ts_rss is not None and ts_rss > ref_rss:
                check_val("cat7_nlreg", tc["id"], "5pl_rss", ts_rss, ref_rss, 1e-6)
            else:
                checks["cat7_nlreg"] += 1
            # Verify true LogEC50 identity: f(LogEC50) === (Bottom + Top)/2 & LogXb relation!
            if isinstance(tr.get("params"), list) and len(tr["params"]) == 5:
                bp_ts = np.asarray([float(v) for v in tr["params"]], dtype=np.float64)
                y_at_ec50 = float(py_5pl_logec50(bp_ts, np.array([bp_ts[2]]))[0])
                mid_y = 0.5 * (bp_ts[0] + bp_ts[1])
                check_val("cat7_nlreg", tc["id"], "5pl_logec50_midpoint", y_at_ec50, mid_y, 1e-12)
                exp_logxb = bp_ts[2] + math.log10(math.expm1(math.log(2.0) / bp_ts[4])) / bp_ts[3]
                check_val("cat7_nlreg", tc["id"], "5pl_derived_logxb", tr.get("derived_logxb"), exp_logxb, 1e-12)
                if ts_rss is not None and abs(ts_rss - fit["rss"]) <= 1e-5 * max(1.0, fit["rss"]):
                    check_val("cat7_nlreg", tc["id"], "5pl_logec50_vs_py", bp_ts[2], fit["params"][2], 1e-4)
        elif k == "nlreg_weighted_4pl":
            fn = lambda b, x: b[0] + (b[1] - b[0]) / (1.0 + 10.0 ** ((b[2] - x) * b[3]))
            xv, yv, sdv = np.asarray(tc["x"], dtype=np.float64), np.asarray(tc["y"], dtype=np.float64), np.asarray(tc["sd"], dtype=np.float64)
            fit_y2 = py_nlreg_fit_and_profile_ci(fn, xv, yv, tc["init"], weights=1.0 / (yv * yv))
            fit_sd2 = py_nlreg_fit_and_profile_ci(fn, xv, yv, tc["init"], weights=1.0 / (sdv * sdv))
            check_val("cat7_nlreg", tc["id"], "w4pl_y2_rss", tr.get("y2_rss"), fit_y2["rss"], 1e-6)
            check_val("cat7_nlreg", tc["id"], "w4pl_y2_ec50", tr["y2_params"][2], fit_y2["params"][2], 1e-5)
            check_val("cat7_nlreg", tc["id"], "w4pl_sd2_rss", tr.get("sd2_rss"), fit_sd2["rss"], 1e-6)
            check_val("cat7_nlreg", tc["id"], "w4pl_sd2_ec50", tr["sd2_params"][2], fit_sd2["params"][2], 1e-5)
        elif k == "nlreg_rout_4pl":
            detected = set(tr.get("outlier_indices", []))
            expected_outs = set(tc["outliers"])
            check_bool("cat7_rout_recovery", tc["id"], "rout_4pl_detected", expected_outs.issubset(detected), True)
            check_val("cat7_rout_recovery", tc["id"], "rout_4pl_logec50_recovery", tr.get("logec50"), tc["true_logec50"], 0.25)
        elif k == "nlreg_compare":
            mc = py_model_compare(float(tr["ss3"]), int(tr["df3"]), int(tr["k3"]), float(tr["ss4"]), int(tr["df4"]), int(tr["k4"]), int(tr["n"]))
            check_val("cat7_nlreg", tc["id"], "cmp_f_stat", tr.get("f_stat"), mc["f_stat"], 1e-10)
            check_val("cat7_nlreg", tc["id"], "cmp_f_p", tr.get("f_p"), mc["p_val"], 1e-10)
            check_val("cat7_nlreg", tc["id"], "cmp_aicc_null", tr.get("aicc_null"), mc["aicc_null"], 1e-10)
            check_val("cat7_nlreg", tc["id"], "cmp_aicc_alt", tr.get("aicc_alt"), mc["aicc_alt"], 1e-10)
            check_val("cat7_nlreg", tc["id"], "cmp_prob_alt", tr.get("prob_alt"), mc["prob_alt"], 1e-10)
        elif k == "linear_ancova":
            lr0 = stats.linregress(tc["datasets"][0]["x"], tc["datasets"][0]["y"])
            check_val("cat7_nlreg", tc["id"], "lin_slope0", tr.get("slope0"), float(lr0.slope), 1e-10)
            check_val("cat7_nlreg", tc["id"], "lin_slope0_se", tr.get("slope0_se"), float(lr0.stderr), 1e-10)
            check_val("cat7_nlreg", tc["id"], "ancova_slope_f", tr.get("slope_f"), rr.get("slope_f"), 1e-10)
            check_val("cat7_nlreg", tc["id"], "ancova_slope_p", tr.get("slope_p"), rr.get("slope_p"), 1e-10)
            check_val("cat7_nlreg", tc["id"], "ancova_int_f", tr.get("intercept_f"), rr.get("intercept_f"), 1e-10)
            check_val("cat7_nlreg", tc["id"], "ancova_int_p", tr.get("intercept_p"), rr.get("intercept_p"), 1e-10)
            check_val("cat7_nlreg", tc["id"], "ancova_pooled_slope", tr.get("pooled_slope"), rr.get("pooled_slope"), 1e-10)
        elif k == "nlreg_mm":
            fn = lambda b, x: b[0] * x / (b[1] + x)
            fit = py_nlreg_fit_and_profile_ci(fn, np.asarray(tc["x"]), np.asarray(tc["y"]), tc["init"])
            check_val("cat7_nlreg", tc["id"], "mm_rss", tr.get("rss"), fit["rss"], 1e-6)
            for j, (pt_ts, pt_py) in enumerate(zip(tr.get("params", []), fit["params"])):
                check_val("cat7_nlreg", tc["id"], f"mm_p{j}", pt_ts, pt_py, 1e-6)
        elif k == "nlreg_decay1":
            fn = lambda b, x: b[1] + (b[0] - b[1]) * np.exp(-b[2] * x)
            fit = py_nlreg_fit_and_profile_ci(fn, np.asarray(tc["x"]), np.asarray(tc["y"]), tc["init"])
            check_val("cat7_nlreg", tc["id"], "decay1_rss", tr.get("rss"), fit["rss"], 1e-6)
            for j, (pt_ts, pt_py) in enumerate(zip(tr.get("params", []), fit["params"])):
                check_val("cat7_nlreg", tc["id"], f"decay1_p{j}", pt_ts, pt_py, 1e-6)
        elif k == "nlreg_global_4pl":
            gfit = py_global_4pl(np.asarray(tc["x"]), np.asarray(tc["y1"]), np.asarray(tc["y2"]))
            check_val("cat7_nlreg", tc["id"], "global4pl_rss", tr.get("rss"), gfit["rss"], 1e-6)
            for j, (pt_ts, pt_py) in enumerate(zip(tr.get("params", []), gfit["params"])):
                check_val("cat7_nlreg", tc["id"], f"global4pl_p{j}", pt_ts, pt_py, 1e-6)
        elif k == "deming":
            dm = py_deming(np.asarray(tc["x"]), np.asarray(tc["y"]), tc["lambda"])
            pb = py_passing_bablok(np.asarray(tc["x"]), np.asarray(tc["y"]))
            check_val("cat7_nlreg", tc["id"], "deming_slope", tr.get("deming_slope"), dm["slope"], 1e-10)
            check_val("cat7_nlreg", tc["id"], "deming_intercept", tr.get("deming_intercept"), dm["intercept"], 1e-10)
            check_val("cat7_nlreg", tc["id"], "deming_slope_se", tr.get("deming_slope_se"), dm["slope_se"], 1e-10)
            check_val("cat7_nlreg", tc["id"], "deming_int_se", tr.get("deming_int_se"), dm["intercept_se"], 1e-10)
            check_val("cat7_nlreg", tc["id"], "deming_slope_ci_lo", tr["deming_slope_ci"][0], dm["slope_ci"][0], 1e-10)
            check_val("cat7_nlreg", tc["id"], "deming_slope_ci_hi", tr["deming_slope_ci"][1], dm["slope_ci"][1], 1e-10)
            check_val("cat7_nlreg", tc["id"], "deming_int_ci_lo", tr["deming_int_ci"][0], dm["intercept_ci"][0], 1e-10)
            check_val("cat7_nlreg", tc["id"], "deming_int_ci_hi", tr["deming_int_ci"][1], dm["intercept_ci"][1], 1e-10)
            check_val("cat7_nlreg", tc["id"], "pb_slope", tr.get("pb_slope"), pb["slope"], 1e-10)
            check_val("cat7_nlreg", tc["id"], "pb_intercept", tr.get("pb_intercept"), pb["intercept"], 1e-10)
            if pb["slope_ci"][0] is not None:
                check_val("cat7_nlreg", tc["id"], "pb_slope_ci_lo", tr["pb_slope_ci"][0], pb["slope_ci"][0], 1e-10)
            if pb["slope_ci"][1] is not None:
                check_val("cat7_nlreg", tc["id"], "pb_slope_ci_hi", tr["pb_slope_ci"][1], pb["slope_ci"][1], 1e-10)
            if pb["intercept_ci"][0] is not None:
                check_val("cat7_nlreg", tc["id"], "pb_int_ci_lo", tr["pb_int_ci"][0], pb["intercept_ci"][0], 1e-10)
            if pb["intercept_ci"][1] is not None:
                check_val("cat7_nlreg", tc["id"], "pb_int_ci_hi", tr["pb_int_ci"][1], pb["intercept_ci"][1], 1e-10)

    # NIST StRD certified 128-bit benchmarks (< 1e-6)
    ts_nist_map = {x["id"]: x for x in ts_out.get("cat7_nist", [])}
    for name, d in nist.items():
        tr = ts_nist_map[name]
        if not check_no_err("cat7_nist_strd", tr):
            continue
        check_val("cat7_nist_strd", name, "rss", tr.get("rss"), d["rss"], 1e-6)
        for j, (pt_ts, pt_cert) in enumerate(zip(tr.get("params", []), d["cert"])):
            check_val("cat7_nist_strd", name, f"b{j+1}", pt_ts, pt_cert, 1e-6)

    # ---------------- Cat 8: Dedicated Adversarial Stress Battery
    ts8_map = {x["id"]: x for x in ts_out["cat8"]}
    for tc in cases["cat8"]:
        tr = ts8_map[tc["id"]]
        if not check_no_err("cat8_adversarial", tr):
            continue
        k = tc["kind"]
        if k == "zero_var_t":
            check_val("cat8_adversarial", tc["id"], "student_t", tr.get("student_t"), 0.0, 1e-12)
            check_val("cat8_adversarial", tc["id"], "student_p", tr.get("student_p"), 1.0, 1e-12)
            check_val("cat8_adversarial", tc["id"], "welch_p", tr.get("welch_p"), 1.0, 1e-12)
        elif k == "all_censored_km":
            check_bool("cat8_adversarial", tc["id"], "all_surv_one", tr.get("all_surv_one"), True)
            check_bool("cat8_adversarial", tc["id"], "median_is_null", tr.get("median_is_null"), True)
            check_bool("cat8_adversarial", tc["id"], "lr_p_finite", tr.get("lr_p_finite"), True)
        elif k in ("n2_ttest", "extreme_scale_1e_12", "extreme_scale_1e9"):
            a, b = np.asarray(tc["a"], dtype=np.float64), np.asarray(tc["b"], dtype=np.float64)
            ts_py = stats.ttest_ind(a, b, equal_var=True)
            tw_py = stats.ttest_ind(a, b, equal_var=False)
            check_val("cat8_adversarial", tc["id"], "student_t", tr.get("student_t"), float(ts_py.statistic), 1e-10)
            check_val("cat8_adversarial", tc["id"], "student_p", tr.get("student_p"), float(ts_py.pvalue), 1e-10)
            check_val("cat8_adversarial", tc["id"], "welch_t", tr.get("welch_t"), float(tw_py.statistic), 1e-10)
            check_val("cat8_adversarial", tc["id"], "welch_p", tr.get("welch_p"), float(tw_py.pvalue), 1e-10)
        elif k == "heavy_ties_mw":
            mw = stats.mannwhitneyu(tc["a"], tc["b"], method="asymptotic", use_continuity=True)
            check_val("cat8_adversarial", tc["id"], "mw_p", tr.get("p"), float(mw.pvalue), 1e-10)
        elif k == "zero_diffs_wilcoxon":
            # Compare against R wilcox.test(b, a, paired=TRUE, exact=FALSE, correct=TRUE)
            d_nz = np.array([bv - av for av, bv in zip(tc["a"], tc["b"]) if bv != av], dtype=np.float64)
            wx = stats.wilcoxon(d_nz, method="approx", correction=True)
            check_val("cat8_adversarial", tc["id"], "wilcox_p", tr.get("p"), float(wx.pvalue), 1e-10)
        elif k == "pratt_zeros_ties_wilcoxon":
            d_all = np.asarray(tc["b"], dtype=np.float64) - np.asarray(tc["a"], dtype=np.float64)
            wx_p = stats.wilcoxon(d_all, zero_method="pratt", method="approx", correction=True)
            wx_w = stats.wilcoxon(d_all, zero_method="wilcox", method="approx", correction=True)
            check_val("cat8_adversarial", tc["id"], "pratt_p", tr.get("pratt_p"), float(wx_p.pvalue), 1e-10)
            check_val("cat8_adversarial", tc["id"], "wilc_p", tr.get("wilc_p"), float(wx_w.pvalue), 1e-10)
            check_bool("cat8_adversarial", tc["id"], "pratt_ne_wilc", abs(float(tr["pratt_p"]) - float(tr["wilc_p"])) > 1e-4, True)
        elif k == "heavy_ties_dunn":
            grps = [np.asarray(g, dtype=np.float64) for g in tc["groups"]]
            ph_d = py_posthoc_all(grps)["dunn"]
            d_map = {(c["a"], c["b"]): c for c in tr.get("dunn", [])}
            for pd_item in ph_d:
                c = d_map.get((f"G{pd_item['i']}", f"G{pd_item['j']}"))
                if c:
                    check_val("cat8_adversarial", tc["id"], f"heavy_dunn_z_{pd_item['i']}_{pd_item['j']}", c["z"], pd_item["z"], 1e-10)
                    check_val("cat8_adversarial", tc["id"], f"heavy_dunn_p_{pd_item['i']}_{pd_item['j']}", c["p"], pd_item["p_bonf"], 1e-10)
        elif k == "steep_asymmetric_profile_ci":
            fn = lambda b, x: b[0] + (b[1] - b[0]) / (1.0 + 10.0 ** ((b[2] - x) * b[3]))
            xv, yv = np.asarray(tc["x"], dtype=np.float64), np.asarray(tc["y"], dtype=np.float64)
            b_hat = np.asarray([float(v) for v in tr["params"]], dtype=np.float64)
            ss_target = float(tr["ss_target"])
            for j_idx, key_ci in ((2, "ec50_ci"), (3, "hill_ci")):
                lo_v, hi_v = to_float(tr[key_ci][0]), to_float(tr[key_ci][1])
                if lo_v is not None:
                    check_val("cat8_adversarial", tc["id"], f"{key_ci}_fthresh_lo", py_profile_ss_at_bound(fn, xv, yv, b_hat, j_idx, lo_v), ss_target, 1e-5)
                if hi_v is not None:
                    check_val("cat8_adversarial", tc["id"], f"{key_ci}_fthresh_hi", py_profile_ss_at_bound(fn, xv, yv, b_hat, j_idx, hi_v), ss_target, 1e-5)
            # Confirm HillSlope profile CI differs from symmetric Wald CI on steep curve
            h_lo, h_hi = to_float(tr["hill_ci"][0]), to_float(tr["hill_ci"][1])
            w_lo, w_hi = to_float(tr["hill_wald"][0]), to_float(tr["hill_wald"][1])
            if h_lo is not None and h_hi is not None and w_lo is not None and w_hi is not None:
                check_bool("cat8_adversarial", tc["id"], "hill_profile_ne_wald", max(abs(h_lo - w_lo), abs(h_hi - w_hi)) > 1e-2, True)
        elif k == "flat_plateau_4pl":
            check_bool("cat8_adversarial", tc["id"], "has_unbounded", tr.get("has_unbounded"), True)
        elif k == "gross_outliers_rout":
            checks["cat8_adversarial"] += 1
            if tr.get("indices") != [10, 11]:
                failures.append(f"[cat8_adversarial] {tc['id']}: expected ROUT [10, 11], got {tr.get('indices')}")
        elif k == "boundary_zero_or":
            a, b, c, d = tc["table"]
            bp_lo, bp_hi = py_baptista_pike_or_ci(a, b, c, d)
            ft = stats.fisher_exact([[a, b], [c, d]])
            check_val("cat8_adversarial", tc["id"], "bp_lo", tr["bp_ci"][0], bp_lo, 1e-8)
            check_val("cat8_adversarial", tc["id"], "bp_hi", tr["bp_ci"][1], bp_hi, 1e-8)
            check_val("cat8_adversarial", tc["id"], "fisher_p", tr.get("fisher_p"), float(ft.pvalue), 1e-10)

    # Built-in scientific self-test check
    st = ts_out.get("selftest", {})
    check_bool("selftest_builtin", "runScientificSelfTest", "passed", st.get("passed"), True)

    elapsed = time.monotonic() - t0
    total_checks = sum(checks.values())
    total_case_count = sum(len(cases[c]) for c in ("cat1", "cat2", "cat3", "cat4", "cat5", "cat6", "cat7", "cat7_nist", "cat8"))
    print(f"SigCurve Differential Math Oracle Verification (seed={seed}, cases={total_case_count}, checks={total_checks}, elapsed={elapsed:.2f}s [R={t_r:.2f}s, TS={t_ts:.2f}s])")
    print(f"  Python: {sys.version.split()[0]} | statsmodels={HAS_STATSMODELS} | lifelines={HAS_LIFELINES}")
    print(f"  R: {caps['r_version']} | car={caps['car']} emmeans={caps['emmeans']} survival={caps['survival']} nlme={caps['nlme']} lme4={caps['lme4']} pROC={caps['pROC']} drc={caps['drc']}")
    print(f"  Built-in Self-Test: {st.get('passedChecks')}/{st.get('totalChecks')} passed in {st.get('durationMs', 0):.1f}ms")
    for cat in sorted(checks):
        print(f"  {cat:24s}: {checks[cat]:6d} checks | max_err = {max_err[cat]:.3e}")
    print(f"  Total failures: {len(failures)}")
    for f in failures[:40]:
        print("   FAIL:", f)
    if len(failures) > 40:
        print(f"   ... and {len(failures) - 40} more failures.")
    return 1 if failures else 0


def main() -> int:
    parser = argparse.ArgumentParser(description="R 4.4.1 + Python SciPy differential oracle for @sigcurve/stat-core")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--cases", type=int, default=2000)
    parser.add_argument("--oracle-self-check", action="store_true", help="Cross-check R 4.4.1 oracle against Python oracle")
    parser.add_argument("--verbose", action="store_true")
    args = parser.parse_args()

    if args.oracle_self_check:
        return run_oracle_self_check(args.seed, args.cases, args.verbose)

    return run_diff_fuzz(args.seed, args.cases, args.verbose)


if __name__ == "__main__":
    sys.exit(main())

/**
 * Asymmetrical Profile-Likelihood Confidence Intervals for Nonlinear Regression.
 *
 * For each free parameter theta_j, fixes theta_j = v and re-optimizes all
 * remaining free nuisance parameters theta_{-j} via damped Levenberg-Marquardt
 * to solve the exact F-ratio likelihood contour:
 *
 *   SS_profile(theta_j) = SS_min * (1 + F_{1, df, 1 - alpha} / df)
 *
 * Uses adaptive outward stepping with warm-started continuation + safeguarded
 * Brent root refinement. Cleanly classifies unconstrained plateaus or flat
 * directions as `'lower_unbounded'`, `'upper_unbounded'`, or `'unbounded'`.
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 */

import { fQuantile } from '../math/index.js';
import type { ParameterCiStatus } from '../schema/types.js';
import type { EquationDefinition } from './equations.js';
import {
  type NonlinearFitResult,
  type ParameterConstraint,
  type RawLMProblem,
  resolveEquation,
  runLevenbergMarquardt,
} from './optimizer.js';

export type ProfileCIStatus = ParameterCiStatus;

export interface ProfileCurvePoint {
  readonly value: number;
  readonly ssProfile: number;
}

export interface ProfileLikelihoodParameterCI {
  readonly name: string;
  readonly estimate: number;
  readonly lower: number | null;
  readonly upper: number | null;
  readonly status: ProfileCIStatus;
  readonly waldLower: number;
  readonly waldUpper: number;
  readonly asymmetryRatio: number | null;
  readonly ssTarget: number;
  readonly profilePoints?: readonly ProfileCurvePoint[];
}

export interface ProfileLikelihoodCIOptions {
  readonly confidenceLevel?: number;
  readonly parameters?: readonly string[];
  readonly constraints?: Readonly<Record<string, ParameterConstraint>>;
  readonly useDefaultBounds?: boolean;
  readonly maxStepMultiplier?: number;
  readonly maxExpansionSteps?: number;
  readonly tolerance?: number;
  readonly collectCurve?: boolean;
}

export interface ProfileLikelihoodCIResult {
  readonly confidenceLevel: number;
  readonly alpha: number;
  readonly df: number;
  readonly fCritical: number;
  readonly ssMin: number;
  readonly ssTarget: number;
  readonly parameters: Readonly<Record<string, ProfileLikelihoodParameterCI>>;
  readonly parameterList: readonly ProfileLikelihoodParameterCI[];
  readonly hasUnbounded: boolean;
  readonly unboundedParameters: readonly string[];
}

interface ProfileEvalOutcome {
  readonly ss: number;
  readonly nuisance: Float64Array;
  readonly ok: boolean;
}

/**
 * Safeguarded Brent's root finder for a continuous scalar function f on [a, b]
 * where f(a) and f(b) have opposite signs (f(a) * f(b) <= 0).
 */
function brentProfileRoot(
  fn: (x: number) => number,
  aInit: number,
  bInit: number,
  faInit: number,
  fbInit: number,
  relTol: number,
  maxIter = 60,
): number {
  let a = aInit;
  let b = bInit;
  let fa = faInit;
  let fb = fbInit;

  if (Math.abs(fa) === 0) return a;
  if (Math.abs(fb) === 0) return b;
  if (fa * fb > 0) return Number.NaN;

  let c = a;
  let fc = fa;
  let d = b - a;
  let e = d;

  const spanScale = Math.abs(bInit - aInit);
  for (let iter = 0; iter < maxIter; iter++) {
    if (fb * fc > 0) {
      c = a;
      fc = fa;
      d = b - a;
      e = d;
    }
    if (Math.abs(fc) < Math.abs(fb)) {
      a = b;
      b = c;
      c = a;
      fa = fb;
      fb = fc;
      fc = fa;
    }

    const absTol = relTol * Math.max(Math.abs(b), spanScale, 1e-300);
    const tol1 = 2 * Number.EPSILON * Math.abs(b) + 0.5 * absTol;
    const xm = 0.5 * (c - b);
    if (Math.abs(xm) <= tol1 || fb === 0) {
      return b;
    }

    if (Math.abs(e) >= tol1 && Math.abs(fa) > Math.abs(fb)) {
      const s = fb / fa;
      let p: number;
      let q: number;
      if (a === c) {
        p = 2 * xm * s;
        q = 1 - s;
      } else {
        const q1 = fa / fc;
        const r = fb / fc;
        p = s * (2 * xm * q1 * (q1 - r) - (b - a) * (r - 1));
        q = (q1 - 1) * (r - 1) * (s - 1);
      }
      if (p > 0) q = -q;
      p = Math.abs(p);
      if (2 * p < Math.min(3 * xm * q - Math.abs(tol1 * q), Math.abs(e * q))) {
        e = d;
        d = p / q;
      } else {
        d = xm;
        e = d;
      }
    } else {
      d = xm;
      e = d;
    }

    a = b;
    fa = fb;
    if (Math.abs(d) > tol1) {
      b += d;
    } else {
      b += xm >= 0 ? tol1 : -tol1;
    }
    fb = fn(b);
    if (!Number.isFinite(fb)) {
      // Bisection recovery if Brent extrapolates near a domain wall
      b = 0.5 * (a + c);
      fb = fn(b);
      if (!Number.isFinite(fb)) return 0.5 * (a + c);
    }
  }
  return b;
}

/**
 * Compute asymmetrical profile-likelihood confidence intervals for a converged
 * single-dataset nonlinear regression fit.
 */
export function computeProfileLikelihoodCIs(
  xInput: ArrayLike<number>,
  yInput: ArrayLike<number>,
  equationOrId: EquationDefinition | string,
  fit: NonlinearFitResult,
  options: ProfileLikelihoodCIOptions = {},
): ProfileLikelihoodCIResult {
  const eq = resolveEquation(equationOrId);
  const confidenceLevel = options.confidenceLevel ?? fit.confidenceLevel ?? 0.95;
  const alpha = 1 - confidenceLevel;
  const df = fit.df;
  const ssMin = fit.ssWeighted;
  const fCritical = df > 0 ? fQuantile(confidenceLevel, 1, df) : Infinity;
  const ssTarget =
    df > 0 && Number.isFinite(fCritical) && ssMin > 0
      ? ssMin * (1 + fCritical / df)
      : ssMin;

  // Filter finite pairs identically to fitNonlinear
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i < xInput.length; i++) {
    const xi = xInput[i]!;
    const yi = yInput[i]!;
    if (Number.isFinite(xi) && Number.isFinite(yi)) {
      xs.push(xi);
      ys.push(yi);
    }
  }
  const n = xs.length;
  const weights = new Float64Array(n);
  if (fit.weights.length === n) {
    for (let i = 0; i < n; i++) weights[i] = fit.weights[i]!;
  } else {
    weights.fill(1);
  }

  const pAll = eq.parameters.length;
  const constraints = options.constraints ?? {};
  const useDefaultBounds = options.useDefaultBounds ?? true;
  const maxStepMultiplier = options.maxStepMultiplier ?? 1e5;
  const maxExpansionSteps = options.maxExpansionSteps ?? 40;
  const relTol = options.tolerance ?? 1e-8;
  const collectCurve = options.collectCurve ?? false;

  const fullBest = new Float64Array(pAll);
  const isFixed = new Uint8Array(pAll);
  const lowerAll = new Float64Array(pAll);
  const upperAll = new Float64Array(pAll);

  const paramInfoMap = new Map(fit.parameterList.map((p) => [p.name, p]));

  for (let j = 0; j < pAll; j++) {
    const spec = eq.parameters[j]!;
    const estInfo = paramInfoMap.get(spec.name);
    fullBest[j] =
      (Object.hasOwn(fit.parameters, spec.name) ? fit.parameters[spec.name] : undefined) ??
      estInfo?.estimate ??
      0;
    const c = Object.hasOwn(constraints, spec.name) ? constraints[spec.name] : undefined;
    const fixed =
      estInfo?.fixed === true ||
      (c?.fixed !== undefined && Number.isFinite(c.fixed)) ||
      (c === undefined && spec.isConstantByDefault === true && spec.defaultFixedValue !== undefined);
    isFixed[j] = fixed ? 1 : 0;
    lowerAll[j] =
      c?.min !== undefined
        ? c.min
        : useDefaultBounds && spec.defaultMin !== undefined
          ? spec.defaultMin
          : -Infinity;
    upperAll[j] =
      c?.max !== undefined
        ? c.max
        : useDefaultBounds && spec.defaultMax !== undefined
          ? spec.defaultMax
          : Infinity;
  }

  const requestedSet =
    options.parameters && options.parameters.length > 0 ? new Set(options.parameters) : null;

  const parameterList: ProfileLikelihoodParameterCI[] = [];
  const parametersRecord: Record<string, ProfileLikelihoodParameterCI> = {};
  const unboundedParameters: string[] = [];

  for (let targetIdx = 0; targetIdx < pAll; targetIdx++) {
    const spec = eq.parameters[targetIdx]!;
    if (requestedSet && !requestedSet.has(spec.name)) continue;

    const estInfo = paramInfoMap.get(spec.name);
    const est = fullBest[targetIdx]!;
    const waldLower = estInfo?.waldLower ?? Number.NaN;
    const waldUpper = estInfo?.waldUpper ?? Number.NaN;

    // Case 1: Fixed parameter
    if (isFixed[targetIdx]) {
      const entry: ProfileLikelihoodParameterCI = {
        name: spec.name,
        estimate: est,
        lower: est,
        upper: est,
        status: 'fixed',
        waldLower: est,
        waldUpper: est,
        asymmetryRatio: 1,
        ssTarget,
      };
      parameterList.push(entry);
      parametersRecord[spec.name] = entry;
      continue;
    }

    // Case 2: Degenerate df <= 0 or non-finite SS_min
    if (df <= 0 || !Number.isFinite(ssMin) || !Number.isFinite(ssTarget)) {
      const entry: ProfileLikelihoodParameterCI = {
        name: spec.name,
        estimate: est,
        lower: null,
        upper: null,
        status: 'unbounded',
        waldLower,
        waldUpper,
        asymmetryRatio: null,
        ssTarget,
      };
      parameterList.push(entry);
      parametersRecord[spec.name] = entry;
      unboundedParameters.push(spec.name);
      continue;
    }

    // Case 3: Exact noiseless zero-residual fit
    if (ssMin <= 1e-30) {
      const entry: ProfileLikelihoodParameterCI = {
        name: spec.name,
        estimate: est,
        lower: est,
        upper: est,
        status: 'bounded',
        waldLower: est,
        waldUpper: est,
        asymmetryRatio: 1,
        ssTarget: ssMin,
      };
      parameterList.push(entry);
      parametersRecord[spec.name] = entry;
      continue;
    }

    // Build nuisance parameter mapping (all other free parameters)
    const nuisanceToAll: number[] = [];
    for (let j = 0; j < pAll; j++) {
      if (j !== targetIdx && !isFixed[j]) {
        nuisanceToAll.push(j);
      }
    }
    const nNuisance = nuisanceToAll.length;
    const nuisanceLB = new Float64Array(nNuisance);
    const nuisanceUB = new Float64Array(nNuisance);
    const bestNuisance = new Float64Array(nNuisance);
    for (let k = 0; k < nNuisance; k++) {
      const idx = nuisanceToAll[k]!;
      nuisanceLB[k] = lowerAll[idx]!;
      nuisanceUB[k] = upperAll[idx]!;
      bestNuisance[k] = fullBest[idx]!;
    }

    const workFull = new Float64Array(fullBest);

    const evalProfile = (
      val: number,
      warmStart: Float64Array,
      maxIter = 120,
      altWarmStart?: Float64Array,
    ): ProfileEvalOutcome => {
      if (!Number.isFinite(val)) {
        return { ss: Infinity, nuisance: warmStart, ok: false };
      }
      workFull.set(fullBest);
      workFull[targetIdx] = val;

      if (nNuisance === 0) {
        let ss = 0;
        for (let i = 0; i < n; i++) {
          const pred = eq.evaluate(xs[i]!, workFull);
          if (!Number.isFinite(pred)) {
            return { ss: Infinity, nuisance: warmStart, ok: false };
          }
          const r = ys[i]! - pred;
          ss += weights[i]! * r * r;
        }
        return { ss, nuisance: warmStart, ok: Number.isFinite(ss) };
      }

      const evalResiduals = (nuisP: Float64Array, outRes: Float64Array): boolean => {
        workFull[targetIdx] = val;
        for (let k = 0; k < nNuisance; k++) {
          workFull[nuisanceToAll[k]!] = nuisP[k]!;
        }
        for (let i = 0; i < n; i++) {
          const pred = eq.evaluate(xs[i]!, workFull);
          if (!Number.isFinite(pred)) return false;
          outRes[i] = ys[i]! - pred;
        }
        return true;
      };

      const evalJacobian = eq.jacobian
        ? (nuisP: Float64Array, outJac: Float64Array): boolean => {
            workFull[targetIdx] = val;
            for (let k = 0; k < nNuisance; k++) {
              workFull[nuisanceToAll[k]!] = nuisP[k]!;
            }
            const rowBuf = new Float64Array(pAll);
            for (let i = 0; i < n; i++) {
              eq.jacobian!(xs[i]!, workFull, rowBuf);
              for (let k = 0; k < nNuisance; k++) {
                const v = rowBuf[nuisanceToAll[k]!]!;
                if (!Number.isFinite(v)) return false;
                outJac[k * n + i] = v;
              }
            }
            return true;
          }
        : undefined;

      const makeProblem = (seed: Float64Array): RawLMProblem => ({
        nObs: n,
        nFree: nNuisance,
        initialFree: seed,
        lowerBounds: nuisanceLB,
        upperBounds: nuisanceUB,
        baseWeights: weights,
        evalResiduals,
        ...(evalJacobian ? { evalJacobian } : {}),
      });

      let sol = runLevenbergMarquardt(makeProblem(warmStart), weights, maxIter, 1e-11);

      // Guard against poisoned warm-starts getting trapped in a higher local basin:
      // whenever primary solve is non-finite, did not converge, or approaches/exceeds ssTarget,
      // also solve from `altWarmStart` (if distinct) and `bestNuisance`, keeping the strictly lowest SSR.
      const needsFallbackCheck =
        !Number.isFinite(sol.ssWeighted) ||
        !sol.converged ||
        sol.ssWeighted >= ssTarget * 0.9;

      if (needsFallbackCheck) {
        if (altWarmStart && altWarmStart !== warmStart) {
          const altSol = runLevenbergMarquardt(makeProblem(altWarmStart), weights, maxIter, 1e-11);
          if (
            Number.isFinite(altSol.ssWeighted) &&
            (!Number.isFinite(sol.ssWeighted) || altSol.ssWeighted < sol.ssWeighted)
          ) {
            sol = altSol;
          }
        }
        if (warmStart !== bestNuisance && altWarmStart !== bestNuisance) {
          const baseSol = runLevenbergMarquardt(makeProblem(bestNuisance), weights, maxIter, 1e-11);
          if (
            Number.isFinite(baseSol.ssWeighted) &&
            (!Number.isFinite(sol.ssWeighted) || baseSol.ssWeighted < sol.ssWeighted)
          ) {
            sol = baseSol;
          }
        }
      }

      if (!Number.isFinite(sol.ssWeighted)) {
        return { ss: Infinity, nuisance: warmStart, ok: false };
      }
      return { ss: sol.ssWeighted, nuisance: sol.freeParams, ok: true };
    };

    const collectedLeft: ProfileCurvePoint[] = [];
    const collectedRight: ProfileCurvePoint[] = [];

    const se = estInfo?.se ?? Infinity;
    const seValid = Number.isFinite(se) && se > 0;
    const scaleEst =
      Math.abs(est) > 0 || seValid
        ? Math.max(Math.abs(est), seValid ? se : 0, 1e-30)
        : 1;
    const initStep = seValid
      ? Math.min(Math.max(0.35 * se, 1e-6 * scaleEst), 5 * scaleEst)
      : 0.2 * scaleEst;
    const maxExcursion = Math.min(
      1e12 * Math.max(1, scaleEst),
      Math.max(maxStepMultiplier * scaleEst, seValid ? 500 * se : 1e5 * scaleEst),
    );
    const deltaSS = Math.max(ssTarget - ssMin, 1e-30);

    const traceDirection = (dir: -1 | 1): number | null => {
      const hardBound = dir < 0 ? lowerAll[targetIdx]! : upperAll[targetIdx]!;
      const hasFiniteBound = Number.isFinite(hardBound);
      const traceBuf = dir < 0 ? collectedLeft : collectedRight;

      // Already pinned at the hard boundary on this side
      const boundScale = Math.max(Math.abs(hardBound), Math.abs(est), seValid ? se : 0, 1e-30);
      if (hasFiniteBound && dir * (hardBound - est) <= 1e-13 * boundScale) {
        return null;
      }

      let prevV = est;
      let prevSS = ssMin;
      let prevNuisance: Float64Array = new Float64Array(bestNuisance);
      let step = initStep;
      let flatSteps = 0;

      for (let iter = 0; iter < maxExpansionSteps; iter++) {
        let trialV = prevV + dir * step;
        let hitHardBound = false;

        if (hasFiniteBound && dir * (trialV - hardBound) >= 0) {
          trialV = hardBound;
          hitHardBound = true;
        }
        if (Math.abs(trialV - est) > maxExcursion) {
          trialV = est + dir * maxExcursion;
        }

        let outcome = evalProfile(trialV, prevNuisance, 120);

        // If stepped into non-finite region, backtrack geometrically toward prevV
        if (!outcome.ok) {
          let subStep = 0.5 * (trialV - prevV);
          let recovered = false;
          for (let bt = 0; bt < 14; bt++) {
            const candidateV = prevV + subStep;
            const subOut = evalProfile(candidateV, prevNuisance, 120);
            if (subOut.ok) {
              trialV = candidateV;
              outcome = subOut;
              recovered = true;
              break;
            }
            subStep *= 0.5;
          }
          if (!recovered) {
            return null;
          }
          hitHardBound = false;
        }

        if (collectCurve) {
          traceBuf.push({ value: trialV, ssProfile: outcome.ss });
        }

        const gTrial = outcome.ss - ssTarget;
        if (gTrial >= 0) {
          // Bracket found: [prevV, trialV] where g(prevV) < 0 <= g(trialV).
          // Dynamically track the tightest inner/outer nuisance vectors and refuse linear
          // interpolation across extreme outer nuisance excursions (e.g. hard-bound spikes).
          const leftV = prevV;
          const rightV = trialV;
          let innerV = leftV;
          let innerNuis: Float64Array = new Float64Array(prevNuisance);
          let outerV = rightV;
          let outerNuis: Float64Array = new Float64Array(outcome.nuisance);
          const warmScratch = new Float64Array(nNuisance);

          const isNuisanceWellBehaved = (a: Float64Array, b: Float64Array): boolean => {
            for (let k = 0; k < nNuisance; k++) {
              const refScale = Math.max(Math.abs(a[k]!), Math.abs(bestNuisance[k]!), 1);
              if (!Number.isFinite(b[k]!) || Math.abs(b[k]! - a[k]!) > 10 * refScale) {
                return false;
              }
            }
            return true;
          };

          const root = brentProfileRoot(
            (v) => {
              const curSpan = outerV - innerV;
              const useInterp =
                Math.abs(curSpan) > 1e-300 && isNuisanceWellBehaved(innerNuis, outerNuis);
              if (useInterp) {
                const t = Math.max(0, Math.min(1, (v - innerV) / curSpan));
                for (let k = 0; k < nNuisance; k++) {
                  warmScratch[k] = innerNuis[k]! * (1 - t) + outerNuis[k]! * t;
                }
              } else {
                warmScratch.set(innerNuis);
              }
              const res = evalProfile(v, warmScratch, 150, innerNuis);
              if (!res.ok) return Number.NaN;
              const gVal = res.ss - ssTarget;
              if (gVal < 0 && Math.abs(v - outerV) < Math.abs(innerV - outerV)) {
                innerV = v;
                innerNuis = new Float64Array(res.nuisance);
              } else if (gVal >= 0 && Math.abs(v - innerV) < Math.abs(outerV - innerV)) {
                outerV = v;
                outerNuis = new Float64Array(res.nuisance);
              }
              return gVal;
            },
            leftV,
            rightV,
            prevSS - ssTarget,
            gTrial,
            relTol,
            50,
          );
          return Number.isFinite(root) ? root : 0.5 * (leftV + rightV);
        }

        // Still below threshold
        if (hitHardBound) {
          // Reached domain constraint without reaching SS_target => unbounded on this side
          return null;
        }

        const excursion = Math.abs(trialV - est);
        if (excursion >= maxExcursion * (1 - 1e-9)) {
          return null;
        }

        // Detect flat plateau (asymptotically unconstrained direction, e.g. missing sigmoid plateau)
        const ssGain = (outcome.ss - prevSS) / deltaSS;
        if (excursion > 20 * scaleEst && ssGain < 1e-6) {
          flatSteps++;
          if (flatSteps >= 4) {
            return null;
          }
        } else {
          flatSteps = 0;
        }

        prevV = trialV;
        prevSS = outcome.ss;
        prevNuisance = outcome.nuisance;
        step *= 1.8;
      }

      return null;
    };

    const lower = traceDirection(-1);
    const upper = traceDirection(1);

    let status: ProfileCIStatus;
    if (lower !== null && upper !== null) {
      status = 'bounded';
    } else if (lower === null && upper === null) {
      status = 'unbounded';
    } else if (lower === null) {
      status = 'lower_unbounded';
    } else {
      status = 'upper_unbounded';
    }

    if (status !== 'bounded') {
      unboundedParameters.push(spec.name);
    }

    const asymmetryRatio =
      lower !== null && upper !== null && est - lower > 1e-15 * scaleEst
        ? (upper - est) / (est - lower)
        : null;

    const profilePoints: ProfileCurvePoint[] | undefined = collectCurve
      ? [
          ...collectedLeft.reverse(),
          { value: est, ssProfile: ssMin },
          ...collectedRight,
        ]
      : undefined;

    const entry: ProfileLikelihoodParameterCI = {
      name: spec.name,
      estimate: est,
      lower,
      upper,
      status,
      waldLower,
      waldUpper,
      asymmetryRatio,
      ssTarget,
      ...(profilePoints ? { profilePoints } : {}),
    };
    parameterList.push(entry);
    parametersRecord[spec.name] = entry;
  }

  return {
    confidenceLevel,
    alpha,
    df,
    fCritical,
    ssMin,
    ssTarget,
    parameters: parametersRecord,
    parameterList,
    hasUnbounded: unboundedParameters.length > 0,
    unboundedParameters,
  };
}

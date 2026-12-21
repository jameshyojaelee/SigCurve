/**
 * Dedicated SigCurve Compute Web Worker.
 *
 * Offloads heavy reactive DAG evaluations (Levenberg-Marquardt nonlinear fits,
 * profile-likelihood CIs, REML mixed-effects, PCA) and the NIST StRD + R/SciPy
 * scientific self-test suite off the main UI thread so direct-manipulation
 * canvas interactions stay locked at 60 fps.
 */

import {
  evaluateWorkspace,
  runScientificSelfTest,
  type ComputedWorkspaceSnapshot,
  type DataTable,
  type RunSelfTestOptions,
  type ScientificSelfTestReport,
  type SigCurveWorkspace,
} from '@sigcurve/stat-core';

export type ComputeWorkerRequest =
  | {
      type: 'evaluate';
      jobId: number;
      workspace: SigCurveWorkspace;
      previousSnapshot?: ComputedWorkspaceSnapshot;
      dirtyNodeIds?: string[];
      generateMethods?: boolean;
    }
  | {
      type: 'selftest';
      jobId: number;
      options?: RunSelfTestOptions;
    };

export type ComputeWorkerResponse =
  | {
      type: 'evaluated';
      jobId: number;
      snapshot: ComputedWorkspaceSnapshot;
      resolvedTables: Record<string, DataTable>;
      evaluatedTransformIds: readonly string[];
      evaluatedAnalysisIds: readonly string[];
      errors?: Record<string, string>;
      elapsedMs: number;
    }
  | {
      type: 'selftest_done';
      jobId: number;
      report: ScientificSelfTestReport;
    }
  | {
      type: 'error';
      jobId: number;
      message: string;
    };

const workerSelf = globalThis as unknown as {
  onmessage: ((ev: MessageEvent<ComputeWorkerRequest>) => void) | null;
  postMessage: (msg: ComputeWorkerResponse) => void;
};

workerSelf.onmessage = (event: MessageEvent<ComputeWorkerRequest>) => {
  const msg = event.data;
  if (!msg) return;

  try {
    if (msg.type === 'evaluate') {
      const t0 = performance.now();
      const result = evaluateWorkspace(msg.workspace, {
        previousSnapshot: msg.previousSnapshot,
        dirtyNodeIds: msg.dirtyNodeIds,
        generateMethods: msg.generateMethods ?? true,
      });
      const elapsedMs = performance.now() - t0;
      workerSelf.postMessage({
        type: 'evaluated',
        jobId: msg.jobId,
        snapshot: result.snapshot,
        resolvedTables: result.resolvedTables,
        evaluatedTransformIds: result.evaluatedTransformIds,
        evaluatedAnalysisIds: result.evaluatedAnalysisIds,
        errors: result.errors,
        elapsedMs,
      });
      return;
    }

    if (msg.type === 'selftest') {
      const report = runScientificSelfTest(msg.options);
      workerSelf.postMessage({
        type: 'selftest_done',
        jobId: msg.jobId,
        report,
      });
    }
  } catch (err) {
    workerSelf.postMessage({
      type: 'error',
      jobId: msg.jobId,
      message: err instanceof Error ? err.message : String(err),
    });
  }
};

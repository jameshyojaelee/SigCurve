/**
 * Cancellable Compute Client bridging the Studio Store and `compute.worker.ts`.
 *
 * Uses monotonic job IDs so superseded edits drop cleanly without stale writes.
 * Automatically falls back to in-thread evaluation in non-Worker environments
 * (Node/Vitest SSR tests, restricted WebViews).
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
import type { ComputeWorkerRequest, ComputeWorkerResponse } from './compute.worker';

export interface EvaluateJobResult {
  snapshot: ComputedWorkspaceSnapshot;
  resolvedTables: Record<string, DataTable>;
  evaluatedTransformIds: readonly string[];
  evaluatedAnalysisIds: readonly string[];
  elapsedMs: number;
}

interface PendingJob {
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
}

export class SigCurveComputeClient {
  private worker: Worker | null = null;
  private nextJobId = 1;
  private latestEvalJobId = 0;
  private pending = new Map<number, PendingJob>();

  private ensureWorker(): Worker | null {
    if (typeof Worker === 'undefined') return null;
    if (this.worker) return this.worker;
    try {
      const worker = new Worker(new URL('./compute.worker.ts', import.meta.url), {
        type: 'module',
      });
      worker.onmessage = (ev: MessageEvent<ComputeWorkerResponse>) => {
        const msg = ev.data;
        const job = this.pending.get(msg.jobId);
        if (!job) return;
        this.pending.delete(msg.jobId);
        if (msg.type === 'error') {
          job.reject(new Error(msg.message));
        } else if (msg.type === 'evaluated') {
          job.resolve({
            snapshot: msg.snapshot,
            resolvedTables: msg.resolvedTables,
            evaluatedTransformIds: msg.evaluatedTransformIds,
            evaluatedAnalysisIds: msg.evaluatedAnalysisIds,
            elapsedMs: msg.elapsedMs,
          } satisfies EvaluateJobResult);
        } else if (msg.type === 'selftest_done') {
          job.resolve(msg.report);
        }
      };
      worker.onerror = (err) => {
        for (const [, job] of this.pending) {
          job.reject(new Error(err.message || 'Compute worker crashed'));
        }
        this.pending.clear();
        this.worker = null;
      };
      this.worker = worker;
      return worker;
    } catch {
      return null;
    }
  }

  /** Returns true when the workspace has heavy iterative compute (NLReg, REML, PCA). */
  private isHeavyWorkspace(workspace: SigCurveWorkspace): boolean {
    return workspace.analyses.some(
      (a) =>
        a.enabled &&
        (a.spec.kind === 'nonlinear_regression' ||
          a.spec.kind === 'reml_mixed' ||
          a.spec.kind === 'nested_model' ||
          a.spec.kind === 'pca'),
    );
  }

  /**
   * Evaluate the reactive workspace DAG. Cancels any earlier in-flight evaluate job
   * (returning `null` for superseded promises) so stale results never overwrite fresh edits.
   */
  async evaluate(
    workspace: SigCurveWorkspace,
    options: {
      previousSnapshot?: ComputedWorkspaceSnapshot;
      dirtyNodeIds?: string[];
      forceWorker?: boolean;
    } = {},
  ): Promise<EvaluateJobResult | null> {
    const jobId = this.nextJobId++;
    this.latestEvalJobId = jobId;

    const worker = options.forceWorker || this.isHeavyWorkspace(workspace) ? this.ensureWorker() : null;

    if (!worker) {
      const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const res = evaluateWorkspace(workspace, {
        previousSnapshot: options.previousSnapshot,
        dirtyNodeIds: options.dirtyNodeIds,
        generateMethods: true,
      });
      const elapsedMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
      if (jobId !== this.latestEvalJobId) return null;
      return {
        snapshot: res.snapshot,
        resolvedTables: res.resolvedTables,
        evaluatedTransformIds: res.evaluatedTransformIds,
        evaluatedAnalysisIds: res.evaluatedAnalysisIds,
        elapsedMs,
      };
    }

    // Cancel earlier pending eval promises cleanly
    const result = await new Promise<EvaluateJobResult>((resolve, reject) => {
      this.pending.set(jobId, {
        resolve: (v) => resolve(v as EvaluateJobResult),
        reject,
      });
      const req: ComputeWorkerRequest = {
        type: 'evaluate',
        jobId,
        workspace,
        previousSnapshot: options.previousSnapshot,
        dirtyNodeIds: options.dirtyNodeIds,
        generateMethods: true,
      };
      worker.postMessage(req);
    });

    if (jobId !== this.latestEvalJobId) {
      return null;
    }
    return result;
  }

  async runSelfTest(options?: RunSelfTestOptions): Promise<ScientificSelfTestReport> {
    const jobId = this.nextJobId++;
    const worker = this.ensureWorker();
    if (!worker) {
      return runScientificSelfTest(options);
    }
    return new Promise<ScientificSelfTestReport>((resolve, reject) => {
      this.pending.set(jobId, {
        resolve: (v) => resolve(v as ScientificSelfTestReport),
        reject,
      });
      worker.postMessage({
        type: 'selftest',
        jobId,
        options,
      } satisfies ComputeWorkerRequest);
    });
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    this.pending.clear();
  }
}

export const computeClient = new SigCurveComputeClient();

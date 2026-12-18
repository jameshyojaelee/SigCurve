/**
 * In-App Scientific Self-Test & NIST StRD Verification Certificate Barrel.
 */

export {
  NIST_STRD_BENCHMARKS,
  NIST_STRD_MAP,
  type NistBenchmarkDataset,
  type NistDifficulty,
} from './nist-benchmarks.js';

export {
  formatSelfTestCertificateJson,
  formatSelfTestCertificateMarkdown,
  runScientificSelfTest,
  type RunSelfTestOptions,
  type ScientificSelfTestReport,
  type SelfTestCategory,
  type SelfTestCheckResult,
} from './selftest.js';

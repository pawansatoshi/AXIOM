// Re-export the single source of truth deterministic engine from shared/intel.js.
export {
  validateCron,
  nextCronRuns,
  safeEvalMath,
  evalRationalExpr,
  numericalDerivative,
  numericalIntegral,
  factorize,
  solveLinear,
  solveQuadratic,
  computeStats,
  molarMass,
  runLocalIntel,
  runHoldoutBenchmark,
} from '../shared/intel.js';

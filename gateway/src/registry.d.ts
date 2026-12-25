declare module "*/shared/registry.js" {
  export interface Tool {
    name: string; description: string; scope: string;
    properties: Record<string, any>; required: string[]; write?: boolean; approval?: boolean; owner?: boolean; service?: string;
  }
  export const TOOLS: Tool[];
  export const ROLES: Record<string, string[]>;
  export const GRANTS: Record<string, string>;
  export function allowed(role: string, tool: Tool, grants?: string[]): boolean;
  export function check(schema: any, value: unknown): string | null;
  export function inputSchema(tool: Tool): { type: "object"; properties: Record<string, any>; required: string[]; additionalProperties: false };
}
declare module "*/shared/intel.js" {
  export interface IntelResult { ok: boolean; kind: string; source: string; answer: string; }
  export interface BenchmarkResult { suite: string; measured_at: string; duration_ms: number; total: number; passed: number; failed: number; accuracy: number; results: { id: string; passed: boolean; kind: string }[]; }
  export function runLocalIntel(rawQuery: unknown): IntelResult;
  export function runHoldoutBenchmark(): BenchmarkResult;
  export function validateCron(expr: string): { valid: boolean; error?: string };
  export function nextCronRuns(expr: string, count?: number, fromMs?: number): { ok: boolean; expression?: string; next_utc?: string[]; error?: string };
  export function evalRationalExpr(expr: string): { ok: boolean; numerator?: string; denominator?: string; text?: string; decimal?: number; error?: string };
  export function safeEvalMath(expr: string): { ok: boolean; value?: number; error?: string };
  export function numericalDerivative(expr: string, atX: number): { ok: boolean; value?: number; error?: string };
  export function numericalIntegral(expr: string, a: number, b: number, segments?: number): { ok: boolean; value?: number; error?: string };
  export function solveLinear(a: number, b: number, c: number): { ok: boolean; root?: number; text?: string; error?: string };
  export function solveQuadratic(a: number, b: number, c: number): { ok: boolean; discriminant?: number; roots?: (number | string)[]; text?: string; error?: string };
  export function computeStats(nums: number[]): { ok: boolean; count?: number; sum?: number; mean?: number; median?: number; min?: number; max?: number; range?: number; stddev?: number; error?: string };
  export function molarMass(formula: string): { ok: boolean; formula?: string; mass?: number; parts?: string[]; error?: string };
}
declare module "*/shared/roles.json" {
  export interface RoleDef { name: string; chief: string | null; duty: string; tools: string[]; covers: string[]; }
  const roles: Record<string, RoleDef>;
  export default roles;
}
declare module "*.txt" { const s: string; export default s; }
declare module "*.gs" { const s: string; export default s; }

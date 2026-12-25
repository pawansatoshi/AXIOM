export interface Env {
  DB: D1Database;
  AI?: Ai;
  /** 32 random bytes in base64url. Encrypts the engine key at rest. */
  MASTER_KEY: string;
  /** Public origin of this deployment. */
  PUBLIC_ORIGIN: string;
  /** owner/repo whose GitHub Actions jobs may sign in with OIDC, and the owner's numeric id. */
  CI_REPOSITORY?: string;
  CI_OWNER_ID?: string;
  GOOGLE_CLOUD_PROJECT?: string;
  /** "staging" enables the CI-only test hooks. Anything else is production. */
  ENVIRONMENT?: string;
  /** Commit of this build, set when it is deployed. */
  BUILD?: string;
  /** Optional free-tier AI provider keys from server env (never required, zero billing). */
  GEMINI_API_KEY?: string;
  GROQ_API_KEY?: string;
  OPENROUTER_API_KEY?: string;
  /** Optional Google OIDC credentials for Public Edition Continue with Google sign-in. */
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** Optional server-side bridge to the existing live AXIOM production MCP endpoint (owner-only, never exposed to browsers). */
  AXIOM_PROD_MCP_URL?: string;
  AXIOM_PROD_MCP_TOKEN?: string;
}
export type Role = "owner" | "agent" | "ci" | "reader";
export interface Principal { id: string; name: string; role: Role; repos: string[]; /** Scopes of connected services the owner gave this app. */ grants: string[] }
export type Json = Record<string, any>;

export class AppError extends Error {
  constructor(public status: number, public code: string, message: string, public data?: unknown) { super(message); }
}

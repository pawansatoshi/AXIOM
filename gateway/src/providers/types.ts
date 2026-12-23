import type { Env, Json } from "../types";

/** One authorized call to a provider. Answers with parsed JSON, or throws an AppError that says what to do. */
export type Api = (method: "GET" | "POST" | "DELETE", url: string, body?: unknown) => Promise<any>;
export interface Preview { summary: string; details: [string, string][]; digest: string }
export interface ToolRun {
  /** `digest` is set when the owner approved this call. The handler must refuse if the content has changed since. */
  run(api: Api, args: Json, digest?: string): Promise<Json>;
  /** Required for tools marked `approval`: exactly what the owner decides on. */
  preview?(api: Api, args: Json): Promise<Preview>;
}
/** One consent and one stored token. YouTube and Gmail are separate, because a channel can belong to another account than the mailbox. */
export interface Service {
  id: string; label: string; scopes: string[]; why: string;
  /** Names the connected account. */
  account(api: Api): Promise<string>;
  /** A real request that proves the connection. Returns facts without private content. */
  check(api: Api): Promise<Json>;
  /** Exercises writing with harmless content that it removes again. Only for live tests. Never sends anything. */
  drill?(api: Api): Promise<Json>;
  tools: Record<string, ToolRun>;
}
export interface Provider {
  id: string; label: string; authorizeUrl: string; tokenUrl: string; revokeUrl: string;
  authorizeParams: Record<string, string>;
  clientId: RegExp; clientSecret: RegExp;
  /** Turns an error answer of this provider into a message a person can act on. */
  explain(status: number, body: any): { status: number; code: string; message: string } | null;
  services: Service[];
}
export type Connect = (env: Env, service: Service) => Api;

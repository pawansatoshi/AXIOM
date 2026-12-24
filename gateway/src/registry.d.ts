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
declare module "*.txt" { const s: string; export default s; }
declare module "*.gs" { const s: string; export default s; }
declare module "*/ui/shell.mjs" { export function shell(hash: string): string; }

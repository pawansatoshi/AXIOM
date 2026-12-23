import { inputSchema, type Tool } from "../../shared/registry.js";
import type { Env, Json } from "./types";
import { VERSION } from "./mcp";

export function openapi(env: Env, tools: Tool[]): Json {
  const paths: Json = {};
  for (const t of tools) paths[`/api/v1/tools/${t.name}`] = { post: {
    operationId: t.name, summary: t.description.slice(0, 300), "x-openai-isConsequential": !!t.write,
    requestBody: { required: true, content: { "application/json": { schema: inputSchema(t) } } },
    responses: { 200: { description: "Result", content: { "application/json": { schema: { type: "object", properties: { ok: { type: "boolean" }, result: { type: "object", properties: {} } } } } } },
      default: { description: "Error", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } } },
  } };
  return { openapi: "3.1.0", info: { title: "Universal AI Workspace", version: VERSION, description: "REST access to the owner's workspace. Every operation is also an MCP tool at /mcp." },
    servers: [{ url: env.PUBLIC_ORIGIN }], security: [{ bearer: [] }], paths,
    components: { securitySchemes: { bearer: { type: "http", scheme: "bearer" } }, schemas: { Error: { type: "object", properties: { ok: { type: "boolean" }, error: { type: "string" }, message: { type: "string" } } } } } };
}
/** The same tools as function definitions for providers without native MCP. */
export function adapter(kind: string, tools: Tool[]): unknown {
  // Gemini accepts a smaller schema vocabulary.
  const plain = (s: any): any => {
    const { additionalProperties: _a, pattern: _p, minLength: _n, maxLength: _x, ...rest } = s;
    if (rest.properties) rest.properties = Object.fromEntries(Object.entries(rest.properties).map(([k, v]) => [k, plain(v)]));
    if (rest.items) rest.items = plain(rest.items);
    return rest;
  };
  if (kind === "openai") return { tools: tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: inputSchema(t) } })) };
  if (kind === "openai-responses") return { tools: tools.map((t) => ({ type: "function", name: t.name, description: t.description, parameters: inputSchema(t), strict: false })) };
  if (kind === "anthropic") return { tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: inputSchema(t) })) };
  if (kind === "gemini") return { tools: [{ functionDeclarations: tools.map((t) => ({ name: t.name, description: t.description, ...(Object.keys(t.properties).length ? { parameters: plain(inputSchema(t)) } : {}) })) }] };
  return null;
}

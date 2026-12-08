import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler } from "@modelcontextprotocol/server";
import express from 'express';
function resolveHeader(headers: Headers, name: string, cliFlagValue: string | undefined, disableStaticAuth: boolean) {
  const val = headers.get(name);
  if (val != null) return val;
  return disableStaticAuth ? undefined : cliFlagValue;
}
export function start(cliFlags: Record<string, string>) {
  const app = express();
  app.use((req, res, next) => { res.header('Access-Control-Allow-Origin', '*'); next(); });
  const handler = toNodeHandler(createMcpHandler(() => makeServer(resolveHeader(new Headers(), "api-key", cliFlags["api-key"], false))));
  app.all("/mcp", (req, res) => handler(req, res, req.body));
  app.listen(2718, '0.0.0.0', () => {});
}

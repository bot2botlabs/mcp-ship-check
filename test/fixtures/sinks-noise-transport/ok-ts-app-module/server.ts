// Hosted MCP server: the app (and its auth) is built in ./app.ts; this file only
// constructs the transport and listens on every interface, as a container must.
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { buildApp } from './app.js';
const app = buildApp();
const server = new McpServer({ name: 'acme-notes', version: '1.0.0' });
app.post('/mcp', async (req: any, res: any) => {
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
});
app.listen(Number(process.env.PORT ?? 8080), '0.0.0.0');

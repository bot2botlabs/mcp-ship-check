// A hosted server: binds every interface on purpose and checks Host against names the
// operator configures. This is not a "localhost means local" check, so it keeps its credit.
import { createServer } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
const transport = new StreamableHTTPServerTransport();
const allowedHosts = (process.env.ALLOWED_HOSTS || 'mcp.example.com').split(',');
const httpSrv = createServer(async (req, res) => {
  if (!allowedHosts.includes(req.headers.host || '')) { res.writeHead(403); res.end('forbidden'); return; }
  await transport.handleRequest(req, res);
});
httpSrv.listen(3000, '0.0.0.0', () => {});

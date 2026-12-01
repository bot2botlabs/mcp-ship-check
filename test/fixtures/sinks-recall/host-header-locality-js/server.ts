// Recall test-case: technique reproduction of the "Host header as proof of locality" class
// (reported 2026-11 against a Python MCP server; this is the same shape in TypeScript).
// NOT any vendor's code. The check looks like a local-only gate, but the Host header is
// supplied by the caller and the listener is on every interface, so a remote caller sends
// "Host: localhost" and passes. No authentication.
import { createServer } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
const httpSrv = createServer(async (req, res) => {
  const host = (req.headers.host || '').split(':')[0];
  if (host !== 'localhost' && host !== '127.0.0.1') {
    res.writeHead(403); res.end('forbidden'); return;
  }
  if (req.url === '/mcp') { await transport.handleRequest(req, res); return; }
  res.end('ok');
});
httpSrv.listen(8080, '0.0.0.0', () => {});

// The request handler calls an imported verifier before handing the request to the transport.
import { createServer } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { verifyToken } from './verify.js';
import { unauthorized } from './http.js';
const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
const httpSrv = createServer(async (req, res) => {
  const result = await verifyToken(req);
  if (!result.ok) { unauthorized(res, result.reason); return; }
  await transport.handleRequest(req, res);
});
httpSrv.listen(8080);

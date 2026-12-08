import express from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
const app = express();
app.post('/mcp', async (req, res) => {
  const callerKey = req.headers['x-acme-api-key'];
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  await makeServer(callerKey).connect(transport);
  await transport.handleRequest(req, res, req.body);
});
app.listen(3100, () => {});

import express from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
const API_KEY = process.env.ACME_API_KEY || '';
const app = express();
app.post('/mcp', async (req, res) => {
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  await makeServer(API_KEY).connect(transport);
  await transport.handleRequest(req, res, req.body);
});
app.listen(3100, () => {});

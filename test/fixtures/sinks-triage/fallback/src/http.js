import express from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
const app = express();
app.all('/mcp', async (req, res) => {
  const apiKey = req.headers['x-acme-api-key'] || process.env.ACME_API_KEY || null;
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  await makeServer(apiKey).connect(transport);
  await transport.handleRequest(req, res, req.body);
});
app.listen(3100, () => {});

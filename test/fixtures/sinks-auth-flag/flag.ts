import express from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
const app = express();
export const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
if (process.env.REQUIRE_AUTH === 'true') {
  app.use('/mcp', (req, res, next) => { if (!req.headers.authorization) return res.status(401).end(); next(); });
}
app.listen(3000, '0.0.0.0');

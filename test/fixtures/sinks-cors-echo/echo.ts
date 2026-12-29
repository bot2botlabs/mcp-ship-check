import express from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
const app = express();
export const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
app.use('/mcp', (req, res, next) => {
  const origin = req.headers.origin;
  res.header('Access-Control-Allow-Origin', origin || 'http://localhost');
  next();
});

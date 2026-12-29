import express from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
const app = express();
export const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
const KNOWN = ['https://a.example'];
app.use('/mcp', (req, res, next) => {
  const origin = req.headers.origin;
  if (KNOWN.includes(origin)) res.header('Access-Control-Allow-Origin', origin);
  next();
});

import express from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
const app = express();
export const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
const HOST = process.env.HOST ?? '0.0.0.0';
app.listen(3000, HOST);

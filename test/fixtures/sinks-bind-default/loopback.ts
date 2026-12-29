import express from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
const app = express();
export const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
const HOST = process.env.HOST ?? '127.0.0.1';
const shown = HOST === '0.0.0.0' ? 'localhost' : HOST;
app.listen(3000, HOST, () => console.log(shown));

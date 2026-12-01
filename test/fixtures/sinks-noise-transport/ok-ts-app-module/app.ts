import express from 'express';
import cors from 'cors';
import { requireAuth } from './auth.js';
export function buildApp() {
  const app = express();
  app.use(express.json());
  app.use(cors({ origin: '*' }));
  app.use('/mcp', requireAuth);
  return app;
}

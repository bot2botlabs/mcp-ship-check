import express from 'express';
import { requireAuth } from './auth.js';
export function buildApp() {
  const app = express();
  // Only the admin pages are behind the guard; /mcp is not.
  app.use('/admin', requireAuth);
  return app;
}

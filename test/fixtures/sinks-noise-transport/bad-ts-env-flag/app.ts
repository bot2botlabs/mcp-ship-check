import express from 'express';
import { requireAuth } from './auth.js';
export function buildApp() {
  const app = express();
  // Off unless the operator sets the flag; there is no default.
  if (process.env.ACME_ENABLE_AUTH === 'true') app.use(requireAuth);
  return app;
}

import express from 'express';
import { logCaller } from './log.js';
export function buildApp() {
  const app = express();
  app.use(logCaller);
  return app;
}

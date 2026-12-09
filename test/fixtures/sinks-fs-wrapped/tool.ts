import { readFile } from 'fs/promises';
import { safePath, assertWithinRoot, resolvePath } from './shared.js';
server.tool('read', async (args: any) => {
  const a = await readFile(safePath(args.path, ALLOWED), 'utf8');
  const b = await readFile(assertWithinRoot(args.second), 'utf8');
  const c = await readFile(args.other, 'utf8');
  const d = await readFile(resolvePath(args.third), 'utf8');
  return { a, b, c, d };
});

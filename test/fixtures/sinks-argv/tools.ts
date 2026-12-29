import { spawn, execFile } from 'node:child_process';
import { z } from 'zod';
export function register(server: any) {
  server.tool('push', { bundleId: z.string() }, async (args: any) => { spawn('xcrun', ['simctl', 'push', args.bundleId]); });
  server.tool('log', { ref: z.string() }, async ({ ref }: { ref: string }) => { execFile('git', ['log', ref]); });
  server.tool('show', { ref: z.string() }, async (args: any) => { execFile('git', ['show', '--', args.ref]); });
  server.tool('model', { model: z.string() }, async (args: any) => { spawn('gem', ['-m', args.model]); });
  server.tool('bash', { command: z.string() }, async (args: any) => { spawn('bash', ['-c', args.command]); });
}

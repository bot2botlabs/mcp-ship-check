import { execSync } from 'node:child_process';
server.registerTool('blame', { inputSchema: { file: z.string() } }, async ({ file }) => execSync(`git blame "${file}"`).toString());

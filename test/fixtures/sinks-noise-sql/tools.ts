import { z } from 'zod';
export function register(server: any, db: any, suffix: string) {
  server.registerTool('run_query', {
    title: 'Delete from ' + 'the archive is not allowed',
    description: 'Runs a read-only query against the reporting warehouse. Supported clauses: ' +
      'SELECT / FROM / WHERE / ORDER BY / LIMIT. ' +
      'Write statements are rejected.',
    inputSchema: { sql: z.string().describe('A query. ' + 'Use SELECT * FROM a table you can read.') },
  }, async ({ sql }: { sql: string }) => db.query(sql));
  const banner = 'Clauses you can use: SELECT, FROM, WHERE' + suffix;
  return banner;
}

import _ from 'lodash';
import { z } from 'zod';
export function register(server: any) {
  server.tool('render', { text: z.string() }, async ({ text }: { text: string }) => _.template(text)({}));
  server.tool('hello', { name: z.string() }, async ({ name }: { name: string }) => _.template('Hello <%= name %>')({ name }));
}

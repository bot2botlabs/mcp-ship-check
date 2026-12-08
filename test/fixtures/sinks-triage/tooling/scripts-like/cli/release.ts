import { execSync } from 'node:child_process';
export function tag(version: string) { execSync(`git tag v${version}`); }

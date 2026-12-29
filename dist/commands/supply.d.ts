import type { Result } from '../report.js';
/** Does this shell text download a program and run it? Returns why, and whether it is a known tool installer. */
export declare function downloadAndRun(raw: string): {
    why: string;
    known: boolean;
    checked?: boolean;
    idx: number;
} | null;
export declare function editDistance(a: string, b: string, max?: number): number;
/** The official name this package name imitates, or null. */
export declare function lookalike(name: string): string | null;
export declare function supply(dir: string, strict?: boolean): Promise<Result[]>;

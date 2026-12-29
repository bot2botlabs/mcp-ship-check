export interface SinksOptions {
    strict?: boolean;
}
export declare function sinks(dir?: string, options?: SinksOptions): Promise<import("../report.js").Outcome>;
export declare function collect(dir: string): Promise<{
    path: string;
    rel: string;
    py: boolean;
}[]>;
type ProjectFile = {
    code: string;
    py: boolean;
    rel: string;
};
type Project = Map<string, ProjectFile>;
export declare function importGraph(project: Project): Map<string, string[]>;
export interface FileCtx {
    /** `file:line` of a demonstrated, wired auth guard in this file or a module it imports (depth ≤ 2). */
    authAt?: string | null;
    /** The same, but only from imported modules (same-file auth is judged by the existing rules). */
    importedAuthAt?: string | null;
    /** Python: no listener serves this module anywhere in the repo (in-process use only). */
    pyNoListener?: boolean;
}
export declare function fileContext(key: string, project: Project, graph: Map<string, string[]>, deployText: string): FileCtx;
export declare function stripComments(src: string, py: boolean): string;
/** Works back from each all-interfaces literal along its own line (linear in the file size). */
export declare function hostDefaults(code: string, literal?: RegExp): Set<string>;
export {};

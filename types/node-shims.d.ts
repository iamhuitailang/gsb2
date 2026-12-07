/**
 * 零依赖环境下的最小 Node 类型声明。
 * 完整类型由 Node 自带的 --experimental-strip-types 在运行时保证;
 * 这里只覆盖本仓库实际用到的 API,使 tsc --noEmit 在没有 @types/node 时也能通过。
 */

declare module 'node:fs/promises' {
  export function readFile(path: string | URL, encoding?: string): Promise<string | Uint8Array>;
  export function writeFile(path: string | URL, data: string | Uint8Array, encoding?: string): Promise<void>;
  export function cp(src: string, dest: string): Promise<void>;
  export function mkdir(path: string, opts?: { recursive?: boolean }): Promise<string | undefined>;
  export function rm(path: string, opts?: { recursive?: boolean; force?: boolean }): Promise<void>;
  export function readdir(path: string, opts?: { withFileTypes?: boolean }): Promise<import('node:fs').Dirent[] | string[]>;
  export function stat(path: string | URL): Promise<import('node:fs').Stats>;
}

declare module 'node:fs' {
  export interface Dirent {
    name: string;
    isDirectory(): boolean;
    isFile(): boolean;
  }
  export interface Stats {
    isFile(): boolean;
    isDirectory(): boolean;
  }
  export function existsSync(path: string | URL): boolean;
}

declare module 'node:path' {
  export function join(...parts: string[]): string;
  export function normalize(p: string): string;
  export function extname(p: string): string;
  export function dirname(p: string): string;
  export function relative(from: string, to: string): string;
}

declare module 'node:url' {
  export function fileURLToPath(url: URL | string): string;
  export function pathToFileURL(p: string): URL;
}

declare module 'node:os' {
  export function tmpdir(): string;
}

declare module 'node:http' {
  interface IncomingMessage {
    url?: string;
  }
  interface ServerResponse {
    writeHead(status: number, headers?: Record<string, string>): this;
    end(data?: string | Uint8Array): this;
  }
  export function createServer(handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>): {
    listen(port: number, cb?: () => void): unknown;
  };
}

declare module 'node:child_process' {
  export function spawnSync(
    cmd: string,
    args: string[],
    opts?: { cwd?: string; stdio?: string; shell?: boolean },
  ): { status: number | null };
}

declare module 'node:module' {
  export function stripTypeScriptTypes(code: string, opts?: { mode?: 'transform' | 'strip' }): string;
}

declare module 'node:test' {
  type TestFn = (name: string, fn: (t: unknown) => void | Promise<void>) => void;
  const test: TestFn & { skip: TestFn; only: TestFn };
  export { test };
}

declare module 'node:assert/strict' {
  interface Assert {
    (value: unknown, message?: string | Error): void;
    equal(actual: unknown, expected: unknown, message?: string | Error): void;
    notEqual(actual: unknown, expected: unknown, message?: string | Error): void;
    deepEqual(actual: unknown, expected: unknown, message?: string | Error): void;
    ok(value: unknown, message?: string | Error): void;
    throws(fn: () => unknown, error?: unknown): void;
  }
  const assert: Assert;
  export default assert;
}

declare function fetch(input: string, init?: unknown): Promise<{
  ok: boolean;
  status: number;
  text(): Promise<string>;
  json(): Promise<unknown>;
}>;

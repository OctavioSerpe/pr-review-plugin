// Minimal typings for the few Node built-ins the worker uses, so `tsc -p .` type-checks without
// @types/node (the plugin ships no node_modules). Only what src/worker* calls is declared.

declare const process: {
  env: Record<string, string | undefined>
  platform: string
  pid: number
}

declare module 'node:child_process' {
  export interface ChildStream {
    on(event: 'data', listener: (chunk: { toString(encoding?: string): string }) => void): this
    on(event: 'error', listener: (error: Error) => void): this
    on(event: string, listener: (...args: unknown[]) => void): this
    setEncoding?(encoding: string): void
  }
  export interface ChildStdin {
    write(chunk: string): boolean
    end(chunk?: string): void
    on(event: 'error', listener: (error: Error) => void): this
  }
  export interface ChildProcess {
    readonly pid?: number
    readonly stdout: ChildStream | null
    readonly stderr: ChildStream | null
    readonly stdin: ChildStdin | null
    readonly exitCode: number | null
    kill(signal?: string): boolean
    on(event: 'close', listener: (code: number | null, signal: string | null) => void): this
    on(event: 'error', listener: (error: Error) => void): this
    on(event: string, listener: (...args: unknown[]) => void): this
  }
  export interface ExecFileOptions {
    cwd?: string
    env?: Record<string, string | undefined>
    maxBuffer?: number
    timeout?: number
    signal?: AbortSignal
    windowsHide?: boolean
    encoding?: string
    killSignal?: string
  }
  export interface SpawnOptions {
    cwd?: string
    env?: Record<string, string | undefined>
    stdio?: unknown
    windowsHide?: boolean
    shell?: false
  }
  export function execFile(
    file: string,
    args: readonly string[],
    options: ExecFileOptions,
    callback: (
      error: (Error & { code?: number | string; killed?: boolean; signal?: string }) | null,
      stdout: string,
      stderr: string
    ) => void
  ): ChildProcess
  export function spawn(command: string, args: readonly string[], options?: SpawnOptions): ChildProcess
}

declare module 'node:fs/promises' {
  export function readFile(path: string, encoding: 'utf8'): Promise<string>
  export function writeFile(path: string, data: string, encoding?: 'utf8'): Promise<void>
  export function appendFile(path: string, data: string, encoding?: 'utf8'): Promise<void>
  export function mkdir(path: string, options?: { recursive?: boolean }): Promise<string | undefined>
  export function access(path: string, mode?: number): Promise<void>
  export function stat(path: string): Promise<{ isDirectory(): boolean; isFile(): boolean }>
  export function mkdtemp(prefix: string): Promise<string>
  export function rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>
  export const constants: { X_OK: number; F_OK: number; R_OK: number }
}

declare module 'node:os' {
  export function homedir(): string
  export function tmpdir(): string
}

declare module 'node:path' {
  const path: {
    join(...parts: string[]): string
    resolve(...parts: string[]): string
    dirname(p: string): string
    basename(p: string): string
    isAbsolute(p: string): boolean
    relative(from: string, to: string): string
    delimiter: string
    sep: string
  }
  export default path
}

declare module 'node:crypto' {
  export function randomUUID(): string
}

declare module 'node:events' {
  export class EventEmitter {
    on(event: string, listener: (...args: any[]) => void): this
    emit(event: string, ...args: unknown[]): boolean
  }
}

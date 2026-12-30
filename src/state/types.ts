/** What the parts of the board's state that a process keeps look like, whoever keeps them. */
/** `run`, or the name of the command. */
export type JobKind = 'run' | 'draft' | 'import' | 'merge' | 'release' | 'gate' | 'verify' | 'verify-main' | 'sync';
export type JobView = { id: number; kind: JobKind; ids: string[]; epic?: string; command: string; startedAt: string; state: 'running' | 'stopping' | 'finished' | 'needs you' | 'budget reached' | 'stopped' | 'failed'; last: string | null };

export type UpdateView = { latest: string | null; state: 'waiting' | 'installing' | 'failed'; said: string | null;
  /** While it installs: since when, and how long the last one took until the board was back. */
  startedAt?: string; usualMs?: number };

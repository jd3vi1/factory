/** Letting an interrupt in. */
import { setTimeout as sleep } from 'node:timers/promises';

const LET_IN_MS = 20;

/**
 * Checks and Git hold this process up, and a signal that came meanwhile is only heard once it is free for a moment.
 * Given that moment, a run that was told to stop ends here, before it goes on to what cannot be taken back.
 */
export const hearInterrupts = (): Promise<void> => sleep(LET_IN_MS);

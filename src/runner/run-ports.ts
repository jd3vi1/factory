/** `ports.perRun`: a range of ports for each worktree, so runs side by side never start servers on each other. */
import type { Context } from '../context.ts';
import { tryLock } from '../lock/lock.ts';
import { locksDir } from '../lock/runner.ts';

export type RunPorts = { env: Record<string, string>; release: () => void };

export const portVariable = (name: string) => `FACTORY_PORT_${name.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;

/** The first free range clear of the reserved and probe ports. Without `ports.perRun` there is nothing to hand out. */
export function takePorts(ctx: Context): RunPorts {
  const { perRun, reserved = [], probe = {} } = ctx.config.ports ?? {};
  if (!perRun) return { env: {}, release: () => {} };
  const { base, size } = perRun;
  const names = Object.keys(probe);
  if (size < names.length) throw new Error(`ports.perRun.size is ${size}, too small for the ${names.length} names in ports.probe. Raise it.`);
  const taken = [...reserved, ...Object.values(probe)];
  for (let slot = 0; base + (slot + 1) * size - 1 <= 65535; slot++) {
    const start = base + slot * size;
    if (taken.some((port) => port >= start && port < start + size)) continue;
    const lock = tryLock(locksDir(ctx), `ports-${start}`);
    if ('holder' in lock) continue;
    return {
      env: { FACTORY_PORT_BASE: String(start), ...Object.fromEntries(names.map((name, at) => [portVariable(name), String(start + at)])) },
      release: lock.release,
    };
  }
  throw new Error(`No free port range of ${size} from ${base} up. Change ports.perRun in factory.config.json.`);
}

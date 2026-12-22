/** `ports`: are the ports a check needs free? Reserved ones are never touched. */
import { createServer } from 'node:net';
import type { Context } from '../context.ts';

function state(port: number): Promise<string> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', (error: NodeJS.ErrnoException) => resolve(error.code ?? error.message));
    server.listen(port, () => server.close(() => resolve('available')));
  });
}

/** `wanted` are probe names or their port numbers; none means all of them. Returns the exit status. */
export async function probePorts(ctx: Context, wanted: string[]): Promise<number> {
  const { probe = {}, reserved = [] } = ctx.config.ports ?? {};
  const names = Object.entries(probe);
  if (!names.length) {
    ctx.log('No ports to probe. Add them under "ports.probe" in factory.config.json.');
    return wanted.length ? 1 : 0;
  }
  const ports = wanted.length ? wanted.map((word) => probe[word] ?? Number(word)) : names.map(([, port]) => port);
  if (ports.some((port) => !names.some(([, known]) => known === port) || reserved.includes(port))) {
    console.error(`Usage: factory ports [${names.map(([name, port]) => `${name}|${port}`).join('] [')}]`);
    return 1;
  }
  let status = 0;
  for (const port of new Set(ports)) {
    const found = await state(port);
    ctx.log(`Port ${port}: ${found}`);
    if (found !== 'available') status = 1;
  }
  return status;
}

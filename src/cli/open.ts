import { spawnSync } from 'node:child_process';

/** The command that opens `path`: the app FACTORY_OPEN_WITH names, else the OS default. */
export function openCommand(path: string, platform = process.platform, withApp = process.env.FACTORY_OPEN_WITH): [string, string[]] {
  if (platform === 'darwin') return withApp ? ['open', ['-a', withApp, path]] : ['open', [path]];
  if (platform === 'win32') return withApp ? [withApp, [path]] : ['explorer', [path]];
  return withApp ? [withApp, [path]] : ['xdg-open', [path]];
}

/** Open every path the same way, whether it came from `--open`, the approval prompt or a link. Returns the paths that failed. */
export function openFiles(paths: string[], run: typeof spawnSync = spawnSync): string[] {
  return paths.filter((path) => {
    const [command, args] = openCommand(path);
    const result = run(command, args, { stdio: 'ignore' });
    return result.error !== undefined || result.status !== 0;
  });
}

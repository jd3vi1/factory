/**
 * How a finished ticket branch is released: merged and pushed, offered as a pull request, or left for
 * a person. Git and gh are passed in. Nothing here force-pushes or discards work.
 */

/** Run git (or gh) and return its trimmed output; throw when it fails. */
export type Command = (...args: string[]) => string | Promise<string>;

export type PublishTicket = { id: string; title: string; criteria: readonly { text: string; checked: boolean }[] };

export type PublishOptions = {
  mode: 'merge' | 'pr' | 'local';
  git: Command;
  /** Used in pr mode. Absent when gh is not installed. */
  gh?: Command;
  branch: string;
  mainBranch: string;
  ticket: PublishTicket;
  /** Default `origin`. */
  remote?: string;
  /** Merge mode: push when the remote exists. Default true. */
  push?: boolean;
  version?: string;
  /** Merge mode: the tag to put on the merge, such as `v1.2.3`. */
  tag?: string;
  /** Merge mode, when no worktree has main checked out: switch here and merge, or move main without touching this checkout. Default `switch`. */
  checkout?: 'switch' | 'stay';
  /** Pull request body parts. */
  gateSummary?: string;
  logText?: string;
  /** Something the person merging must know, such as protected paths that changed. */
  notice?: string;
};

export type PublishResult = {
  mode: PublishOptions['mode'];
  merged: boolean;
  pushed: boolean;
  tag?: string;
  /** The pull request. */
  url?: string;
  /** What happened, and what a person still has to do. */
  message: string;
};

const reason = (error: unknown) => (error as Error).message.trim();

async function hasRemote(git: Command, remote: string) {
  return (await git('remote')).split('\n').includes(remote);
}

/** The directory of the worktree that has `branch` checked out. */
async function worktreeOf(git: Command, branch: string): Promise<string | undefined> {
  const block = (await git('worktree', 'list', '--porcelain')).split(/\n\n+/).find((lines) => lines.split('\n').includes(`branch refs/heads/${branch}`));
  return block?.split('\n').find((line) => line.startsWith('worktree '))?.slice(9);
}

async function mergeInto(git: Command, { mainBranch, branch, checkout = 'switch' }: PublishOptions, message: string) {
  const dir = await worktreeOf(git, mainBranch);
  if (!dir && checkout === 'stay') {
    const tree = `refs/heads/${branch}^{tree}`;
    const main = await git('rev-parse', `refs/heads/${mainBranch}`);
    const commit = await git('commit-tree', tree, '-p', main, '-p', `refs/heads/${branch}`, '-m', message);
    // The old value makes this fail, not overwrite, if main moved meanwhile.
    await git('update-ref', `refs/heads/${mainBranch}`, commit, main);
    return;
  }
  const inMain = (...args: string[]) => (dir ? git('-C', dir, ...args) : git(...args));
  const dirty = await inMain('status', '--porcelain', '--untracked-files=no');
  if (dirty) throw new Error(`${dir ?? 'This checkout'} has uncommitted changes, so ${branch} was not merged. Commit them, then run: git switch ${mainBranch} && git merge --no-ff ${branch}`);
  const found = dir ? '' : await git('branch', '--show-current');
  if (!dir) await git('switch', mainBranch);
  try {
    await inMain('merge', '--no-ff', '-m', message, branch);
  } catch (error) {
    try {
      await inMain('merge', '--abort');
    } catch {
      // Nothing was left half-merged.
    }
    if (found) await git('switch', found);
    throw new Error(`Could not merge ${branch} into ${mainBranch}: ${reason(error)}\nMerge it by hand: git switch ${mainBranch} && git merge --no-ff ${branch}`, { cause: error });
  }
}

async function merge(options: PublishOptions): Promise<PublishResult> {
  const { git, branch, mainBranch, version, tag, ticket, remote = 'origin', push = true } = options;
  if (tag && (await git('tag', '--list', tag))) throw new Error(`Tag ${tag} already exists. Bump the version on ${branch}, or delete the tag if it is wrong: git tag -d ${tag}`);
  if ((await git('rev-list', '--count', `refs/heads/${branch}..refs/heads/${mainBranch}`)) !== '0') {
    throw new Error(`${mainBranch} has commits that ${branch} does not. Rebase and check the branch again: git switch ${branch} && git rebase ${mainBranch}`);
  }
  await mergeInto(git, options, `Merge ${branch}: ${version ?? ticket.id}`);
  if (tag) await git('tag', tag, `refs/heads/${mainBranch}`);
  const merged = `${ticket.id} was merged into ${mainBranch}${tag ? ` and tagged ${tag}` : ''}`;
  const done = { mode: 'merge' as const, merged: true, tag };
  if (!push || !(await hasRemote(git, remote))) return { ...done, pushed: false, message: `${merged}. Nothing was pushed.` };
  const args = ['push', '--atomic', remote, `refs/heads/${mainBranch}`, ...(tag ? [`refs/tags/${tag}`] : [])];
  try {
    await git(...args);
  } catch (error) {
    throw new Error(`${merged} locally, but the push failed: ${reason(error)}\nRetry with: git ${args.join(' ')}`, { cause: error });
  }
  return { ...done, pushed: true, message: `${merged} and pushed to ${remote}.` };
}

/** GitHub limits a body to 65536 characters. */
const BODY_LIMIT = 60_000;

export function pullRequestBody({ ticket, gateSummary, logText, notice }: Pick<PublishOptions, 'ticket' | 'gateSummary' | 'logText' | 'notice'>): string {
  const sections = [
    `Ticket ${ticket.id}: ${ticket.title}`,
    notice ? `## Needs a person\n\n${notice}` : '',
    ticket.criteria.length ? `## Criteria\n\n${ticket.criteria.map(({ text, checked }) => `- [${checked ? 'x' : ' '}] ${text}`).join('\n')}` : '',
    gateSummary ? `## Gate\n\n${gateSummary.trim()}` : '',
    logText ? `## Log\n\n${logText.trim()}` : '',
  ];
  const body = sections.filter(Boolean).join('\n\n');
  return body.length > BODY_LIMIT ? `${body.slice(0, BODY_LIMIT)}\n\n…cut short.` : body;
}

/** The web page that opens a pull request, for a remote on a GitHub-style host. Credentials are dropped. */
export function compareUrl(remoteUrl: string, base: string, branch: string): string | undefined {
  const match = /^(?:(?:https?|ssh|git):\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/|(?:[^@/:]+@)?([^/:]{2,}):)(.+?)(?:\.git)?\/?$/.exec(remoteUrl);
  if (!match) return undefined;
  const ref = (name: string) => name.split('/').map(encodeURIComponent).join('/');
  return `https://${match[1] ?? match[2]}/${match[3]}/compare/${ref(base)}...${ref(branch)}?expand=1`;
}

const URL_LINE = /https?:\/\/\S+/g;

async function pullRequest(options: PublishOptions): Promise<PublishResult> {
  const { git, gh, branch, mainBranch, ticket, version, remote = 'origin' } = options;
  if (!(await hasRemote(git, remote))) throw new Error(`There is no remote "${remote}" to push ${branch} to. Add one (git remote add ${remote} <url>), or set git.mode to "local".`);
  const push = ['push', '--set-upstream', remote, branch];
  try {
    await git(...push);
  } catch (error) {
    throw new Error(`Could not push ${branch}: ${reason(error)}\nSee what the remote has (git fetch ${remote}), then retry with: git ${push.join(' ')}`, { cause: error });
  }
  const done = { mode: 'pr' as const, merged: false, pushed: true };
  const title = `${version ?? ticket.id}: ${ticket.title}`;
  const body = pullRequestBody(options);
  const byHand = async (why: string): Promise<PublishResult> => {
    const url = compareUrl(await git('remote', 'get-url', remote), mainBranch, branch);
    const step = url ? `Open it here: ${url}` : `Open a pull request from ${branch} into ${mainBranch} on your Git host.`;
    return { ...done, message: `${branch} was pushed, but no pull request was opened: ${why}\n${step}` };
  };
  if (!gh) return byHand('gh is not available.');
  let existing: { number: number; url: string } | undefined;
  try {
    const listed = await gh('pr', 'list', '--head', branch, '--base', mainBranch, '--state', 'open', '--json', 'number,url');
    [existing] = JSON.parse(listed || '[]') as { number: number; url: string }[];
    if (!existing) {
      const output = await gh('pr', 'create', '--base', mainBranch, '--head', branch, '--title', title, '--body', body);
      const url = output.match(URL_LINE)?.at(-1);
      return { ...done, url, message: url ? `Opened ${url}` : `Opened a pull request for ${branch}.` };
    }
  } catch (error) {
    return byHand(reason(error));
  }
  const { number, url } = existing;
  try {
    await gh('pr', 'edit', String(number), '--title', title, '--body', body);
  } catch (error) {
    return { ...done, url, message: `${branch} was pushed to ${url}, but its description was not updated: ${reason(error)}` };
  }
  return { ...done, url, message: `Updated ${url}` };
}

const trimmed = (command: Command): Command => async (...args) => (await command(...args)).trim();

export async function publish(given: PublishOptions): Promise<PublishResult> {
  const options = { ...given, git: trimmed(given.git), gh: given.gh && trimmed(given.gh) };
  if (options.mode === 'merge') return merge(options);
  if (options.mode === 'pr') return pullRequest(options);
  const { branch, mainBranch, ticket } = options;
  return {
    mode: 'local', merged: false, pushed: false,
    message: `${ticket.id} is committed on ${branch}. When you are ready, merge it: git switch ${mainBranch} && git merge --no-ff ${branch}`,
  };
}

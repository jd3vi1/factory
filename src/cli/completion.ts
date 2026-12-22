/** bash, zsh and fish completion generated from a `Cli` description. */
import type { Cli, Command, Option, Values } from './help.ts';

export const SHELLS = ['bash', 'zsh', 'fish'] as const;
export type Shell = (typeof SHELLS)[number];

/** The program typed, and the script word after it when there is one (`pnpm tickets`). */
function words2(cli: Cli): { program: string; script?: string } {
  const [program, script, more] = cli.run.split(' ');
  if (more !== undefined) throw new Error(`Completion needs a command of one or two words, not "${cli.run}".`);
  return { program: program!, script };
}
/** A shell function name of this CLI. */
const fnId = (cli: Cli) => `factory_${cli.run.replace(/[^A-Za-z0-9]/g, '_')}`;
const names = (c: Command) => [c.name, ...(c.aliases ?? [])];
const optionWords = (o: Option) => [`--${o.name}`, ...(o.short ? [`-${o.short}`] : [])];

// ------------------------------------------------------------------------------------------ completion

/** One line that installs the completion script for a shell. Run it from the project. */
export function installHint(cli: Cli, shell: Shell): string {
  if (shell === 'fish') return `${cli.run} completion fish > ~/.config/fish/completions/${fnId(cli)}.fish`;
  const file = `~/.${fnId(cli)}-completion.${shell}`;
  const rc = shell === 'zsh' ? '~/.zshrc' : '~/.bashrc';
  return `${cli.run} completion ${shell} > ${file} && echo 'source ${file}' >> ${rc}`;
}

const SQ = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const words = (list: readonly string[]) => list.join(' ');

function idsShell(cli: Cli, shell: Shell): string {
  const { dir, prefix } = cli.tickets!;
  if (shell === 'fish') {
    return `function __${fnId(cli)}_ids\n  for f in ${SQ(dir)}/${prefix}*.json\n    string replace -r '^.*/(${prefix}[0-9]+).*$' '$1' $f\n  end\nend`;
  }
  return `_${fnId(cli)}_ids() {\n  local f b\n  for f in ${SQ(dir)}/${prefix}*.json; do\n    [[ -e $f ]] || continue\n    b=\${f##*/}\n    echo "$b" | grep -oE '^${prefix}[0-9]+'\n  done\n}`;
}

const usesTickets = (cli: Cli) => cli.tickets !== undefined && (cli.positionals?.some((x) => x.values === 'ticket') || cli.commands.some((c) => c.positionals?.some((x) => x.values === 'ticket') || c.options?.some((o) => o.values === 'ticket')));

export function completionScript(cli: Cli, shell: Shell): string {
  const generate = { bash, zsh, fish }[shell];
  const head = [
    `# ${cli.run} completion for ${shell}. Generated: regenerate after commands or agents change.`,
    `# Install (from the project): ${installHint(cli, shell)}`,
    ...(shell === 'zsh' ? ['# The source line must come after compinit in ~/.zshrc.'] : []),
  ];
  return `${[...head, generate(cli)].join('\n')}\n`;
}

// zsh -------------------------------------------------------------------------------------------------

const zEsc = (s: string) => s.replace(/([\][:\\])/g, '\\$1').replace(/\n/g, ' ');

function zValues(cli: Cli, values: Values | undefined, label: string): string {
  const l = zEsc(label);
  if (values === 'file') return `:${l}:_files`;
  if (values === 'ticket') return `:${l}:_${fnId(cli)}_ids`;
  if (values?.length) return `:${l}:(${values.map((v) => zEsc(v).replace(/[() ]/g, '\\$&')).join(' ')})`;
  return `:${l}: `;
}

function zOption(cli: Cli, o: Option): string[] {
  const desc = `[${zEsc(o.desc)}]`;
  const value = o.arg ? zValues(cli, o.values, o.arg) : '';
  return optionWords(o).map((w) => SQ(`${w}${o.arg ? '=' : ''}${desc}${value}`));
}

/** Register `fn` for the program, or wrap the runner's own completion to catch one of its scripts. */
function zshHook(cli: Cli, fn: string): string {
  const { program, script: s } = words2(cli);
  if (s === undefined) return `compdef ${fn} ${program}`;
  const f = fnId(cli);
  return `# Hook into ${program}'s own completion: handle \`${program} ${s} …\`, pass everything else on.
_hook_${f}() {
  if [[ $words[2] == ${s} ]]; then
    words=("\${(@)words[2,-1]}")
    (( CURRENT-- ))
    ${fn}
    return
  fi
  if [[ -n $_ORIG_${f} ]]; then \${=_ORIG_${f}} "$@"; else _default; fi
}
if [[ \${_comps[${program}]} != _hook_${f} ]]; then
  typeset -g _ORIG_${f}=\${_comps[${program}]}
  compdef _hook_${f} ${program}
fi`;
}

function zsh(cli: Cli): string {
  const f = fnId(cli);
  const fn = `_${f}`;
  const commandCases = cli.commands.map((c) => {
    const specs = [
      ...(c.options ?? []).flatMap((o) => zOption(cli, o)),
      ...zOption(cli, { name: 'help', short: 'h', desc: 'Show help.' }),
      ...(c.positionals ?? []).map((x, i) => SQ(`${x.rest ? '*' : i + 1}${x.optional && !x.rest ? ':' : ''}${zValues(cli, x.values, x.name)}`)),
    ];
    return `    (${names(c).join('|')})\n      _arguments -s ${specs.join(' ')}\n      ;;`;
  });
  const root = (cli.options ?? []).flatMap((o) => zOption(cli, o));
  if (!cli.commands.length) return zshSingle(cli, root);
  const cmds = cli.commands.map((c) => SQ(`${c.name}:${zEsc(c.summary)}`));
  return `${usesTickets(cli) ? `${idsShell(cli, 'zsh')}\n` : ''}
${fn}() {
  if (( CURRENT == 2 )); then
    if [[ $PREFIX == -* ]]; then
      _arguments -s ${root.join(' ')}
    else
      local -a commands=(${cmds.join(' ')})
      _describe -t commands 'command' commands
    fi
    return
  fi
  words=("\${(@)words[2,-1]}")
  (( CURRENT-- ))
  case $words[1] in
${commandCases.join('\n')}
  esac
}

${zshHook(cli, fn)}`;
}

/** A CLI with options and no commands. */
function zshSingle(cli: Cli, root: string[]): string {
  const fn = `_${fnId(cli)}`;
  const positionals = (cli.positionals ?? []).map((x, i) => SQ(`${x.rest ? '*' : i + 1}${x.optional && !x.rest ? ':' : ''}${zValues(cli, x.values, x.name)}`));
  return `${usesTickets(cli) ? `${idsShell(cli, 'zsh')}\n` : ''}${fn}() {
  _arguments -s ${[...root, ...positionals].join(' ')}
}

${zshHook(cli, fn)}`;
}

// bash ------------------------------------------------------------------------------------------------

function bValues(cli: Cli, values: Values | undefined): string {
  if (values === 'file') return `COMPREPLY=($(compgen -f -- "$cur"))`;
  if (values === 'ticket') return `COMPREPLY=($(compgen -W "$(_${fnId(cli)}_ids)" -- "$cur"))`;
  if (values?.length) return `COMPREPLY=($(compgen -W ${SQ(words(values))} -- "$cur"))`;
  return 'COMPREPLY=()';
}

function bashHook(cli: Cli): string {
  const { program, script: s } = words2(cli);
  const f = fnId(cli);
  if (s === undefined) {
    return `_hook_${f}() {
  _${f} 0
}
complete -o default -F _hook_${f} ${program}`;
  }
  return `# Hook into ${program}'s own completion: handle \`${program} ${s} …\`, pass everything else on.
_ORIG_${f}=$(complete -p ${program} 2>/dev/null | sed -n 's/.* -F \\([^ ]*\\).*/\\1/p')
if [[ $_ORIG_${f} != _hook_${f} ]]; then
  _hook_${f}() {
    if [[ \${COMP_WORDS[1]} == ${s} ]]; then
      _${f} 1
    elif [[ -n $_ORIG_${f} ]]; then
      "$_ORIG_${f}" "$@"
    fi
  }
  complete -o default -F _hook_${f} ${program}
fi`;
}

function bash(cli: Cli): string {
  const f = fnId(cli);
  const optionCase = (options: readonly Option[]) => {
    const withValue = options.filter((o) => o.arg);
    return withValue.length
      ? `    case $prev in\n${withValue.map((o) => `      ${optionWords(o).join('|')}) ${bValues(cli, o.values)}; return ;;`).join('\n')}\n    esac\n`
      : '';
  };
  const help: Option = { name: 'help', short: 'h', desc: '' };
  const commandCases = cli.commands.map((c) => {
    const options = [...(c.options ?? []), help];
    const valueOpts = ` ${options.filter((o) => o.arg).flatMap(optionWords).join(' ')} `;
    const positionals = c.positionals ?? [];
    const byIndex = positionals.map((x, i) => `        ${x.rest ? '*' : i}) ${bValues(cli, x.values)} ;;`);
    const hasRest = positionals.some((x) => x.rest);
    return `  ${names(c).join('|')})
${optionCase(options).replace(/^/gm, '  ').replace(/ +$/gm, '')}    if [[ $cur == -* ]]; then
      COMPREPLY=($(compgen -W ${SQ(words(options.flatMap(optionWords)))} -- "$cur"))
      return
    fi
    local n=0 j
    for ((j = i + 2; j < COMP_CWORD; j++)); do
      case "\${COMP_WORDS[j]}" in
        -*) [[ ${SQ(valueOpts)} == *" \${COMP_WORDS[j]} "* ]] && ((j++)) ;;
        *) ((n++)) ;;
      esac
    done
    case $n in
${byIndex.join('\n')}${hasRest ? '' : '\n        *) COMPREPLY=() ;;'}
    esac
    ;;`;
  });
  const root = cli.options ?? [];
  const positional = cli.positionals?.find((x) => x.values);
  const single = `${optionCase(root)}    if [[ $cur == -* ]]; then
      COMPREPLY=($(compgen -W ${SQ(words(root.flatMap(optionWords)))} -- "$cur"))${positional ? `
    else
      ${bValues(cli, positional.values)}` : ''}
    fi`;
  const strip = (text: string) => text.replace(/^/gm, '  ').replace(/ +$/gm, '');
  const withCommands = `  if (( COMP_CWORD == i + 1 )); then
${strip(optionCase(root))}    if [[ $cur == -* ]]; then
      COMPREPLY=($(compgen -W ${SQ(words(root.flatMap(optionWords)))} -- "$cur"))
    else
      COMPREPLY=($(compgen -W ${SQ(words(cli.commands.flatMap(names)))} -- "$cur"))
    fi
    return
  fi
  case $cmd in
${commandCases.join('\n')}
  esac`;
  return `${usesTickets(cli) ? `${idsShell(cli, 'bash')}\n` : ''}
_${f}() {
  local i=$1 cur=\${COMP_WORDS[COMP_CWORD]} prev=\${COMP_WORDS[COMP_CWORD-1]}
  local cmd=\${COMP_WORDS[i+1]}
  COMPREPLY=()
${cli.commands.length ? withCommands : strip(single)}
}

${bashHook(cli)}`;
}

// fish ------------------------------------------------------------------------------------------------

function fishValues(cli: Cli, values: Values | undefined): string {
  if (values === 'file') return '-F';
  if (values === 'ticket') return `-xa '(__${fnId(cli)}_ids)'`;
  if (values?.length) return `-xa ${SQ(words(values))}`;
  return '-x';
}

function fish(cli: Cli): string {
  const { program, script: s } = words2(cli);
  const f = fnId(cli);
  const all = cli.commands.flatMap(names);
  // Without a script word, `true` stands for "typing this program".
  const inCli = s === undefined ? 'true' : `__fish_seen_subcommand_from ${s}`;
  const noCommand = all.length ? `${inCli}; and not __fish_seen_subcommand_from ${all.join(' ')}` : inCli;
  const quote = (t: string) => SQ(t);
  const lines: string[] = [];
  if (usesTickets(cli)) lines.push(idsShell(cli, 'fish'));
  lines.push(
    `function __${f}_pos --argument-names cmd`,
    '  set -l n 0',
    '  set -l seen 0',
    '  for t in (commandline -opc)[2..-1]',
    '    if test $seen = 1; and not string match -q -- \'-*\' $t',
    '      set n (math $n + 1)',
    '    else if contains -- $t $argv',
    '      set seen 1',
    '    end',
    '  end',
    '  echo $n',
    'end',
  );
  const optionLine = (condition: string, o: Option) =>
    `complete -c ${program} -n ${quote(condition)} ${o.short ? `-s ${o.short} ` : ''}-l ${o.name} -d ${quote(o.desc)}${o.arg ? ` ${fishValues(cli, o.values)}` : ''}`;
  for (const o of cli.options ?? []) lines.push(optionLine(noCommand, o));
  for (const x of cli.positionals ?? []) if (x.values) lines.push(`complete -c ${program} -n ${quote(inCli)} ${fishValues(cli, x.values)}`);
  for (const c of cli.commands) {
    lines.push(`complete -c ${program} -n ${quote(noCommand)} -f -a ${quote(names(c).join(' '))} -d ${quote(c.summary)}`);
    const here = `${inCli}; and __fish_seen_subcommand_from ${names(c).join(' ')}`;
    for (const o of [...(c.options ?? []), { name: 'help', short: 'h', desc: 'Show help.' }]) lines.push(optionLine(here, o));
    (c.positionals ?? []).forEach((x, i) => {
      if (!x.values) return;
      const where = x.rest ? `test (__${f}_pos ${names(c).join(' ')}) -ge ${i}` : `test (__${f}_pos ${names(c).join(' ')}) = ${i}`;
      lines.push(`complete -c ${program} -n ${quote(`${here}; and ${where}`)} ${fishValues(cli, x.values)}`);
    });
  }
  return lines.join('\n');
}

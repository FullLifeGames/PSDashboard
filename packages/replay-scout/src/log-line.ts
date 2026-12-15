import type { Side } from './types.ts';

/** One protocol line split at its pipes: `args[0]` is the command, `args[1]` the first argument. */
export interface LogLine {
  cmd: string;
  args: readonly string[];
}

export function readLine(raw: string): LogLine {
  const args = raw.replace(/\r$/, '').split('|').slice(1);
  return { cmd: args[0] ?? '', args };
}

export const arg = (line: LogLine, index: number): string | null => line.args[index] ?? null;

/** The arguments from `index` on, joined again: chat messages may hold pipes. */
export const argsFrom = (line: LogLine, index: number): string => line.args.slice(index).join('|');

/** The text after a keyword argument such as `[from]` or `[of]`, or null. */
export function keyword(line: LogLine, key: string): string | null {
  const part = line.args.slice(1).find(text => text.startsWith(`[${key}]`));
  return part === undefined ? null : part.slice(key.length + 2).trim();
}

/** The Pokémon a minor message is about; side messages (`-sidestart`) name a player instead. */
export const mainIdent = (line: LogLine): string | null => (line.cmd.startsWith('-side') ? null : arg(line, 1));

/** Minor messages and `cant`: the lines that reveal abilities and items. */
export const isEffect = (line: LogLine): boolean => line.cmd.startsWith('-') || line.cmd === 'cant';

/** A Pokémon ident's parts ("p1a: Nick" -> side p1, position p1a, nickname Nick), or null. */
export function identOf(ident: string | null | undefined): { side: Side; position: string; nickname: string } | null {
  if (!ident) return null;
  const separator = ident.indexOf(':');
  if (separator <= 0) return null;
  const position = ident.slice(0, separator).trim();
  if (!/^p[12][a-z]?$/.test(position)) return null;
  return { side: position.slice(0, 2) as Side, position, nickname: ident.slice(separator + 1).trim() };
}

export function sameIdent(first: string | null, second: string | null): boolean {
  const one = identOf(first);
  const other = identOf(second);
  return !!one && !!other && one.position === other.position && one.nickname === other.nickname;
}

/** The species of a details text ("Urshifu-*, L50, F"); '' when the log gave only the level. */
export const speciesOf = (details: string): string => details.split(',')[0].trim();

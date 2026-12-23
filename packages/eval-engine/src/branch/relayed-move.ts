import { toId, type RulesDex } from '@fulllifegames/replay-core';


/** The effect a move line names after `[from]` (with or without the space), as written; undefined without one. */
export function moveLineSource(line: string): string | undefined {
  const field = line.split('|').slice(5).find(part => part.startsWith('[from]'));
  return field?.slice('[from]'.length).trim() || undefined;
}

const volatilesByDex = new WeakMap<RulesDex, ReadonlySet<string>>();

// The ids of every volatile a Dex move sets on a body: the states that can relay a move (Magic Coat, Snatch) or lock.
function moveVolatiles(dex: RulesDex): ReadonlySet<string> {
  let ids = volatilesByDex.get(dex);
  if (!ids) {
    ids = new Set(dex.moves.all().flatMap(move => {
      const volatile = move.volatileStatus ?? move.self?.volatileStatus;
      return volatile ? [toId(volatile)] : [];
    }));
    volatilesByDex.set(dex, ids);
  }
  return ids;
}

// True for an Ability and a Dex move's volatile without `onLockMove`; false for `move:`, `item:` and bare move names.
export function isRelayedMoveLine(line: string, dex: RulesDex): boolean {
  const source = moveLineSource(line);
  if (!source) return false;
  const colon = source.indexOf(':');
  if (colon >= 0) return toId(source.slice(0, colon)) === 'ability';
  const id = toId(source);
  if (dex.abilities.get(id).exists) return true;
  const condition = dex.conditions.get(id);
  return condition.exists && !('onLockMove' in condition) && moveVolatiles(dex).has(condition.id);
}

// The simulator copies a dance as a whole move (BattleActions#runMove), so `BeforeMove` can answer the copy with
// `|cant|`: `-activate` follows the dance and only the copier's own lines stand between.
function isRelayedCantLine(lines: readonly string[], index: number, dex: RulesDex): boolean {
  const ident = lines[index].split('|')[2];
  for (let at = index - 1; at >= 0; at--) {
    const [, tag, subject, effect] = lines[at].split('|');
    if (tag === '-hint') continue;
    if (subject !== ident || tag === 'move' || tag === 'cant' || tag === '-damage') return false;
    if (tag === '-activate' && effect?.startsWith('ability: ')) {
      const before = lines.slice(0, at).findLast(line => line.startsWith('|move|'));
      return !!before && !!dex.moves.get(before.split('|')[3]).flags.dance;
    }
  }
  return false;
}

/** True for a `|move|` or `|cant|` line of one turn that another effect ran: no click of the body it names. */
export function isRelayedLine(lines: readonly string[], index: number, dex: RulesDex): boolean {
  const tag = lines[index].split('|')[1];
  if (tag === 'move') return isRelayedMoveLine(lines[index], dex);
  return tag === 'cant' && isRelayedCantLine(lines, index, dex);
}

/** One turn's lines without those another effect ran. */
export const ownLines = (lines: readonly string[], dex: RulesDex): string[] => lines.filter((_, at) => !isRelayedLine(lines, at, dex));

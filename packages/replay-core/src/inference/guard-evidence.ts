import { Protocol } from '@pkmn/protocol';
import { dexOf } from '../rules-dex.ts';
import { guardOf, mayHideGuard, typesHideGuard, type Guard } from './contact-tell.ts';
import type { InferrerState } from './inferrer-state.ts';
import { arg, hasKw, keyOf, type LogLine } from './log-line.ts';

export interface GuardWatch {
  up: Map<string, Guard>;
  statused: Set<string>;
  changed: Set<string>;
  standing: Set<string>;
}

export interface GuardHits {
  reached: Guard[];
  answered: boolean;
}

export const newGuardWatch = (): GuardWatch => ({ up: new Map(), statused: new Set(), changed: new Set(), standing: new Set() });
export const newGuardHits = (): GuardHits => ({ reached: [], answered: false });

const CHANGES = new Set(['-terastallize', 'detailschange', '-formechange', '-transform', '-endability']);
const STANDING = new Set(['-fieldstart', '-fieldend', '-sidestart', '-sideend', '-weather']);

function watchStatus(watch: GuardWatch, line: LogLine, key: string) {
  if (line.cmd === '-status') watch.statused.add(key);
  else if (line.cmd === '-curestatus') watch.statused.delete(key);
  else for (const other of watch.statused) if (other.slice(0, 2) === key.slice(0, 2)) watch.statused.delete(other);
}

function watchStanding(watch: GuardWatch, line: LogLine) {
  const name = Protocol.parseEffect(arg(line, line.cmd.startsWith('-side') ? 2 : 1)).name;
  const standing = line.cmd === '-fieldstart' || line.cmd === '-sidestart' || (line.cmd === '-weather' && name !== 'none');
  if (name) watch.standing[standing ? 'add' : 'delete'](name);
}

function watchMove(state: InferrerState, watch: GuardWatch, line: LogLine, key: string) {
  if (line.cmd === 'move') {
    watch.up.delete(key);
    const guard = guardOf(dexOf(state), arg(line, 2));
    if (guard && !guard.charges) watch.up.set(key, guard);
  } else if (line.cmd === '-singleturn') {
    const guard = guardOf(dexOf(state), Protocol.parseEffect(arg(line, 2)).name);
    if (guard?.charges) watch.up.set(key, guard);
  }
}

const changesTypeOrAbility = (line: LogLine) => CHANGES.has(line.cmd) || (line.cmd === '-ability' && hasKw(line, 'from')) ||
  (line.cmd === '-start' && /^type(change|add)$/.test(arg(line, 2)));

function swappedAbilities(line: LogLine): string[] {
  if (line.cmd !== '-activate') return [];
  if (hasKw(line, 'ability2')) return [keyOf(arg(line, 1)), keyOf(arg(line, 3))];
  return hasKw(line, 'ability') ? [keyOf(arg(line, 3))] : [];
}

export function watchGuards(state: InferrerState, watch: GuardWatch, line: LogLine) {
  const key = keyOf(arg(line, 1));
  if (line.cmd === 'upkeep') watch.up.clear();
  else if (line.cmd === 'faint') [watch.up, watch.statused].forEach(held => held.delete(key));
  else if (line.cmd === '-status' || line.cmd === '-curestatus' || line.cmd === '-cureteam') watchStatus(watch, line, key);
  else if (changesTypeOrAbility(line)) watch.changed.add(key);
  else if (line.cmd === '-activate') swappedAbilities(line).forEach(changed => watch.changed.add(changed));
  else if (STANDING.has(line.cmd)) watchStanding(watch, line);
  else watchMove(state, watch, line, key);
}

export function noteGuardHit(watch: GuardWatch, hits: GuardHits, line: LogLine, attacker: string) {
  const key = keyOf(arg(line, 1));
  if (hits.reached.length > 0 && key === attacker) hits.answered = true;
  const guard = watch.up.get(key);
  if (!guard) return;
  const reached = guard.charges
    ? line.cmd === '-damage' && !hasKw(line, 'from')
    : (line.cmd === '-activate' || line.cmd === '-block') && Protocol.parseEffect(arg(line, 2)).type === 'move';
  if (reached) hits.reached.push(guard);
}

interface Subject {
  key: string;
  ident: string;
  species: string;
}

function mayHide(state: InferrerState, watch: GuardWatch, guard: Guard, subject: Subject, abilities: Map<string, Set<string> | null>, ownHides: (id: string) => boolean): boolean {
  const dex = dexOf(state);
  if (watch.changed.has(subject.key)) return true;
  for (const [key, possible] of abilities) {
    if (!possible) return true;
    const hides = (id: string) => (key === subject.key && ownHides(id)) || mayHideGuard(dex.abilities.get(id), guard);
    if ([...possible].some(hides)) return true;
  }
  if (guard.effect.kind !== 'status') return false;
  const species = dex.species.get(subject.species.replace(/-\*$/, ''));
  return !species.exists || watch.statused.has(subject.key) || typesHideGuard(dex, guard, species.types) ||
    [...watch.standing].some(name => mayHideGuard(dex.moves.get(name).condition ?? {}, guard));
}

export function silentGuards(
  state: InferrerState, watch: GuardWatch, hits: GuardHits, subject: Subject, partners: string[],
  abilitiesOf: (ident: string) => Set<string> | null, ownHides: (id: string) => boolean,
): Guard[] {
  if (hits.answered || hits.reached.length === 0) return [];
  const abilities = new Map([subject.key, ...partners].map(key => [key, abilitiesOf(key === subject.key ? subject.ident : key)] as const));
  if (hits.reached.some(guard => mayHide(state, watch, guard, subject, abilities, ownHides))) return [];
  return [...new Map(hits.reached.map(guard => [guard.id, guard])).values()];
}

import type { PokemonSet } from '@pkmn/sim';
import { undisguisedLog, type GameRules } from '@fulllifegames/replay-core';
import { findSetOf } from './team-order.ts';

type PartyEvent =
  | { kind: 'enter'; slot: number; body: number; wears: number | null }
  | { kind: 'swap'; slot: number; to: number }
  | { kind: 'faint'; slot: number }
  | { kind: 'revive'; body: number };

const MOST_BODIES = 6;

const slotOf = (ident: string): number => ident.charCodeAt(2) - 97;
const nameOf = (ident: string): string => ident.replace(/^p[12][a-d]?: /, '');

function readEvents(team: readonly PokemonSet[], replayLog: string, side: 'p1' | 'p2', rules: GameRules): PartyEvent[] {
  const bodyOf = (ident: string, details: string) => {
    const set = findSetOf(team, { name: nameOf(ident), species: details.split(',')[0].trim() }, rules);
    return set ? team.indexOf(set) : -1;
  };
  const shown = replayLog.split('\n').filter(line => !line.startsWith('|replace|'));
  return undisguisedLog(replayLog).split('\n').flatMap((line, at): PartyEvent[] => {
    const [, tag, ident = '', third = ''] = line.split('|');
    if (!ident.startsWith(side)) return [];
    const slot = slotOf(ident);
    if (tag === 'switch' || tag === 'drag') {
      const [, , seen, details] = shown[at].split('|');
      return [{ kind: 'enter', slot, body: bodyOf(ident, third), wears: seen === ident ? null : bodyOf(seen, details) }];
    }
    if (tag === 'faint') return [{ kind: 'faint', slot }];
    if (tag === 'swap') return [{ kind: 'swap', slot, to: /^\d$/.test(third) ? Number(third) : slotOf(third) }];
    if (tag === '-heal' && ident.startsWith(`${side}: `) && line.includes('[from] move: ')) return [{ kind: 'revive', body: bodyOf(ident, '') }];
    return [];
  });
}

// `BattleActions#switchIn` trades the two party places; Illusion's `onBeforeSwitchIn` takes the last living one behind.
function fits(order: readonly number[], events: readonly PartyEvent[]): boolean {
  const party = [...order];
  const fallen = new Set<number>();
  const trade = (from: number, to: number) => { [party[from], party[to]] = [party[to], party[from]]; };
  for (const event of events) {
    if (event.kind === 'faint') fallen.add(party[event.slot]);
    else if (event.kind === 'revive') fallen.delete(event.body);
    else if (event.kind === 'swap') trade(event.slot, event.to);
    else {
      trade(party.indexOf(event.body), event.slot);
      if (event.wears !== null && party.slice(event.slot + 1).findLast(body => !fallen.has(body)) !== event.wears) return false;
    }
  }
  return true;
}

function* ordersOf(head: readonly number[], rest: readonly number[]): Generator<number[]> {
  if (rest.length === 0) yield [...head];
  for (const next of rest) yield* ordersOf([...head, next], rest.filter(body => body !== next));
}

/** The team in the first party order that dresses every disguise as the log shows it; null: no proof, or none fits. */
export function partyOfDisguises(team: PokemonSet[], replayLog: string, side: 'p1' | 'p2', leads: number, rules: GameRules): PokemonSet[] | null {
  if (team.length > MOST_BODIES) return null;
  const events = readEvents(team, replayLog, side, rules);
  if (!events.some(event => event.kind === 'enter' && event.wears !== null)) return null;
  if (events.some(event => ('body' in event && event.body < 0) || (event.kind === 'enter' && event.wears === -1))) return null;
  const places = team.map((_, at) => at);
  for (const order of ordersOf(places.slice(0, leads), places.slice(leads))) if (fits(order, events)) return order.map(at => team[at]);
  return null;
}

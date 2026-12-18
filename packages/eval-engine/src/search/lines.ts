import type { Battle } from '@pkmn/sim';
import { evalChoiceToSlotChoices, requiredChoicesForActiveSlots, type BranchSlotChoice } from '../branch-choices.ts';
import { createBranchStateFromBattle } from '../branch/state.ts';
import type { SimBattle } from '../branch/types.ts';
import { seedWords } from '../dice/duration.ts';
import { chipShown, playLikeliestTurn, rollDecides } from '../dice/likeliest.ts';
import type { LikeliestDie } from '../dice/likeliest.ts';
import type { ForcedDie } from '../dice/types.ts';
import { createMatchupCache, type MatchupCache } from '../eval-function.ts';
import { createRootPosition, positionBattle, type ChoiceOption, type SimPosition } from '../forward-model.ts';
import { forkBattle, toPosition } from '../forward/position.ts';
import { slotChoiceCounts } from '../forward/choice-counts.ts';
import { replacementSides } from '../forward/assignments.ts';
import { applyChoice } from '../forward/switches.ts';
import { perfCount } from '../perf-trace.ts';
import { copyOf } from '../sim-ask/copy.ts';
import type { StaticRuleset } from '../score/weights.ts';
import type { EvalLine, LineDie, LineRequest, LinesInput, LineStep, TreeLineStep } from '../types.ts';
import { battleFaintedFraction, leafValue } from './leaf.ts';
import { searchOptions } from './options.ts';

const REPLAY_SEED = '1,2,3,4';

/** One side's slot choices for the engine's choice string, aligned with the slots the simulator asks. */
export function slotChoicesOf(battle: Battle, side: 'p1' | 'p2', choice: string, label: string): (BranchSlotChoice | null)[] | null {
  const state = createBranchStateFromBattle(battle as unknown as SimBattle, [], {});
  const actives = side === 'p1' ? state.p1ActiveSlots : state.p2ActiveSlots;
  if (choice === 'wait') return actives.map(() => null);
  const forced = side === 'p1' ? state.p1ForceSwitches : state.p2ForceSwitches;
  const mask = requiredChoicesForActiveSlots(actives.map(active => (active ? { fainted: active.fainted, commanding: active.commanding } : null)), forced);
  return evalChoiceToSlotChoices(
    choice, side === 'p1' ? state.p1MovesBySlot : state.p2MovesBySlot, side === 'p1' ? state.p1SwitchesBySlot : state.p2SwitchesBySlot, label, mask,
  );
}

/** Puts each die on its holder's slot choice; a holderless die goes on its side's first choice, else the other's. */
export function withDice(p1: (BranchSlotChoice | null)[], p2: (BranchSlotChoice | null)[], dice: readonly ForcedDie[]): void {
  for (const die of dice) {
    const own = die.name.slot[1] === '1' ? p1 : p2;
    const lists = [own, own === p1 ? p2 : p1];
    const index = die.name.slot[2] === 'b' ? 1 : 0;
    const place = own[index] ? { list: own, at: index } : lists.map(list => ({ list, at: list.findIndex(choice => choice !== null) })).find(found => found.at >= 0);
    const held = place?.list[place.at];
    if (place && held) place.list[place.at] = { ...held, dice: [...(held.dice ?? []), die] };
  }
}

interface Replay { steps: LineStep[]; unforced: Set<string>; cut?: string; battle: Battle; turns: number }

const labelOf = (line: TreeLineStep, side: 'p1' | 'p2'): string => (side === 'p1' ? line.p1 : line.p2);

interface Resolved { o1: ChoiceOption; o2: ChoiceOption; s1: (BranchSlotChoice | null)[]; s2: (BranchSlotChoice | null)[]; only: { p1: number[]; p2: number[] } }

const onlyChoiceSlots = (position: SimPosition, side: 'p1' | 'p2', chosen: ChoiceOption): number[] =>
  chosen.choice === 'wait' ? [] : slotChoiceCounts(position, side).flatMap((count, slot) => (count === 1 ? [slot] : []));

function resolveStep(root: SimPosition, battle: Battle, index: number, wanted: TreeLineStep, input: LinesInput): Resolved | string {
  const position = index === 0 ? root : toPosition(copyOf(battle));
  const options = (side: 'p1' | 'p2') => searchOptions(position, side, {
    tera: input.tera ?? true, keep: index === 0 ? input.keepPlayed?.[side === 'p1' ? 'p1Slots' : 'p2Slots'] : undefined, sleepClause: input.sleepClause,
    played: index === 0 ? input.keepPlayed : undefined, root: index === 0,
  }).find(option => option.label === labelOf(wanted, side));
  const o1 = options('p1');
  const o2 = options('p2');
  if (!o1 || !o2) return `step ${index + 1}: ${!o1 ? `p1 ${wanted.p1}` : `p2 ${wanted.p2}`} is not legal after the likeliest dice`;
  const s1 = slotChoicesOf(battle, 'p1', o1.choice, o1.label);
  const s2 = slotChoicesOf(battle, 'p2', o2.choice, o2.label);
  const only = { p1: onlyChoiceSlots(position, 'p1', o1), p2: onlyChoiceSlots(position, 'p2', o2) };
  return s1 && s2 ? { o1, o2, s1, s2, only } : `step ${index + 1}: the choices do not map onto the slots`;
}

function replayDonor(root: SimPosition, donor: readonly TreeLineStep[], input: LinesInput): Replay {
  let battle = forkBattle(root, REPLAY_SEED);
  const out: Replay = { steps: [], unforced: new Set(), battle, turns: 0 };
  for (const [index, wanted] of donor.entries()) {
    if (battle.ended) break;
    const resolved = resolveStep(root, battle, index, wanted, input);
    if (typeof resolved === 'string') {
      out.cut = resolved;
      break;
    }
    const { o1, o2, s1, s2, only } = resolved;
    const replacement = battle.requestState === 'switch' ? replacementSides(o1.choice, o2.choice) : undefined;
    const play = (b: Battle): void => {
      perfCount('lines-sim-turns');
      applyChoice(b, 'p1', o1.choice);
      applyChoice(b, 'p2', o2.choice);
    };
    let turn;
    try {
      turn = playLikeliestTurn(battle, play);
    } catch (error) {
      out.cut = `step ${index + 1}: ${String((error as Error)?.message ?? error).slice(0, 120)}`;
      break;
    }
    const kept = turn.dice.filter(entry => entry.chance !== 1);
    const forced = kept.map(entry => entry.die);
    const dice = kept.map((entry, at) => lineDie(battle, play, forced, entry, at));
    withDice(s1, s2, forced);
    out.steps.push({
      p1: { choice: o1.choice, label: o1.label, slots: s1, ...(only.p1.length > 0 ? { onlyChoice: only.p1 } : {}) },
      p2: { choice: o2.choice, label: o2.label, slots: s2, ...(only.p2.length > 0 ? { onlyChoice: only.p2 } : {}) },
      ...(replacement ? { replacement } : {}),
      dice,
    });
    for (const kind of turn.unforced) out.unforced.add(kind);
    for (const word of seedWords(turn)) out.unforced.add(word);
    out.turns += 1;
    battle = turn.battle;
  }
  out.battle = battle;
  return out;
}

/** One die as the line shows it: chance, whether it earns a chip, and for a roll whether it decides a knock-out. */
export function lineDie(battle: Battle, play: (b: Battle) => void, forced: readonly ForcedDie[], entry: LikeliestDie, at: number): LineDie {
  const decides = entry.die.name.kind === 'damage-roll' ? rollDecides(battle, play, forced, at) : null;
  const chance = decides ? decides.chance : entry.chance;
  return {
    die: entry.die,
    ...(chance === undefined ? {} : { chance }),
    shown: chipShown(entry.die, chance, decides !== null),
    ...(decides ? { ko: { rolls: decides.rolls, of: decides.of } } : {}),
  };
}

function awaitsOf(battle: Battle): 'p1' | 'p2' | 'both' | undefined {
  if (battle.ended) return undefined;
  const asked = battle.sides.map(side => side.requestState === 'switch');
  return asked[0] && asked[1] ? 'both' : asked[0] ? 'p1' : asked[1] ? 'p2' : undefined;
}

function lineOf(request: LineRequest, replay: Replay, perspective: 1 | -1, matchupCache: MatchupCache): EvalLine {
  const first = replay.steps[0];
  const own = request.side === 'p1' ? first.p1 : first.p2;
  const awaits = awaitsOf(replay.battle);
  return {
    side: request.side,
    label: request.label,
    choice: own.choice,
    for: request.for,
    steps: replay.steps,
    end: perspective * leafValue(replay.battle, matchupCache),
    endFainted: battleFaintedFraction(replay.battle),
    visits: request.visits,
    ...(request.versus ? { versus: request.versus } : {}),
    ...(replay.cut ? { cut: replay.cut } : {}),
    ...(awaits ? { awaits } : {}),
    ...(replay.unforced.size > 0 ? { unforced: [...replay.unforced] } : {}),
  };
}

/** The lines of a search: per request the first donor that replays whole, else the one that kept most. */
export function playLines(serializedBattle: string, ruleset: StaticRuleset, input: LinesInput): EvalLine[] {
  const root = createRootPosition(serializedBattle, ruleset);
  if (positionBattle(root).ended) return [];
  const matchupCache = createMatchupCache(ruleset);
  const lines: EvalLine[] = [];
  for (const request of input.requests) {
    let best: Replay | null = null;
    for (const donor of request.donors) {
      const replay = replayDonor(root, donor, input);
      perfCount('lines-turns', replay.turns);
      if (replay.steps.length === 0) continue;
      if (!best || replay.steps.length > best.steps.length) best = replay;
      if (!replay.cut) break;
    }
    if (best) lines.push(lineOf(request, best, request.side === 'p1' ? 1 : -1, matchupCache));
  }
  return lines;
}

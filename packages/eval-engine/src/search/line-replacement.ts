import type { Battle } from '@pkmn/sim';
import { createMatchupCache, type MatchupCache } from '../eval-function.ts';
import { advancePosition, createRootPosition, type ChoiceOption, type SimPosition } from '../forward-model.ts';
import { toPosition } from '../forward/position.ts';
import { isReviving } from '../forward/request-reviving.ts';
import { mctsSearch } from '../mcts.ts';
import { rankFromMatrix, toResult } from '../rank.ts';
import type { StaticRuleset } from '../score/weights.ts';
import { copyOf } from '../sim-ask/copy.ts';
import type { EvalResult, EvalSettings, LinesInput } from '../types.ts';
import { autoTurnSettings } from './budget.ts';
import { battleFaintedFraction, leafValue } from './leaf.ts';
import { searchOptions } from './options.ts';

const TREE_ITERATIONS = 300;
const TURN_SEED = '1,2,3,4';

export type TurnScore = (serialized: string, settings: EvalSettings, matchupCache: MatchupCache) => number;

export interface ReplacementPick { position: SimPosition; p1: ChoiceOption; p2: ChoiceOption }

export type ReplacementPicker = (battle: Battle, input: Pick<LinesInput, 'tera' | 'sleepClause'>) => ReplacementPick | null;

type Options = Record<'p1' | 'p2', ChoiceOption[]>;

// Two empty slots and one body left: the branch layer sends it into the first slot (`fillableForcedSlots`).
const playable = (options: ChoiceOption[]): ChoiceOption[] => options.filter(option => !option.choice.startsWith('pass'));

function matrixPick(battle: Battle, serialized: string, options: Options, settings: EvalSettings, score: TurnScore, matchupCache: MatchupCache): EvalResult {
  const root = createRootPosition(serialized, settings.ruleset);
  const { p1: p1Options, p2: p2Options } = options;
  const values = p1Options.map(own => p2Options.map(other =>
    score(advancePosition(root, own.choice, other.choice, TURN_SEED).serialized, settings, matchupCache)));
  const ended = values.map(row => row.map(() => false));
  return toResult(rankFromMatrix({ p1Options, p2Options, values, ended }, leafValue(battle, matchupCache)), 1);
}

/** The short form of the search Auto runs on a replacement board; answers a board once. Null for a revive. */
export function replacementPicker(ruleset: StaticRuleset, score: TurnScore): ReplacementPicker {
  const matchupCache = createMatchupCache(ruleset);
  const answers = new Map<string, { p1?: string; p2?: string }>();
  const search = (battle: Battle, serialized: string, options: Options, input: Pick<LinesInput, 'tera' | 'sleepClause'>) => {
    const { mode } = autoTurnSettings(battleFaintedFraction(battle), battle.gameType === 'doubles');
    const settings: EvalSettings = { depth: 1, samples: 1, mode, tera: input.tera, sleepClause: input.sleepClause, ruleset, prove: false };
    const { perSide } = mode === 'mcts'
      ? mctsSearch(serialized, settings, undefined, TREE_ITERATIONS)
      : matrixPick(battle, serialized, options, settings, score, matchupCache);
    return { p1: perSide.p1[0]?.choice, p2: perSide.p2[0]?.choice };
  };
  return (battle, input) => {
    if (battle.sides.some(isReviving)) return null;
    const copy = copyOf(battle);
    copy.prng = battle.prng.clone();
    const position = toPosition(copy);
    const base = { tera: input.tera ?? true, sleepClause: input.sleepClause };
    const options: Options = { p1: playable(searchOptions(position, 'p1', base)), p2: playable(searchOptions(position, 'p2', base)) };
    if (options.p1.length === 1 && options.p2.length === 1) return { position, p1: options.p1[0], p2: options.p2[0] };
    const { serialized } = position;
    const answer = answers.get(serialized) ?? search(battle, serialized, options, input);
    answers.set(serialized, answer);
    const [p1, p2] = (['p1', 'p2'] as const).map(side =>
      (options[side].length === 1 ? options[side][0] : options[side].find(option => option.choice === answer[side])));
    return p1 && p2 ? { position, p1, p2 } : null;
  };
}

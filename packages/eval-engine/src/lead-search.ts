import { matchLeadOption, type LeadEvalData } from './leads.ts';
import type { OrchestratorCallbacks, SearchExecutor } from './orchestrator.ts';
import { rankFromMatrix, toResult, type Ranked } from './rank.ts';
import { attachRootPayload } from './search/root-payload.ts';
import type { EvalChoiceOption, EvalChoicesInfo, EvalResult, EvalSettings, RankedChoice } from './types.ts';

type Side = 'p1' | 'p2';
type Options = Record<Side, EvalChoiceOption[]>;
type OnCells = (completed: number) => void;

/** The leads a side gets turn 1 played for when Team Preview leaves it more; the led one comes on top. */
export const LEADS_PLAYED = 6;

async function solveLeads(
  executor: SearchExecutor, { p1, p2 }: Options, rootValue: number, job: { deepen?: EvalSettings; plain?: true; everyAction?: true }, onCells: OnCells,
): Promise<Ranked> {
  const jobs = p1.flatMap((first, i) => p2.map((second, j) => ({ i, j, p1Choice: first.choice, p2Choice: second.choice, samples: 1, ...job })));
  const values = p1.map(() => p2.map(() => 0));
  const ended = p1.map(() => p2.map(() => false));
  for (const cell of await executor.evalCells(jobs, onCells)) {
    values[cell.i][cell.j] = cell.value;
    ended[cell.i][cell.j] = cell.ended;
  }
  return rankFromMatrix({ p1Options: p1, p2Options: p2, values, ended }, rootValue);
}

function leadsToPlay(options: EvalChoiceOption[], quick: RankedChoice[], led: string[] | null): EvalChoiceOption[] {
  if (options.length <= LEADS_PLAYED) return options;
  const chosen = new Set(quick.slice(0, LEADS_PLAYED).map(row => row.choice));
  const own = matchLeadOption(quick, led);
  if (own) chosen.add(own.choice);
  return options.filter(option => chosen.has(option.choice));
}

function playedResult(info: EvalChoicesInfo, played: Ranked, quick: Ranked | null): EvalResult {
  const result = toResult(played, 2);
  if (quick) {
    for (const side of ['p1', 'p2'] as const) {
      const chosen = new Set(result.perSide[side].map(row => row.choice));
      const rest = quick[side].filter(row => !chosen.has(row.choice)).map((row): RankedChoice => ({ ...row, quickLook: true }));
      result.perSide[side] = [...result.perSide[side], ...rest];
    }
  }
  attachRootPayload(result, { diagnostics: [], koOddsMaps: null, unanswered: info.unanswered });
  return { ...result, leadsPlayed: true };
}

/** The Team Preview search: a cell of two leads plays turn 1 with every action; rows past the cut say `quickLook`. */
export async function searchLeads(
  executor: SearchExecutor, settings: EvalSettings, led: LeadEvalData['played'], callbacks?: OrchestratorCallbacks,
): Promise<EvalResult> {
  const { tera = true, sleepClause, ruleset } = settings;
  const info = await executor.choices(tera, undefined, sleepClause);
  if (info.rootEnded) return { score: info.rootValue, interval: 0, depthCompleted: 1, perSide: { p1: [], p2: [] } };
  const { p1, p2, rootValue } = info;
  const wide = Math.max(p1.length, p2.length) > LEADS_PLAYED;
  const quick = wide ? await solveLeads(executor, { p1, p2 }, rootValue, {}, () => undefined) : null;
  if (quick && callbacks?.shouldStop?.()) return toResult(quick, 1);
  const chosen = quick ? { p1: leadsToPlay(p1, quick.p1, led.p1), p2: leadsToPlay(p2, quick.p2, led.p2) } : { p1, p2 };
  const deepen: EvalSettings = { depth: 1, samples: 1, mode: 'matrix', prove: false, tera, sleepClause, ruleset };
  const total = Math.max(1, chosen.p1.length * chosen.p2.length);
  const played = await solveLeads(executor, chosen, rootValue, { plain: true, deepen, everyAction: true }, done => callbacks?.onProgress?.({ done, total, depth: 1 }));
  return playedResult(info, played, quick);
}

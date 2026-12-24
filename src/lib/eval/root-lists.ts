import type { EvalSettings, EvalWorkerRequest, EvalWorkerResponse, SearchExecutor, StaticRuleset } from '@fulllifegames/eval-engine';

/** A worker message without the id the pool gives it. */
export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

type RootList = NonNullable<EvalSettings['rootList']>;
type Ask = (request: DistributiveOmit<EvalWorkerRequest, 'id'>) => Promise<EvalWorkerResponse>;

/** The part of a pooled executor that makes the root's lists: `ask` takes any free worker. */
export function pooledLists(
  serializedBattle: string, ruleset: StaticRuleset, ask: Ask,
): Pick<SearchExecutor, 'choices' | 'rootPools' | 'rootList'> {
  const doubles = serializedBattle.includes('"gameType":"doubles"');
  const listOf = async (request: Parameters<Ask>[0]): Promise<RootList | null> => {
    const response = await ask(request);
    if (response.type !== 'rootListResult') throw new Error('unexpected worker response');
    return response.list;
  };
  return {
    choices: async (tera, keepPlayed, sleepClause, order) => {
      const response = await ask({ type: 'choices', serializedBattle, tera, keepPlayed, sleepClause, order, ruleset });
      if (response.type !== 'choicesResult') throw new Error('unexpected worker response');
      return response.info;
    },
    rootPools: async (tera, keepPlayed, sleepClause) =>
      (doubles ? listOf({ type: 'rootpools', serializedBattle, tera, keepPlayed, sleepClause, ruleset }) : null),
    rootList: async (settings, order) => (doubles ? listOf({ type: 'rootlist', serializedBattle, settings, order, ruleset }) : null),
  };
}

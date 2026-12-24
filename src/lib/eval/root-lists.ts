import type { EvalChoicesInfo, EvalSettings, EvalWorkerRequest, EvalWorkerResponse, SearchExecutor, StaticRuleset } from '@fulllifegames/eval-engine';

const KEPT = 64;

type RootList = NonNullable<EvalSettings['rootList']>;
type ListSettings = Pick<EvalSettings, 'tera' | 'keepPlayed' | 'sleepClause' | 'ruleset'>;

const keyOf = (serializedBattle: string, { tera = true, keepPlayed, sleepClause, ruleset }: ListSettings): string =>
  `${JSON.stringify([tera, keepPlayed, sleepClause, ruleset])}|${serializedBattle}`;

/** The root lists a sweep's sketch pass made, for the tree search of the same turn: the newest 64. */
export class RootLists {
  private readonly lists = new Map<string, RootList>();

  keep(serializedBattle: string, settings: ListSettings, { p1, p2 }: Pick<EvalChoicesInfo, 'p1' | 'p2'>): void {
    if (!p1 || !p2) return;
    if (this.lists.size >= KEPT) this.lists.delete(this.lists.keys().next().value!);
    this.lists.set(keyOf(serializedBattle, settings), { p1: p1.map(option => option.choice), p2: p2.map(option => option.choice) });
  }

  find(serializedBattle: string, settings: ListSettings): RootList | undefined {
    return this.lists.get(keyOf(serializedBattle, settings));
  }
}

/** A worker message without the id the pool gives it. */
export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

type Ask = (request: DistributiveOmit<EvalWorkerRequest, 'id'>) => Promise<EvalWorkerResponse>;

/** The part of a pooled executor that makes the root's lists: `ask` takes any free worker. */
export function pooledLists(
  serializedBattle: string, ruleset: StaticRuleset, lists: RootLists, ask: Ask,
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
      lists.keep(serializedBattle, { tera, keepPlayed, sleepClause, ruleset }, response.info);
      return response.info;
    },
    rootPools: async (tera, keepPlayed, sleepClause) =>
      (doubles ? listOf({ type: 'rootpools', serializedBattle, tera, keepPlayed, sleepClause, ruleset }) : null),
    rootList: async (settings, order) => {
      if (!doubles) return null;
      const made = lists.find(serializedBattle, { ...settings, ruleset });
      return made ?? listOf({ type: 'rootlist', serializedBattle, settings, order: await order(), ruleset });
    },
  };
}

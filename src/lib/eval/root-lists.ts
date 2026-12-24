import type { EvalChoicesInfo, EvalSettings } from '@fulllifegames/eval-engine';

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

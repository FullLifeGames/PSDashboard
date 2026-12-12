import { Dex } from '@pkmn/sim';
import { Dex as DataDex } from '@pkmn/dex';
import type { CalcGeneration } from './calc-gen.ts';
import { CHAMPIONS_MOD, isChampionsFormat } from './champions-format.ts';
import { genNumOf, toId } from './ids.ts';

// The one place that reads the simulator's global Dex (Gen 9, no Champions mod); `dex/no-global-dex-read` holds it.

/** The Dex of one generation or mod: the type of `Dex.forGen(gen)`, which the registered Champions Dex shares. */
export type RulesDex = ReturnType<typeof Dex.forGen>;

/** The mod a game plays under: the id of its registered Champions mod (`champions`, `championsregmb`), or none. */
export type RulesMod = string | undefined;

/** What decides the Dex of a game: its generation and mod (an inferrer state, a legality context). */
export interface GameRules { gen: number; mod: RulesMod }

const NEWEST_GEN = 9;

const NOT_REGISTERED = 'The Pokémon Champions mod is not registered on the simulator: await loadSimMods(format) (eval-engine) or register @pkmn/mods/champions before a Champions game is read';

const championsMods = new Map<string, boolean>();

/** Whether `mod` is the Champions mod or a regulation mod that inherits it (the simulator's `parentMod` chain). */
export function isChampionsMod(mod: string | undefined): boolean {
  if (!mod) return false;
  let known = championsMods.get(mod);
  if (known === undefined) {
    known = false;
    for (let id: string | undefined = mod; id; id = Dex.dexes[id]?.parentMod) if (id === CHAMPIONS_MOD) known = true;
    if (known || Dex.dexes[mod]) championsMods.set(mod, known);
  }
  return known;
}

/** The Dex a game plays by: the Dex of its Champions mod, else generation `gen` clamped to 1..9. */
export function rulesDex(gen: number, mod?: string): RulesDex {
  if (mod || gen === 0) {
    const champions = Dex.dexes[mod || CHAMPIONS_MOD] as RulesDex | undefined;
    // The hosts await `loadSimMods` before a Champions game; throwing beats a silent answer from Scarlet/Violet.
    if (!champions) throw new Error(NOT_REGISTERED);
    return champions;
  }
  return Dex.forGen(Math.min(NEWEST_GEN, Math.max(1, gen)));
}

const REPLAY_NUMBER = /-\d[\da-z-]*$/i;

/** The mod of a format id or tier name: a registered Champions format reads its own, any other `champions`. */
export function calcModOf(format: string): string | undefined {
  if (!isChampionsFormat(format)) return undefined;
  if (!Dex.dexes[CHAMPIONS_MOD]) throw new Error(NOT_REGISTERED);
  const registered = Dex.formats.get(toId(format.split('@@@')[0].replace(REPLAY_NUMBER, '')));
  return registered.exists && isChampionsMod(registered.mod) ? registered.mod : CHAMPIONS_MOD;
}

/** The generation and mod a log names: its `|gen|` line (9 without one) and its `|tier|` line. */
export function logRules(log: string): GameRules {
  const gen = Number(/^\|gen\|(\d+)/m.exec(log)?.[1]) || NEWEST_GEN;
  return { gen, mod: calcModOf(/^\|tier\|(.*)$/m.exec(log)?.[1] ?? '') };
}

/** The generation and mod of a format: an id ('gen9championsou'), a replay or branch format, or a logged tier name. */
export function formatRules(format: string): GameRules {
  return { gen: genNumOf(toId(format)), mod: calcModOf(format) };
}

/** The Dex of the first format in the list that names one ('' reads as Generation 9). */
export const dexOfSources = (...formats: (string | undefined)[]): RulesDex => dexOf(formatRules(formats.find(format => !!format) ?? ''));

/** The Dex of the game these rules name: `rulesDex(rules.gen, rules.mod)`. */
export const dexOf = (rules: GameRules): RulesDex => rulesDex(rules.gen, rules.mod);

/** The Dex of a calculator generation: generation 0 reads the Champions Dex, the others their own. */
export const dexOfCalc = (calc: CalcGeneration): RulesDex => rulesDex(calc.num as number);

/** The data-only Dex @pkmn/data's Generations is built on; simulator handlers make the client miss an item's effect. */
export function dataDex(): typeof DataDex {
  return DataDex;
}

/** The simulator's format registry; the hosts register formats, the Champions formats with the mod. */
export function simFormats(): typeof Dex.formats {
  return Dex.formats;
}

/** The Dex of a format object's own mod, as the simulator's Battle constructor builds the rule table from. */
export function dexOfFormat(format: Parameters<typeof Dex.forFormat>[0]): RulesDex {
  return Dex.forFormat(format);
}

/** The data a mod registers (`Dex.mod`'s second argument). */
export type RulesModData = NonNullable<Parameters<typeof Dex.mod>[1]>;
/** The format list a mod registers (`Dex.formats.extend`'s argument). */
export type RulesModFormats = Parameters<typeof Dex.formats.extend>[0];

const derived = new Set<string>();

function deriveCustomGames(mod: string, own: RulesModFormats): RulesModFormats {
  const parent = Dex.dexes[mod]?.parentMod;
  if (!parent || own.some(format => 'name' in format && toId(format.name).endsWith('customgame'))) return [];
  return Dex.formats.all().filter(format => format.mod === parent && format.id.endsWith('customgame')).map(format => {
    const name = format.name.replace(/^(\[Gen \d+ )[^\]]*\]/, `$1${mod}]`);
    derived.add(toId(name));
    return { name, mod, gameType: format.gameType, debug: format.debug, searchShow: format.searchShow, battle: format.battle, ruleset: [...format.baseRuleset] };
  });
}

/** Whether a format id is a Custom Game derived for a regulation mod (the library lists none; New game hides it). */
export const isDerivedCustomGame = (formatId: string): boolean => derived.has(formatId);

/** The id of the Custom Game a twin or a branch battle plays on: `dex`'s generation and, for Champions, mod. */
export function customGameOf(dex: RulesDex, doubles = false): string {
  if (!isChampionsMod(dex.currentMod)) return `gen${dex.gen}${doubles ? 'doubles' : ''}customgame`;
  const format = Dex.formats.all().find(entry => entry.mod === dex.currentMod && entry.id.endsWith('customgame') && (entry.gameType === 'doubles') === doubles);
  return format?.id ?? `gen${dex.gen}${dex.currentMod}${doubles ? 'doubles' : ''}customgame`;
}

// The one place that writes the global Dex; once per mod and process (a second registration throws "duplicate ID").
/** Registers a Champions mod (its Dex and its formats), a regulation mod after its parent, on the simulator. */
export function registerChampionsDex(data: RulesModData, formats: RulesModFormats, mod: string = CHAMPIONS_MOD): void {
  Dex.mod(mod, data);
  Dex.formats.extend([...formats, ...deriveCustomGames(mod, formats)]);
}

/** The stat ids in the simulator's order (hp, atk, def, spa, spd, spe): the same in every generation and mod. */
export function statIds(): ReturnType<typeof Dex.stats.ids> {
  return Dex.stats.ids();
}

import dexTables from './data/dex-tables.json' with { type: 'json' };
import ruleLists from './data/rules.json' with { type: 'json' };

/** Tables built from the Dex: test/dex-tables.spec.ts rebuilds them and compares. */
export interface DexTables {
  /** Z-move name -> the Z-Crystal it needs. */
  zMoveCrystals: Record<string, string>;
  /** Status move -> the Z-Crystal of its type, which its "Z-" form needs. */
  zStatusCrystals: Record<string, string>;
  /** Mega and Primal forme -> the item it needs. */
  formeItems: Record<string, string>;
  /** Battle formes whose abilities differ from the forme before: an ability shown afterwards is the forme's. */
  abilityChangingFormes: string[];
  /** Species -> the name a log shows for one of its abilities -> the Dex name ("As One" -> "As One (Spectrier)"). */
  speciesAbilityNames: Record<string, Record<string, string>>;
  /** Species whose own name holds a hyphen, so they are no forme of the name before it ("Porygon-Z"). */
  hyphenatedSpecies: string[];
  /** Packed names of a `|showteam|` line that splitting at capitals does not restore ("HeavyDutyBoots"). */
  packedMoves: Record<string, string>;
  packedItems: Record<string, string>;
  packedAbilities: Record<string, string>;
}

type RuleFile = typeof ruleLists;
/** A list of effects one reading rule knows by name: test/rules.spec.ts holds every list. */
export type ListRule = { [Name in keyof RuleFile]: RuleFile[Name] extends string[] ? Name : never }[keyof RuleFile];

export const DEX: DexTables = dexTables;
export const RULES = ruleLists;

export const HYPHENATED = new Set(DEX.hyphenatedSpecies);
export const ABILITY_CHANGING_FORMES = new Set(DEX.abilityChangingFormes);
export const rule = (name: ListRule): ReadonlySet<string> => new Set(RULES[name]);

/** Ability -> the abilities it announces as its own parts ("As One" announces "Unnerve"). */
export const ANNOUNCEMENTS: Readonly<Record<string, readonly string[] | undefined>> = RULES.abilityAnnouncements;

import type { ActiveMove, Battle, PokemonSet } from '@pkmn/sim';
import { customGameOf, type RulesDex } from '../rules-dex.ts';
import { toId } from '../ids.ts';
import { twinBattle } from './twin.ts';

/** One body of a scene: the species and the ability the twin gives it ('' leaves it inert). */
export interface SceneBody { species: string; ability: string; item?: string; types?: string[]; volatiles?: string[] }

export interface SceneEffect { kind: 'volatile' | 'status' | 'boost' | 'hit' | 'weather'; id: string; stat?: string }

/** A logged hit: the body's HP before and after it, the sign of its effectiveness line (0: no line, null: not read). */
export interface Blow { full: boolean; lethal: boolean; typeMod: number | null }

export interface EffectScene {
  target: SceneBody;
  partner?: SceneBody;
  source: SceneBody;
  effect: SceneEffect;
  route: 'primary' | 'secondary' | 'ability' | 'weather';
  fromAlly?: boolean;
  move?: string;
  ability?: string;
  /** A Dex weather id, '' for none. */
  weather?: string;
  /** A terrain id, or a pseudo-weather (Gravity, Magic Room): a hit is played under it. */
  terrain?: string;
  fields?: string[];
  blow?: Blow;
}

const body = (entry: SceneBody, moves: string[]): PokemonSet => ({
  name: entry.species, species: entry.species, item: entry.item ?? '', ability: entry.ability, moves, nature: 'Hardy', gender: '', level: 100,
  evs: { hp: 4, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 }, ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 },
});

// eslint-disable-next-line names/no-new-dex-name -- the twin's warm-up move: any move that does nothing (blocked-effects-sweep.spec.ts plays the same scenes through whole battles)
const NO_MOVE = 'splash';

const moveOf = (dex: RulesDex, scene: EffectScene) => dex.moves.get(scene.move ?? NO_MOVE);

const isPlayed = (dex: RulesDex, { effect, route, move }: EffectScene): boolean =>
  effect.kind === 'hit' || effect.kind === 'weather' || (route === 'primary' && !!move && dex.moves.get(move).category === 'Status');

function twinOf(dex: RulesDex, scene: EffectScene): Battle {
  const doubles = !!scene.partner;
  const source = body(scene.source, [isPlayed(dex, scene) ? scene.move ?? NO_MOVE : NO_MOVE]);
  const filler = body({ species: scene.source.species, ability: '' }, [NO_MOVE]);
  // Sucker Punch and its kin land only on a body about to attack.
  const target = body(scene.target, [scene.blow && !doubles ? moveOf(dex, scene).id : NO_MOVE]);
  const p1 = scene.fromAlly ? [filler, filler] : [source, filler];
  const p2 = [target, ...(scene.fromAlly ? [source] : scene.partner ? [body(scene.partner, [NO_MOVE])] : [])];
  return twinBattle(customGameOf(dex, doubles), { p1: { name: 'Source', team: doubles ? p1 : p1.slice(0, 1) }, p2: { name: 'Target', team: p2 } });
}

function secondaryOf(effect: SceneEffect): Record<string, unknown> {
  if (effect.kind === 'volatile') return { chance: 100, volatileStatus: effect.id };
  if (effect.kind === 'status') return { chance: 100, status: effect.id };
  return { chance: 100, boosts: { [effect.stat ?? 'atk']: -1 } };
}

function reaches(battle: Battle, scene: EffectScene, move: ActiveMove | null): boolean {
  if (scene.route !== 'secondary') return true;
  const [source, target] = [battle.p1.active[0], battle.p2.active[0]];
  return (battle.runEvent('ModifySecondaries', target, source, move, [secondaryOf(scene.effect)]) as unknown[]).length > 0;
}

function play(dex: RulesDex, scene: EffectScene): boolean {
  if (isPlayed(dex, scene)) return landsInTurn(dex, scene);
  const battle = twinOf(dex, scene);
  const source = battle.p1.active[0];
  const target = battle.p2.active[0];
  const move = scene.route === 'ability' ? null : battle.dex.getActiveMove(scene.move ?? NO_MOVE);
  battle.activePokemon = source;
  battle.activeMove = move;
  if (scene.weather) battle.field.setWeather(scene.weather, source);
  giveTargetState(battle, scene);
  // ModifyMove first: Mold Breaker kin set `ignoreAbility` there, which `suppressingAbility` then reads.
  if (move) battle.runEvent('ModifyMove', source, target, move, move);
  if (!reaches(battle, scene, move)) return false;
  const { kind, id, stat } = scene.effect;
  if (kind === 'volatile') return !!target.addVolatile(id, source, move);
  if (kind === 'status') return !!target.trySetStatus(id, source, move);
  const cause = move ?? battle.dex.abilities.get(scene.ability ?? '');
  // A drop lands when the log prints it: Contrary makes it a rise, Defiant answers only after a landed drop.
  const mark = battle.log.length;
  battle.boost({ [stat ?? 'atk']: -1 }, target, source, cause as never);
  return battle.log.slice(mark).some(line => line.startsWith('|-unboost|p2a: ') && line.split('|')[3] === (stat ?? 'atk'));
}

function aimOf(battle: Battle, scene: EffectScene): string {
  const target = moveOf(battle.dex, scene).target;
  if (!scene.partner || !battle.actions.targetTypeChoices(target)) return '';
  if (scene.fromAlly) return ' -1';
  return target.startsWith('adjacentAlly') ? '' : ' 1';
}

// A field the twin refuses to start is a scene it cannot play: the caller then rules nothing out.
function standUnderField(battle: Battle, scene: EffectScene) {
  const source = battle.p1.active[0];
  if (scene.weather) battle.field.setWeather(scene.weather, source);
  if (scene.terrain) battle.field.setTerrain(scene.terrain, source);
  for (const id of scene.fields ?? []) battle.field.addPseudoWeather(id, source);
  const standing = (scene.weather ? battle.field.weather === scene.weather : true) && (scene.terrain ? battle.field.isTerrain(scene.terrain) : true)
    && (scene.fields ?? []).every(id => !!battle.field.pseudoWeather[id]);
  if (!standing) throw new Error('the twin cannot stand under the field of the scene');
}

function giveTargetState(battle: Battle, scene: EffectScene) {
  const source = battle.p1.active[0];
  const target = battle.p2.active[0];
  if (scene.target.types?.length) target.setType(scene.target.types as never);
  for (const id of scene.target.volatiles ?? []) {
    if (!battle.dex.conditions.get(id).exists) continue;
    if (!target.addVolatile(id, source) && !target.volatiles[id]) throw new Error(`the twin cannot give ${id}`);
  }
}

const EFFECT_LINE: Record<SceneEffect['kind'], string> = { hit: '-damage', weather: '-damage', status: '-status', boost: '-unboost', volatile: '-start' };

function showsEffect({ kind, id, stat }: SceneEffect, line: string): boolean {
  if (!line.startsWith(`|${EFFECT_LINE[kind]}|p2a: `)) return false;
  const from = /\[from\] ([^|]*)/.exec(line)?.[1];
  if (kind === 'hit') return !from;
  if (kind === 'weather') return toId(from ?? '') === id;
  const named = line.split('|')[3];
  return kind === 'boost' ? named === stat : toId(named.replace(/^(move|ability|item): /, '')) === id;
}

function dealBlow(battle: Battle, { full, lethal }: Blow) {
  const target = battle.p2.active[0];
  if (!full) target.sethp(target.maxhp - 1);
  target.storedStats.spe = battle.field.pseudoWeather.trickroom ? 9999 : 1;
  // First in the event, so an item or ability that answers a knockout still speaks after it.
  battle.onEvent('Damage', battle.format, { priority: 1000 }, (_damage: number, hurt: unknown, _source: unknown, effect: { effectType?: string } | null) =>
    (hurt === target && effect?.effectType === 'Move' ? (lethal ? target.hp : 1) : undefined));
}

function landsAsLogged(lines: readonly string[], { lethal, typeMod }: Blow): boolean {
  const shows = (command: string) => lines.some(line => line.startsWith(`|${command}|p2a: `));
  const hits = lines.filter(line => showsEffect({ kind: 'hit', id: 'hit' }, line));
  const byItem = shows('-enditem') || lines.some(line => /^\|-activate\|p2a: [^|]*\|item: /.test(line));
  return hits.length > 0 && !byItem && hits.some(line => line.endsWith('|0 fnt')) === lethal &&
    (typeMod === null || (shows('-supereffective') === typeMod > 0 && shows('-resisted') === typeMod < 0));
}

function landsInTurn(dex: RulesDex, scene: EffectScene): boolean {
  const battle = twinOf(dex, scene);
  const doubles = !!scene.partner;
  standUnderField(battle, scene);
  const target = battle.p2.active[0];
  // Encore and Disable read a last move, whether the scene gives them or the target stands under them.
  if (scene.effect.kind === 'volatile' || scene.blow) target.moveUsed(battle.dex.getActiveMove(target.moveSlots[0].id));
  giveTargetState(battle, scene);
  battle.randomChance = () => true;
  if (scene.blow) dealBlow(battle, scene.blow);
  // The target does not act on the twin: Protean and Libero would change its type with the move it uses first.
  battle.onEvent('BeforeMove', battle.format, (pokemon: unknown) => (pokemon === target ? false : undefined));
  const mark = battle.log.length;
  const aim = aimOf(battle, scene);
  const wait = doubles ? 'move 1, move 1' : 'move 1';
  battle.makeChoices(scene.fromAlly || !doubles ? wait : `move 1${aim}, move 1`, scene.fromAlly ? `move 1, move 1${aim}` : wait);
  if (battle.log.some(line => line.startsWith('|-transform|'))) throw new Error('a transform plays another battle');
  const lines = battle.log.slice(mark);
  return scene.blow ? landsAsLogged(lines, scene.blow) : lines.some(line => showsEffect(scene.effect, line));
}

const memoByDex = new WeakMap<RulesDex, Map<string, boolean | null>>();

let plays = 0;
export const twinPlays = (): number => plays;

function remembered(dex: RulesDex, key: string, ask: () => boolean | null): boolean | null {
  const memo = memoByDex.get(dex) ?? new Map<string, boolean | null>();
  memoByDex.set(dex, memo);
  if (!memo.has(key)) memo.set(key, ask());
  return memo.get(key)!;
}

/** True when the simulator lets the effect land, false when a handler refuses it, null when the scene is unplayable. */
export function effectLands(dex: RulesDex, scene: EffectScene): boolean | null {
  return remembered(dex, JSON.stringify(scene), () => {
    plays++;
    try {
      return play(dex, scene);
    } catch {
      return null;
    }
  });
}

const ITEM_HANDLER = /^on(?:Ally|Foe|Any)?(TryHit|TryMove|TryBoost|TryAddVolatile|SetStatus|Immunity|ModifySecondaries|RedirectTarget)$/;
const guardsByDex = new WeakMap<RulesDex, { id: string; events: string[] }[]>();

function itemGuardsOf(dex: RulesDex) {
  let guards = guardsByDex.get(dex);
  if (!guards) {
    const known = dex.items.all().filter(item => item.exists && item.gen <= dex.gen && !item.isNonstandard);
    guards = known.map(item => ({ id: item.id as string, events: Object.keys(item).flatMap(key => ITEM_HANDLER.exec(key)?.[1] ?? []) })).filter(item => item.events.length > 0);
    guardsByDex.set(dex, guards);
  }
  return guards;
}

/** The legal items with a handler that could refuse the effect. */
export function guardItems(dex: RulesDex, { effect, route }: Pick<EffectScene, 'effect' | 'route'>): string[] {
  const runs = (event: string): boolean => (event === 'ModifySecondaries' ? route === 'secondary' : event !== 'TryBoost' || effect.kind === 'boost');
  return itemGuardsOf(dex).filter(item => item.events.some(runs)).map(item => item.id);
}

/** Whether an ability, item or condition draws moves to its holder. */
export const redirectsMoves = (effect: object): boolean => Object.keys(effect).some(key => /RedirectTarget$/.test(key));

// `Immunity` is left out: it runs for powder, statuses and weather damage, and no damaging move is a powder move.
// landed-hit-sweep.spec.ts holds the list to the Dex: no ability may refuse a hit with a handler outside it.
const HIT_HANDLER = /^on(Ally|Foe|Any|Source)?(TryHit|TryHitSide|TryMove|RedirectTarget|TryPrimaryHit|Damage|Effectiveness)(Priority|Order|SubOrder)?$/;
const FIELD_HANDLER = /^on(Weather|Terrain)Change(Priority|Order|SubOrder)?$/;

// Levitate is read inside `isGrounded`, no handler; a Surge starts a field on entry; Forecast and Mimicry change types.
function changesTheScene(dex: RulesDex, ability: string, reactsToField: boolean): boolean | null {
  try {
    // A grounded species that can hold the ability first: a Flying body shows no Levitate.
    const standard = dex.species.all().filter(entry => entry.exists && entry.gen <= dex.gen && !entry.battleOnly && !String(entry.isNonstandard ?? '').startsWith('Future'));
    const holders = standard.filter(entry => Object.values(entry.abilities).includes(ability));
    const species = (holders.find(entry => !entry.types.includes('Flying')) ?? holders[0] ?? standard.find(entry => !entry.types.includes('Flying'))!).name;
    const battle = twinBattle(customGameOf(dex), {
      p1: { name: 'Plain', team: [body({ species, ability: '' }, [NO_MOVE])] }, p2: { name: 'Holder', team: [body({ species, ability }, [NO_MOVE])] },
    });
    const plain = battle.p1.active[0];
    const holder = battle.p2.active[0];
    const field = battle.field;
    const typesOf = () => holder.getTypes().join('/');
    if (holder.isGrounded() !== plain.isGrounded() || typesOf() !== plain.getTypes().join('/')) return true;
    if (field.weather || field.terrain || Object.keys(field.pseudoWeather).length > 0) return true;
    if (!reactsToField) return false;
    const fields = [...Object.keys(dex.data.Conditions), ...dex.moves.all().map(move => move.terrain ?? '')].filter(Boolean);
    return [...new Set(fields)].map(id => dex.conditions.get(id)).some(condition => {
      if (condition.effectType === 'Weather') field.setWeather(condition.id, holder);
      else if (condition.effectType === 'Terrain') field.setTerrain(condition.id, holder);
      else return false;
      const changed = typesOf() !== plain.getTypes().join('/');
      field.clearWeather();
      field.clearTerrain();
      return changed;
    });
  } catch {
    return null;
  }
}

/** Whether an ability could have refused a hit; an unknown ability or an unplayable probe counts as a candidate. */
export function mayRefuseHit(dex: RulesDex, ability: string): boolean {
  const entry = dex.abilities.get(ability);
  if (!entry.exists) return true;
  return remembered(dex, `hitguard|${entry.id}`, () => {
    const keys = Object.keys(entry);
    return keys.some(key => HIT_HANDLER.test(key)) || changesTheScene(dex, entry.name, keys.some(key => FIELD_HANDLER.test(key))) !== false;
  }) !== false;
}

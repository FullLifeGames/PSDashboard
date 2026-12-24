import { toId } from '../ids.ts';
import { dexOf, type RulesDex } from '../rules-dex.ts';
import { effectLands, guardItems, mayRefuseHit, redirectsMoves, type Blow, type EffectScene, type SceneBody, type SceneEffect } from '../sim-ask/effect-refusal.ts';
import { clientPokemon } from './client-facts.ts';
import { illusionPossible, itemSuppressed, partyMayHideIllusion, possibleAbilities, unknownItemHolder } from './item-evidence.ts';
import { findPokemon, ruleOut, type InferrerState } from './inferrer-state.ts';
import { arg, fromEffect, hasKw, identOf, keyOf, type LogLine } from './log-line.ts';

// Design: EVALUATION.md "Rule-outs".

interface Hit { attacker: string; move: string }

export interface LandedHit extends Hit { target: string; blow: Blow }

export interface BlockedWatch {
  hitBy: Map<string, Hit[]>;
  announced: { ident: string; ability: string } | null;
  suppressed: Set<string>;
  weather: string;
  terrain: string;
  fields: Set<string>;
  /** Electrify or Ion Deluge stood this turn: the type of a move in the log is not the Dex move's. */
  typeShift: boolean;
}

let contradictionCount = 0;
export const blockedContradictions = (): number => contradictionCount;
let skipCount = 0;
export const blockedSkips = (): number => skipCount;

interface Cause { source: string; effect: SceneEffect; route: EffectScene['route']; move?: string; ability?: string }

interface Reading { target: string; causes: Cause[]; unsure?: boolean }

const BOUNDARIES = new Set(['move', 'switch', 'drag', 'turn', 'upkeep', 'cant', 'faint', 'replace']);

function watchOf(state: InferrerState): BlockedWatch {
  return (state.blockedWatch ??= { hitBy: new Map(), announced: null, suppressed: new Set(), weather: '', terrain: '', fields: new Set(), typeShift: false });
}

const SHIFT_LINES = new Set(['-singleturn', '-fieldactivate', '-fieldstart', '-sidestart', '-start', '-activate']);
const stripKind = (name: string): string => name.replace(/^(move|ability|item): /, '');

function changesMoveType(dex: RulesDex, name: string): boolean {
  const condition = name ? dex.conditions.get(stripKind(name)) : null;
  return !!condition?.exists && Object.keys(condition).some(key => /^on\w*ModifyType/.test(key));
}

function trackField(state: InferrerState, watch: BlockedWatch, line: LogLine) {
  const condition = dexOf(state).conditions.get(stripKind(arg(line, 1)));
  if (!condition.exists) return;
  const standing = line.cmd === '-fieldstart';
  if (condition.effectType === 'Terrain') watch.terrain = standing ? condition.id : '';
  else if (standing) watch.fields.add(condition.id);
  else watch.fields.delete(condition.id);
}

function trackAbilities(state: InferrerState, watch: BlockedWatch, line: LogLine) {
  if (line.cmd === '-weather') watch.weather = arg(line, 1) === 'none' ? '' : dexOf(state).conditions.get(arg(line, 1)).id;
  if (line.cmd === '-fieldstart' || line.cmd === '-fieldend') trackField(state, watch, line);
  if (SHIFT_LINES.has(line.cmd) && [arg(line, 1), arg(line, 2)].some(name => changesMoveType(dexOf(state), name))) watch.typeShift = true;
  if (line.cmd === 'turn') watch.typeShift = false;
  if (BOUNDARIES.has(line.cmd)) watch.announced = null;
  if (line.cmd === 'switch' || line.cmd === 'drag' || line.cmd === 'replace') watch.suppressed.delete(keyOf(arg(line, 1)));
  if (line.cmd === '-endability') watch.suppressed.add(keyOf(arg(line, 1)));
  if (line.cmd === '-ability' && line.raw.split('|')[4] === 'boost') watch.announced = { ident: arg(line, 1), ability: arg(line, 2) };
}

function track(state: InferrerState, watch: BlockedWatch, line: LogLine) {
  if (line.cmd === 'turn') watch.hitBy = new Map();
  trackAbilities(state, watch, line);
  const pending = state.pendingMove;
  if (line.cmd === '-damage' && !hasKw(line, 'from') && pending && keyOf(pending.attacker) !== keyOf(arg(line, 1))) {
    watch.hitBy.set(keyOf(arg(line, 1)), [...(watch.hitBy.get(keyOf(arg(line, 1))) ?? []), { attacker: pending.attacker, move: pending.moveName }]);
  }
}

function routesOf(dex: RulesDex, moveName: string, effect: SceneEffect): { route: 'primary' | 'secondary'; move: string }[] {
  const move = dex.moves.get(moveName);
  if (!move.exists) return [];
  const carries = (data: { volatileStatus?: string; status?: string; boosts?: Record<string, number> } | undefined): boolean => {
    if (!data) return false;
    if (effect.kind === 'volatile') return toId(data.volatileStatus ?? '') === effect.id;
    if (effect.kind === 'status') return toId(data.status ?? '') === effect.id;
    return (data.boosts?.[effect.stat ?? ''] ?? 0) < 0;
  };
  const found: { route: 'primary' | 'secondary'; move: string }[] = [];
  if (carries(move) && move.target !== 'self') found.push({ route: 'primary', move: move.id });
  if ([move.secondary, ...(move.secondaries ?? [])].some(secondary => carries(secondary ?? undefined))) found.push({ route: 'secondary', move: move.id });
  return found;
}

function effectOf(line: LogLine): SceneEffect | null {
  if (line.cmd === 'cant' && arg(line, 2) === 'flinch') return { kind: 'volatile', id: 'flinch' };
  if (line.cmd === '-unboost') return { kind: 'boost', id: 'drop', stat: arg(line, 2) };
  if (line.cmd === '-status') return { kind: 'status', id: toId(arg(line, 2)) };
  if (line.cmd === '-damage' && !hasKw(line, 'from')) return { kind: 'hit', id: 'hit' };
  if (line.cmd === '-start' && !hasKw(line, 'fatigue')) return { kind: 'volatile', id: toId(stripKind(arg(line, 2))) };
  return null;
}

export function moveTypeMayShift(state: InferrerState, moveName: string): boolean {
  const move = dexOf(state).moves.get(moveName);
  // A name whose id is another move's (typed Hidden Powers of older gens) is an alias the twin cannot select by name.
  return !!state.blockedWatch?.typeShift || !!move.isZ || !!move.isMax || toId(moveName) !== move.id || Object.keys(move).some(key => /^on\w*ModifyType/.test(key));
}

function hitCauseOf(state: InferrerState, target: string, effect: SceneEffect): Reading | null {
  const pending = state.pendingMove;
  const move = pending ? dexOf(state).moves.get(pending.moveName) : null;
  if (!pending || !move?.exists || move.category === 'Status') return null;
  const open = moveTypeMayShift(state, pending.moveName);
  return { target, causes: open ? [] : [{ source: pending.attacker, effect, route: 'primary', move: move.id }], unsure: open };
}

function statusCausesOf(state: InferrerState, target: string, effect: SceneEffect, moveName: string): Reading {
  const pending = state.pendingMove!;
  const move = dexOf(state).moves.get(moveName);
  const aimed = keyOf(state.lastMoveTarget.get(pending.attacker) ?? '') === keyOf(target);
  const single = !['all', 'allAdjacentFoes', 'allAdjacent', 'foeSide'].includes(move.target);
  // A called move keeps its caller's priority, and a type the log cannot show decides a redirect.
  const unsure = moveTypeMayShift(state, moveName) || (!!pending.called && move.priority > 0);
  const own = single ? aimed : routesOf(dexOf(state), moveName, effect).length > 0;
  return { target, causes: own && !unsure ? [{ source: pending.attacker, effect, route: 'primary', move: move.id }] : [], unsure: own && unsure };
}

function weatherOf(state: InferrerState, line: LogLine): SceneEffect | null {
  if (line.cmd !== '-damage' || !hasKw(line, 'from')) return null;
  const weather = dexOf(state).conditions.get(fromEffect(line).name);
  return weather.exists && weather.effectType === 'Weather' ? { kind: 'weather', id: weather.id } : null;
}

function causesOf(state: InferrerState, watch: BlockedWatch, line: LogLine): Reading | null {
  const target = arg(line, 1);
  const weather = weatherOf(state, line);
  if (target && weather) return { target, causes: [{ source: '', effect: weather, route: 'weather' }] };
  // `[from] move: Spore` on a status line is the move's own effect; an item's or an ability's is another source.
  const from = fromEffect(line);
  const effect = effectOf(line);
  if (!target || !effect || (hasKw(line, 'from') && from.type !== 'move')) return null;
  if (effect.kind === 'hit') return hitCauseOf(state, target, effect);
  if (effect.id === 'flinch') {
    const hits = watch.hitBy.get(keyOf(target)) ?? [];
    return { target, causes: hits.map(hit => ({ source: hit.attacker, effect, route: 'secondary' as const, move: hit.move })) };
  }
  if (effect.kind === 'boost' && watch.announced) {
    return { target, causes: [{ source: watch.announced.ident, effect, route: 'ability', ability: watch.announced.ability }] };
  }
  const pending = state.pendingMove;
  if (!pending) return null;
  const moveName = from.type === 'move' ? from.name : pending.moveName;
  if (dexOf(state).moves.get(moveName).category === 'Status') return statusCausesOf(state, target, effect, moveName);
  const routes = routesOf(dexOf(state), moveName, effect);
  return { target, causes: routes.map(found => ({ source: pending.attacker, effect, ...found })) };
}

function sourceAbilities(state: InferrerState, ident: string): string[] | null {
  const mon = clientPokemon(state, ident);
  if (mon?.volatiles.transform) return null;
  if (mon?.ability) return [dexOf(state).abilities.get(mon.ability).name];
  // The client's forme now (a Mega Evolution changes the abilities), else the one the switch line named.
  const species = mon?.speciesForme || state.identSpecies.get(ident);
  const entry = species ? dexOf(state).species.get(species) : null;
  if (!entry?.exists) return null;
  const names = [...new Set(Object.values(entry.abilities ?? {}) as string[])];
  return names.length ? names : [''];
}

type HitState = Pick<SceneBody, 'item' | 'types' | 'volatiles'>;

interface Holder { ident: string; species: string; role: 'self' | 'partner' | 'bystander' }

function typesOf(state: InferrerState, mon: ClientPokemon): string[] | undefined {
  // Client facts: its own `types` getter needs the species in its Generations, which hide the Past ones.
  const own: string[] = [...dexOf(state).species.get(mon.speciesForme).types];
  let types = own;
  if (mon.isTerastallized && mon.teraType && mon.teraType !== 'Stellar') types = [mon.teraType];
  else if (mon.volatiles.typechange?.apparentType) types = mon.volatiles.typechange.apparentType.split('/');
  if (mon.volatiles.roost && types.includes('Flying')) types = types.filter(type => type !== 'Flying').concat(types.length === 1 ? ['Normal'] : []);
  return types.join('/') === own.join('/') ? undefined : types;
}

function hitStateOf(state: InferrerState, ident: string): HitState {
  const dex = dexOf(state);
  const mon = clientPokemon(state, ident);
  if (!mon) return {};
  return {
    item: mon.item && dex.items.get(mon.item).exists ? dex.items.get(mon.item).name : undefined,
    types: typesOf(state, mon),
    volatiles: Object.keys(mon.volatiles).filter(id => dex.conditions.get(id).exists).sort(),
  };
}

// The client has applied the line already: a changed type and the new volatile are the effect, not the state before it.
function effectStateOf(state: InferrerState, ident: string, effect: SceneEffect): HitState {
  const mon = clientPokemon(state, ident);
  if (!mon) return {};
  const drawing = Object.keys(mon.volatiles).filter(id => redirectsMoves(dexOf(state).conditions.get(id)));
  const types = mon.volatiles[effect.id]?.apparentType ? undefined : typesOf(state, mon);
  return { ...(types ? { types } : {}), ...(drawing.length > 0 ? { volatiles: drawing } : {}) };
}

interface Guard { ability: string; item?: string }

interface Question { effectTarget: Holder; holder: Holder; partner: Holder | null; targetState: HitState; blow?: Blow }

const sameSide = (left: string, right: string): boolean => identOf(left)?.side === identOf(right)?.side;

function sceneOf(watch: BlockedWatch, question: Question, cause: Cause, source: SceneBody, guard: Guard): EffectScene {
  const { effectTarget, holder, partner, targetState } = question;
  const own = holder.role === 'self';
  const suppressor = holder.role === 'bystander' ? { species: holder.species, ability: guard.ability } : null;
  return {
    target: { species: effectTarget.species, ability: own ? guard.ability : '', ...targetState, ...(guard.item ? { item: guard.item } : {}) },
    partner: partner ? { species: partner.species, ability: own ? '' : guard.ability } : undefined,
    source: suppressor ?? source, effect: cause.effect, route: cause.route, move: cause.move, ability: cause.ability, weather: watch.weather,
    ...(partner && cause.source && sameSide(cause.source, effectTarget.ident) ? { fromAlly: true } : {}),
    ...(cause.effect.kind === 'hit' ? { terrain: watch.terrain, fields: [...watch.fields].sort() } : {}),
    ...(question.blow ? { blow: question.blow } : {}),
  };
}

function sourcesOf(state: InferrerState, cause: Cause, question: Question): SceneBody[] {
  if (cause.route === 'weather') return [{ species: question.effectTarget.species, ability: '' }];
  // An ability the log announced (Intimidate) is the source's own, whatever a Transform or Trace gave it.
  const abilities = cause.route === 'ability' && cause.ability ? [dexOf(state).abilities.get(cause.ability).name] : sourceAbilities(state, cause.source);
  const species = clientPokemon(state, cause.source)?.speciesForme || state.identSpecies.get(cause.source);
  return species ? (abilities ?? []).map(ability => ({ species, ability })) : [];
}

function refusedFor(state: InferrerState, watch: BlockedWatch, question: Question, guards: readonly Guard[], cause: Cause): boolean {
  const dex = dexOf(state);
  let consistent = false;
  const sources = sourcesOf(state, cause, question);
  for (const source of sources) {
    if (guards.some(guard => effectLands(dex, sceneOf(watch, question, cause, source, guard)) !== false)) return false;
    if (effectLands(dex, sceneOf(watch, question, cause, source, { ability: '' })) === true) consistent = true;
  }
  return consistent;
}

function refuses(state: InferrerState, watch: BlockedWatch, question: Question, guards: readonly Guard[], causes: readonly Cause[]): boolean {
  return causes.length > 0 && causes.every(cause => refusedFor(state, watch, question, guards, cause));
}

function holderOf(state: InferrerState, watch: BlockedWatch, ident: string, role: Holder['role']): { holder: Holder; nickname: string } | null {
  const nickname = identOf(ident)?.name;
  const mon = clientPokemon(state, ident);
  const info = nickname ? findPokemon(state, nickname) : undefined;
  if (!nickname || !mon || !info || info.ability.value || mon.fainted) return null;
  // An ability the client knows and the team entry did not adopt is not the entry's own (Skill Swap, Worry Seed).
  if (mon.ability || mon.baseAbility || mon.volatiles.transform || mon.volatiles.gastroacid || watch.suppressed.has(keyOf(ident))) return null;
  if (toId(mon.speciesForme) !== toId(info.species)) return null;
  return { holder: { ident, species: mon.speciesForme, role }, nickname };
}

type ClientPokemon = NonNullable<ReturnType<typeof clientPokemon>>;

// The log's ident for the position; the client's own ident lacks the slot letter.
const positionOf = (mon: ClientPokemon): string => `p${mon.side.n + 1}${String.fromCharCode(97 + mon.slot)}: ${mon.name}`;

function allyOf(state: InferrerState, ident: string): string | null {
  const mon = clientPokemon(state, ident);
  const ally = mon?.side.active.find(other => other && other !== mon && !other.fainted);
  return ally ? positionOf(ally) : null;
}

function bystandersOf(state: InferrerState, watch: BlockedWatch, damaged: string) {
  const standing = state.hitWalk!.battle[state.opponentSide].active.flatMap(mon => (mon ? [positionOf(mon)] : []));
  return standing.filter(ident => keyOf(ident) !== keyOf(damaged)).flatMap(ident => holderOf(state, watch, ident, 'bystander') ?? []);
}

function ruleOutAbilities(state: InferrerState, watch: BlockedWatch, question: Question, nickname: string, causes: readonly Cause[]) {
  const candidates = possibleAbilities(state, question.holder.ident);
  if (!candidates || candidates.size === 0) return;
  const dex = dexOf(state);
  const hit = causes.some(cause => cause.effect.kind === 'hit');
  const mayRefuse = (id: string) => (question.holder.role === 'bystander' ? !!dex.abilities.get(id).suppressWeather : !hit || mayRefuseHit(dex, id));
  const refused = [...candidates].filter(id => mayRefuse(id) && refuses(state, watch, question, [{ ability: dex.abilities.get(id).name }], causes));
  if (refused.length === 0) return;
  if (refused.length >= candidates.size) {
    contradictionCount++;
    return;
  }
  for (const id of refused) ruleOut(state, nickname, 'abilities', id);
}

function beside(question: Question, causes: readonly Cause[]): Question {
  return causes.some(cause => cause.source && sameSide(cause.source, question.holder.ident)) ? question : { ...question, partner: null };
}

const holding = (item: string, abilities: readonly string[]): Guard[] => ['', ...abilities].map(ability => ({ ability, item }));

// No item refuses a hit but Air Balloon, which names itself on entry (blocked-effects-sweep.spec.ts plays both).
function ruleOutItems(state: InferrerState, watch: BlockedWatch, question: Question, causes: readonly Cause[]) {
  const key = keyOf(question.holder.ident);
  if (causes.some(cause => cause.effect.kind === 'hit') || itemSuppressed(state, key)) return;
  const info = unknownItemHolder(state, key);
  const abilities = info && sourceAbilities(state, question.holder.ident);
  if (!info || !abilities) return;
  const dex = dexOf(state);
  const alone = beside(question, causes);
  for (const id of new Set(causes.flatMap(cause => guardItems(dex, cause)))) {
    if (info.ruledOut?.items.includes(id)) continue;
    if (refuses(state, watch, alone, holding(dex.items.get(id).name, abilities), causes)) ruleOut(state, key.slice(4), 'items', id);
  }
}

function situationOf(state: InferrerState, watch: BlockedWatch, target: string, withPartner: boolean) {
  const own = identOf(target)?.side === state.opponentSide ? holderOf(state, watch, target, 'self') : null;
  const species = (ident: string) => clientPokemon(state, ident)?.speciesForme ?? '';
  const effectTarget: Holder = own?.holder ?? { ident: target, species: species(target), role: 'self' };
  const allyIdent = withPartner && state.hitWalk?.battle.gameType !== 'singles' ? allyOf(state, target) : null;
  const ally = allyIdent ? holderOf(state, watch, allyIdent, 'partner') : null;
  const partner: Holder | null = allyIdent && species(allyIdent) ? { ident: allyIdent, species: species(allyIdent), role: 'partner' } : null;
  return { own, effectTarget, ally, partner };
}

export function readable(state: InferrerState): boolean {
  const walk = state.hitWalk;
  return !!walk && !walk.neutralized && dexOf(state).gen >= 3 && !state.freeAbilities;
}

// A cause that is the body itself (Close Combat, a reflected Intimidate) proves nothing about a guard against others.
const provesNothing = (state: InferrerState, { target, causes }: Reading): boolean =>
  causes.length === 0 || causes.some(cause => cause.source && keyOf(cause.source) === keyOf(target)) || illusionPossible(state) || partyMayHideIllusion(state);

function ruleOutBy(state: InferrerState, watch: BlockedWatch, { target, causes }: Reading, inferred: boolean) {
  const [cause] = causes;
  const weather = cause.route === 'weather';
  const { own, effectTarget, ally, partner } = situationOf(state, watch, target, !weather);
  if (!effectTarget.species) return;
  const targetState = cause.effect.kind === 'hit' ? hitStateOf(state, effectTarget.ident) : effectStateOf(state, effectTarget.ident, cause.effect);
  const question = { effectTarget, partner, targetState };
  for (const entry of [own, ally, ...(weather ? bystandersOf(state, watch, target) : [])]) {
    if (entry) ruleOutAbilities(state, watch, { ...question, holder: entry.holder }, entry.nickname, causes);
  }
  if (inferred) ruleOutItems(state, watch, { ...question, holder: effectTarget }, causes);
}

/** Call once per line after the client read it: a landed effect rules out the abilities the simulator refuses. */
export function watchBlockedEffects(state: InferrerState, line: LogLine) {
  const watch = watchOf(state);
  track(state, watch, line);
  if (!readable(state)) return;
  const read = causesOf(state, watch, line);
  const inferred = identOf(read?.target)?.side === state.opponentSide;
  if (!read || (!inferred && read.causes[0]?.route !== 'weather')) return;
  if (read.unsure || partyMayHideIllusion(state)) skipCount++;
  if (!provesNothing(state, read)) ruleOutBy(state, watch, read, inferred);
}

export function changesHit(state: InferrerState, hit: LandedHit, item: string): boolean {
  const watch = watchOf(state);
  const { effectTarget, partner } = situationOf(state, watch, hit.target, true);
  const abilities = sourceAbilities(state, hit.target);
  if (!effectTarget.species || !abilities) return false;
  const causes: Cause[] = [{ source: hit.attacker, effect: { kind: 'hit', id: 'hit' }, route: 'primary', move: dexOf(state).moves.get(hit.move).id }];
  const question: Question = { effectTarget, holder: effectTarget, partner, targetState: hitStateOf(state, hit.target), blow: hit.blow };
  const playing = abilities.filter(ability => mayRefuseHit(dexOf(state), ability));
  return refuses(state, watch, beside(question, causes), holding(item, playing), causes);
}

import { rule } from './data.ts';
import { arg, identOf, isEffect, keyword, mainIdent, sameIdent, type LogLine } from './log-line.ts';
import { bookAbility, resolve, type ReaderState } from './state.ts';

const COPYING = rule('abilityCopyingAbilities');
const SWAPPING = rule('abilitySwappingMoves');
const PASSING = rule('abilityPassingAbilities');
const ITEM_REVEALING = rule('itemRevealingAbilities');
const ATTACKER_HEALING = rule('attackerHealingAbilities');

const effectName = (effect: string | null, kind: string): string =>
  (effect?.startsWith(`${kind}:`) ? effect.slice(kind.length + 1).trim() : '');

/** Abilities, given to their holder by the line's `[from]` and `[of]`, and who copies whom by Transform. */
export function readAbilityLine(state: ReaderState, line: LogLine): void {
  if (!isEffect(line) || readAbilityChange(state, line)) return;
  const [holder, ability] = keyword(line, 'from')?.startsWith('ability:') ? fromAbility(line) : abilityArgument(line);
  revealAbility(state, holder, ability);
}

function readAbilityChange(state: ReaderState, line: LogLine): boolean {
  switch (line.cmd) {
    case '-transform':
      readTransform(state, line);
      return true;
    case '-ability':
      return readGivenAbility(state, line);
    case '-activate':
      return readSkillSwap(state, line) || readPassedAbility(state, line);
    default:
      return false;
  }
}

// "|-transform|p1a: Ditto|p2a: Target|[from] ability: Imposter": Imposter is Ditto's own, the rest it shows Target's.
function readTransform(state: ReaderState, line: LogLine): void {
  const member = resolve(state, mainIdent(line));
  const target = resolve(state, arg(line, 2));
  bookAbility(state, member, effectName(keyword(line, 'from'), 'ability'));
  if (member && target && member !== target) state.transformed.set(member, state.transformed.get(target) ?? target);
}

// "|-ability|p1a: Holder|Copied|[from] ability: Trace|[of] p2a: Other",
// "|-ability|p1a: Holder|Given|Own|[from] move: Role Play|[of] p2a: Other": Other has the given one.
function readGivenAbility(state: ReaderState, line: LogLine): boolean {
  const from = keyword(line, 'from');
  if (!COPYING.has(effectName(from, 'ability')) && !from?.startsWith('move:')) return false;
  const own = arg(line, 3);
  const holder = resolve(state, mainIdent(line));
  // Older logs let the copied ability announce itself on the line before.
  if (holder?.abilities.at(-1) === arg(line, 2)) holder.abilities.pop();
  revealAbility(state, mainIdent(line), own?.startsWith('[') ? effectName(from, 'ability') : own);
  revealAbility(state, keyword(line, 'of'), arg(line, 2));
  lend(state, mainIdent(line));
  return true;
}

// "|-activate|p1a: User|move: Skill Swap|Target's|User's|[of] p2a: Target"; empty between allies, at times no "move:".
function readSkillSwap(state: ReaderState, line: LogLine): boolean {
  if (!SWAPPING.has((arg(line, 2) ?? '').replace(/^move:/, '').trim())) return false;
  revealAbility(state, keyword(line, 'of'), arg(line, 3));
  revealAbility(state, mainIdent(line), arg(line, 4));
  lend(state, mainIdent(line));
  lend(state, keyword(line, 'of'));
  return true;
}

// "|-activate|p1a: Holder|ability: Mummy|Own|[of] p2a: Attacker", or "|-activate|...|p2a: Attacker|[ability] Own".
function readPassedAbility(state: ReaderState, line: LogLine): boolean {
  const ability = effectName(arg(line, 2), 'ability');
  if (!PASSING.has(ability)) return false;
  const attacker = identOf(arg(line, 3)) ? arg(line, 3) : keyword(line, 'of');
  revealAbility(state, mainIdent(line), ability);
  revealAbility(state, attacker, keyword(line, 'ability') ?? arg(line, 3));
  lend(state, attacker);
  return true;
}

function lend(state: ReaderState, ident: string | null): void {
  const member = resolve(state, ident);
  if (member) state.borrowing.add(member);
}

// "[from] ability: X" is mostly the [of] Pokémon's; the protocol names the holder as main where the ability acts on it.
function fromAbility(line: LogLine): [string | null, string] {
  const ability = effectName(keyword(line, 'from'), 'ability');
  const of = keyword(line, 'of');
  const main = mainIdent(line);
  switch (line.cmd) {
    case '-item':
      return [ITEM_REVEALING.has(ability) ? of : main, ability];
    case '-heal':
      return [ATTACKER_HEALING.has(ability) ? of : main, ability];
    case '-enditem':
      return [sameIdent(of, main) ? null : of, ability];
    default:
      return [of ?? main, ability];
  }
}

// "ability: X" as an argument ("|-activate|p1a: Holder|ability: X"), or "|-ability|p1a: Holder|X".
function abilityArgument(line: LogLine): [string | null, string | null] {
  const part = line.args.slice(1).find(text => text.startsWith('ability:'));
  if (part !== undefined) {
    // "|-block|p1a: Target|ability: Flower Veil|[of] p1b: Holder"
    return [line.cmd === '-block' ? keyword(line, 'of') ?? mainIdent(line) : mainIdent(line), part.slice(8).trim()];
  }
  if (line.cmd === '-ability' && keyword(line, 'from') === null) return [mainIdent(line), arg(line, 2)];
  return [null, null];
}

function revealAbility(state: ReaderState, ident: string | null, ability: string | null): void {
  if (ability?.trim()) bookAbility(state, resolve(state, ident), ability);
}

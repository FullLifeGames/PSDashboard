/** The words of a line's dice: the chip, the tooltip line and the names they read. */
import { dieLabel, shownTarget, type DieWords, type LineDie, type LineStep } from '@fulllifegames/eval-engine';
import { rulesDex, type GameRules } from '@fulllifegames/replay-core';
import { wordsOf } from './branch-dice';

type Side = 'p1' | 'p2';
type Battle = Parameters<typeof wordsOf>[0];
export type Actives = { p1: string[]; p2: string[] };

export function wordsFor(rules: GameRules, actives: Actives): DieWords {
  let dex: unknown;
  try {
    dex = rulesDex(rules.gen, rules.mod);
  } catch {
    return { move: id => id, effect: id => id, slot: slot => slot };
  }
  const stand = { dex, sides: (['p1', 'p2'] as const).map(side => ({ active: actives[side].map(name => ({ name })) })) };
  return wordsOf(stand as unknown as Battle);
}

function dieText(entry: LineDie, words: DieWords): string {
  const base = dieLabel(entry.die, words);
  return entry.chance !== undefined && entry.chance < 1 ? `${base} (${Math.round(entry.chance * 100)}%)` : base;
}

// Read against the boundary the simulator found (`ko`), not the die's class: a roll below it does not knock out.
function rollOutcome(entry: LineDie): { text: string; rolls: number } | null {
  const { die, ko } = entry;
  if (die.name.kind !== 'damage-roll' || !ko || !('step' in die.result)) return null;
  const knocks = die.result.step >= ko.of - ko.rolls;
  return { text: knocks ? 'KO' : 'no KO', rolls: knocks ? ko.rolls : ko.of - ko.rolls };
}

export function chipText(entry: LineDie, words: DieWords): string {
  const outcome = rollOutcome(entry);
  if (outcome && entry.die.name.kind === 'damage-roll') return `${words.move(entry.die.name.moveId)}: ${outcome.text} (${outcome.rolls} of ${entry.ko!.of} rolls)`;
  return dieText(entry, words);
}

export const tooltipText = (entry: LineDie, words: DieWords): string => {
  const outcome = rollOutcome(entry);
  return outcome ? `${dieLabel(entry.die, words)} (${outcome.text} in ${outcome.rolls} of ${entry.ko!.of} rolls)` : dieText(entry, words);
};

function alliedWords(words: DieWords, actives: Actives, own: string): DieWords {
  const foes = actives[own.startsWith('p1') ? 'p2' : 'p1'];
  return { ...words, slot: slot => (slot !== own && slot.slice(0, 2) === own.slice(0, 2) ? shownTarget(words.slot(slot), -1, foes) : words.slot(slot)) };
}

// A speed tie has no side whose view the label takes, so a name both sides show carries its player's.
function ownedWords(words: DieWords, actives: Actives, players: [string, string]): DieWords {
  return {
    ...words,
    slot: slot => {
      const shown = words.slot(slot);
      const other: Side = slot.startsWith('p1') ? 'p2' : 'p1';
      return actives[other].includes(shown) ? `${players[other === 'p1' ? 1 : 0]}'s ${shown}` : shown;
    },
  };
}

export function wordsOfDie(entry: LineDie, step: LineStep, actives: Actives, stood: DieWords, players: [string, string]): DieWords {
  const { name } = entry.die;
  const words = name.kind === 'speed-tie' ? ownedWords(stood, actives, players) : alliedWords(stood, actives, name.slot);
  if (!name.targetSlot || !name.moveId) return words;
  const sameDie = (other: LineDie) => other.die.name.slot === name.slot && other.die.name.moveId === name.moveId
    && other.die.name.kind === name.kind && other.die.name.effectId === name.effectId && other.die.name.hit === name.hit;
  const targets = new Set(step.dice.filter(sameDie).map(other => other.die.name.targetSlot));
  if (targets.size < 2) return words;
  return { ...words, move: id => (id === name.moveId ? `${words.move(id)} → ${words.slot(name.targetSlot!)}` : words.move(id)) };
}

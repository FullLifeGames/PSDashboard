import { State, type Battle } from '@pkmn/sim';
import { CHAMPIONS, mon, type Mode, type Rules } from './dice-fixtures';
import { battleOf } from './power-oracle';

const FOE_HP: Record<string, number> = {
  'Gen 9 singles fast': 239, 'Gen 9 singles slow': 193, 'Gen 9 doubles fast': 239, 'Gen 9 doubles slow': 187,
  'Champions singles fast': 124, 'Champions singles slow': 100, 'Champions doubles fast': 124, 'Champions doubles slow': 100,
};

export interface Freeze { rules: Rules; mode: Mode; fast: boolean; seed: string }

export function freezeBoard({ rules, mode, fast, seed }: Freeze): string {
  const p1 = [mon(rules, { species: fast ? 'Weavile' : 'Snorlax', moves: ['icebeam'] })];
  const p2 = [mon(rules, { species: 'Pikachu', moves: ['seismictoss'] })];
  if (mode === 'doubles') {
    p1.push(mon(rules, { species: 'Magikarp', moves: ['splash'] }));
    p2.push(mon(rules, { species: 'Chansey', moves: ['splash'] }));
  }
  const battle: Battle = battleOf(mode === 'singles' ? rules.singles : rules.doubles!, p1, p2, seed);
  if (mode === 'doubles') {
    const partner = battle.sides[1].pokemon[1];
    partner.hp = 0;
    partner.fainted = true;
    partner.faint();
    battle.sides[1].pokemonLeft--;
    battle.sides[1].faintedThisTurn = null;
  }
  battle.sides[0].active[0]!.hp = fast ? rules.level / 2 : rules.level * 1.5;
  battle.sides[1].active[0]!.hp = FOE_HP[`${rules === CHAMPIONS ? 'Champions' : 'Gen 9'} ${mode} ${fast ? 'fast' : 'slow'}`];
  return JSON.stringify(State.serializeBattle(battle));
}

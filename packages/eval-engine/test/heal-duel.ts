import type { Battle } from '@pkmn/sim';
import { set } from './move-oracle';
import { battleOf } from './power-oracle';

export interface Fighter { hit: number; hp?: number; heal?: string; pp?: number; status?: 'brn'; ability?: string; item?: string }
export interface Played { p: number; turns: number; attacks: [number, number] }

interface Held { hp: number; pp: number; status: string; item: string; sleep?: { time: number; startTime: number }; wish: boolean }
type Board = [Held, Held];

const SOONER = 1e-5;
const evs = { hp: 252, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 };

/** Each attack takes `hit` of the foe's max HP; both sides play for the win, the winner fast and the loser slow. */
export function playDuel(format: string, fighters: [Fighter, Fighter], first: 0 | 1): Played {
  const doubles = format.includes('doubles');
  const teamOf = ({ heal, ability, item }: Fighter) => [set('Chansey', ['tackle', heal ?? 'splash'], { evs, ...(ability && { ability }), ...(item && { item }) }), ...(doubles ? [set('Magikarp', ['splash'])] : [])];
  const battle: Battle = battleOf(format, teamOf(fighters[0]), teamOf(fighters[1]));
  const bodies = battle.sides.map(side => side.active[0]!);
  bodies.forEach((body, index) => { body.getActionSpeed = () => (index === first ? 200 : 100); });
  battle.onEvent('ModifyMove', battle.format, (move: { accuracy: unknown }) => { move.accuracy = true; });
  battle.onEvent('Damage', battle.format, (_: number, target: typeof bodies[0], source: typeof bodies[0], effect?: { effectType: string }) =>
    (effect?.effectType === 'Move' ? Math.max(1, Math.round(fighters[bodies.indexOf(source)].hit * target.maxhp)) : undefined));

  const put = (board: Board): void => {
    battle.log.length = battle.faintQueue.length = 0;
    battle.turn = 5;
    battle.ended = battle.midTurn = false;
    battle.queue.clear();
    battle.sides.forEach((side, index) => {
      const [body, held] = [bodies[index], board[index]];
      Object.assign(body, { hp: held.hp, fainted: false, faintQueued: false, isActive: true, isStarted: true, volatiles: {}, status: held.status, item: held.item });
      body.statusState = battle.initEffectState({ id: held.status, target: body, ...held.sleep });
      side.pokemonLeft = 1;
      body.moveSlots.forEach((slot, at) => Object.assign(slot, { pp: at ? held.pp : 60, disabled: false }));
      side.slotConditions[0] = {};
      if (held.wish) {
        side.addSlotCondition(body, 'wish', body);
        const { wish } = side.slotConditions[0];
        wish.startingTurn = battle.turn - 2;
        if (wish.duration) wish.duration = 1;
      }
      if (doubles) Object.assign(side.active[1]!, { hp: 0, fainted: true });
    });
    battle.requestState = '';
    battle.makeRequest('move');
  };
  const read = (): Board => bodies.map((body, index) => ({
    hp: body.hp, pp: body.moveSlots[1].pp, status: body.status, item: body.item, wish: !!battle.sides[index].slotConditions[0]?.wish,
    ...(body.status === 'slp' ? { sleep: { time: body.statusState.time!, startTime: body.statusState.startTime as number } } : {}),
  })) as Board;
  const play = (board: Board, clicks: [number, number]): Board | number => {
    put(board);
    clicks.forEach((click, index) => battle.choose(index ? 'p2' : 'p1', click ? 'move 2' : doubles ? 'move 1 1' : 'move 1'));
    if (bodies[0].hp > 0 && bodies[1].hp > 0) return read();
    return bodies[0].hp > 0 ? 1 : bodies[1].hp > 0 ? 0 : 0.5;
  };
  const clicksOf = ({ hp, pp, sleep, wish }: Held, index: number): number[] => {
    const { heal } = fighters[index];
    const idle = !heal || pp <= 0 || wish || (sleep && sleep.time > 1) || (hp >= bodies[index].maxhp && index === first && heal !== 'wish');
    return idle ? [0] : [0, 1];
  };

  interface Value { worth: number; p: number; turns: number; mine: number; theirs: number }
  const known = new Map<string, Value>();
  const valueOf = (board: Board | number): Value => {
    if (typeof board === 'number') return { worth: board, p: board, turns: 0, mine: 0, theirs: 0 };
    const key = JSON.stringify(board);
    const before = known.get(key);
    if (before) return before;
    const attacks = (click: number, { sleep }: Held): number => (click || (sleep && sleep.time > 1) ? 0 : 1);
    const cells = clicksOf(board[0], 0).map(mine => clicksOf(board[1], 1).map(theirs => {
      const next = valueOf(play(board, [mine, theirs]));
      return { worth: next.worth + (next.p >= 0.5 ? -SOONER : SOONER), p: next.p, turns: next.turns + 1, mine: next.mine + attacks(mine, board[0]), theirs: next.theirs + attacks(theirs, board[1]) };
    }));
    const value = solved(cells);
    known.set(key, value);
    return value;
  };
  const solved = (cells: Value[][]): Value => {
    const lows = cells.map(row => Math.min(...row.map(cell => cell.worth)));
    const highs = cells[0].map((_, at) => Math.max(...cells.map(row => row[at].worth)));
    const [low, high] = [Math.max(...lows), Math.min(...highs)];
    if (low >= high - 1e-13) return cells[lows.indexOf(low)][highs.indexOf(high)];
    const [[a, b], [c, d]] = cells;
    const spread = a.worth + d.worth - b.worth - c.worth;
    const [row, column] = [(d.worth - c.worth) / spread, (d.worth - b.worth) / spread];
    const mixed = (of: keyof Value): number => row * (column * a[of] + (1 - column) * b[of]) + (1 - row) * (column * c[of] + (1 - column) * d[of]);
    return { worth: mixed('worth'), p: mixed('p'), turns: mixed('turns'), mine: mixed('mine'), theirs: mixed('theirs') };
  };

  const start = fighters.map(({ hp = 1, pp = 8, status = '' }, index) => ({ hp: Math.max(1, Math.round(hp * bodies[index].maxhp)), pp, status, item: bodies[index].item, wish: false })) as Board;
  const { p, turns, mine, theirs } = valueOf(start);
  return { p, turns, attacks: [mine, theirs] };
}

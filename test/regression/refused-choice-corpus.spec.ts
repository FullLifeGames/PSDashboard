import { existsSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { toId } from '@fulllifegames/replay-core';
import { CORPUS, rebuildThrough } from './rebuild-through';

// `side`: the side the row reads (both when absent); `click`: the logged move, unplayable at the turn's start;
// `plays`: the logged line the rebuild plays itself; `guard`: a row that holds the text and has no refusal due.
interface Row { id: string; turn: number; type: string; what: string; side?: 'p1' | 'p2'; click?: { slot: string; move: string }; plays?: string; guard?: true }

const ROWS: Row[] = [
  { id: 'gen9vgc2025regg-2318522075', turn: 7, type: 'VGC', what: 'Disable and the Choice item that the log proves leave Dragonite nothing but Struggle, and it plays it', plays: '|move|p2b: Dragonite|Struggle|' },
  { id: 'smogtours-gen7ubers-900749', turn: 79, type: 'Gen 7 Ubers', what: 'a refused move in singles: Magic Bounce shows Sableye playing Defog, which it never knew', click: { slot: 'p2a', move: 'Defog' } },
  { id: 'gen9doublesou-2695384737', turn: 2, type: 'Doubles OU', what: 'a refused move in doubles: Dancer shows Oricorio playing Fiery Dance, a dance it copied', click: { slot: 'p2a', move: 'Fiery Dance' } },
  { id: 'gen9championsvgc2026regmc-2693006013', turn: 11, type: 'Champions VGC', what: 'Encore lands, then Disable stops Archaludon\'s Dragon Pulse', click: { slot: 'p2a', move: 'Dragon Pulse' } },
  { id: 'gen9championsvgc2026regmc-2693006013', turn: 12, type: 'Champions VGC', what: 'the turn after the Encore then Disable shape', guard: true },
  { id: 'gen9championsvgc2026regmb-2674079451', turn: 5, type: 'Champions VGC', what: 'Encore then Disable on Toxapex', click: { slot: 'p2b', move: 'Infestation' } },
];

const actionsOf = (lines: string[]): string[] =>
  lines.filter(line => /^\|(?:move|switch|-terastallize|-mega)\|/.test(line) && !line.includes('[from]')).map(line => line.split('|').slice(1, 4).join('|'));

describe('a refused choice keeps the rest of the side', () => {
  for (const row of ROWS) {
    test.skipIf(!existsSync(CORPUS(row.id)))(`${row.type} ${row.id} turn ${row.turn}: ${row.what}`, async () => {
      const { logged, emitted, refusals } = await rebuildThrough(row.id, row.turn);
      const earlier = row.turn > 1 ? await rebuildThrough(row.id, row.turn - 1) : null;
      if (row.click) {
        const body = earlier!.battle.sides[Number(row.click.slot[1]) - 1].active['abcd'.indexOf(row.click.slot[2])];
        const offered = body.getMoveRequestData().moves.find(entry => toId(entry.move) === toId(row.click!.move));
        expect(!offered || !!offered.disabled, `${row.click.move} of ${row.click.slot} is unplayable at the start of the turn`).toBe(true);
      }
      if (row.plays) for (const [name, lines] of Object.entries({ logged, emitted })) expect(lines.some(line => line.startsWith(row.plays!)), `${name}: ${row.plays}`).toBe(true);
      expect(refusals - (earlier?.refusals ?? 0), 'refusals of the turn').toBe(0);
      const own = (action: string) => (action.startsWith('switch') || action.startsWith('-')) && (!row.side || action.includes(`|${row.side}`));
      expect(actionsOf(emitted).filter(own)).toEqual(actionsOf(logged).filter(own));
    }, 300_000);
  }
});

const DISGUISES: { id: string; turn: number; type: string; what: string; stands: [string, string][]; line: string }[] = [
  { id: 'gen9championsou-2692599072', turn: 6, type: 'Champions OU', what: 'Zoroark enters as Absol and plays its own Substitute', stands: [['p1a', 'Zoroark']], line: '|move|p1a: Absol|Substitute|p1a: Absol' },
  { id: 'gen9championsou-2692599072', turn: 19, type: 'Champions OU', what: 'the real Absol plays its Sucker Punch', stands: [['p1a', 'Absol']], line: '|move|p1a: Absol|Sucker Punch|p2a: Garchomp' },
  { id: 'gen9championsvgc2026regmbbo3-2678584727', turn: 1, type: 'Champions VGC', what: 'Zoroark leads as Floette', stands: [['p2b', 'WOO BABYGIRLLLL']], line: '|move|p2b: flowery|Shadow Ball|p1a: Magician Red' },
  { id: 'gen9vgc2025regh-2453984017', turn: 6, type: 'VGC', what: 'Zoroark falls dressed as the Kingambit beside it, which then acts', stands: [['p2a', 'Zoroark'], ['p2b', 'WrathofKhan']], line: '|move|p2b: WrathofKhan|Kowtow Cleave|p1b: Basculegion' },
  { id: 'smogtours-gen9ou-679407', turn: 6, type: 'OU', what: 'Zoroark enters as Kingambit and plays its own Grass Knot', stands: [['p1a', 'Taky']], line: '|move|p1a: Beyond The Limit|Grass Knot|p2a: Ting-Lu' },
  { id: 'gen9doublesou-2662154169', turn: 1, type: 'Doubles OU', what: 'Zoroark leads as Kingambit and knocks Latios out', stands: [['p2b', 'Zoroark']], line: '|move|p2b: Kingambit|Shadow Ball|p1b: Latios' },
];

const bySlot = (line: string): string => line.replace(/\|(p[12][ab]): [^|]*/g, '|$1');

describe('a disguised body stands and acts where the log shows its disguise, whichever disguise the simulator picks', () => {
  for (const row of DISGUISES) {
    test.skipIf(!existsSync(CORPUS(row.id)))(`${row.type} ${row.id} turn ${row.turn}: ${row.what}`, async () => {
      const { logged, emitted, refusals } = await rebuildThrough(row.id, row.turn);
      const { battle, refusals: earlier } = await rebuildThrough(row.id, row.turn - 1);
      for (const [slot, name] of row.stands) expect(battle.sides[Number(slot[1]) - 1].active['ab'.indexOf(slot[2])].name, slot).toBe(name);
      expect(logged).toContain(row.line);
      expect(emitted.map(bySlot)).toContain(bySlot(row.line));
      expect(refusals - earlier, 'refusals of the turn').toBe(0);
    }, 300_000);
  }
});

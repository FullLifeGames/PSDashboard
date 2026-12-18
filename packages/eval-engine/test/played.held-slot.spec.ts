import { describe, expect, test } from 'vitest';
import { logRules } from '@fulllifegames/replay-core';
import { parsePlayedActions, parsePlayedActionsDoubles, type HeldMark } from '../src/played';

const rules = logRules('');
const NO_GIMMICK = { tera: false, mega: false, ultra: false };
const held = (mark: Partial<HeldMark> & Pick<HeldMark, 'reason'>): HeldMark => ({
  before: [], after: [], speedMoved: false, activations: [], ...NO_GIMMICK, ...mark,
});

describe('a slot whose own line is a cant chose a move the log never shows', () => {
  test('doubles: the flinched slot is held, with the moves logged before and after its cant line', () => {
    const played = parsePlayedActionsDoubles([
      '|move|p2b: Sneasler|Protect|p2b: Sneasler',
      '|-singleturn|p2b: Sneasler|Protect',
      '|move|p1a: Rillaboom|Fake Out|p2a: Whimsicott',
      '|-damage|p2a: Whimsicott|80/100',
      '|cant|p2a: Whimsicott|flinch',
      '|move|p1b: Basculegion|Flip Turn|p2b: Sneasler',
      '|-activate|p2b: Sneasler|move: Protect',
      '|turn|2',
    ]);
    expect(played.p2Slots).toEqual([null, expect.objectContaining({ name: 'Protect' })]);
    expect(played.held).toEqual({
      p2: [held({
        reason: 'flinch',
        before: [{ slot: 'p2b', move: 'Protect' }, { slot: 'p1a', move: 'Fake Out' }],
        after: [{ slot: 'p1b', move: 'Flip Turn' }],
        activations: ['|-activate|p2b: Sneasler|move: Protect'],
      }), null],
    });
    expect(played.fell).toBeUndefined();
  });

  test('singles: the flinched side is held beside its cant reason', () => {
    const played = parsePlayedActions([
      '|move|p1a: Rillaboom|Fake Out|p2a: Whimsicott',
      '|-damage|p2a: Whimsicott|80/100',
      '|cant|p2a: Whimsicott|flinch',
      '|turn|2',
    ], rules);
    expect(played.p2).toBeNull();
    expect(played.prevented).toEqual({ p2: 'flinch' });
    expect(played.held).toEqual({ p2: [held({ reason: 'flinch', before: [{ slot: 'p1a', move: 'Fake Out' }] })] });
  });
});

describe('a cant line with an [of] field names the blocker, never the slot that lost its move', () => {
  test('doubles: the Armor Tail holder keeps its own later move, and the Fake Out user keeps Fake Out', () => {
    const played = parsePlayedActionsDoubles([
      '|move|p1a: Rillaboom|Fake Out|p2a: Whimsicott|[still]',
      '|cant|p2b: Farigiraf|ability: Armor Tail|Fake Out|[of] p1a: Rillaboom',
      '|move|p2a: Whimsicott|Tailwind|p2a: Whimsicott',
      '|move|p2b: Farigiraf|Trick Room|p2b: Farigiraf',
    ]);
    expect(played.p1Slots?.[0]).toEqual(expect.objectContaining({ name: 'Fake Out' }));
    expect(played.p2Slots).toEqual([expect.objectContaining({ name: 'Tailwind' }), expect.objectContaining({ name: 'Trick Room' })]);
    expect(played.held).toBeUndefined();
  });

  test('singles: the Queenly Majesty holder keeps its own later move', () => {
    const played = parsePlayedActions([
      '|move|p1a: Rillaboom|Grassy Glide|p2a: Tsareena|[still]',
      '|cant|p2a: Tsareena|ability: Queenly Majesty|Grassy Glide|[of] p1a: Rillaboom',
      '|move|p2a: Tsareena|High Jump Kick|p1a: Rillaboom',
    ], rules);
    expect(played.p1).toEqual(expect.objectContaining({ name: 'Grassy Glide' }));
    expect(played.p2).toEqual(expect.objectContaining({ name: 'High Jump Kick' }));
    expect(played.prevented).toBeUndefined();
    expect(played.held).toBeUndefined();
  });
});

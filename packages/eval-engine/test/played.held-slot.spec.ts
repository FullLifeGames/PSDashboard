import { describe, expect, test } from 'vitest';
import { logRules } from '@fulllifegames/replay-core';
import { parsePlayedActions, parsePlayedActionsDoubles } from '../src/played';

const rules = logRules('');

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
  });
});

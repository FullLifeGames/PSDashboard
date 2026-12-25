import { extractChannelMessages } from '@pkmn/sim';
import { refreshRequestsFromLiveState } from '../branch/corrections.ts';
import { deserializeBattleExact } from '../forward-model.ts';
import { createRootPosition, type ChoiceOption } from '../forward/position.ts';
import { benchOrder, optionsToGiven } from '../search/bench-order.ts';
import { rootOptions } from '../search/root-setup.ts';
import type { TeraAllowance } from '../types.ts';
import { ENGINE_PROTOCOL, type EngineOption, type EngineRequest } from './protocol.ts';

/** The engine's view of the dashboard's options: a pivot pair splits into the move and its switch-in. */
export function engineOptions(options: ChoiceOption[]): EngineOption[] {
  return options.map(option => {
    const [command, then] = option.choice.split(' > ');
    return then ? { id: option.choice, label: option.label, command, then } : { id: option.choice, label: option.label, command };
  });
}

// A |split| block keeps its public line (channel 0).
function spectatorLog(log: string[]): string[] {
  return extractChannelMessages(log.join('\n'), [0])[0];
}

/** The request one engine answers: the position as the dashboard holds it, with the options it ranks. */
export function buildEngineRequest(
  serialized: string,
  options: { p1: ChoiceOption[]; p2: ChoiceOption[] },
  budgetMs: number,
  game?: { format?: string },
): EngineRequest {
  const battle = deserializeBattleExact(serialized);
  refreshRequestsFromLiveState(battle);
  return {
    protocol: ENGINE_PROTOCOL,
    format: game?.format ?? battle.format.id,
    simFormat: battle.format.id,
    gen: battle.gen,
    gameType: battle.gameType === 'doubles' ? 'doubles' : 'singles',
    turn: battle.turn,
    log: spectatorLog(battle.log),
    requests: { p1: battle.sides[0].activeRequest ?? null, p2: battle.sides[1].activeRequest ?? null },
    options: { p1: engineOptions(options.p1), p2: engineOptions(options.p2) },
    state: serialized,
    budgetMs,
  };
}

/** A request with the options the dashboard's own matrix ranks here (pivot pairs too), for engine authors. */
export function engineRequestFor(serialized: string, budgetMs = 5000, tera: TeraAllowance = true, format?: string): EngineRequest {
  const order = benchOrder(serialized);
  const root = createRootPosition(order?.serialized ?? serialized);
  const { p1Options, p2Options } = rootOptions(root, { depth: 1, samples: 1, tera }, false);
  return buildEngineRequest(serialized, {
    p1: order ? optionsToGiven(order, 'p1', p1Options) : p1Options,
    p2: order ? optionsToGiven(order, 'p2', p2Options) : p2Options,
  }, budgetMs, { format });
}

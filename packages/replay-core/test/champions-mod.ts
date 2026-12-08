import { Dex } from '@pkmn/sim';
import * as championsMod from '@pkmn/mods/champions';
import * as regulationB from '@pkmn/mods/championsregmb';
import { registerChampionsDex } from '../src/rules-dex';

// The resolver throws without the mods: a spec that reads a Champions game imports this file first.
if (!Dex.dexes.champions) registerChampionsDex(championsMod as never, championsMod.Formats as never);
if (!Dex.dexes.championsregmb) registerChampionsDex(regulationB as never, regulationB.Formats as never, 'championsregmb');

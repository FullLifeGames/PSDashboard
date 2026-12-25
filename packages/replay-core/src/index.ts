/** Public surface: a new export needs a refreshed test/regression/fixtures/api/replay-core.txt. */
export { WEATHER_BY_ID, TERRAIN_BY_ID } from './calc-field.ts';
export { calcGenerationFor, simGenNum } from './calc-gen.ts';
export { isChampionsFormat, CHAMPIONS_MOD } from './champions-format.ts';
export {
  rulesDex, dexOf, dexOfCalc, dexOfFormat, formatRules, logRules, simFormats, registerChampionsDex, calcModOf, isChampionsMod, customGameOf, isDerivedCustomGame,
} from './rules-dex.ts';
export type { GameRules, RulesDex, RulesMod, RulesModData, RulesModFormats } from './rules-dex.ts';
export { generationsFor } from './format-generations.ts';
export type { GenerationsScope, LegalDex } from './format-generations.ts';
export type { CalcGeneration } from './calc-gen.ts';
export { buildCalcPokemon, calcBaseStats, calcKnowsMove, calcSpecies, speciesOverrides } from './calc-build.ts';
export type { CalcPokemonOptions, SpeciesDex } from './calc-build.ts';
export {
  protectKind, callingMoves, choiceItems, hazardConditions, terrainConditions, umbrellaWeathers, SCREENS, isScreen, screenFlags, standingScreens,
} from './dex-facts/index.ts';
export type { FactsDex, ProtectKind, ScreenHolder, ScreenId } from './dex-facts/index.ts';
export { resolveHiddenPowerType, typedHiddenPowerId, withHiddenPowerType, HP_TYPES } from './hidden-power.ts';
export { toId, sideIndex, isStruggle } from './ids.ts';
export type { SideId } from './ids.ts';
export { isSitrusBerry, sitrusKeptAt } from './inference/item-triggers.ts';
export { undisguisedLog } from './inference/standing-body.ts';
export { inferOpponentTeam } from './opponent-inferrer.ts';
export { withStandIns, missingBodies, generatesTeam } from './team/stand-ins.ts';
export { parseReplayLog, parseReplayLogWithObservations } from './protocol-parser.ts';
export {
  splitReplayPassword, getReplayGameType, inferReplayFormatId, getReplayDisplayFormat, getReplayGeneration,
  getReplayBringCount, hasTeamPreview, speciesBaseId, broughtSpeciesFor, replayBringOnly, replayBringList, formatEnforcesSleepClause, replayRuleset,
  getBranchSimulatorFormat, replayRules, teamSizes,
} from './replay-format.ts';
export { replayLinkId } from './replay-link.ts';
export type { ReplayRuleset, BringList, BringSide } from './replay-format.ts';
export { finalPlayedTurn } from './replay-turns.ts';
export { getSpeciesSetAssumption } from './smogon/sets-lookup.ts';
export type {
  SetAssumption, SetSpreadAssumption, PokemonSetAssumption, SmogonSetAssumptions,
} from './smogon/sets-lookup.ts';
export type {
  UsageProbability, UsageSpread, PokemonUsageStats, SmogonUsageStats, SpeciesUsageSet, ChaosStatsPayload,
  PkmnStatsPayload,
} from './smogon/stats-types.ts';
export {
  sourceDetail, getSpeciesUsageStats, getItemUsageStats, getSpeciesUsageSet, alternativeItems, guessedFieldFromUsage,
  fillUsageMoves,
} from './smogon/usage-lookup.ts';
export { usageForGame } from './smogon/forme-usage.ts';
export { twinBattle } from './sim-ask/twin.ts';
export type { TwinOptions, TwinSide } from './sim-ask/twin.ts';
export type { SpeedKnowledge, SpeedKnowledgeMap, SpreadCandidate } from './spread-inference.ts';
export type { SpreadOrigin } from './spreads/ladder.ts';
export { battleOrigins } from './spreads/battle-forme.ts';
export { calcEvs, calcIvs, evBudget } from './spreads/ev-budget.ts';
export { fieldOf } from './spreads/observation-read.ts';
export { poweredMove } from './spreads/powered-move.ts';
export { historyPower } from './spreads/hit-power.ts';
export { abilityStateAtHit } from './spreads/ability-state.ts';
export type { EvBudget } from './spreads/ev-budget.ts';
export { buildTeamsFromReplay, solveReplaySpreads, extractTeamSheets } from './team-builder.ts';
export {
  manualField, manualEvs, manualMove, applyInferredSpreads, itemSetValue, enrichTeamInfo, enrichPokemonInfo,
  unknownEvs, EMPTY_EVS, INFERRED_SPREAD_DETAIL, INFERRED_ITEM_DETAIL, RULED_OUT_ITEM_DETAIL, NO_BOOST_ITEM_DETAIL, KNOCKOUT_BOOST_ITEM_DETAIL,
  isInferredItemDetail, isRuledOutItemDetail, ORDER_SPREAD_DETAIL, MEASURED_HP_SPREAD_DETAIL,
} from './team-info.ts';
export { firstAllowedAbility } from './team/dex-legal.ts';
export { enrichTeamInfos } from './team/damage-ruleouts.ts';
export type { ItemDamageJudge } from './team/damage-ruleouts.ts';
export { judgeItemsByDamage } from './team/item-damage.ts';
export { parseTeamText } from './team-parser.ts';
export { parsePastedTeam, applyPastedTeam, countMatchingSpecies, teamInfoOfSets } from './team-paste.ts';
export type { PastedSet } from './team-paste.ts';
export { applyTeamSheetToInfo } from './team-sheets.ts';
export type {
  ReplayData, PokemonSnapshot, SideSnapshot, FieldSnapshot, TurnSnapshot, DamageObservation,
  HiddenPowerEvidence, SpeedOrderObservation, RaceSpeedEffects, KnowledgeSource, StatId, PokemonEvs, PokemonMoveInfo,
  PokemonFieldInfo, PokemonEvsInfo, RevealedPokemonInfo, OpponentTeamInfo, LoggedHit, HitParty, BlockScene, StruggleReading,
} from './types.ts';

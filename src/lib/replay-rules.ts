import { createContext, useContext } from 'react';
import { logRules, type GameRules } from '@fulllifegames/replay-core';

export const ReplayRulesContext = createContext<GameRules>(logRules(''));

export const useReplayRules = (): GameRules => useContext(ReplayRulesContext);

/** False for a replay or game whose format has no Team Preview: Turn 0 is then only the leads. */
export const TeamPreviewContext = createContext(true);

export const useTeamPreview = (): boolean => useContext(TeamPreviewContext);

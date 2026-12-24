import { useCallback } from 'react';
import type { DeviationInputs } from './useDeviation';
import type { KeptGuard } from './useKeptVariation';

type Span = { startTurn: number; length: number } | null;

export function replaceVariationMessage(leadIn: string, span: { startTurn: number; length: number }): string {
  const turnCount = span.length;
  return `${leadIn}: replace the existing variation ` +
    `from turn ${span.startTurn} (${turnCount} ${turnCount === 1 ? 'turn' : 'turns'})?`;
}

export function useAskReplace(
  variationSpan: Span, setPendingConfirm: DeviationInputs['setPendingConfirm'], kept: KeptGuard | undefined,
) {
  return useCallback((leadIn: string, joinsGame: boolean, run: () => void) => {
    const offered = joinsGame ? null : kept?.offer ?? null;
    const span = offered ? { startTurn: offered.startTurn, length: offered.turns } : variationSpan;
    if (!span || span.length === 0) return run();
    setPendingConfirm({
      message: replaceVariationMessage(leadIn, span),
      proceed: () => {
        setPendingConfirm(null);
        if (offered) kept?.release();
        else if (joinsGame) kept?.forget();
        run();
      },
    });
  }, [variationSpan, setPendingConfirm, kept]);
}

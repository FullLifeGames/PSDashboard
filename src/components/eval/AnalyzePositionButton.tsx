import type { AnalyzeTarget } from '../../hooks/useEvalView';

export function AnalyzePositionButton({ onAnalyze, target, disabled, smogonPending }: {
  onAnalyze?: () => void;
  target?: AnalyzeTarget | null;
  disabled: boolean | undefined;
  smogonPending?: boolean;
}) {
  if (!onAnalyze || !target) return null;
  return (
    <button
      type="button"
      className="ps-btn"
      disabled={disabled}
      onClick={onAnalyze}
      title={smogonPending
        ? 'Waiting for Smogon data: searching now would build the teams without the guessed sets.'
        : target.again
          ? "Search this turn again at Setup's engine. The score, ranked moves, matrix, graph, and report of this turn fill in together."
          : 'Search this position and its follow-up turn at the named settings. The score, ranked moves, matrix, graph, and report fill in together.'}
      style={{ padding: '1px 6px', fontSize: 10 }}
    >
      {target.again ? 'Analyze again' : 'Analyze this position'}
      {` (${target.mode === 'mcts' ? 'MCTS'
        : target.mode === 'auto' ? 'auto'
        : `depth ${target.depth}`})`}
    </button>
  );
}

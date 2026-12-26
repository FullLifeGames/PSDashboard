import { useEffect, useRef } from 'react';
import type { SearchBudget } from '@fulllifegames/eval-engine';
import { firstClick } from '../lib/first-click';
import { readSearchBudget, treeThresholdText } from '../lib/eval/search-budget-setting';

export interface PlayOutBarProps {
  /** `stopping` is set after Stop with a turn in flight: the run ends when that turn landed. */
  playOut: { active: boolean; turns?: number; stopping?: unknown } | null;
  playOutNotice: { text: string; watchTurn: number } | null;
  hasVariation: boolean;
  ended?: boolean;
  viewTurn: number;
  atTurnZero?: boolean;
  /** The Turn 0 view holds a complete lead selection. */
  leadsPicked: boolean;
  joinsGame?: boolean;
  startDisabled: boolean;
  fastPlayOut: boolean;
  onStartPlayOut: () => void;
  onStopPlayOut: () => void;
  onWatchFrom: (turn: number) => void;
  onFastPlayOutChange: (fast: boolean) => void;
}

function fastTitle(budget: SearchBudget): string {
  const where = (split: SearchBudget['singles']) => {
    const threshold = treeThresholdText(split);
    return threshold === null ? 'every turn' : `once ${threshold}`;
  };
  return 'The depth-1 matrix search evaluates every turn of the run instead of the Auto line. ' +
    `It runs much faster where Auto would run the tree search (doubles: ${where(budget.doubles)}; singles: ${where(budget.singles)}) ` +
    'and reads weaker there: the tree looks several turns ahead, the matrix one turn.';
}

const stoppingText = (turns: number | undefined): string =>
  (turns === 0 ? 'Stopping before the first turn.' : 'Stopping: the engine finishes the turn in flight, then stops.');

function RunningRow({ playOut, fastPlayOut, onStopPlayOut }: Pick<PlayOutBarProps, 'playOut' | 'fastPlayOut' | 'onStopPlayOut'>) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.scrollIntoView?.({ block: 'nearest' }); }, []);
  const stopping = !!playOut?.stopping;
  return (
    <div ref={ref} className="ps-playout-run">
      <span className="ps-spinner" aria-hidden="true" />
      <span className="ps-playout-run-text">
        {stopping
          ? stoppingText(playOut?.turns)
          : `Engine play-out running${fastPlayOut ? ' (fast: depth-1 matrix)' : ''}`}
      </span>
      <button type="button" className="ps-btn" onClick={firstClick(onStopPlayOut)} disabled={stopping}>
        Stop
      </button>
    </div>
  );
}

/** The run with Stop, then its notice in the same place: no button takes the spot where Stop stood. */
export function PlayOutStatus(props: PlayOutBarProps) {
  const { playOut, playOutNotice } = props;
  if (playOut?.active) return <RunningRow {...props} />;
  return playOutNotice && <div role="status" className="ps-playout-run ps-playout-notice">{playOutNotice.text}</div>;
}

const startTitle = (joinsGame: boolean | undefined): string =>
  `The engine plays both sides' best moves from the turn you are viewing until the game ends. The view stays on this turn. ${
    joinsGame
      ? 'The new turns join the game: press play in the battle window to see them. Stop any time; played turns stay in the game.'
      : 'When it stops, press Watch to see the new turns. Stop any time; played turns stay in the variation.'}`;

type StartProps = Pick<PlayOutBarProps,
  'viewTurn' | 'atTurnZero' | 'leadsPicked' | 'joinsGame' | 'startDisabled' | 'fastPlayOut' | 'onStartPlayOut' | 'onFastPlayOutChange'>;

const leadsMissing = ({ atTurnZero, leadsPicked }: Pick<PlayOutBarProps, 'atTurnZero' | 'leadsPicked'>): boolean => !!atTurnZero && !leadsPicked;

function StartButton({ joinsGame, startDisabled, onStartPlayOut, ...view }: StartProps) {
  return (
    <button
      type="button"
      className="ps-btn"
      onClick={firstClick(onStartPlayOut)}
      disabled={startDisabled || leadsMissing(view)}
      title={startTitle(joinsGame)}
      style={{ padding: '3px 10px', fontSize: 11, borderColor: 'rgba(240,199,107,0.5)' }}
    >
      &#9658; Let it play out
    </button>
  );
}

function FastOption({ startDisabled, fastPlayOut, onFastPlayOutChange }: StartProps) {
  return (
    <label title={fastTitle(readSearchBudget())} style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 10, color: '#aabbcc' }}>
      <input
        type="checkbox"
        checked={fastPlayOut}
        onChange={event => onFastPlayOutChange(event.target.checked)}
        disabled={startDisabled}
      />
      Fast play-out
    </label>
  );
}

function startHint(props: StartProps): string {
  if (leadsMissing(props)) return 'Finish the lead picks before the engine plays from turn 0.';
  return props.atTurnZero
    ? 'engine plays the game from turn 0 with the leads picked above'
    : `engine finishes the game from turn ${props.viewTurn}; watch the result from here afterwards`;
}

export function PlayOutControl({ hint = false, ...props }: PlayOutBarProps & { hint?: boolean }) {
  const { playOut, ended = false } = props;
  if (playOut?.active) return null;
  if (ended) return <span style={{ fontSize: 11, color: '#8fa3bd' }}>The game ended at this position: nothing left to play out.</span>;
  return (
    <>
      <StartButton {...props} />
      {(hint || leadsMissing(props)) && (
        <span style={{ fontSize: 10, color: '#8fa3bd' }}>
          {startHint(props)}
        </span>
      )}
      <FastOption {...props} />
    </>
  );
}

export function WatchButton({ playOut, playOutNotice, hasVariation, onWatchFrom }: PlayOutBarProps) {
  if (!playOutNotice || playOut?.active || !hasVariation) return null;
  return (
    <button
      type="button"
      className="ps-btn"
      onClick={firstClick(() => onWatchFrom(playOutNotice.watchTurn))}
      title="Seek the battle window to where the play-out started and play it."
      style={{ padding: '3px 10px', fontSize: 11 }}
    >
      &#9658; Watch from turn {playOutNotice.watchTurn}
    </button>
  );
}

export function PlayOutBar(props: PlayOutBarProps) {
  return (
    <div className="ps-panel" style={{ marginTop: 8 }}>
      <PlayOutStatus {...props} />
      <div className="ps-playout-controls">
        <PlayOutControl {...props} hint />
        <WatchButton {...props} />
      </div>
    </div>
  );
}

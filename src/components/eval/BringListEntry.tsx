import { bringSets, type LeadAnalysis } from '@fulllifegames/eval-engine';
import type { BringListHost, BringListRun, BringRowPicks, BringSide } from '../../lib/bring-list-host';
import { BRING_FAILED, bringProgress, bringQuestion, bringView, countWord, type BringListView, type BringRowView } from '../../lib/bring-list-view';
import { CardToggle } from './CardToggle';
import { MiniBar } from './analysis-bits';

const SIDES: BringSide[] = ['p1', 'p2'];

function cardPairs(leads: LeadAnalysis | null | undefined, side: BringSide): string[][] {
  const grade = leads?.[side];
  return [grade?.played, grade?.best].flatMap(choice => (choice ? [choice.label.replace(/^Lead /, '').split(' + ')] : []));
}

function Label({ row }: { row: BringRowView }) {
  if (!row.badge) return <>{row.label}</>;
  const cut = row.label.lastIndexOf(' ') + 1;
  return (
    <>
      {row.label.slice(0, cut)}
      <span style={{ whiteSpace: 'nowrap' }}>
        {row.label.slice(cut)} <span className={row.badge === 'brought' ? 'ps-played-badge' : 'ps-guess-badge'}>{row.badge}</span>
      </span>
    </>
  );
}

interface Take {
  title: string;
  onTake: (picks: BringRowPicks) => void;
}

function RowBody({ row }: { row: BringRowView }) {
  const lines = [row.back, row.close, row.note].filter((line): line is string => line !== null);
  return (
    <>
      <span className="ps-eval-choice-main">
        <span style={{ color: '#778' }}>{row.rank === null ? '•' : `${row.rank}.`}</span>
        <span style={{ color: '#cde', flex: '1 1 8em', minWidth: 0 }}>
          <Label row={row} />
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap', color: '#aab' }}>
          <MiniBar value={(row.percent - 50) / 50} />
          <span className="bring-percent">{row.percentText}</span>
          <span className="bring-slot">{row.gap ?? row.waiting}</span>
        </span>
      </span>
      {lines.length > 0
        ? <span className="ps-eval-line">{lines.join(' · ')}</span>
        : row.waiting !== null && <span className="ps-eval-line" aria-hidden="true">{'\u00a0'}</span>}
    </>
  );
}

function Row({ row, take }: { row: BringRowView; take: Take | null }) {
  const { picks } = row;
  if (!take || !picks) return <li className="ps-eval-choice"><RowBody row={row} /></li>;
  return (
    <li>
      <button type="button" className="ps-eval-choice" title={take.title} onClick={() => take.onTake(picks)}>
        <RowBody row={row} />
      </button>
    </li>
  );
}

function Ranked({ view, take }: { view: BringListView; take: Take | null }) {
  return (
    <>
      <span className="ps-eval-line">{view.intro}</span>
      {view.note && <span className="ps-eval-line">{view.note}</span>}
      <ol className="bring-list">{view.rows.map((row, index) => <Row key={index} row={row} take={take} />)}</ol>
      {view.rest && (
        <div className="ps-eval-lines">
          <CardToggle label={view.rest.title} lazy>
            <div className="ps-eval-line">{view.rest.reason}</div>
            {view.rest.sets.map(set => <div key={set} className="ps-eval-line" style={{ color: '#9fb2cc' }}>{set}</div>)}
          </CardToggle>
        </div>
      )}
      <span className="ps-eval-line">{view.foot}</span>
    </>
  );
}

function Running({ run }: { run: BringListRun }) {
  const { request } = run;
  const sets = bringSets(request.teams[request.side].length, request.count).length;
  const { text, percent } = bringProgress(run.meter, sets, request.always);
  return (
    <>
      <span className="ps-eval-line">{text}</span>
      <div
        className={`ps-eval-progress ps-winpaths-meter${percent === null ? ' ps-eval-progress-wait' : ''}`} role="progressbar" aria-label="Bring ranking progress"
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined}
      >
        <div style={percent === null ? undefined : { width: `${percent}%` }} />
      </div>
    </>
  );
}

function Body({ run, players, side, leads, onTake }: { run: BringListRun; players: [string, string]; side: BringSide; leads: LeadAnalysis | null | undefined; onTake: BringListHost['onTake'] }) {
  if (run.status === 'failed') return <span className="ps-eval-line">{BRING_FAILED}</span>;
  const [own, foe] = side === 'p1' ? players : [players[1], players[0]];
  const view = run.ranking && bringView(run.ranking, run.request, { own, foe, cards: cardPairs(leads, side), leadsPlayed: leads?.leadsPlayed });
  const take = onTake ? { title: `Pick this ${countWord(run.request.count)} for ${own}`, onTake: (picks: BringRowPicks) => onTake(side, picks) } : null;
  return (
    <>
      {run.status === 'running' && <Running run={run} />}
      {view && <Ranked view={view} take={take} />}
    </>
  );
}

/** One closed fold per offered player under the Turn 0 lead rows; a click runs or stops that player's list. */
export function BringListEntry({ host, playerNames, leads }: { host: BringListHost; playerNames: [string, string]; leads?: LeadAnalysis | null }) {
  const { count } = host;
  if (count === null) return null;
  return (
    <>
      {SIDES.filter(side => host.offered[side]).map(side => {
        const run = host.runs[side];
        const toggle = (next: boolean) => {
          if (next || run?.status === 'failed') host.start(side);
          else host.stop(side);
        };
        return (
          <div key={side} className="ps-eval-lines ps-winpaths-entry">
            <CardToggle
              label={bringQuestion(playerNames[side === 'p1' ? 0 : 1], count)} lazy open={run !== null} disabled={!!host.unavailable && !run}
              title={host.unavailable ?? 'Rank every set the player could have brought against the bring list of the game'} onToggle={toggle}
            >
              <div className="ps-winpaths">{run && <Body run={run} players={playerNames} side={side} leads={leads} onTake={host.onTake} />}</div>
            </CardToggle>
          </div>
        );
      })}
    </>
  );
}

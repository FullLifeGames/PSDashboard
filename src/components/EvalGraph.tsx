import { useTeamPreview } from '../lib/replay-rules';
import { useLayoutEffect, useRef, useState } from 'react';
import type { LeadAnalysis } from '@fulllifegames/eval-engine';
import {
  decidedSpans, graphBlunders, graphScales, GRAPH_HEIGHT as HEIGHT, GRAPH_PAD_X as PAD_X, highlightEdge, hitTitle, REVIEW_COLORS,
  lastVariationTurnOf, leadTooltip, mainLinePaths, ringScore, sharedHitBands, variationHitTitle, variationOverlay,
  type DecidedSignal, type DecidedSpan, type GapLink, type GraphScales, type HitBand, type VariationPoint, type VariationSeries,
} from '../lib/eval-graph-view';
import type { ReviewMark } from './eval/game-review';

interface EvalGraphProps {
  /** scores[t-1] = score at turn t (p1 perspective, [-1,1]); null = gap. */
  scores: (number | null)[];
  playerNames: [string, string];
  /** Null marks none: turn 0 is no turn of the graph. */
  currentTurn: number | null;
  currentLine?: 'main' | 'variation';
  onSelectTurn?: (turn: number, line?: 'main' | 'variation') => void;
  /** Gold curve indexed like `scores`, null where the variation did not play; its points print at its own `shares`. */
  variation?: VariationSeries | null;
  leadScore?: number | null;
  leadDetail?: LeadAnalysis | null;
  evalErrors?: (string | null)[];
  /** faintedFractions[t-1] = the main line turn's fainted share; a main-line tooltip prints at it. */
  faintedFractions?: (number | null)[];
  /** decided[t-1] = the turn's decided-sweep state; the strip sits on `side`'s edge (top = p1, bottom = p2). */
  decided?: DecidedSignal[];
  /** Full main-line length: without it a lone variation collapses the x-axis to its few turns. */
  maxTurn?: number;
  reviewMarks?: ReviewMark[];
}

const MAIN_COLOR = '#7cb7e8';
const VARIATION_COLOR = '#f0c76b';

type SelectTurn = EvalGraphProps['onSelectTurn'];

// The viewBox tracks the rendered width 1:1: a fixed one with preserveAspectRatio="none" made circles ellipses.
function useMeasuredWidth() {
  const svgRef = useRef<SVGSVGElement>(null);
  const [width, setWidth] = useState(300);
  useLayoutEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const observer = new ResizeObserver(entries => {
      const measured = entries[0]?.contentRect.width;
      if (measured) setWidth(previous => (Math.abs(previous - measured) > 1 ? Math.max(120, measured) : previous));
    });
    observer.observe(svg);
    return () => observer.disconnect();
  }, []);
  return { svgRef, width };
}

function GraphFrame({ width, y }: { width: number; y: GraphScales['y'] }) {
  return (
    <>
      <rect x={0.5} y={0.5} width={Math.max(width - 1, 1)} height={HEIGHT - 1} rx={6}
        fill="rgba(0,0,0,0.18)" stroke="rgba(183,216,255,0.16)" />
      <line x1={PAD_X} y1={y(0.5)} x2={width - PAD_X} y2={y(0.5)} stroke="rgba(183,216,255,0.08)" />
      <line x1={PAD_X} y1={y(-0.5)} x2={width - PAD_X} y2={y(-0.5)} stroke="rgba(183,216,255,0.08)" />
      <line x1={PAD_X} y1={HEIGHT / 2} x2={width - PAD_X} y2={HEIGHT / 2} stroke="rgba(183,216,255,0.22)" />
    </>
  );
}

function VariationBand({ variation, first, variationEnd, x }: { variation: VariationSeries; first: number; variationEnd: number; x: GraphScales['x'] }) {
  const markerTurn = Math.max(variation.startTurn, first);
  return (
    <>
      <rect
        x={x(markerTurn)} y={2}
        width={Math.max(2, x(Math.max(variationEnd, markerTurn + 1)) - x(markerTurn))}
        height={HEIGHT - 4} fill="rgba(240,199,107,0.07)"
      />
      <line
        x1={x(markerTurn)} x2={x(markerTurn)} y1={2} y2={HEIGHT - 2}
        stroke="rgba(240,199,107,0.5)" strokeDasharray="3 3"
      />
    </>
  );
}

function DecidedStrips({ spans }: { spans: DecidedSpan[] }) {
  return (
    <>
      {spans.map(span => (
        <line
          key={`d${span.x1}-${span.x2}-${span.side}`}
          x1={span.x1} x2={span.x2}
          y1={span.side === 'p1' ? 3 : HEIGHT - 3}
          y2={span.side === 'p1' ? 3 : HEIGHT - 3}
          stroke="#cde" strokeOpacity={0.55} strokeWidth={2.5} strokeLinecap="round"
        >
          <title>practically decided: {span.species}</title>
        </line>
      ))}
    </>
  );
}

function MainLine({ segments, gapLinks }: { segments: string[]; gapLinks: GapLink[] }) {
  return (
    <>
      {segments.map(d => (
        <path key={d} d={d} fill="none" stroke={MAIN_COLOR} strokeWidth={1.6} strokeLinejoin="round" />
      ))}
      {gapLinks.map(link => (
        <line
          key={`g${link.x1}-${link.x2}`}
          x1={link.x1} y1={link.y1} x2={link.x2} y2={link.y2}
          stroke={MAIN_COLOR} strokeOpacity={0.35} strokeDasharray="3 2"
        />
      ))}
    </>
  );
}

function VariationLine({ path, points }: { path: string; points: VariationPoint[] }) {
  return (
    <>
      {path && (
        <path d={path} fill="none" stroke={VARIATION_COLOR} strokeWidth={1.8} strokeLinejoin="round" />
      )}
      {points.map(point => (
        <circle key={`v${point.turn}`} cx={point.px} cy={point.py} r={2.2} fill={VARIATION_COLOR} />
      ))}
    </>
  );
}

function LeadPoint({ scores, leadScore, leadDetail, playerNames, hitWidth, scales: { x, y }, onSelectTurn }: {
  scores: (number | null)[]; leadScore: number; leadDetail?: LeadAnalysis | null; playerNames: [string, string];
  hitWidth: number; scales: GraphScales; onSelectTurn: SelectTurn;
}) {
  const teamPreview = useTeamPreview();
  return (
    <>
      {typeof scores[0] === 'number' && (
        <line
          x1={x(0)} y1={y(leadScore)} x2={x(1)} y2={y(scores[0])}
          stroke="#cde" strokeOpacity={0.5} strokeDasharray="3 2"
        />
      )}
      <rect
        x={x(0) - 3.4} y={y(leadScore) - 3.4} width={6.8} height={6.8}
        transform={`rotate(45 ${x(0)} ${y(leadScore)})`}
        fill={leadScore >= 0 ? '#8ac' : '#c8a'}
        stroke="#cde" strokeWidth={1}
        style={{ pointerEvents: 'none' }}
      />
      <rect
        data-turn={0}
        x={x(0) - hitWidth / 2} y={0} width={hitWidth} height={HEIGHT}
        fill="transparent"
        style={onSelectTurn ? { cursor: 'pointer' } : undefined}
        onClick={onSelectTurn ? () => onSelectTurn(0) : undefined}
      >
        <title>{leadTooltip(playerNames, leadScore, leadDetail, teamPreview)}</title>
      </rect>
    </>
  );
}

function MainPoints({ scores, blunders, scales: { x, y } }: { scores: (number | null)[]; blunders: Set<number>; scales: GraphScales }) {
  return (
    <>
      {scores.map((score, index) => score === null ? null : (
        <circle
          key={`p${index}`}
          cx={x(index + 1)}
          cy={y(score)}
          r={blunders.has(index + 1) ? 3.4 : 2}
          fill={score >= 0 ? '#8ac' : '#c8a'}
          stroke={blunders.has(index + 1) ? '#f3a6a6' : 'none'}
          strokeWidth={blunders.has(index + 1) ? 1.6 : 0}
        />
      ))}
    </>
  );
}

const REVIEW_CIRCLE_R = 5.6;
const REVIEW_SQUARE = 11.2;

function ReviewMarks({ marks, scores, scales: { x, y } }: { marks: ReviewMark[]; scores: (number | null)[]; scales: GraphScales }) {
  return (
    <>
      {marks.map(({ turn, side }) => {
        const score = scores[turn - 1];
        if (score === null || score === undefined) return null;
        const common = {
          'data-review-mark': side, 'data-turn-mark': turn, fill: 'none', stroke: REVIEW_COLORS[side], strokeWidth: 1.4,
          style: { pointerEvents: 'none' as const },
        };
        return side === 'p1'
          ? <circle key={`m${turn}${side}`} cx={x(turn)} cy={y(score)} r={REVIEW_CIRCLE_R} {...common} />
          : <rect key={`m${turn}${side}`} x={x(turn) - REVIEW_SQUARE / 2} y={y(score) - REVIEW_SQUARE / 2} width={REVIEW_SQUARE} height={REVIEW_SQUARE} {...common} />;
      })}
    </>
  );
}

function MainHits({ scores, hitWidth, x, bands, onSelectTurn, titleArgs }: {
  scores: (number | null)[]; hitWidth: number; x: GraphScales['x']; onSelectTurn: SelectTurn;
  bands: Map<number, HitBand>;
  titleArgs: {
    evalErrors: (string | null)[] | undefined; blunders: Set<number>; first: number; decided: DecidedSignal[] | undefined;
    playerNames: [string, string]; faintedFractions: (number | null)[] | undefined;
  };
}) {
  return (
    <>
      {scores.map((score, index) => (
        <rect
          key={`h${index}`}
          data-turn={index + 1}
          x={x(index + 1) - hitWidth / 2}
          y={bands.get(index + 1)?.y ?? 0}
          width={hitWidth}
          height={bands.get(index + 1)?.height ?? HEIGHT}
          fill="transparent"
          style={onSelectTurn ? { cursor: 'pointer' } : undefined}
          onClick={onSelectTurn ? () => onSelectTurn(index + 1, 'main') : undefined}
        >
          <title>{hitTitle({ ...titleArgs, index, score })}</title>
        </rect>
      ))}
    </>
  );
}

/* Rendered after the main hits so they win the overlap; splitHitColumn splits a shared column by height. */
function VariationHits({ points, hitWidth, playerNames, bands, onSelectTurn }: {
  points: VariationPoint[]; hitWidth: number; playerNames: [string, string]; bands: Map<number, HitBand>; onSelectTurn: SelectTurn;
}) {
  return (
    <>
      {points.map(point => (
        <rect
          key={`vh${point.turn}`}
          data-turn={point.turn}
          data-line="variation"
          x={bands.has(point.turn) ? point.px - hitWidth / 2 : point.px - hitWidth / 4}
          y={bands.get(point.turn)?.y ?? 0}
          width={bands.has(point.turn) ? hitWidth : hitWidth / 2}
          height={bands.get(point.turn)?.height ?? HEIGHT}
          fill="transparent"
          style={onSelectTurn ? { cursor: 'pointer' } : undefined}
          onClick={onSelectTurn ? () => onSelectTurn(point.turn, 'variation') : undefined}
        >
          <title>{variationHitTitle(playerNames, point)}</title>
        </rect>
      ))}
    </>
  );
}

/** Evaluation line over the game; a graded blunder swing adds a shape ring and tooltip text, never colour alone. */
export function EvalGraph({ scores, playerNames, currentTurn, currentLine, onSelectTurn, leadScore, leadDetail, evalErrors, faintedFractions, decided, variation, maxTurn, reviewMarks }: EvalGraphProps) {
  const { svgRef, width } = useMeasuredWidth();

  const turns = scores.length;
  const lastTurn = Math.max(turns, lastVariationTurnOf(variation), maxTurn ?? 0);
  if (lastTurn === 0) return null;

  const hasLead = leadScore !== null && leadScore !== undefined;
  const first = hasLead ? 0 : 1;
  const scales = graphScales(width, first, lastTurn);
  const { x, y } = scales;
  const { segments, gapLinks } = mainLinePaths(scores, scales);
  const graded = new Set(reviewMarks?.map(mark => mark.turn));
  const blunders = new Set([...graphBlunders(scores)].filter(turn => graded.has(turn)));
  const hitWidth = (width - 2 * PAD_X) / Math.max(lastTurn - first, 1);
  const overlay = variationOverlay(variation, scores, scales);
  const spans = decidedSpans(decided, scores, x);
  const bands = sharedHitBands(overlay.points, scores, y);
  const current = currentTurn ?? -1;
  const highlight = highlightEdge({ currentTurn: current, scores, hasLead, leadScore, first, scales });
  const ring = ringScore({ currentLine, variation, scores, currentTurn: current, hasLead, leadScore, first });
  const titleArgs = { evalErrors, blunders, first, decided, playerNames, faintedFractions };

  return (
    <svg
      ref={svgRef}
      className="ps-eval-graph"
      viewBox={`0 0 ${width} ${HEIGHT}`}
      role="img"
      aria-label={`Evaluation over ${turns} turns for ${playerNames[0]} vs ${playerNames[1]}`}
    >
      <GraphFrame width={width} y={y} />
      {variation && <VariationBand variation={variation} first={first} variationEnd={overlay.end} x={x} />}
      <DecidedStrips spans={spans} />
      {current >= 1 && current <= lastTurn && (
        <line x1={x(current)} y1={2} x2={x(current)} y2={HEIGHT - 2} stroke="#8cf" strokeOpacity={0.3} />
      )}
      {highlight && (
        <line
          x1={highlight.x1} y1={highlight.y1} x2={highlight.x2} y2={highlight.y2}
          stroke="#8cf" strokeOpacity={0.55} strokeWidth={3.5} strokeLinecap="round"
        />
      )}
      <MainLine segments={segments} gapLinks={gapLinks} />
      <VariationLine path={overlay.path} points={overlay.points} />
      {hasLead && (
        <LeadPoint scores={scores} leadScore={leadScore} leadDetail={leadDetail} playerNames={playerNames} hitWidth={hitWidth} scales={scales} onSelectTurn={onSelectTurn} />
      )}
      <MainPoints scores={scores} blunders={blunders} scales={scales} />
      {reviewMarks && reviewMarks.length > 0 && <ReviewMarks marks={reviewMarks} scores={scores} scales={scales} />}
      <MainHits scores={scores} hitWidth={hitWidth} x={x} bands={bands.main} onSelectTurn={onSelectTurn} titleArgs={titleArgs} />
      <VariationHits points={overlay.points} hitWidth={hitWidth} playerNames={playerNames} bands={bands.gold} onSelectTurn={onSelectTurn} />
      {ring !== null && (
        <circle
          cx={x(current)} cy={y(ring)} r={4.5}
          fill="none" stroke="#fff" strokeWidth={1.6}
          style={{ pointerEvents: 'none' }}
        />
      )}
    </svg>
  );
}

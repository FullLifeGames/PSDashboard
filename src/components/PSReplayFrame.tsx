import { useEffect, useRef, useState } from 'react';
import {
  extendsLines, frameLines, useLiveAppend, useReplayBlobUrl, useSeekRequests, useSeekTurn, useSideReports, useTurnReports, useViewerFailed, type FrameSide, type SeekRequest,
} from '../hooks/useReplayFrame';
import { followFrame } from '../lib/replay-frame-follow';

interface Props {
  log: string;
  format?: string;
  p1?: string;
  p2?: string;
  title?: string;
  height?: number;
  seekTurn?: number;
  autoPlay?: boolean;
  liveUpdates?: boolean;
  /** 'hold' appends without seeking: the frame stays put while a play-out streams turns in. */
  liveAppendMode?: 'play' | 'follow-end' | 'hold';
  liveAppendTurn?: number | null;
  openAtTurn?: number | null;
  reloadKey?: string;
  viewpoint?: 'p1' | 'p2';
  onTurnChange?: (turn: number) => void;
  onSideChange?: (side: FrameSide) => void;
  /** False hides Color scheme and Music, which do nothing in the app's frames. Default true. */
  choosers?: boolean;
  /** One-shot seek for live-update frames, which ignore seekTurn after mount; bump `seq` to send, `play` starts it. */
  seekRequest?: SeekRequest | null;
}

interface DocumentProps extends Props {
  documentLog: string;
  documentSeekTurn?: number;
}

/** A Showdown replay viewer in an iframe (replay-embed.js); `seekTurn` seeks in place by postMessage. */
export function PSReplayFrame(props: Props) {
  const generation = useLiveDocumentGeneration(props.log, !!props.liveUpdates);
  const key = props.liveUpdates
    ? `live:${props.reloadKey ?? 'default'}:${generation}`
    : `static:${props.reloadKey ?? props.log.length}`;
  const opening = props.liveUpdates ? openingAt(props.log, props.openAtTurn) : null;
  return (
    <PSReplayFrameDocument
      key={key}
      {...props}
      documentLog={opening?.log ?? props.log}
      documentSeekTurn={opening ? opening.turn : props.seekTurn}
    />
  );
}

// The prefix shows the position before the turn and the append plays it: else a first turn opens on its end.
function openingAt(log: string, turn: number | null | undefined): { log: string; turn: number } | null {
  if (turn == null || turn < 1) return null;
  const lines = log.split('\n');
  const start = lines.indexOf(`|turn|${turn}`);
  if (start < 0 || !lines.slice(start + 1).some(Boolean)) return null;
  return { log: lines.slice(0, start + 1).join('\n'), turn };
}

// A log that no longer extends the last one starts a new document: appended, the old attack would play before the new.
function useLiveDocumentGeneration(log: string, liveUpdates: boolean): number {
  const [seen, setSeen] = useState({ log, generation: 0 });
  if (liveUpdates && log !== seen.log) {
    const appends = extendsLines(frameLines(seen.log), frameLines(log));
    setSeen({ log, generation: appends ? seen.generation : seen.generation + 1 });
  }
  return seen.generation;
}

function lastTurnOf(log: string): number {
  const turns = [...log.matchAll(/^\|turn\|(\d+)/gm)].map(match => Number(match[1]));
  return turns.length ? Math.max(...turns) : 0;
}

function EmptyFrame({ height }: { height: number }) {
  return (
    <div style={{
      height,
      background: '#1a2a4c',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      color: '#556',
      fontSize: 13,
    }}>
      No battle log loaded
    </div>
  );
}

function ViewerFailedLine() {
  return (
    <div role="status" style={{
      position: 'absolute',
      inset: 0,
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      pointerEvents: 'none',
      fontSize: 13,
      color: '#aebdd0',
    }}>
      Showdown&apos;s replay viewer did not load.
    </div>
  );
}

function onFrameLoad(frame: HTMLIFrameElement | null, followRef: { current: (() => void) | null }, seekTurn: number | undefined, autoPlay: boolean) {
  followRef.current?.();
  followRef.current = frame ? followFrame(frame) : null;
  if (seekTurn == null) return;
  frame?.contentWindow?.postMessage({ type: 'ps-seek-turn', turn: seekTurn, autoPlay }, '*');
}

function PSReplayFrameDocument({
  log,
  documentLog: initialDocumentLog,
  documentSeekTurn,
  format,
  p1,
  p2,
  title,
  height = 400,
  seekTurn,
  autoPlay,
  liveUpdates = false,
  liveAppendMode = 'follow-end',
  liveAppendTurn = null,
  reloadKey = 'default',
  viewpoint,
  onTurnChange,
  onSideChange,
  choosers = true,
  seekRequest = null,
}: DocumentProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const followRef = useRef<(() => void) | null>(null);
  useEffect(() => () => followRef.current?.(), []);
  const reportTurn = !!onTurnChange;
  const [documentLog] = useState(initialDocumentLog);
  const [lastTurn] = useState(() => lastTurnOf(documentLog));
  const [initialSeek] = useState(() => ({ seekTurn: documentSeekTurn, autoPlay }));
  // A live document seeks once, where it opened: a later seekTurn would end a turn playing in.
  const frameSeekTurn = liveUpdates ? initialSeek.seekTurn : seekTurn;

  const blobUrl = useReplayBlobUrl({
    documentLog, format, p1, p2, title, initialSeek, reportTurn, reportSide: !!onSideChange, hideChoosers: !choosers, viewpoint,
  });
  const lastReportedTurnRef = useTurnReports(onTurnChange, blobUrl);
  useSideReports(iframeRef, onSideChange);
  const requestedRef = useSeekRequests(iframeRef, seekRequest);
  useSeekTurn({ iframeRef, seekTurn: frameSeekTurn, lastTurn, autoPlay, blobUrl, liveUpdates, lastReportedTurnRef, requestedRef });
  const viewerFailed = useViewerFailed(iframeRef, blobUrl);
  useLiveAppend({ iframeRef, liveUpdates, reloadKey, blobUrl, documentLog, log, seekTurn, liveAppendMode, liveAppendTurn });

  if (!blobUrl) return <EmptyFrame height={height} />;

  // No sandbox: allow-scripts on a same-origin blob document strips itself (Firefox warns) and isolates nothing.
  return (
    <div style={{ position: 'relative' }}>
      <iframe
        ref={iframeRef}
        src={blobUrl}
        onLoad={() => onFrameLoad(iframeRef.current, followRef, liveUpdates && requestedRef.current ? undefined : frameSeekTurn, !!autoPlay)}
        style={{
          width: '100%',
          height: `var(--ps-frame-h, ${height}px)`,
          border: 'none',
          borderRadius: 5,
          background: '#344b6c',
          marginTop: 0,
        }}
        title={title || 'PS Replay'}
      />
      {viewerFailed && <ViewerFailedLine />}
    </div>
  );
}

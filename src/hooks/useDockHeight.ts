import { useCallback, useRef } from 'react';
import { appliedUiScale } from '../lib/ui-scale-store';

const PROPERTY = '--ps-dock-h';
const KEEP_CLEAR = '[data-dock-clear]';

// A sticky dock moves down past the column's edge instead of lying over a marked row.
function writeClearance(dock: HTMLElement): void {
  const column = dock.parentElement;
  const kept = column?.querySelectorAll(KEEP_CLEAR);
  let over = 0;
  if (column && kept?.length && getComputedStyle(dock).position === 'sticky') {
    const scale = appliedUiScale(document.documentElement);
    const top = column.getBoundingClientRect().top;
    const end = Math.max(...[...kept].map(element => (element.getBoundingClientRect().bottom - top) / scale + column.scrollTop));
    over = Math.ceil(end + dock.getBoundingClientRect().height / scale - column.clientHeight);
  }
  dock.style.bottom = over > 0 ? `${-over}px` : '';
}

// Anything that changes the height of the column or of a part of it can move a marked row.
function watchColumn(dock: HTMLElement): () => void {
  const column = dock.parentElement;
  const write = () => writeClearance(dock);
  write();
  if (!column || typeof ResizeObserver === 'undefined') return () => {};
  const sizes = new ResizeObserver(write);
  const observe = () => [column, ...column.children].forEach(element => sizes.observe(element));
  observe();
  const parts = new MutationObserver(() => { observe(); write(); });
  parts.observe(column, { childList: true });
  return () => { sizes.disconnect(); parts.disconnect(); };
}

/** Keeps the rows marked `data-dock-clear` free; `--ps-dock-h` holds the dock's height divided by the root's zoom. */
export function useDockHeight(): (element: HTMLElement | null) => void {
  const observer = useRef<ResizeObserver | null>(null);
  const column = useRef<(() => void) | null>(null);
  return useCallback((element: HTMLElement | null) => {
    observer.current?.disconnect();
    observer.current = null;
    column.current?.();
    column.current = element && watchColumn(element);
    const root = document.documentElement;
    if (!element) {
      root.style.removeProperty(PROPERTY);
      return;
    }
    const write = () => {
      root.style.setProperty(PROPERTY, `${Math.ceil(element.getBoundingClientRect().height / appliedUiScale(root))}px`);
      writeClearance(element);
    };
    write();
    if (typeof ResizeObserver === 'undefined') return;
    observer.current = new ResizeObserver(write);
    observer.current.observe(element);
  }, []);
}

function scrollClearOfFixedDock(dock: HTMLElement): void {
  if (getComputedStyle(dock).position !== 'fixed') return;
  const top = dock.getBoundingClientRect().top;
  const under = [...document.querySelectorAll(KEEP_CLEAR)]
    .map(element => element.getBoundingClientRect())
    .filter(box => box.top < window.innerHeight && box.bottom > top);
  if (under.length > 0) window.scrollBy(0, Math.max(...under.map(box => box.bottom)) - top);
}

/** Below 1050 px the page scrolls a marked row that a fixed dock opens over to just above the dock. */
export function useScrollClear(): (element: HTMLElement | null) => void {
  const observer = useRef<ResizeObserver | null>(null);
  return useCallback((dock: HTMLElement | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!dock) return;
    const scroll = () => scrollClearOfFixedDock(dock);
    scroll();
    if (typeof ResizeObserver === 'undefined' || !dock.parentElement) return;
    // On a phone the battle frame grows once it has loaded and pushes the row back under the dock.
    observer.current = new ResizeObserver(scroll);
    observer.current.observe(dock.parentElement);
  }, []);
}

const LEAST_TRAY_ROOM = 150;

function writeTrayRoom(tray: HTMLElement): void {
  const frame = document.querySelector<HTMLIFrameElement>('.ps-iframe-wrap iframe');
  const buttons = frame?.contentDocument?.querySelector('.replay-controls')?.getBoundingClientRect();
  let room = 0;
  if (frame && buttons && buttons.height > 0 && frame.clientHeight > 0) {
    const box = frame.getBoundingClientRect();
    const buttonsEnd = box.top + buttons.bottom * (box.height / frame.clientHeight);
    room = Math.floor((tray.getBoundingClientRect().bottom - buttonsEnd) / appliedUiScale(document.documentElement));
  }
  if (room >= LEAST_TRAY_ROOM) tray.style.setProperty('--ps-tray-room', `${room}px`);
  else tray.style.removeProperty('--ps-tray-room');
}

export function useTrayRoom(): (element: HTMLElement | null) => void {
  const release = useRef<(() => void) | null>(null);
  return useCallback((tray: HTMLElement | null) => {
    release.current?.();
    release.current = null;
    if (!tray) return;
    const write = () => writeTrayRoom(tray);
    write();
    window.addEventListener('resize', write);
    document.addEventListener('scroll', write, true);
    document.addEventListener('load', write, true);
    release.current = () => {
      window.removeEventListener('resize', write);
      document.removeEventListener('scroll', write, true);
      document.removeEventListener('load', write, true);
    };
  }, []);
}

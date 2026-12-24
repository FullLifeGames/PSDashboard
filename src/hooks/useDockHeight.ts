import { useCallback, useRef } from 'react';
import { appliedUiScale } from '../lib/ui-scale-store';

const PROPERTY = '--ps-dock-h';

/** Below 1050 px the dock is fixed at the bottom: its height goes to `--ps-dock-h`, divided by the root's zoom. */
export function useDockHeight(): (element: HTMLElement | null) => void {
  const observer = useRef<ResizeObserver | null>(null);
  return useCallback((element: HTMLElement | null) => {
    observer.current?.disconnect();
    observer.current = null;
    const root = document.documentElement;
    if (!element) {
      root.style.removeProperty(PROPERTY);
      return;
    }
    const write = () => root.style.setProperty(PROPERTY, `${Math.ceil(element.getBoundingClientRect().height / appliedUiScale(root))}px`);
    write();
    if (typeof ResizeObserver === 'undefined') return;
    observer.current = new ResizeObserver(write);
    observer.current.observe(element);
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

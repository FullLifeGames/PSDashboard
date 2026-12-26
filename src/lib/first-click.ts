import type { MouseEvent } from 'react';

/** A handler that ignores the later clicks of a double click: they were meant for the control that stood there. */
export function firstClick(run: () => void) {
  return (event: MouseEvent<HTMLElement>) => { if (event.detail < 2) run(); };
}

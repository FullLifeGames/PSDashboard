import type { Page, Route } from '@playwright/test';

export async function routeSmogon(page: Page, handler: (route: Route) => Promise<void> | void): Promise<void> {
  await page.route('https://data.pkmn.cc/**', handler);
  await page.route('https://pkmn.github.io/smogon/data/**', handler);
}

export const emptySmogon = (route: Route) =>
  route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({}) });

/** Holds every Smogon answer until the returned function runs; register it after the offline routes. */
export async function holdSmogon(page: Page): Promise<() => void> {
  let open = () => {};
  const gate = new Promise<void>(resolve => { open = resolve; });
  await routeSmogon(page, async route => {
    await gate;
    await emptySmogon(route).catch(() => {});
  });
  return open;
}

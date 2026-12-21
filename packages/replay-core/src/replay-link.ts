export function replayLinkId(replay: { id: string; password?: string }): string {
  return replay.password ? `${replay.id}-${replay.password}pw` : replay.id;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "25 Dec 2026, 14:05" in the reader's time zone; empty for a value that is no date. */
export function dateText(at: string | number): string {
  const time = new Date(at);
  if (Number.isNaN(time.getTime())) return '';
  const clock = [time.getHours(), time.getMinutes()].map(part => String(part).padStart(2, '0')).join(':');
  return `${time.getDate()} ${MONTHS[time.getMonth()]} ${time.getFullYear()}, ${clock}`;
}

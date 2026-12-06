/** Showdown's id of a name: its letters and digits in lower case ("Heavy-Duty Boots" -> "heavydutyboots"). */
export const toId = (text: string | null | undefined): string => (text ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');

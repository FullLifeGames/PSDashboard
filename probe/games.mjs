// The games of a shard. Fixture games come first; the rest from the fit corpus, by hash, 8 to 30 turns, public ids only; `skip` leaves out the games the choice was made on.
import { readdirSync, readFileSync } from 'node:fs'; import { createHash } from 'node:crypto';
export const FIX = { singles: 'smogtours-gen6ou-655336', doublesou: 'gen9doublesou-2663093831', vgc: 'gen9vgc2026regi-2630685175', championsou: 'gen9championsou-2628340185', championsvgc: 'gen9championsvgc2026regmc-2695803506' };
const RE = { singles: /^(smogtours-)?gen9ou-\d+\.json$/, doublesou: /^gen9doublesou-\d+\.json$/, vgc: /^gen9vgc2026reg[if]-\d+\.json$/, championsou: /^gen9championsou-\d+\.json$/, championsvgc: /^gen9championsvgc2026regm[cd]-\d+\.json$/ };
export function sample(family, count, skip = 0) {
  const h = s => createHash('sha1').update('l5' + s).digest('hex');
  const out = [];
  for (const f of readdirSync('.fit-corpus').filter(n => RE[family].test(n)).sort((a, b) => (h(a) < h(b) ? -1 : 1))) {
    const turns = (JSON.parse(readFileSync(`.fit-corpus/${f}`, 'utf8')).log.match(/\n\|turn\|/g) ?? []).length;
    if (turns >= 8 && turns <= 30) out.push(f.replace('.json', '')); if (out.length === count + skip) break;
  }
  return out.slice(skip);
}

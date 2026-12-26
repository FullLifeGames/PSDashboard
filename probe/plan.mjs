import { FIX, sample } from './games.mjs';
const all = [0, 1, 2, 3, 4, 5].flatMap(i => Object.keys(FIX).map(f => `${f}:${i === 0 ? FIX[f] : sample(f, 5, 6)[i - 1]}:${i % 2 ? 'd,base,d,base' : 'base,d,base,d'}`));
console.log(all.filter((_, i) => i % 8 === Number(process.env.SHARD)).join(' '));

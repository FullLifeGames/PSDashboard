import type { EndgameChild } from './children.ts';
import { OPEN, type Proven } from './prover-order.ts';

export function proveChildren(
  children: EndgameChild[], sources: number[], floor: number, prove: (child: EndgameChild, index: number) => Proven, worth: (proof: Proven) => number,
): Proven[] {
  const groups = new Map<number, number[]>();
  children.forEach((_, index) => { if (sources[index] < 0) groups.set(index, [index]); });
  sources.forEach((source, index) => { if (source >= 0) groups.get(source)!.push(index); });
  const shareOf = (members: number[]) => members.reduce((sum, index) => sum + children[index].share, 0);
  const order = [...groups.values()];
  if (floor > 0) order.sort((a, b) => shareOf(b) - shareOf(a));
  const proofs: Proven[] = children.map(() => OPEN);
  let [won, open] = [0, shareOf(children.map((_, index) => index))];
  for (const members of order) {
    const [source] = members;
    proofs[source] = prove(children[source], source);
    members.forEach(index => { proofs[index] = proofs[source]; });
    won += shareOf(members) * worth(proofs[source]);
    open -= shareOf(members);
    if (floor > 0 && won + open < floor - 1e-12) break;
  }
  return proofs;
}

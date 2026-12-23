import type { Battle } from '@pkmn/sim';

export type DamageEvent = 'BasePower' | 'ModifyAtk' | 'ModifySpA' | 'ModifyDef' | 'ModifySpD' | 'WeatherModifyDamage' |
  'ModifyDamage' | 'ModifyDamagePhase1' | 'ModifyDamagePhase2';
export type Handler = (this: never, ...args: never[]) => unknown;

/** Where the holder of an effect stands to one hit; `field`: the weather, the terrain, a pseudo weather. */
export type Seat = 'user' | 'foe' | 'userAlly' | 'foeAlly' | 'field';

/** What the game's own handlers put on one hit: on the power, on attack over defence, before and after the +2. */
export interface DamageModifiers { power: number; stat: number; early: number; late: number }

export interface Hook { event: DamageEvent; priority: number; handler: Handler }

export const FACT = { hp: 1, status: 2, gender: 4, transformed: 8, semiInvulnerable: 16, grounded: 32, allies: 64, volatiles: 128 } as const;

/** One effect of the Dex that speaks in a hit; `reads` and `state` grow as its handlers read, and never shrink. */
export interface Speaker {
  entry: { id: string; effectType?: string; flags?: { breakable?: 1 } };
  hooks: Record<Seat, readonly Hook[]>;
  modifiesMove: Handler | null;
  marksMove: Handler | null;
  reads: { user: number; foe: number };
  state: string[];
}

const HOOK = /^on(Any|Ally|Foe|Source)?(BasePower|Modify(?:Atk|SpA|Def|SpD|Damage(?:Phase[12])?)|WeatherModifyDamage)$/;
const SEATS: readonly Seat[] = ['user', 'foe', 'userAlly', 'foeAlly', 'field'];
const MAX_SHORTS = 50_000;
const NO_HOOKS: readonly Hook[] = [];

// The simulator runs a defence event on the target of the hit, every other one on its user.
function speaksFrom(seat: Seat, prefix: string, event: string): boolean {
  if (seat === 'field') return prefix === '';
  const [holder, other] = event === 'ModifyDef' || event === 'ModifySpD' ? ['foe', 'user'] : ['user', 'foe'];
  switch (prefix) {
    case 'Any': return true;
    case 'Source': return seat === other;
    case 'Ally': return seat === holder || seat === `${holder}Ally`;
    case 'Foe': return seat === other || seat === `${other}Ally`;
    default: return seat === holder;
  }
}

function readSpeaker(entry: Speaker['entry']): Speaker | null {
  const fields = entry as unknown as Record<string, unknown>;
  const hooks: Record<Seat, Hook[]> = { user: [], foe: [], userAlly: [], foeAlly: [], field: [] };
  let speaks = false;
  for (const name of Object.keys(fields)) {
    const match = HOOK.exec(name);
    if (!match || typeof fields[name] !== 'function') continue;
    const hook: Hook = { event: match[2] as DamageEvent, priority: Number(fields[`${name}Priority`] ?? 0), handler: fields[name] as Handler };
    for (const seat of SEATS) if (speaksFrom(seat, match[1] ?? '', match[2])) hooks[seat].push(hook);
    speaks = true;
  }
  const own = (name: string): Handler | null => (typeof fields[name] === 'function' ? fields[name] as Handler : null);
  const modifiesMove = entry.effectType === 'Ability' || entry.effectType === 'Item' ? own('onModifyMove') : null;
  const marksMove = own('onAnyTryPrimaryHit');
  if (!speaks && !modifiesMove && !marksMove) return null;
  return { entry, hooks: speaks ? hooks : { user: NO_HOOKS, foe: NO_HOOKS, userAlly: NO_HOOKS, foeAlly: NO_HOOKS, field: NO_HOOKS },
    modifiesMove, marksMove, reads: { user: 0, foe: 0 }, state: [] };
}

/** What one Dex's damage handlers are and have read, kept for the life of the worker. */
export class DamageHooks {
  /** Grows with every fact learned: a key built under an older version is built again. */
  version = 0;
  readonly volatiles: string[] = [];
  readonly answers = new Map<string, Map<string, DamageModifiers>>();
  private named = 0;
  private readonly shorts = new Map<string, string>();
  private readonly speakers = new Map<object, Speaker | null>();

  speakerOf(entry: object): Speaker | null {
    let speaker = this.speakers.get(entry);
    if (speaker === undefined) this.speakers.set(entry, speaker = readSpeaker(entry as Speaker['entry']));
    return speaker;
  }

  shortOf(text: string): string {
    let short = this.shorts.get(text);
    if (short === undefined) {
      // The count goes on after a clear: a name is never given twice.
      if (this.shorts.size >= MAX_SHORTS) this.shorts.clear();
      this.shorts.set(text, short = (this.named++).toString(36));
    }
    return short;
  }

  learnFact(speaker: Speaker, seat: 'user' | 'foe', fact: number): void {
    if (speaker.reads[seat] & fact) return;
    speaker.reads[seat] |= fact;
    this.version += 1;
  }

  learnVolatile(name: string): void {
    if (this.volatiles.includes(name)) return;
    this.volatiles.push(name);
    this.version += 1;
  }

  learnState(speaker: Speaker, name: string): void {
    if (speaker.state.includes(name)) return;
    speaker.state.push(name);
    this.version += 1;
  }
}

const byDex = new WeakMap<object, DamageHooks>();

export function damageHooks(dex: Battle['dex']): DamageHooks {
  let hooks = byDex.get(dex);
  if (!hooks) byDex.set(dex, hooks = new DamageHooks());
  return hooks;
}

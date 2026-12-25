import type { OpponentTeamInfo, RevealedPokemonInfo } from '@fulllifegames/replay-core';
import { useState } from 'react';
import { useEditorPools, useTeamDraft } from '../hooks/useTeamDraft';
import { ConfirmBanner } from './ConfirmBanner';
import { ModalDialog } from './ModalDialog';
import { PokemonRow } from './team-editor/PokemonRow';
import { withEditedStandIns } from '../lib/team-editor';

const RESET_QUESTION = 'Reset both teams of this replay to the inferred sets? Your edits are deleted.';

interface Props {
  title: string;
  teamInfo: OpponentTeamInfo;
  gen: number;
  format: string;
  onSave: (updatedInfo: OpponentTeamInfo) => void;
  onClose: () => void;
  missingMoves?: (entry: RevealedPokemonInfo) => string[];
  /** Given only where the replay has edits to drop. */
  onReset?: () => void;
}

export function TeamEditor({ title, teamInfo, gen, format, onSave, onClose, missingMoves, onReset }: Props) {
  const pools = useEditorPools(teamInfo, gen, format);
  const draft = useTeamDraft(teamInfo.pokemon, pools, format);
  const { pokemon } = draft;
  const [asking, setAsking] = useState(false);

  return (
    <ModalDialog title={title} closeLabel="Close team editor" onClose={onClose}>
        <div style={{ fontSize: 10, color: '#8899aa', marginBottom: 12 }}>
          Revealed, guessed, and manual values are shown separately. Editing a field marks it as manual.
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {pokemon.map((entry, i) => (
            <PokemonRow key={entry.species} entry={entry} index={i} gen={gen} pools={pools} draft={draft} missing={missingMoves?.(entry)} />
          ))}
        </div>

        <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
          <button type="button" className="ps-btn ps-btn-red" style={{ flex: 1 }} onClick={() => onSave({ pokemon: withEditedStandIns(pokemon, teamInfo.pokemon) })}>
            Save
          </button>
          <button type="button" className="ps-btn" style={{ flex: 1 }} onClick={onClose}>
            Cancel
          </button>
        </div>
        {onReset && (
          <button type="button" className="ps-btn" style={{ marginTop: 8, width: '100%' }} onClick={() => setAsking(true)}>
            Reset to inferred sets
          </button>
        )}
        {onReset && asking && (
          <ConfirmBanner message={RESET_QUESTION} proceedLabel="Reset" onProceed={onReset} onCancel={() => setAsking(false)} />
        )}
    </ModalDialog>
  );
}

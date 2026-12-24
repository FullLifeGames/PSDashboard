import { winPctText, type RankedChoice } from '@fulllifegames/eval-engine';
import { CardToggle } from './CardToggle';

export function QuickLookLeads({ choices }: { choices: RankedChoice[] }) {
  const rest = choices.filter(choice => choice.quickLook);
  if (rest.length === 0) return null;
  return (
    <div className="ps-eval-lines">
      <CardToggle label={`${rest.length} more lead${rest.length === 1 ? '' : 's'}`} lazy>
        <div className="ps-eval-line">The quick look puts these leads lower, so the engine did not play turn 1 for them.</div>
        {rest.map(choice => (
          <div key={choice.choice} className="ps-eval-line" style={{ color: '#9fb2cc' }}>
            {choice.label.replace(/^Lead /, '')} · {winPctText(choice.ev)} quick look
          </div>
        ))}
      </CardToggle>
    </div>
  );
}

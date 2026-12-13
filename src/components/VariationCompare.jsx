import { inr, delta } from '../lib/format';
import { hasRates, qtyText } from '../lib/variations';
import { Photo } from './ui';

// "Initially chosen → changes to → difference", the same for staff and clients.
// chosenId: highlight the approved option. pickedId/onPick: let the client pick an option.
export default function VariationCompare({ a, options, chosenId, pickedId, onPick }) {
  const unit = a.unit || 'unit';
  const rated = a.quantity != null && a.original_rate != null;
  const origCost = rated ? Number(a.quantity) * Number(a.original_rate) : null;
  return (
    <div className="var-compare">
      <div className="var-orig">
        <div className="var-label">Initially chosen</div>
        <div className="var-name">{a.original_choice || '—'}</div>
        {rated && <div className="var-math">{qtyText(a.quantity)} {unit} × {inr(a.original_rate)} = {inr(origCost)}</div>}
        {!rated && a.quantity != null && <div className="var-math">{qtyText(a.quantity)} {unit}</div>}
      </div>
      <div className="var-arrow" aria-hidden="true">↓</div>
      <div className="var-label" style={{ marginBottom: 6 }}>{options.length > 1 ? (onPick ? 'Choose the change' : 'Change options') : 'Changes to'}</div>
      <div role={onPick ? 'radiogroup' : undefined} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {options.map((o) => {
          const v = Number(o.cost_delta);
          const on = onPick ? pickedId === o.id : chosenId === o.id;
          const body = (
            <>
              {o.photo_path && <span className="sw"><Photo path={o.photo_path} alt="" /></span>}
              <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span className="var-name">{chosenId === o.id && !onPick ? '✔ ' : ''}{o.name}</span>
                {o.detail && <span className="small muted">{o.detail}</span>}
                {hasRates(a, o) && (
                  <span className="var-math">
                    Rate {inr(a.original_rate)} → {inr(o.new_rate)} per {unit} ({delta(Number(o.new_rate) - Number(a.original_rate)).replace('No extra cost', 'same rate')} per {unit})
                    <br />{qtyText(a.quantity)} {unit} × {inr(o.new_rate)} = {inr(Number(a.quantity) * Number(o.new_rate))}
                  </span>
                )}
                <span className={`var-diff ${v > 0 ? 'up' : v < 0 ? 'down' : ''}`}>
                  {v === 0 ? 'No change in cost' : `${v > 0 ? 'Extra cost' : 'Saving'} ${delta(v)}`}
                  {origCost != null && v !== 0 ? ` · new total ${inr(origCost + v)}` : ''}
                </span>
              </span>
              {onPick && <span className="radio" />}
            </>
          );
          return onPick
            ? <button key={o.id} type="button" role="radio" aria-checked={on} className={`option ${on ? 'on' : ''}`} onClick={() => onPick(o.id)}>{body}</button>
            : <div key={o.id} className={`option static ${on ? 'on' : ''}`}>{body}</div>;
        })}
      </div>
    </div>
  );
}

import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../lib/auth';
import { useProject } from './ClientLayout';
import { inr, shortDate, longDate } from '../../lib/format';
import { Icon, Spinner, ErrorBox } from '../../components/ui';
import VariationCompare from '../../components/VariationCompare';
import { categoryLabel } from '../../lib/variations';

export default function Approvals() {
  const { project } = useProject();
  const [data, setData] = useState(null);
  
  const load = useCallback(async () => {
    const [a, o, b, vb] = await Promise.all([
      supabase.from('approvals').select('*').eq('project_id', project.id).neq('status', 'cancelled').order('created_at', { ascending: false }),
      supabase.from('approval_options').select('*').eq('project_id', project.id).order('position'),
      supabase.from('bills').select('*').eq('project_id', project.id).eq('status', 'due').order('number'),
      supabase.from('bills').select('id,number,amount,status,approval_id').eq('project_id', project.id).not('approval_id', 'is', null),
    ]);
    setData({ approvals: a.data || [], options: o.data || [], bills: (b.data || []).filter((x) => Number(x.amount) > 0), vbills: vb.data || [] });
  }, [project.id]);

  useEffect(() => {
    load();
    const ch = supabase.channel(`appr-${project.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'approvals', filter: `project_id=eq.${project.id}` }, load)
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [load, project.id]);

  if (!data) return <Spinner />;
  const open = data.approvals.filter((a) => a.status === 'open');
  const done = data.approvals.filter((a) => a.status === 'decided');
  const optionsOf = (id) => data.options.filter((o) => o.approval_id === id);

  return (
    <div className="screen no-tabs">
      <div className="back-head">
        <Link to="/" className="icon-btn" aria-label="Back to home"><Icon name="back" stroke={2.2} /></Link>
        <h1>Variations</h1>
      </div>
      <div className="content">
        {open.length === 0 && data.bills.length === 0 && <div className="card empty">Nothing waiting for you right now.</div>}

        {open.map((a) => <OpenDecision key={a.id} a={a} options={optionsOf(a.id)} onDone={load} />)}

        {data.bills.map((b) => (
          <div key={b.id} className="card" style={{ gap: 6 }}>
            <div className="between"><span style={{ fontWeight: 600 }}>Bill {String(b.number).padStart(2, '0')} · {b.title}</span>{b.due_date && <span className="small amber" style={{ fontWeight: 600 }}>Due {shortDate(b.due_date)}</span>}</div>
            <div className="muted" style={{ fontSize: 13 }}>{inr(b.amount)} · open the bill to check measurements, then pay.</div>
            <Link to="/payments" style={{ fontWeight: 600, fontSize: 14, minHeight: 44, display: 'flex', alignItems: 'center' }}>Open bill</Link>
          </div>
        ))}

        {done.length > 0 && (
          <>
            <div className="section-label">Approved by you</div>
            {done.map((a) => {
              const o = data.options.find((x) => x.id === a.chosen_option_id);
              const bill = data.vbills.find((x) => x.approval_id === a.id);
              return (
                <div key={a.id} className="card" style={{ gap: 10 }}>
                  <div className="between"><span className="card-title">{a.reference ? `${a.reference} · ` : ''}{a.title}</span><span className="pill done">Approved</span></div>
                  <div className="small muted">{categoryLabel(a.category, true)}{a.decided_at ? ` · approved ${longDate(a.decided_at)}${a.decided_by_name ? ` by ${a.decided_by_name}` : ''}` : ''}</div>
                  <VariationCompare a={a} options={o ? [o] : []} chosenId={o?.id} />
                  {bill && <div className="small">{Number(bill.amount) > 0 ? 'Invoice' : 'Credit'} {String(bill.number).padStart(2, '0')}: {inr(bill.amount)} · {bill.status === 'paid' ? 'paid' : <Link to="/payments">open in Payments</Link>}</div>}
                  <div className="small muted">To change an approved variation, message your project manager.</div>
                </div>
              );
            })}
          </>
        )}
      </div>
    </div>
  );
}

function OpenDecision({ a, options, onDone }) {
  const { profile } = useAuth();
  const [picked, setPicked] = useState(options.length === 1 ? options[0].id : null);
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const chosen = options.find((o) => o.id === picked);
  const v = Number(chosen?.cost_delta || 0);

  async function submit() {
    if (!chosen || !agree) return;
    setBusy(true); setError(null);
    const { error: e } = await supabase.rpc('decide_approval', { p_approval: a.id, p_option: chosen.id, p_agree: true });
    setBusy(false);
    if (e) setError(e); else onDone();
  }

  return (
    <div className="card" style={{ gap: 12 }}>
      <div className="between">
        <span className="card-title">{a.reference ? `${a.reference} · ` : ''}{a.title}</span>
        {a.due_date && <span className="pill due">By {shortDate(a.due_date)}</span>}
      </div>
      <div className="small muted">{categoryLabel(a.category, true)}</div>
      {a.description && <div className="muted" style={{ fontSize: 13.5, whiteSpace: 'pre-wrap' }}>{a.description}</div>}
      <VariationCompare a={a} options={options} pickedId={picked} onPick={(id) => { setPicked(id); setAgree(false); }} />
      {chosen && (
        <>
          <div className="var-summary">
            <b>{a.original_choice || 'Original'}</b> → <b>{chosen.name}</b><br />
            {v > 0 && <>Your project cost goes up by <b>{inr(v)}</b>. An invoice for {inr(v)} will be added to your bills today.</>}
            {v < 0 && <>Your project cost goes down by <b>{inr(-v)}</b>. A credit of {inr(-v)} will be added to your bills today.</>}
            {v === 0 && <>This does not change your project cost.</>}
          </div>
          <label className="var-agree">
            <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
            <span>
              I approve this variation{a.reference ? ` (${a.reference})` : ''}. I understand that it {v > 0 ? `increases my project cost by ${inr(v)}` : v < 0 ? `reduces my project cost by ${inr(-v)}` : 'does not change my project cost'}
              {v !== 0 ? ` and that ${v > 0 ? 'an invoice' : 'a credit'} for this amount will be created automatically in my bills.` : '.'} Once submitted, only my project manager can reopen it.
            </span>
          </label>
        </>
      )}
      <ErrorBox error={error} />
      <button className="btn" disabled={!chosen || !agree || busy} onClick={submit}>
        {busy ? 'Submitting…' : !chosen ? 'Pick one option' : !agree ? 'Tick the box above to approve' : 'Approve variation'}
      </button>
      <div className="small muted">Your approval is recorded with your name{profile?.full_name ? ` (${profile.full_name})` : ''} and the time.</div>
    </div>
  );
}

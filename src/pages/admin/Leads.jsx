import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { COMPANY } from '../../company';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../lib/auth';
import { inr, longDate, shortDate } from '../../lib/format';
import { todayStr } from '../../lib/schedule';
import { Spinner, ErrorBox, Sheet, useToast } from '../../components/ui';

// ---------- Choices (kept in step with migration-34-leads.sql) ----------
export const STAGES = [
  ['new', 'New'], ['contacted', 'Contacted'], ['site_visit', 'Site visit'],
  ['quotation', 'Quotation sent'], ['negotiation', 'Negotiation'], ['won', 'Won'], ['lost', 'Lost'],
];
const SOURCES = [
  ['instagram', 'Instagram'], ['facebook', 'Facebook'], ['influencer', 'Influencer'], ['referral', 'Referral'],
  ['walk_in', 'Walk-in'], ['website', 'Website'], ['whatsapp', 'WhatsApp'], ['phone', 'Phone call'], ['other', 'Other'],
];
const TYPES = [
  ['house', 'House'], ['villa', 'Villa'], ['farm_house', 'Farm house'], ['resort', 'Resort'], ['commercial', 'Commercial'],
  ['renovation', 'Renovation'], ['fit_out', 'Fit-out'], ['manpower', 'Manpower supply'], ['other', 'Other'],
];
const label = (list, v) => (list.find(([k]) => k === v) || [v, v])[1];
const stageLabel = (s) => label(STAGES, s);
const OPEN = (s) => s !== 'won' && s !== 'lost';
const SYM = COMPANY.symbol.trim();

const stageClass = (s) => (s === 'won' ? 'done' : s === 'lost' ? 'upcoming' : s === 'new' ? 'due' : 'current');
const digits = (p) => (p || '').replace(/\D/g, '');

function followText(l, today) {
  if (!l.next_follow_up || !OPEN(l.stage)) return null;
  if (l.next_follow_up < today) return { text: `Follow-up overdue · ${shortDate(l.next_follow_up)}`, late: true };
  if (l.next_follow_up === today) return { text: 'Follow up today', late: true };
  return { text: `Next follow-up ${shortDate(l.next_follow_up)}`, late: false };
}

const EMPTY = {
  name: '', phone: '', email: '', source: 'instagram', project_type: 'house', location: '', plot_size: '',
  budget: '', stage: 'new', next_follow_up: '', notes: '', assigned_to: '', lost_reason: '',
};

function useStaffList(enabled) {
  const [staff, setStaff] = useState([]);
  useEffect(() => {
    if (!enabled) return;
    supabase.from('profiles').select('id, full_name, role').in('role', ['staff', 'admin']).order('full_name')
      .then(({ data }) => setStaff(data || []));
  }, [enabled]);
  return staff;
}

// ---------- Form used for adding and editing ----------
function LeadForm({ value, onChange, isAdmin, staff }) {
  const set = (k) => (e) => onChange({ ...value, [k]: e.target.value });
  return (
    <div className="form-grid">
      <label className="field"><span>Name</span><input className="input" required value={value.name} onChange={set('name')} placeholder="Client name" /></label>
      <label className="field"><span>Phone / WhatsApp</span><input className="input" type="tel" value={value.phone} onChange={set('phone')} placeholder={COMPANY.key === 'dubai' ? '+971 50 123 4567' : '+91 98470 12345'} /></label>
      <label className="field"><span>Email</span><input className="input" type="email" value={value.email} onChange={set('email')} placeholder="optional" /></label>
      <label className="field"><span>Source</span>
        <select className="select" value={value.source} onChange={set('source')}>{SOURCES.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select>
      </label>
      <label className="field"><span>Project type</span>
        <select className="select" value={value.project_type} onChange={set('project_type')}>{TYPES.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select>
      </label>
      <label className="field"><span>Plot location</span><input className="input" value={value.location} onChange={set('location')} placeholder={COMPANY.key === 'dubai' ? 'e.g. Al Barsha, Dubai' : 'e.g. Agali, Attappadi'} /></label>
      <label className="field"><span>Plot size</span><input className="input" value={value.plot_size} onChange={set('plot_size')} placeholder={COMPANY.key === 'dubai' ? 'e.g. 5,000 sq ft' : 'e.g. 10 cents'} /></label>
      <label className="field"><span>{`Budget (${SYM})`}</span><input className="input" type="number" min="0" step="any" value={value.budget} onChange={set('budget')} placeholder="optional" /></label>
      <label className="field"><span>Stage</span>
        <select className="select" value={value.stage} onChange={set('stage')}>{STAGES.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select>
      </label>
      {value.stage === 'lost' && (
        <label className="field"><span>Why lost?</span><input className="input" value={value.lost_reason} onChange={set('lost_reason')} placeholder="e.g. budget too low, chose another builder" /></label>
      )}
      <label className="field"><span>Next follow-up</span><input className="input" type="date" value={value.next_follow_up || ''} onChange={set('next_follow_up')} /></label>
      {isAdmin && (
        <label className="field"><span>Assigned to</span>
          <select className="select" value={value.assigned_to || ''} onChange={set('assigned_to')}>
            <option value="">Me</option>
            {staff.map((s) => <option key={s.id} value={s.id}>{s.full_name || 'Unnamed'}{s.role === 'admin' ? ' (admin)' : ''}</option>)}
          </select>
        </label>
      )}
    </div>
  );
}

function clean(f) {
  return {
    name: f.name.trim(), phone: f.phone.trim(), email: f.email.trim(), source: f.source, project_type: f.project_type,
    location: f.location.trim(), plot_size: f.plot_size.trim(), budget: f.budget === '' || f.budget === null ? null : Number(f.budget),
    stage: f.stage, next_follow_up: f.next_follow_up || null, lost_reason: f.stage === 'lost' ? (f.lost_reason || '').trim() : '',
    ...(f.assigned_to ? { assigned_to: f.assigned_to } : {}),
  };
}

// ---------- List ----------
export default function Leads() {
  const { isAdmin, user } = useAuth();
  const [params, setParams] = useSearchParams();
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const [f, setF] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [toast, say] = useToast();
  const staff = useStaffList(isAdmin);
  const today = todayStr();
  const filter = params.get('due') ? 'due' : params.get('stage') || 'open';

  const load = useCallback(async () => {
    const { data, error: e } = await supabase.from('leads')
      .select('*, assignee:profiles!leads_assigned_to_fkey(full_name)')
      .order('updated_at', { ascending: false });
    if (e) setError(e); else setRows(data || []);
  }, []);
  useEffect(() => { load(); }, [load]);

  const counts = useMemo(() => {
    const c = { open: 0, due: 0 };
    (rows || []).forEach((l) => {
      c[l.stage] = (c[l.stage] || 0) + 1;
      if (OPEN(l.stage)) c.open += 1;
      if (OPEN(l.stage) && l.next_follow_up && l.next_follow_up <= today) c.due += 1;
    });
    return c;
  }, [rows, today]);

  async function add(e) {
    e.preventDefault();
    setBusy(true); setError(null);
    const body = clean(f);
    const { data, error: err } = await supabase.from('leads').insert(body).select('id').single();
    if (!err && f.notes.trim()) await supabase.from('lead_notes').insert({ lead_id: data.id, body: f.notes.trim() });
    setBusy(false);
    if (err) { setError(err); return; }
    setAdding(false); setF(EMPTY); say('Lead added'); load();
  }

  if (!rows && !error) return <Spinner />;
  const s = q.trim().toLowerCase();
  const shown = (rows || []).filter((l) => {
    if (filter === 'open' && !OPEN(l.stage)) return false;
    if (filter === 'due' && !(OPEN(l.stage) && l.next_follow_up && l.next_follow_up <= today)) return false;
    if (!['open', 'due', 'all'].includes(filter) && l.stage !== filter) return false;
    return !s || [l.name, l.phone, l.email, l.location].some((v) => (v || '').toLowerCase().includes(s));
  }).sort((a, b) => {
    if (filter === 'due' || filter === 'open') return (a.next_follow_up || '9999').localeCompare(b.next_follow_up || '9999');
    return 0;
  });
  const pick = (k) => setParams(k === 'open' ? {} : k === 'due' ? { due: '1' } : { stage: k });
  const chip = (k, t, n) => (
    <button key={k} type="button" className={`chip ${filter === k ? 'on' : ''}`} onClick={() => pick(k)}>{t}{n ? ` · ${n}` : ''}</button>
  );

  return (
    <>
      <div className="between">
        <h1>Leads</h1>
        <button className="btn" onClick={() => { setF(EMPTY); setAdding(true); }}>+ Add lead</button>
      </div>
      <div className="small muted">
        {isAdmin ? 'You see every lead. Staff see the leads they added or that are assigned to them.' : 'Leads you added or that are assigned to you.'}
        {' '}Each morning at 9 am you get one alert for the leads due for follow-up.
      </div>

      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        {chip('open', 'Open', counts.open)}
        {chip('due', 'Due today', counts.due)}
        {STAGES.map(([k, t]) => chip(k, t, counts[k]))}
        {chip('all', 'All', (rows || []).length)}
      </div>
      <input className="input" placeholder="Search name, phone, email or place" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search leads" />
      <ErrorBox error={error} />

      <div className="card" style={{ padding: '4px 16px' }}>
        {shown.map((l) => {
          const fu = followText(l, today);
          return (
            <Link key={l.id} to={`/admin/leads/${l.id}`} className="list-row" style={{ color: 'inherit', textDecoration: 'none', alignItems: 'flex-start' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="between" style={{ gap: 8 }}>
                  <b style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{l.name}</b>
                  <span className={`pill ${stageClass(l.stage)}`}>{stageLabel(l.stage)}</span>
                </div>
                <div className="small muted">
                  {[label(TYPES, l.project_type), l.location, l.budget != null ? inr(l.budget) : null, label(SOURCES, l.source)].filter(Boolean).join(' · ')}
                </div>
                <div className="small" style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  {fu && <span style={{ color: fu.late ? 'var(--red, #b42318)' : 'var(--muted)', fontWeight: fu.late ? 600 : 400 }}>{fu.text}</span>}
                  {isAdmin && <span className="muted">{l.assigned_to === user.id ? 'You' : l.assignee?.full_name || 'Unassigned'}</span>}
                </div>
              </div>
            </Link>
          );
        })}
        {shown.length === 0 && <div className="list-row muted">{(rows || []).length ? 'No leads here.' : 'No leads yet. Add the first one.'}</div>}
      </div>

      {adding && (
        <Sheet title="Add a lead" onClose={() => setAdding(false)}>
          <form onSubmit={add} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <LeadForm value={f} onChange={setF} isAdmin={isAdmin} staff={staff} />
            <label className="field"><span>First note</span><textarea className="textarea" rows={3} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} placeholder="What do they want? Anything said on the call." /></label>
            <ErrorBox error={error} />
            <button className="btn" disabled={busy || !f.name.trim()}>{busy ? 'Saving…' : 'Save lead'}</button>
          </form>
        </Sheet>
      )}
      {toast}
    </>
  );
}

// ---------- One lead ----------
export function LeadDetail() {
  const { id } = useParams();
  const nav = useNavigate();
  const { isAdmin } = useAuth();
  const [lead, setLead] = useState(null);
  const [f, setF] = useState(null);
  const [notes, setNotes] = useState([]);
  const [note, setNote] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [missing, setMissing] = useState(false);
  const [toast, say] = useToast();
  const staff = useStaffList(isAdmin);
  const today = todayStr();

  const load = useCallback(async () => {
    const [{ data: l, error: e }, { data: n }] = await Promise.all([
      supabase.from('leads').select('*, creator:profiles!leads_created_by_fkey(full_name), assignee:profiles!leads_assigned_to_fkey(full_name)').eq('id', id).maybeSingle(),
      supabase.from('lead_notes').select('*').eq('lead_id', id).order('created_at', { ascending: false }),
    ]);
    if (e) { setError(e); return; }
    if (!l) { setMissing(true); return; }
    setLead(l);
    setF({ ...EMPTY, ...l, budget: l.budget ?? '', next_follow_up: l.next_follow_up || '', assigned_to: l.assigned_to || '', notes: '' });
    setNotes(n || []);
  }, [id]);
  useEffect(() => { load(); }, [load]);

  async function save(e) {
    e.preventDefault();
    setBusy(true); setError(null);
    const body = clean(f);
    if (!isAdmin) delete body.assigned_to;
    const { error: err } = await supabase.from('leads').update(body).eq('id', id);
    setBusy(false);
    if (err) { setError(err); return; }
    say('Saved'); load();
  }

  async function quickStage(stage) {
    setError(null);
    const { error: err } = await supabase.from('leads').update({ stage }).eq('id', id);
    if (err) setError(err); else { say(`Moved to ${stageLabel(stage)}`); load(); }
  }

  async function addNote(e) {
    e.preventDefault();
    if (!note.trim()) return;
    const { error: err } = await supabase.from('lead_notes').insert({ lead_id: id, body: note.trim() });
    if (err) { setError(err); return; }
    setNote(''); load();
  }

  async function remove() {
    if (!window.confirm(`Delete the lead "${lead.name}" and its notes?\n\nThis can't be undone.`)) return;
    const { error: err } = await supabase.from('leads').delete().eq('id', id);
    if (err) setError(err); else nav('/admin/leads');
  }

  if (missing) return <div className="card">This lead doesn't exist, or it isn't assigned to you. <Link to="/admin/leads">Back to leads</Link></div>;
  if (!lead || !f) return error ? <ErrorBox error={error} /> : <Spinner />;
  const fu = followText(lead, today);
  const idx = STAGES.findIndex(([k]) => k === lead.stage);
  const next = OPEN(lead.stage) && idx < 4 ? STAGES[idx + 1] : null;
  const tel = digits(lead.phone);

  return (
    <>
      <Link to="/admin/leads" className="small">← All leads</Link>
      <div className="between" style={{ gap: 10, flexWrap: 'wrap' }}>
        <h1 style={{ margin: 0 }}>{lead.name}</h1>
        <span className={`pill ${stageClass(lead.stage)}`}>{stageLabel(lead.stage)}</span>
      </div>
      <div className="small muted">
        Added {longDate(lead.created_at)}{lead.creator?.full_name ? ` by ${lead.creator.full_name}` : ''}
        {' · '}Assigned to {lead.assignee?.full_name || 'nobody'}
        {fu && <> · <span style={{ color: fu.late ? 'var(--red, #b42318)' : undefined, fontWeight: fu.late ? 600 : 400 }}>{fu.text}</span></>}
      </div>

      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        {tel && <a className="btn ghost small" href={`tel:+${tel}`}>Call</a>}
        {tel && <a className="btn ghost small" href={`https://wa.me/${tel}`} target="_blank" rel="noreferrer">WhatsApp</a>}
        {lead.email && <a className="btn ghost small" href={`mailto:${lead.email}`}>Email</a>}
        {next && <button className="btn small" onClick={() => quickStage(next[0])}>{`Move to ${next[1]}`}</button>}
        {OPEN(lead.stage) && lead.stage !== 'new' && <button className="btn small" style={{ background: 'var(--green)' }} onClick={() => quickStage('won')}>Won</button>}
      </div>
      <ErrorBox error={error} />

      <form className="card" onSubmit={save}>
        <div className="card-title">Details</div>
        <LeadForm value={f} onChange={setF} isAdmin={isAdmin} staff={staff} />
        <div className="row" style={{ gap: 8 }}>
          <button className="btn" disabled={busy || !f.name.trim()}>{busy ? 'Saving…' : 'Save changes'}</button>
          {isAdmin && <button type="button" className="btn danger" onClick={remove}>Delete lead</button>}
        </div>
      </form>

      <div className="card">
        <div className="card-title">Notes &amp; history</div>
        <form onSubmit={addNote} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <textarea className="textarea" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add a note: call result, site visit, what they asked for…" aria-label="New note" />
          <div><button className="btn small" disabled={!note.trim()}>Add note</button></div>
        </form>
        {notes.map((n) => (
          <div key={n.id} className="list-row" style={{ alignItems: 'flex-start' }}>
            <div style={{ flex: 1 }}>
              <div style={{ whiteSpace: 'pre-wrap', fontWeight: n.kind === 'note' ? 400 : 600 }}>{n.body}</div>
              <div className="small muted">{n.author_name || 'App'} · {new Date(n.created_at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: COMPANY.tz })}</div>
            </div>
          </div>
        ))}
      </div>
      {toast}
    </>
  );
}

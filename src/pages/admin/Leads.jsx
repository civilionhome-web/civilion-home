import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { COMPANY } from '../../company';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../lib/auth';
import { inr, longDate, shortDate } from '../../lib/format';
import { todayStr } from '../../lib/schedule';
import { Spinner, ErrorBox, Sheet, useToast } from '../../components/ui';

// ---------- Choices ----------
// Stages come from the lead_stages table (migration 35): staff can add their own (migration 44).
// Each stage has a kind: open (still being worked), won or lost.
const SOURCES = [
  ['instagram', 'Instagram'], ['facebook', 'Facebook'], ['influencer', 'Influencer'], ['referral', 'Referral'],
  ['walk_in', 'Walk-in'], ['website', 'Website'], ['whatsapp', 'WhatsApp'], ['phone', 'Phone call'], ['other', 'Other'],
];
const TYPES = [
  ['house', 'House'], ['villa', 'Villa'], ['farm_house', 'Farm house'], ['resort', 'Resort'], ['commercial', 'Commercial'],
  ['renovation', 'Renovation'], ['fit_out', 'Fit-out'], ['manpower', 'Manpower supply'], ['other', 'Other'],
];
const label = (list, v) => (list.find(([k]) => k === v) || [v, v])[1];
const SYM = COMPANY.symbol.trim();

function useStages() {
  const [stages, setStages] = useState(null);
  const load = useCallback(() => supabase.from('lead_stages').select('*').order('position').order('created_at')
    .then(({ data }) => setStages((data || []).slice().sort((x, y) => x.position - y.position || String(x.created_at).localeCompare(String(y.created_at))))), []);
  useEffect(() => { load(); }, [load]);
  const by = useMemo(() => Object.fromEntries((stages || []).map((st) => [st.key, st])), [stages]);
  const firstOpen = (stages || []).find((st) => st.kind === 'open' && !st.hidden)?.key;
  return {
    stages: stages || [], ready: stages !== null, reload: load,
    labelOf: (k) => by[k]?.label || k,
    kindOf: (k) => by[k]?.kind || 'open',
    classOf: (k) => { const kd = by[k]?.kind; return kd === 'won' ? 'done' : kd === 'lost' ? 'upcoming' : k === firstOpen ? 'due' : 'current'; },
    firstOpen,
  };
}
const digits = (p) => (p || '').replace(/\D/g, '');

function followText(l, today, open) {
  if (!l.next_follow_up || !open) return null;
  if (l.next_follow_up < today) return { text: `Follow-up overdue · ${shortDate(l.next_follow_up)}`, late: true };
  if (l.next_follow_up === today) return { text: 'Follow up today', late: true };
  return { text: `Next follow-up ${shortDate(l.next_follow_up)}`, late: false };
}

const EMPTY = {
  name: '', phone: '', email: '', source: 'instagram', project_type: 'house', location: '', plot_size: '',
  budget: '', stage: '', next_follow_up: '', notes: '', assigned_to: '', lost_reason: '',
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
function LeadForm({ value, onChange, isAdmin, staff, st }) {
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
        <select className="select" value={value.stage} onChange={set('stage')}>
          {st.stages.filter((x) => !x.hidden || x.key === value.stage).map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
        </select>
      </label>
      {st.kindOf(value.stage) === 'lost' && (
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

function clean(f, st) {
  return {
    name: f.name.trim(), phone: f.phone.trim(), email: f.email.trim(), source: f.source, project_type: f.project_type,
    location: f.location.trim(), plot_size: f.plot_size.trim(), budget: f.budget === '' || f.budget === null ? null : Number(f.budget),
    stage: f.stage || st.firstOpen, next_follow_up: f.next_follow_up || null, lost_reason: st.kindOf(f.stage) === 'lost' ? (f.lost_reason || '').trim() : '',
    ...(f.assigned_to ? { assigned_to: f.assigned_to } : {}),
  };
}

// ---------- List ----------
// The notes written on a lead (newest first), shown on the leads list so its status is clear without opening it
function noteDate(iso) {
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: COMPANY.tz });
}
function LeadNotesPreview({ notes }) {
  const list = (notes || []).filter((n) => n.kind === 'note').sort((a, b) => b.created_at.localeCompare(a.created_at));
  if (!list.length) return null;
  return (
    <div className="lead-notes">
      {list.map((n) => (
        <div key={n.id} className="lead-note">
          <span className="lead-note-meta">{noteDate(n.created_at)}{n.author_name ? ` · ${n.author_name.split(' ')[0]}` : ''}</span>
          <span className="lead-note-body">{n.body}</span>
        </div>
      ))}
    </div>
  );
}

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
  const st = useStages();
  const [managing, setManaging] = useState(false);
  const today = todayStr();
  const filter = params.get('due') ? 'due' : params.get('stage') || 'open';

  const load = useCallback(async () => {
    const { data, error: e } = await supabase.from('leads')
      .select('*, assignee:profiles!leads_assigned_to_fkey(full_name), lead_notes(id, kind, body, author_name, created_at)')
      .order('updated_at', { ascending: false });
    if (e) setError(e); else setRows(data || []);
  }, []);
  useEffect(() => { load(); }, [load]);

  const counts = useMemo(() => {
    const c = { open: 0, due: 0 };
    (rows || []).forEach((l) => {
      const open = st.kindOf(l.stage) === 'open';
      c[l.stage] = (c[l.stage] || 0) + 1;
      if (open) c.open += 1;
      if (open && l.next_follow_up && l.next_follow_up <= today) c.due += 1;
    });
    return c;
  }, [rows, today, st]);

  async function add(e) {
    e.preventDefault();
    setBusy(true); setError(null);
    const body = clean(f, st);
    const { data, error: err } = await supabase.from('leads').insert(body).select('id').single();
    if (!err && f.notes.trim()) await supabase.from('lead_notes').insert({ lead_id: data.id, body: f.notes.trim() });
    setBusy(false);
    if (err) { setError(err); return; }
    setAdding(false); setF(EMPTY); say('Lead added'); load();
  }

  if ((!rows && !error) || !st.ready) return <Spinner />;
  const s = q.trim().toLowerCase();
  const isOpen = (l) => st.kindOf(l.stage) === 'open';
  const shown = (rows || []).filter((l) => {
    if (filter === 'open' && !isOpen(l)) return false;
    if (filter === 'due' && !(isOpen(l) && l.next_follow_up && l.next_follow_up <= today)) return false;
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
        <div className="row" style={{ gap: 8 }}>
          <button className="btn ghost" onClick={() => setManaging(true)}>Stages</button>
          <button className="btn" onClick={() => { setF({ ...EMPTY, stage: st.firstOpen || '' }); setAdding(true); }}>+ Add lead</button>
        </div>
      </div>
      <div className="small muted">
        {isAdmin ? 'You see every lead. Staff see the leads they added or that are assigned to them.' : 'Leads you added or that are assigned to you.'}
        {' '}Each morning at 9 am you get one alert for the leads due for follow-up.
      </div>

      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        {chip('open', 'Open', counts.open)}
        {chip('due', 'Due today', counts.due)}
        {st.stages.filter((x) => !x.hidden || counts[x.key]).map((x) => chip(x.key, x.label, counts[x.key]))}
        {chip('all', 'All', (rows || []).length)}
      </div>
      <input className="input" placeholder="Search name, phone, email or place" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search leads" />
      <ErrorBox error={error} />

      <div className="card" style={{ padding: '4px 16px' }}>
        {shown.map((l) => {
          const fu = followText(l, today, isOpen(l));
          return (
            <Link key={l.id} to={`/admin/leads/${l.id}`} className="list-row" style={{ color: 'inherit', textDecoration: 'none', alignItems: 'flex-start' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="between" style={{ gap: 8 }}>
                  <b style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{l.name}</b>
                  <span className={`pill ${st.classOf(l.stage)}`}>{st.labelOf(l.stage)}</span>
                </div>
                <div className="small muted">
                  {[label(TYPES, l.project_type), l.location, l.budget != null ? inr(l.budget) : null, label(SOURCES, l.source)].filter(Boolean).join(' · ')}
                </div>
                <div className="small" style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  {fu && <span style={{ color: fu.late ? 'var(--red, #b42318)' : 'var(--muted)', fontWeight: fu.late ? 600 : 400 }}>{fu.text}</span>}
                  {isAdmin && <span className="muted">{l.assigned_to === user.id ? 'You' : l.assignee?.full_name || 'Unassigned'}</span>}
                </div>
                <LeadNotesPreview notes={l.lead_notes} />
              </div>
            </Link>
          );
        })}
        {shown.length === 0 && <div className="list-row muted">{(rows || []).length ? 'No leads here.' : 'No leads yet. Add the first one.'}</div>}
      </div>

      {adding && (
        <Sheet title="Add a lead" onClose={() => setAdding(false)}>
          <form onSubmit={add} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <LeadForm value={f} onChange={setF} isAdmin={isAdmin} staff={staff} st={st} />
            <label className="field"><span>First note</span><textarea className="textarea" rows={3} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} placeholder="What do they want? Anything said on the call." /></label>
            <ErrorBox error={error} />
            <button className="btn" disabled={busy || !f.name.trim()}>{busy ? 'Saving…' : 'Save lead'}</button>
          </form>
        </Sheet>
      )}
      {managing && <StageManager st={st} onClose={() => { setManaging(false); load(); }} />}
      {toast}
    </>
  );
}

// ---------- Admins: add, rename, reorder, hide stages ----------
function StageManager({ st, onClose }) {
  const [error, setError] = useState(null);
  const [nf, setNf] = useState({ label: '', kind: 'open' });
  const list = st.stages;
  const kinds = [['open', 'Open (still working)'], ['won', 'Won'], ['lost', 'Lost']];

  async function run(p) {
    setError(null);
    const { error: e } = await p;
    if (e) {
      setError(e.code === '23503' ? new Error('Some leads are in this stage, so it can’t be deleted. Hide it instead.') : e);
    }
    st.reload();
  }
  async function move(i, dir) {
    const a = list[i]; const b = list[i + dir];
    if (!a || !b) return;
    setError(null);
    const r1 = await supabase.from('lead_stages').update({ position: b.position }).eq('key', a.key);
    const r2 = await supabase.from('lead_stages').update({ position: a.position === b.position ? a.position + dir : a.position }).eq('key', b.key);
    if (r1.error || r2.error) setError(r1.error || r2.error);
    st.reload();
  }
  async function add(e) {
    e.preventDefault();
    if (!nf.label.trim()) return;
    const sameKind = list.filter((x) => x.kind === nf.kind);
    const lastOpen = list.filter((x) => x.kind === 'open').slice(-1)[0];
    const position = nf.kind === 'open' ? (lastOpen ? lastOpen.position + 5 : 50) : (sameKind.slice(-1)[0]?.position || 900) + 5;
    await run(supabase.from('lead_stages').insert({ label: nf.label.trim(), kind: nf.kind, position }));
    setNf({ label: '', kind: 'open' });
  }

  return (
    <Sheet title="Lead stages" onClose={onClose}>
      <div className="small muted">Add your own stages, rename them or change the order. <b>Open</b> stages are still being worked and get follow-up reminders; <b>Won</b> and <b>Lost</b> close the lead. A stage that leads are using can be hidden, but not deleted.</div>
      <ErrorBox error={error} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {list.map((x, i) => (
          <div key={x.key} style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingBottom: 8, borderBottom: '1px solid var(--line-soft)', opacity: x.hidden ? 0.55 : 1 }}>
            <input className="input" style={{ height: 42, fontSize: 15 }} defaultValue={x.label} aria-label="Stage name" maxLength={40}
              onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== x.label && run(supabase.from('lead_stages').update({ label: e.target.value.trim() }).eq('key', x.key))} />
            <div className="row" style={{ gap: 6, alignItems: 'center' }}>
            <select className="select" style={{ height: 38, fontSize: 14, flex: 1, minWidth: 90 }} value={x.kind} aria-label="Kind"
              onChange={(e) => run(supabase.from('lead_stages').update({ kind: e.target.value }).eq('key', x.key))}>
              {kinds.map(([k, t]) => <option key={k} value={k}>{t.split(' ')[0]}</option>)}
            </select>
            <button type="button" className="btn ghost small" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
            <button type="button" className="btn ghost small" aria-label="Move down" disabled={i === list.length - 1} onClick={() => move(i, 1)}>↓</button>
            <button type="button" className="btn ghost small" onClick={() => run(supabase.from('lead_stages').update({ hidden: !x.hidden }).eq('key', x.key))}>{x.hidden ? 'Show' : 'Hide'}</button>
            <button type="button" className="btn danger small" aria-label={`Delete ${x.label}`}
              onClick={() => window.confirm(`Delete the stage "${x.label}"?`) && run(supabase.from('lead_stages').delete().eq('key', x.key))}>✕</button>
            {x.hidden && <span className="small muted">Hidden</span>}
            </div>
          </div>
        ))}
      </div>
      <form onSubmit={add} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <label className="field"><span>Add a new stage</span><input className="input" value={nf.label} maxLength={40} onChange={(e) => setNf({ ...nf, label: e.target.value })} placeholder="e.g. Drawing approval" /></label>
        <label className="field"><span>Kind</span>
          <select className="select" value={nf.kind} onChange={(e) => setNf({ ...nf, kind: e.target.value })}>{kinds.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select>
        </label>
        <div><button className="btn" disabled={!nf.label.trim()}>Add stage</button></div>
      </form>
    </Sheet>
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
  const st = useStages();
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
    const body = clean(f, st);
    if (!isAdmin) delete body.assigned_to;
    const { error: err } = await supabase.from('leads').update(body).eq('id', id);
    setBusy(false);
    if (err) { setError(err); return; }
    say('Saved'); load();
  }

  async function quickStage(stage) {
    setError(null);
    const { error: err } = await supabase.from('leads').update({ stage }).eq('id', id);
    if (err) setError(err); else { say(`Moved to ${st.labelOf(stage)}`); load(); }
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
  if (!lead || !f || !st.ready) return error ? <ErrorBox error={error} /> : <Spinner />;
  const open = st.kindOf(lead.stage) === 'open';
  const fu = followText(lead, today, open);
  const visibleOpen = st.stages.filter((x) => x.kind === 'open' && !x.hidden);
  const cur = st.stages.find((x) => x.key === lead.stage);
  const nextSt = open && cur ? visibleOpen.find((x) => x.position > cur.position || (x.position === cur.position && x.created_at > cur.created_at)) : null;
  const wonSt = st.stages.find((x) => x.kind === 'won' && !x.hidden);
  const tel = digits(lead.phone);

  return (
    <>
      <Link to="/admin/leads" className="small">← All leads</Link>
      <div className="between" style={{ gap: 10, flexWrap: 'wrap' }}>
        <h1 style={{ margin: 0 }}>{lead.name}</h1>
        <span className={`pill ${st.classOf(lead.stage)}`}>{st.labelOf(lead.stage)}</span>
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
        {nextSt && <button className="btn small" onClick={() => quickStage(nextSt.key)}>{`Move to ${nextSt.label}`}</button>}
        {open && lead.stage !== st.firstOpen && wonSt && <button className="btn small" style={{ background: 'var(--green)' }} onClick={() => quickStage(wonSt.key)}>{wonSt.label}</button>}
      </div>
      <ErrorBox error={error} />

      <form className="card" onSubmit={save}>
        <div className="card-title">Details</div>
        <LeadForm value={f} onChange={setF} isAdmin={isAdmin} staff={staff} st={st} />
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

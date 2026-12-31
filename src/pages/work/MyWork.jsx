import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../lib/auth';
import { Spinner, ErrorBox, Sheet, useToast } from '../../components/ui';
import { appliesTo, todayIST, isoDow, nowTimeIST, fmtTime, fmtDue, timeIST, tickLate, uploadWorkPhoto, openWorkPhoto } from '../../lib/work';

const PRI = { urgent: ['due', 'Urgent'], high: ['due', 'Important'], normal: ['upcoming', ''] };
const STATUS = { todo: 'To do', in_progress: 'In progress', done: 'Done – waiting for check', accepted: 'Accepted', returned: 'Sent back' };

// "My work": today's duties (role checklist) and the tasks given to me
export default function MyWork() {
  const { user, profile } = useAuth();
  const [items, setItems] = useState(null);
  const [ticks, setTicks] = useState([]);
  const [tasks, setTasks] = useState([]);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [proof, setProof] = useState(null);     // { kind: 'tick'|'task', item|task }
  const [note, setNote] = useState('');
  const [file, setFile] = useState(null);
  const [toast, say] = useToast();
  const day = todayIST();
  const dow = isoDow(day);

  const load = useCallback(async () => {
    const weekAgo = new Date(Date.now() - 7 * 864e5).toISOString();
    const [i, t, k] = await Promise.all([
      supabase.from('work_checklist_items').select('*').eq('active', true).order('position').order('created_at'),
      supabase.from('work_checklist_ticks').select('*').eq('user_id', user.id).eq('day', day),
      supabase.from('work_tasks').select('*, projects(name)').eq('assigned_to', user.id)
        .or(`status.neq.accepted,reviewed_at.gte.${weekAgo}`).order('due_at', { ascending: true, nullsFirst: false }),
    ]);
    if (i.error || t.error || k.error) setError(i.error || t.error || k.error);
    setItems((i.data || []).filter((x) => appliesTo(x, profile) && (x.weekdays || []).includes(dow)));
    setTicks(t.data || []);
    setTasks(k.data || []);
  }, [user.id, profile, day, dow]);
  useEffect(() => { load(); }, [load]);

  async function tick(item, extra = {}) {
    setBusy(true); setError(null);
    const { error: e } = await supabase.from('work_checklist_ticks').insert({ item_id: item.id, user_id: user.id, day, ...extra });
    setBusy(false);
    if (e) { setError(e); return false; }
    load(); return true;
  }
  async function untick(t) {
    if (!window.confirm('Untick this duty?')) return;
    const { error: e } = await supabase.from('work_checklist_ticks').delete().eq('id', t.id);
    if (e) setError(e); else load();
  }
  async function setStatus(task, status, extra = {}) {
    setBusy(true); setError(null);
    const { error: e } = await supabase.from('work_tasks').update({ status, ...extra }).eq('id', task.id);
    setBusy(false);
    if (e) { setError(e); return false; }
    load(); return true;
  }
  function openProof(kind, obj) { setProof({ kind, obj }); setNote(''); setFile(null); setError(null); }
  async function submitProof() {
    const needs = proof.obj.needs_proof;
    if (needs && !note.trim() && !file) { setError(new Error('Add a photo or a note as proof.')); return; }
    setBusy(true); setError(null);
    let path = null;
    try { if (file) path = await uploadWorkPhoto(user.id, file); } catch (e) { setBusy(false); setError(e); return; }
    setBusy(false);
    const ok = proof.kind === 'tick'
      ? await tick(proof.obj, { note: note.trim(), photo_path: path })
      : await setStatus(proof.obj, 'done', { done_note: note.trim(), done_photo: path });
    if (ok) { say(proof.kind === 'tick' ? 'Duty ticked' : 'Task marked done'); setProof(null); }
  }

  if (!items) return <Spinner />;
  const tickOf = (it) => ticks.find((t) => t.item_id === it.id);
  const doneN = items.filter((it) => tickOf(it)).length;
  const now = nowTimeIST();
  const open = tasks.filter((t) => ['todo', 'in_progress', 'returned'].includes(t.status));
  const waiting = tasks.filter((t) => t.status === 'done');
  const accepted = tasks.filter((t) => t.status === 'accepted');
  const overdue = (t) => t.due_at && new Date(t.due_at) < new Date();

  return (
    <div className="stack my-work">
      <div className="between" style={{ alignItems: 'baseline' }}>
        <h1 style={{ margin: 0 }}>My work</h1>
        <span className="muted small">{new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}</span>
      </div>
      <ErrorBox error={!proof && error} />

      <div className="card">
        <div className="between"><div className="card-title">Today’s duties</div><span className={`pill ${items.length && doneN === items.length ? 'done' : 'upcoming'}`}>{doneN} / {items.length} done</span></div>
        {items.length === 0 && <div className="muted small">No fixed duties set for you yet.</div>}
        {items.map((it) => {
          const t = tickOf(it);
          const late = t ? tickLate(it, t) : it.due_time && now > it.due_time.slice(0, 5);
          return (
            <div key={it.id} className={`duty-row${t ? ' done' : ''}`}>
              <button className={`duty-check${t ? ' on' : ''}`} disabled={busy} aria-label={t ? 'Untick' : 'Tick'}
                onClick={() => (t ? untick(t) : it.needs_proof ? openProof('tick', it) : tick(it))}>{t ? '✓' : ''}</button>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="duty-title">{it.title}</div>
                <div className="small muted">
                  {it.due_time && <span className={late ? 'amber' : ''}>{t ? '' : 'by '}{fmtTime(it.due_time.slice(0, 5))}{!t && late ? ' · late' : ''}</span>}
                  {it.needs_proof && <span> · proof needed</span>}
                  {t && <span className={late ? 'amber' : 'green'}> · done {timeIST(t.done_at)}{late ? ' (late)' : ''}</span>}
                  {t?.note && <span> · {t.note}</span>}
                  {t?.photo_path && <> · <button className="linkish" style={{ padding: 0, fontSize: 12 }} onClick={() => openWorkPhoto(t.photo_path)}>photo</button></>}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <div className="card">
        <div className="between"><div className="card-title">My tasks</div><span className="small muted">{open.length} open</span></div>
        {open.length === 0 && <div className="muted small">No open tasks.</div>}
        {open.map((t) => (
          <div key={t.id} className={`task-row${overdue(t) ? ' late' : ''}`}>
            <div className="between" style={{ gap: 8, alignItems: 'flex-start' }}>
              <div style={{ minWidth: 0 }}>
                <div className="duty-title">{t.title} {PRI[t.priority][1] && <span className={`pill ${PRI[t.priority][0]}`}>{PRI[t.priority][1]}</span>}</div>
                <div className="small muted">
                  From {t.assigned_by_name || 'office'}{t.projects?.name ? ` · ${t.projects.name}` : ''}
                  {t.due_at && <span className={overdue(t) ? 'amber' : ''}> · due {fmtDue(t.due_at)}{overdue(t) ? ' (overdue)' : ''}</span>}
                  {t.needs_proof && ' · proof needed'}
                </div>
              </div>
              <span className={`pill ${t.status === 'returned' ? 'due' : t.status === 'in_progress' ? 'current' : 'upcoming'}`}>{STATUS[t.status]}</span>
            </div>
            {t.details && <div className="small" style={{ whiteSpace: 'pre-wrap' }}>{t.details}</div>}
            {t.status === 'returned' && t.review_note && <div className="plan-note"><b>Sent back:</b> {t.review_note}</div>}
            <div className="row" style={{ gap: 8 }}>
              {t.status !== 'in_progress' && <button className="btn ghost small" disabled={busy} onClick={() => setStatus(t, 'in_progress')}>Start</button>}
              <button className="btn small" disabled={busy} onClick={() => openProof('task', t)}>Mark done</button>
            </div>
          </div>
        ))}
        {waiting.length > 0 && <div className="section-label" style={{ marginTop: 6 }}>Waiting for check</div>}
        {waiting.map((t) => (
          <div key={t.id} className="task-row">
            <div className="between"><span className="duty-title">{t.title}</span><span className="pill current">Done – waiting</span></div>
            <div className="small muted">Done {fmtDue(t.done_at)}{t.done_note ? ` · ${t.done_note}` : ''}</div>
          </div>
        ))}
        {accepted.length > 0 && <div className="section-label" style={{ marginTop: 6 }}>Accepted this week</div>}
        {accepted.map((t) => (
          <div key={t.id} className="small muted" style={{ padding: '4px 0' }}>✓ {t.title}{t.review_note ? ` · ${t.review_note}` : ''}</div>
        ))}
      </div>

      {proof && (
        <Sheet title={proof.kind === 'tick' ? 'Tick duty' : 'Mark task done'} onClose={() => setProof(null)}>
          <div style={{ fontWeight: 600 }}>{proof.obj.title}</div>
          <label className="field"><span>Note{proof.obj.needs_proof ? ' (or a photo)' : ' (optional)'}</span>
            <textarea className="input" rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="What was done" /></label>
          <label className="field"><span>Photo{proof.obj.needs_proof ? ' (or a note)' : ' (optional)'}</span>
            <input type="file" accept="image/*" onChange={(e) => setFile(e.target.files?.[0] || null)} /></label>
          <ErrorBox error={error} />
          <button className="btn" disabled={busy} onClick={submitProof}>{busy ? 'Saving…' : proof.kind === 'tick' ? 'Tick it' : 'Mark done'}</button>
        </Sheet>
      )}
      {toast}
    </div>
  );
}

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { supabase, must } from '../../lib/supabase';
import { useAuth } from '../../lib/auth';
import { Spinner, ErrorBox, useToast } from '../../components/ui';
import {
  GROUPS, groupLabel, roleName, appliesTo, todayIST, isoDow, fmtTime, fmtDue, timeIST, tickLate, openWorkPhoto, STARTER, nowTimeIST,
} from '../../lib/work';

const TABS = [['today', 'Today'], ['tasks', 'Tasks'], ['duties', 'Duties'], ['score', 'Scorecard']];
const STATUS = { todo: 'To do', in_progress: 'In progress', done: 'Done – check it', accepted: 'Accepted', returned: 'Sent back' };
const EMPTY_TASK = { assigned_to: '', title: '', details: '', due_date: '', due_time: '', priority: 'normal', project_id: '', needs_proof: false };
const EMPTY_ITEM = { id: null, title: '', due_time: '', needs_proof: false, weekdays: [1, 2, 3, 4, 5, 6] };
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const addDays = (d, n) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

// Super admin, admins and office admins: everyone's duties, tasks and scorecard
export default function WorkTeam() {
  const [sp, setSp] = useSearchParams();
  const tab = TABS.some(([k]) => k === sp.get('tab')) ? sp.get('tab') : 'today';
  const [people, setPeople] = useState(null);
  const [items, setItems] = useState([]);
  const [projects, setProjects] = useState([]);
  const [error, setError] = useState(null);
  const [toast, say] = useToast();

  const loadBase = useCallback(async () => {
    const [p, i, pr] = await Promise.all([
      supabase.from('profiles').select('id, full_name, email, role, is_super, is_pm, is_office_admin, is_accountant, job_title').in('role', ['staff', 'admin', 'employee']).order('full_name'),
      supabase.from('work_checklist_items').select('*').order('position').order('created_at'),
      supabase.from('projects').select('id, name').eq('archived', false).order('name'),
    ]);
    if (p.error || i.error) setError(p.error || i.error);
    setPeople(p.data || []); setItems(i.data || []); setProjects(pr.data || []);
  }, []);
  useEffect(() => { loadBase(); }, [loadBase]);

  if (!people) return <Spinner />;
  return (
    <div className="stack">
      <h1 style={{ margin: 0 }}>Team work</h1>
      <div className="seg-tabs">
        {TABS.map(([k, l]) => <button key={k} className={`chip${tab === k ? ' on' : ''}`} onClick={() => setSp({ tab: k })}>{l}</button>)}
      </div>
      <ErrorBox error={error} />
      {tab === 'today' && <TodayTab people={people} items={items} />}
      {tab === 'tasks' && <TasksTab people={people} projects={projects} say={say} />}
      {tab === 'duties' && <DutiesTab people={people} items={items} reload={loadBase} say={say} />}
      {tab === 'score' && <ScoreTab people={people} items={items} />}
      {toast}
    </div>
  );
}

function nameOf(people, id) { const p = people.find((x) => x.id === id); return p ? (p.full_name || p.email || 'Staff') : '—'; }

// ------------------------------------------------------------------ Today
function TodayTab({ people, items }) {
  const [day, setDay] = useState(todayIST());
  const [ticks, setTicks] = useState(null);
  const [tasks, setTasks] = useState([]);
  const [open, setOpen] = useState(null);
  useEffect(() => {
    setTicks(null);
    Promise.all([
      supabase.from('work_checklist_ticks').select('*').eq('day', day),
      supabase.from('work_tasks').select('*').in('status', ['todo', 'in_progress', 'returned', 'done']),
    ]).then(([t, k]) => { setTicks(t.data || []); setTasks(k.data || []); });
  }, [day]);
  if (!ticks) return <Spinner />;
  const dow = isoDow(day);
  const isToday = day === todayIST();
  const now = nowTimeIST();
  const rows = people.map((p) => {
    const mine = items.filter((it) => appliesTo(it, p) && (it.weekdays || []).includes(dow));
    const tk = (it) => ticks.find((t) => t.item_id === it.id && t.user_id === p.id);
    const done = mine.filter(tk);
    const late = mine.filter((it) => (tk(it) ? tickLate(it, tk(it)) : it.due_time && (!isToday || now > it.due_time.slice(0, 5))));
    const myTasks = tasks.filter((t) => t.assigned_to === p.id);
    const openT = myTasks.filter((t) => t.status !== 'done');
    const over = openT.filter((t) => t.due_at && new Date(t.due_at) < new Date());
    return { p, mine, tk, done, late, openT, over, waiting: myTasks.filter((t) => t.status === 'done') };
  }).filter((r) => r.mine.length || r.openT.length || r.waiting.length);
  const allDone = rows.filter((r) => r.mine.length && r.done.length === r.mine.length && !r.over.length).length;

  return (
    <>
      <div className="toolbar">
        <input className="input" type="date" style={{ width: 170 }} value={day} max={todayIST()} onChange={(e) => setDay(e.target.value || todayIST())} aria-label="Day" />
        <span className="muted small">{allDone} of {rows.length} people have everything done{isToday ? ' so far' : ''}.</span>
      </div>
      {rows.length === 0 && <div className="card muted">No duties or tasks for anyone this day. Set duties on the <b>Duties</b> tab.</div>}
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Person</th><th>Duties done</th><th>Late / missed</th><th>Open tasks</th><th>Overdue</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <Fragment key={r.p.id}>
                <tr style={{ cursor: 'pointer' }} onClick={() => setOpen(open === r.p.id ? null : r.p.id)}>
                  <td><b>{r.p.full_name || r.p.email}</b><div className="small muted">{roleName(r.p)}</div></td>
                  <td><span className={`pill ${r.mine.length && r.done.length === r.mine.length ? 'done' : r.done.length ? 'current' : 'upcoming'}`}>{r.done.length} / {r.mine.length}</span></td>
                  <td className={r.late.length ? 'amber' : 'muted'}>{r.late.length || '—'}</td>
                  <td>{r.openT.length || '—'}{r.waiting.length ? <div className="small muted">{r.waiting.length} to check</div> : null}</td>
                  <td className={r.over.length ? 'amber' : 'muted'}><b>{r.over.length || '—'}</b></td>
                </tr>
                {open === r.p.id && (
                  <tr><td colSpan={5}>
                    {r.mine.map((it) => {
                      const t = r.tk(it);
                      return (
                        <div key={it.id} className="small" style={{ padding: '3px 0' }}>
                          {t ? '✓' : '○'} {it.title}
                          <span className="muted">{it.due_time ? ` · by ${fmtTime(it.due_time.slice(0, 5))}` : ''}</span>
                          {t && <span className={tickLate(it, t) ? 'amber' : 'green'}> · {timeIST(t.done_at)}{tickLate(it, t) ? ' late' : ''}</span>}
                          {t?.note && <span className="muted"> · {t.note}</span>}
                          {t?.photo_path && <> · <button className="linkish" style={{ padding: 0, fontSize: 12 }} onClick={() => openWorkPhoto(t.photo_path)}>photo</button></>}
                        </div>
                      );
                    })}
                    {r.openT.map((t) => <div key={t.id} className="small" style={{ padding: '3px 0' }}>▸ {t.title} <span className="muted">· {STATUS[t.status]}{t.due_at ? ` · due ${fmtDue(t.due_at)}` : ''}</span></div>)}
                  </td></tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

// ------------------------------------------------------------------ Tasks
function TasksTab({ people, projects, say }) {
  const { user } = useAuth();
  const [tasks, setTasks] = useState(null);
  const [f, setF] = useState(EMPTY_TASK);
  const [filter, setFilter] = useState('open');
  const [who, setWho] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const load = useCallback(() => supabase.from('work_tasks').select('*').order('created_at', { ascending: false }).limit(400)
    .then(({ data, error: e }) => { if (e) setError(e); setTasks(data || []); }), []);
  useEffect(() => { load(); }, [load]);

  async function give(e) {
    e.preventDefault();
    if (!f.assigned_to) { setError(new Error('Choose who the task is for.')); return; }
    const due = f.due_date ? new Date(`${f.due_date}T${f.due_time || '18:00'}:00+05:30`).toISOString() : null;
    setBusy(true); setError(null);
    try {
      await must(supabase.from('work_tasks').insert({
        assigned_to: f.assigned_to, title: f.title.trim(), details: f.details.trim(), due_at: due,
        priority: f.priority, project_id: f.project_id || null, needs_proof: f.needs_proof,
      }));
      say('Task given. They get a phone alert.'); setF({ ...EMPTY_TASK, assigned_to: f.assigned_to }); load();
    } catch (er) { setError(er); }
    setBusy(false);
  }
  async function review(t, status) {
    const noteIn = status === 'returned' ? window.prompt('What should they fix? (they see this)') : window.prompt('A word for them (optional)', '');
    if (noteIn === null) return;
    if (status === 'returned' && !noteIn.trim()) return;
    const { error: e } = await supabase.from('work_tasks').update({ status, review_note: noteIn.trim() }).eq('id', t.id);
    if (e) setError(e); else { say(status === 'accepted' ? 'Accepted' : 'Sent back'); load(); }
  }
  async function remove(t) {
    if (!window.confirm(`Delete the task "${t.title}"?`)) return;
    const { error: e } = await supabase.from('work_tasks').delete().eq('id', t.id);
    if (e) setError(e); else load();
  }

  if (!tasks) return <Spinner />;
  const list = tasks.filter((t) => (!who || t.assigned_to === who) && (
    filter === 'open' ? ['todo', 'in_progress', 'returned'].includes(t.status)
      : filter === 'check' ? t.status === 'done' : filter === 'over' ? ['todo', 'in_progress', 'returned'].includes(t.status) && t.due_at && new Date(t.due_at) < new Date()
        : t.status === 'accepted'));
  const count = (k) => tasks.filter((t) => (k === 'check' ? t.status === 'done' : ['todo', 'in_progress', 'returned'].includes(t.status))).length;

  return (
    <>
      <form className="card" onSubmit={give}>
        <div className="card-title">Give a task</div>
        <div className="form-grid">
          <label className="field"><span>For</span>
            <select className="select" required value={f.assigned_to} onChange={(e) => setF({ ...f, assigned_to: e.target.value })}>
              <option value="">Choose a person…</option>
              {people.filter((p) => p.id !== user.id).map((p) => <option key={p.id} value={p.id}>{p.full_name || p.email} · {roleName(p)}</option>)}
            </select></label>
          <label className="field"><span>Task</span><input className="input" required value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="e.g. Collect the cement bill from the supplier" /></label>
          <label className="field"><span>Due date</span><input className="input" type="date" value={f.due_date} onChange={(e) => setF({ ...f, due_date: e.target.value })} /></label>
          <label className="field"><span>Due time</span><input className="input" type="time" value={f.due_time} onChange={(e) => setF({ ...f, due_time: e.target.value })} /></label>
          <label className="field"><span>Priority</span>
            <select className="select" value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })}>
              <option value="normal">Normal</option><option value="high">Important</option><option value="urgent">Urgent</option>
            </select></label>
          <label className="field"><span>Site (optional)</span>
            <select className="select" value={f.project_id} onChange={(e) => setF({ ...f, project_id: e.target.value })}>
              <option value="">—</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select></label>
        </div>
        <label className="field"><span>Details (optional)</span><textarea className="input" rows={2} value={f.details} onChange={(e) => setF({ ...f, details: e.target.value })} /></label>
        <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={f.needs_proof} onChange={(e) => setF({ ...f, needs_proof: e.target.checked })} /> Needs proof (photo or note) when done</label>
        <ErrorBox error={error} />
        <div><button className="btn" disabled={busy}>{busy ? 'Giving…' : 'Give task'}</button></div>
      </form>

      <div className="toolbar">
        {[['open', `Open (${count('open')})`], ['check', `To check (${count('check')})`], ['over', 'Overdue'], ['accepted', 'Accepted']].map(([k, l]) => (
          <button key={k} className={`chip${filter === k ? ' on' : ''}`} onClick={() => setFilter(k)}>{l}</button>
        ))}
        <select className="select" style={{ width: 200 }} value={who} onChange={(e) => setWho(e.target.value)} aria-label="Person">
          <option value="">Everyone</option>{people.map((p) => <option key={p.id} value={p.id}>{p.full_name || p.email}</option>)}
        </select>
      </div>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Task</th><th>For</th><th>Due</th><th>Status</th><th /></tr></thead>
          <tbody>
            {list.map((t) => {
              const over = ['todo', 'in_progress', 'returned'].includes(t.status) && t.due_at && new Date(t.due_at) < new Date();
              return (
                <tr key={t.id}>
                  <td><b>{t.title}</b>{t.priority !== 'normal' && <span className="pill due" style={{ marginLeft: 6 }}>{t.priority === 'urgent' ? 'Urgent' : 'Important'}</span>}
                    <div className="small muted">From {t.assigned_by_name}{t.details ? ` · ${t.details}` : ''}</div>
                    {t.status === 'done' && (t.done_note || t.done_photo) && <div className="small">Done: {t.done_note} {t.done_photo && <button className="linkish" style={{ padding: 0, fontSize: 12 }} onClick={() => openWorkPhoto(t.done_photo)}>photo</button>}</div>}
                    {t.review_note && <div className="small muted">Note: {t.review_note}</div>}</td>
                  <td>{nameOf(people, t.assigned_to)}</td>
                  <td className={over ? 'amber' : ''} style={{ whiteSpace: 'nowrap' }}>{t.due_at ? fmtDue(t.due_at) : '—'}{over ? <div className="small">overdue</div> : null}</td>
                  <td><span className={`pill ${t.status === 'accepted' ? 'done' : t.status === 'done' ? 'current' : t.status === 'returned' ? 'due' : 'upcoming'}`}>{STATUS[t.status]}</span></td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    {t.status === 'done' && <><button className="btn small" onClick={() => review(t, 'accepted')}>Accept</button>{' '}<button className="btn ghost small" onClick={() => review(t, 'returned')}>Send back</button>{' '}</>}
                    <button className="btn danger small" onClick={() => remove(t)} aria-label="Delete task">✕</button>
                  </td>
                </tr>
              );
            })}
            {list.length === 0 && <tr><td colSpan={5} className="muted">Nothing here.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}

// ------------------------------------------------------------------ Duties (fixed checklists)
function DutiesTab({ people, items, reload, say }) {
  const [target, setTarget] = useState('role:staff');
  const [f, setF] = useState(EMPTY_ITEM);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [kind, val] = target.split(':');
  const list = items.filter((it) => (kind === 'role' ? it.target_role === val && !it.target_user : it.target_user === val));

  async function save(e) {
    e.preventDefault();
    if (!f.weekdays.length) { setError(new Error('Pick at least one day.')); return; }
    const row = { title: f.title.trim(), due_time: f.due_time || null, needs_proof: f.needs_proof, weekdays: f.weekdays.slice().sort(),
      target_role: kind === 'role' ? val : null, target_user: kind === 'user' ? val : null };
    if (!f.id) row.position = list.length;
    setBusy(true); setError(null);
    const { error: er } = f.id ? await supabase.from('work_checklist_items').update(row).eq('id', f.id) : await supabase.from('work_checklist_items').insert(row);
    setBusy(false);
    if (er) { setError(er); return; }
    say(f.id ? 'Duty saved' : 'Duty added'); setF(EMPTY_ITEM); reload();
  }
  async function addStarter() {
    const rows = (STARTER[val] || []).filter(([t]) => !list.some((x) => x.title === t))
      .map(([title, due, proof], i) => ({ title, due_time: due, needs_proof: !!proof, target_role: val, position: list.length + i }));
    if (!rows.length) return;
    const { error: er } = await supabase.from('work_checklist_items').insert(rows);
    if (er) setError(er); else { say(`${rows.length} suggested duties added`); reload(); }
  }
  async function toggle(it) {
    const { error: er } = await supabase.from('work_checklist_items').update({ active: !it.active }).eq('id', it.id);
    if (er) setError(er); else reload();
  }
  async function remove(it) {
    if (!window.confirm(`Delete the duty "${it.title}"? Its past ticks are deleted too.`)) return;
    const { error: er } = await supabase.from('work_checklist_items').delete().eq('id', it.id);
    if (er) setError(er); else reload();
  }

  return (
    <>
      <div className="small muted">Set the fixed daily duties once. Everyone in the group gets them every chosen day, with a “done by” time. Office employees with different jobs get their own list: choose the person.</div>
      <div className="toolbar">
        <select className="select" style={{ minWidth: 260 }} value={target} onChange={(e) => { setTarget(e.target.value); setF(EMPTY_ITEM); }} aria-label="Duties for">
          <optgroup label="By role">{GROUPS.map((g) => <option key={g.key} value={`role:${g.key}`}>{g.label}</option>)}</optgroup>
          <optgroup label="One person">{people.map((p) => <option key={p.id} value={`user:${p.id}`}>{p.full_name || p.email} · {roleName(p)}</option>)}</optgroup>
        </select>
        {kind === 'role' && (STARTER[val] || []).length > 0 && <button className="btn ghost" onClick={addStarter}>Add suggested duties</button>}
      </div>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Duty</th><th>Done by</th><th>Days</th><th>Proof</th><th /></tr></thead>
          <tbody>
            {list.map((it) => (
              <tr key={it.id} style={it.active ? undefined : { opacity: 0.5 }}>
                <td>{it.title}{!it.active && <span className="small muted"> · paused</span>}</td>
                <td>{it.due_time ? fmtTime(it.due_time.slice(0, 5)) : '—'}</td>
                <td className="small">{(it.weekdays || []).length === 7 ? 'Every day' : (it.weekdays || []).join(',') === '1,2,3,4,5,6' ? 'Mon–Sat' : (it.weekdays || []).map((d) => DAYS[d - 1]).join(' ')}</td>
                <td>{it.needs_proof ? 'Yes' : '—'}</td>
                <td style={{ whiteSpace: 'nowrap' }}>
                  <button className="btn ghost small" onClick={() => setF({ id: it.id, title: it.title, due_time: it.due_time ? it.due_time.slice(0, 5) : '', needs_proof: it.needs_proof, weekdays: it.weekdays || [] })}>Edit</button>{' '}
                  <button className="btn ghost small" onClick={() => toggle(it)}>{it.active ? 'Pause' : 'Resume'}</button>{' '}
                  <button className="btn danger small" onClick={() => remove(it)} aria-label="Delete duty">✕</button>
                </td>
              </tr>
            ))}
            {list.length === 0 && <tr><td colSpan={5} className="muted">No duties for {kind === 'role' ? groupLabel(val) : nameOf(people, val)} yet.</td></tr>}
          </tbody>
        </table>
      </div>
      <form className="card" onSubmit={save}>
        <div className="card-title">{f.id ? 'Edit duty' : 'Add a duty'}</div>
        <div className="form-grid">
          <label className="field"><span>Duty</span><input className="input" required value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="e.g. Petty cash entries updated" /></label>
          <label className="field"><span>Done by (time)</span><input className="input" type="time" value={f.due_time} onChange={(e) => setF({ ...f, due_time: e.target.value })} /></label>
        </div>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          {DAYS.map((d, i) => (
            <label key={d} className="row small" style={{ gap: 4 }}><input type="checkbox" checked={f.weekdays.includes(i + 1)}
              onChange={(e) => setF({ ...f, weekdays: e.target.checked ? [...f.weekdays, i + 1] : f.weekdays.filter((x) => x !== i + 1) })} /> {d}</label>
          ))}
        </div>
        <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={f.needs_proof} onChange={(e) => setF({ ...f, needs_proof: e.target.checked })} /> Needs proof (photo or note)</label>
        <ErrorBox error={error} />
        <div className="row" style={{ gap: 8 }}>
          <button className="btn" disabled={busy}>{f.id ? 'Save duty' : 'Add duty'}</button>
          {f.id && <button type="button" className="btn ghost" onClick={() => setF(EMPTY_ITEM)}>Cancel</button>}
        </div>
      </form>
    </>
  );
}

// ------------------------------------------------------------------ Scorecard
function ScoreTab({ people, items }) {
  const [range, setRange] = useState(7);
  const [data, setData] = useState(null);
  const today = todayIST();
  const from = addDays(today, -(range - 1));
  useEffect(() => {
    setData(null);
    Promise.all([
      supabase.from('work_checklist_ticks').select('item_id, user_id, day, done_at').gte('day', from).lte('day', today),
      supabase.from('work_tasks').select('assigned_to, status, due_at, done_at, created_at').gte('created_at', `${addDays(from, -30)}T00:00:00+05:30`),
    ]).then(([t, k]) => setData({ ticks: t.data || [], tasks: k.data || [] }));
  }, [from, today]);
  const rows = useMemo(() => {
    if (!data) return [];
    const days = []; for (let d = from; d <= today; d = addDays(d, 1)) days.push(d);
    const fromTs = new Date(`${from}T00:00:00+05:30`), now = new Date();
    return people.map((p) => {
      let expected = 0, done = 0, onTime = 0;
      days.forEach((d) => {
        const dow = isoDow(d);
        items.filter((it) => appliesTo(it, p) && (it.weekdays || []).includes(dow) && new Date(it.created_at) < new Date(`${d}T23:59:59+05:30`)).forEach((it) => {
          expected += 1;
          const t = data.ticks.find((x) => x.item_id === it.id && x.user_id === p.id && x.day === d);
          if (t) { done += 1; if (!tickLate(it, t)) onTime += 1; }
        });
      });
      const due = data.tasks.filter((t) => t.assigned_to === p.id && t.due_at && new Date(t.due_at) >= fromTs && new Date(t.due_at) <= now);
      const dueOnTime = due.filter((t) => t.done_at && new Date(t.done_at) <= new Date(t.due_at)).length;
      const overNow = data.tasks.filter((t) => t.assigned_to === p.id && ['todo', 'in_progress', 'returned'].includes(t.status) && t.due_at && new Date(t.due_at) < now).length;
      return { p, expected, done, onTime, due: due.length, dueOnTime, overNow };
    }).filter((r) => r.expected || r.due || r.overNow);
  }, [data, people, items, from, today]);
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : null);
  const tone = (v) => (v == null ? 'muted' : v >= 90 ? 'green' : v >= 70 ? 'amber' : 'red-text');

  return (
    <>
      <div className="toolbar">
        {[7, 30].map((n) => <button key={n} className={`chip${range === n ? ' on' : ''}`} onClick={() => setRange(n)}>Last {n} days</button>)}
        <span className="small muted">Green 90%+, amber 70–89%, red below 70%.</span>
      </div>
      {!data ? <Spinner /> : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Person</th><th>Duties done</th><th>Duties on time</th><th>Tasks on time</th><th>Overdue now</th></tr></thead>
            <tbody>
              {rows.map((r) => {
                const a = pct(r.done, r.expected), b = pct(r.onTime, r.expected), c = pct(r.dueOnTime, r.due);
                return (
                  <tr key={r.p.id}>
                    <td><b>{r.p.full_name || r.p.email}</b><div className="small muted">{roleName(r.p)}</div></td>
                    <td className={tone(a)}><b>{a == null ? '—' : `${a}%`}</b><div className="small muted">{r.done} of {r.expected}</div></td>
                    <td className={tone(b)}><b>{b == null ? '—' : `${b}%`}</b></td>
                    <td className={tone(c)}><b>{c == null ? '—' : `${c}%`}</b><div className="small muted">{r.dueOnTime} of {r.due}</div></td>
                    <td className={r.overNow ? 'amber' : 'muted'}><b>{r.overNow || '—'}</b></td>
                  </tr>
                );
              })}
              {rows.length === 0 && <tr><td colSpan={5} className="muted">No duties or tasks in this period yet.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

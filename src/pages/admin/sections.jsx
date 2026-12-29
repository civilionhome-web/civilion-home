import { useCallback, useEffect, useRef, useState } from 'react';
import { COMPANY } from '../../company';
import { supabase, must, CLIENT_LOGIN } from '../../lib/supabase';
import { useAuth } from '../../lib/auth';
import { uploadFile, removeFile, openFile } from '../../lib/files';
import { inr, delta, money0, shortDate, longDate, digitsOnly, timeIn, IST, TZ_LABEL } from '../../lib/format';
import { Photo, Spinner, ErrorBox, Icon } from '../../components/ui';
import VideoPlayer from '../../components/VideoPlayer';
import VariationCompare from '../../components/VariationCompare';
import { VARIATION_CATEGORIES, categoryLabel, rateDelta, qtyText } from '../../lib/variations';

// Loads rows of one table for the project
function useRows(table, projectId, order = 'created_at', ascending = false) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  const reload = useCallback(async () => {
    const { data, error: e } = await supabase.from(table).select('*').eq('project_id', projectId).order(order, { ascending });
    if (e) setError(e);
    setRows(data || []);
  }, [table, projectId, order, ascending]);
  useEffect(() => { reload(); }, [reload]);
  return [rows, reload, error, setError];
}

function useAction(setError) {
  const [busy, setBusy] = useState(false);
  const run = async (fn) => {
    setBusy(true); setError(null);
    try { await fn(); return true; } catch (e) { setError(e); return false; } finally { setBusy(false); }
  };
  return [busy, run];
}

const today = () => new Date().toISOString().slice(0, 10);
const MISSING = { background: '#fff6e5', borderColor: '#f0d49a' };

// ---------------------------------------------------------------- Clients
function clientInvite(r, appUrl) {
  const first = r.display_name ? ' ' + r.display_name.split(' ')[0] : '';
  const how = (CLIENT_LOGIN === 'email' || !r.phone_digits) && r.email
    ? `Sign in with your email (${r.email}): tap "Email me a code" and type the 6-digit code we send you.`
    : 'Sign in with this mobile number and the code we send you.';
  return `Hello${first}, you can now follow your home's construction on ${COMPANY.appName}.\n\n${appUrl}\n\n${how}\n\nTip: use "Add to Home screen" to keep it like an app.`;
}

export function ClientsSection({ project, say }) {
  const [rows, reload, error, setError] = useRows('project_clients', project.id);
  const [people, setPeople] = useState([]);
  const [busy, run] = useAction(setError);
  const [f, setF] = useState({ display_name: '', cc: '971', phone: '', email: '' });
  const emailOnly = CLIENT_LOGIN === 'email';

  // Who has already signed in (to show "Signed in" / "Not yet")
  useEffect(() => {
    supabase.from('profiles').select('email, phone, created_at').then(({ data }) => setPeople(data || []));
  }, [rows]);
  const signedIn = (r) => people.some((p) =>
    (r.email && (p.email || '').toLowerCase() === r.email.toLowerCase()) ||
    (r.phone_digits && digitsOnly(p.phone) === r.phone_digits));

  async function add(e) {
    e.preventDefault();
    const phone = digitsOnly(f.phone).replace(/^0+/, '');
    const ok = await run(async () => {
      if (emailOnly && !f.email.trim()) throw new Error('Please add an email. Clients sign in with an email code for now (mobile sign-in is not switched on yet).');
      if (!phone && !f.email.trim()) throw new Error('Enter a mobile number or an email.');
      await must(supabase.from('project_clients').insert({
        project_id: project.id, display_name: f.display_name.trim(),
        phone_digits: phone ? digitsOnly(f.cc) + phone : '', email: f.email.trim().toLowerCase(),
      }));
    });
    if (ok) { setF({ ...f, display_name: '', phone: '', email: '' }); reload(); say('Client added. Send them the invite.'); }
  }

  async function save(r, patch) {
    const next = { ...r, ...patch };
    if (!next.email && !next.phone_digits) { setError(new Error('Keep at least an email or a mobile number.')); reload(); return; }
    if (await run(() => must(supabase.from('project_clients').update(patch).eq('id', r.id)))) { say('Saved'); reload(); }
  }

  async function remove(r) {
    if (!window.confirm(`Remove access for ${r.display_name || r.email || r.phone_digits}? They will no longer see this project.`)) return;
    if (await run(() => must(supabase.from('project_clients').delete().eq('id', r.id)))) reload();
  }

  async function copy(r, appUrl) {
    const t = clientInvite(r, appUrl);
    try { await navigator.clipboard.writeText(t); say('Invite message copied'); } catch { window.prompt('Copy this message:', t); }
  }

  if (!rows) return <Spinner />;
  const appUrl = window.location.origin + import.meta.env.BASE_URL.replace(/\/$/, '');
  const cell = { height: 38, fontSize: 14 };
  return (
    <>
      <div className="card small" style={{ lineHeight: 1.55 }}>
        <div>
          {`Add each person who should see this project (${COMPANY.familyHint}). They open `}<b>{appUrl}</b>, sign in with the
          same {emailOnly ? 'email' : 'email or mobile number'}, and see this project straight away. You can correct a name, email or mobile in the list.
        </div>
      </div>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Name</th><th>Email</th><th>Mobile (digits with country code)</th><th>Status</th><th /></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td><input className="input" style={{ ...cell, minWidth: 130 }} defaultValue={r.display_name} aria-label="Name"
                  onBlur={(e) => e.target.value.trim() !== r.display_name && save(r, { display_name: e.target.value.trim() })} /></td>
                <td><input className="input" type="email" style={{ ...cell, minWidth: 200 }} defaultValue={r.email} aria-label="Email"
                  onBlur={(e) => e.target.value.trim().toLowerCase() !== r.email && save(r, { email: e.target.value.trim().toLowerCase() })} /></td>
                <td><input className="input" type="tel" style={{ ...cell, minWidth: 140 }} defaultValue={r.phone_digits} aria-label="Mobile" placeholder="971501234567"
                  onBlur={(e) => digitsOnly(e.target.value) !== r.phone_digits && save(r, { phone_digits: digitsOnly(e.target.value) })} /></td>
                <td>{signedIn(r) ? <span className="pill done">Signed in</span> : <span className="pill upcoming">Not yet</span>}</td>
                <td style={{ whiteSpace: 'nowrap', textAlign: 'right' }}>
                  {r.phone_digits && <><a className="btn ghost small" target="_blank" rel="noreferrer"
                    href={`https://wa.me/${r.phone_digits}?text=${encodeURIComponent(clientInvite(r, appUrl))}`}>WhatsApp invite</a>{' '}</>}
                  {r.email && <><a className="btn ghost small"
                    href={`mailto:${r.email}?subject=${encodeURIComponent(`Follow your home on ${COMPANY.appName}`)}&body=${encodeURIComponent(clientInvite(r, appUrl))}`}>Email invite</a>{' '}</>}
                  <button className="btn ghost small" onClick={() => copy(r, appUrl)}>Copy</button>{' '}
                  <button className="btn danger small" disabled={busy} onClick={() => remove(r)}>Remove</button>
                </td>
              </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={5} className="muted">No clients yet.</td></tr>}
          </tbody>
        </table>
      </div>
      <form className="card" onSubmit={add}>
        <div className="card-title">Add a client</div>
        <div className="form-grid">
          <label className="field"><span>Name</span><input className="input" value={f.display_name} onChange={(e) => setF({ ...f, display_name: e.target.value })} placeholder="Anil Kumar" /></label>
          <label className="field"><span>Email{emailOnly ? '' : ' (optional)'}</span><input className="input" type="email" required={emailOnly} value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} placeholder="anil@example.com" /></label>
          <label className="field"><span>Mobile (WhatsApp){emailOnly ? ', optional' : ''}</span>
            <div className="row" style={{ gap: 6 }}>
              <span className="muted">+</span>
              <input className="input" style={{ width: 80 }} aria-label="Country code" value={f.cc} onChange={(e) => setF({ ...f, cc: e.target.value })} />
              <input className="input" type="tel" aria-label="Mobile number" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder="50 123 4567" />
            </div>
          </label>
        </div>
        {emailOnly && <div className="small muted">Clients sign in with an email code for now. The mobile number is kept for WhatsApp invites and for when mobile sign-in is switched on.</div>}
        <ErrorBox error={error} />
        <div><button className="btn" disabled={busy}>Add client</button></div>
      </form>
    </>
  );
}

// ---------------------------------------------------------------- Stages
export function StagesSection({ project, reloadProject, say }) {
  const { isSuper } = useAuth();
  const [rows, reload, error, setError] = useRows('stages', project.id, 'position', true);
  const [busy, run] = useAction(setError);
  const [newName, setNewName] = useState('');
  const [newDates, setNewDates] = useState({ start: '', end: '' });

  const save = (id, patch) => run(() => must(supabase.from('stages').update(patch).eq('id', id))).then(reload);

  // Dates are NOT saved as they are typed. New stages and date changes wait here
  // until "Save stages" is pressed, so they can be checked first.
  const [drafts, setDrafts] = useState({});     // stage id -> { start_date, end_date }
  const [added, setAdded] = useState([]);        // new stages not saved yet
  const [reason, setReason] = useState('');
  const dateOf = (s, f) => (drafts[s.id] && f in drafts[s.id] ? drafts[s.id][f] : s[f]) || '';
  const setDraft = (s, f, v) => setDrafts((d) => {
    const next = { ...(d[s.id] || {}), [f]: v || null };
    const same = (next.start_date === undefined ? s.start_date : next.start_date) === s.start_date
              && (next.end_date === undefined ? s.end_date : next.end_date) === s.end_date;
    const out = { ...d }; if (same) delete out[s.id]; else out[s.id] = next; return out;
  });
  const changed = (rows || []).filter((s) => drafts[s.id]);
  // a change to dates that are already saved needs the super admin (and a reason)
  const isRevision = (s) => !isSuper && ((s.start_date && dateOf(s, 'start_date') !== s.start_date) || (s.end_date && dateOf(s, 'end_date') !== s.end_date));
  const revisions = changed.filter(isRevision);
  const unsaved = changed.length + added.length;
  useEffect(() => {
    if (!unsaved) return undefined;
    const warn = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsaved]);

  async function saveStages() {
    const okDate = (v) => !v || /^(19|20)\d\d-\d\d-\d\d$/.test(v);
    for (const s of changed) {
      const st = dateOf(s, 'start_date') || null, en = dateOf(s, 'end_date') || null;
      if (!okDate(st) || !okDate(en)) { setError(new Error(`"${s.name}": please enter full dates with a 4-digit year.`)); return; }
      if (st && en && en < st) { setError(new Error(`"${s.name}": end date is before the start date.`)); return; }
      if ((s.start_date && !st) || (s.end_date && !en)) {
        if (!window.confirm(`Remove the saved date of "${s.name}"?`)) return;
      }
    }
    // a stage typed in the "new stage" row but not added yet is saved too
    const toAdd = newName.trim() ? [...added, { key: 'typed', name: newName.trim(), start: newDates.start, end: newDates.end }] : added;
    for (const a of toAdd) {
      if (!a.name.trim()) { setError(new Error('Every new stage needs a name.')); return; }
      if (a.start && a.end && a.end < a.start) { setError(new Error(`"${a.name}": end date is before the start date.`)); return; }
    }
    if (revisions.length && !reason.trim()) { setError(new Error('Write the reason for changing the saved dates. It goes to the super admin with the request.')); return; }
    const ok = await run(async () => {
      for (const s of changed) {
        const patch = { start_date: dateOf(s, 'start_date') || null, end_date: dateOf(s, 'end_date') || null };
        if (isRevision(s)) patch.pending_reason = reason.trim();
        await must(supabase.from('stages').update(patch).eq('id', s.id));
      }
      if (toAdd.length) {
        await must(supabase.from('stages').insert(toAdd.map((a, i) => ({
          project_id: project.id, name: a.name.trim(), position: rows.length + i, start_date: a.start || null, end_date: a.end || null,
        }))));
      }
    });
    if (ok) {
      say(revisions.length
        ? `Saved. ${revisions.length === 1 ? 'The date change was' : `${revisions.length} date changes were`} sent to the super admin for approval; the old dates stay until approved.`
        : 'Stages saved');
      setDrafts({}); setAdded([]); setReason(''); setNewName(''); setNewDates({ start: '', end: '' }); reload(); reloadProject();
    }
  }
  function discard() { if (window.confirm('Discard the changes that are not saved?')) { setDrafts({}); setAdded([]); setReason(''); } }
  async function decideDates(s, approve) {
    if (await run(async () => { const { error: e } = await supabase.rpc('decide_stage_dates', { p_stage: s.id, p_approve: approve }); if (e) throw e; })) {
      say(approve ? `"${s.name}": new dates approved` : `"${s.name}": date change rejected`); reload(); reloadProject();
    }
  }
  const fmtD = (d) => (d ? shortDate(d) : '—');

  // Several stages can be in progress at once. The project's overall % and
  // "current work" line are recalculated by the database from these.
  async function setStage(s, patch, msg) {
    const ok = await run(() => must(supabase.from('stages').update(patch).eq('id', s.id)));
    if (ok) { reload(); reloadProject(); if (msg) say(msg); }
  }
  const start = (s) => setStage(s, { status: 'current', progress: s.status === 'current' ? s.progress : 0 }, `"${s.name}" is now in progress`);
  const finish = (s) => setStage(s, { status: 'done' }, `"${s.name}" marked done`);
  async function saveProgress(s, value) {
    const v = Math.max(0, Math.min(99, Math.round(Number(value) || 0)));
    if (v !== s.progress) await setStage(s, { progress: v }, `${s.name}: ${v}%`);
  }

  async function move(idx, dir) {
    const j = idx + dir;
    if (j < 0 || j >= rows.length) return;
    await run(async () => {
      await must(supabase.from('stages').update({ position: j }).eq('id', rows[idx].id));
      await must(supabase.from('stages').update({ position: idx }).eq('id', rows[j].id));
    });
    reload();
  }

  // "Add stage" puts it in the list as not saved yet; "Save stages" saves it
  function add(e) {
    e.preventDefault();
    if (newDates.start && newDates.end && newDates.end < newDates.start) { setError(new Error('End date must be on or after the start date.')); return; }
    setAdded((l) => [...l, { key: Date.now(), name: newName.trim(), start: newDates.start, end: newDates.end }]);
    setNewName(''); setNewDates({ start: '', end: '' });
  }
  const setAddedRow = (key, patch) => setAdded((l) => l.map((a) => (a.key === key ? { ...a, ...patch } : a)));

  async function remove(s) {
    if (!window.confirm(`Delete stage "${s.name}"${s.start_date || s.end_date ? ' and its dates' : ''}? This can't be undone.`)) return;
    await run(() => must(supabase.from('stages').delete().eq('id', s.id)));
    reload();
  }

  if (!rows) return <Spinner />;
  const noDates = rows.filter((s) => !s.start_date || !s.end_date).length;
  return (
    <>
      {rows.some((s) => s.date_change_pending) && (
        <div className="card small" style={{ background: '#fff6e5', borderColor: '#f0d49a' }}>
          <b>{rows.filter((s) => s.date_change_pending).length} stage date change(s) waiting for the super admin.</b> {isSuper ? 'Approve or reject each one below.' : 'The old dates stay until the super admin approves.'}
        </div>
      )}
      {noDates > 0 && <div className="card small" style={{ background: '#fff6e5', borderColor: '#f0d49a' }}>{noDates} of {rows.length} stages still need a start or end date (shown in yellow). Clients see “Dates to be confirmed” for these.</div>}
      {(() => {
        const cur = rows.filter((s) => s.status === 'current');
        const overall = rows.length ? Math.round(rows.reduce((t, s) => t + (s.status === 'done' ? 100 : s.status === 'current' ? s.progress : 0), 0) / rows.length) : 0;
        return (
          <div className="card small" style={{ gap: 4 }}>
            <div><b>In progress now:</b> {cur.length ? cur.map((s) => `${s.name} (${s.progress}%)`).join(' · ') : 'none — press Start on the stages being worked on'}</div>
            <div><b>Overall project progress:</b> {overall}% <span className="muted">(each stage counts equally; shown to the client automatically)</span></div>
          </div>
        );
      })()}
      <div className="small muted">Add stages and type their dates, check them, then press <b>Save stages</b>. Once a stage’s dates are saved, changing them needs the super admin’s approval and a reason{isSuper ? ' (your own changes apply at once)' : ''}.</div>
      <div className="small muted">Several stages can be in progress at the same time: press <b>Start</b> on each, keep its <b>%</b> up to date, and press <b>Done</b> when finished. Dates are shown to the client on the Progress screen; the note is for extra detail ("curing till 20 Nov").</div>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>#</th><th>Stage</th><th>Start</th><th>End</th><th>Note for client</th><th>Status / % done</th><th /></tr></thead>
          <tbody>
            {rows.map((s, i) => (
              <tr key={s.id}>
                <td>{i + 1}</td>
                <td><input className="input" style={{ height: 38, fontSize: 14, minWidth: 180 }} defaultValue={s.name} aria-label="Stage name" onBlur={(e) => e.target.value !== s.name && save(s.id, { name: e.target.value })} /></td>
                <td><input className={`input${drafts[s.id] && 'start_date' in drafts[s.id] ? ' unsaved' : ''}`} type="date" style={{ height: 38, fontSize: 13, width: 138, ...(dateOf(s, 'start_date') ? {} : MISSING) }} value={dateOf(s, 'start_date')} aria-label="Start date"
                  onChange={(e) => setDraft(s, 'start_date', e.target.value)} />
                  {s.date_change_pending && (
                    <div className="stage-pending">
                      Requested: {fmtD(s.pending_start)} – {fmtD(s.pending_end)}<br />by {s.pending_by_name || 'staff'}
                      {s.pending_reason && <><br /><b>Reason:</b> {s.pending_reason}</>}
                      {isSuper
                        ? <div style={{ marginTop: 4 }}><button className="btn small" disabled={busy} onClick={() => decideDates(s, true)}>Approve</button>{' '}<button className="btn ghost small" disabled={busy} onClick={() => decideDates(s, false)}>Reject</button></div>
                        : <div>Waiting for super admin</div>}
                    </div>
                  )}</td>
                <td><input className={`input${drafts[s.id] && 'end_date' in drafts[s.id] ? ' unsaved' : ''}`} type="date" style={{ height: 38, fontSize: 13, width: 138, ...(dateOf(s, 'end_date') ? {} : MISSING) }} value={dateOf(s, 'end_date')} aria-label="End date" min={dateOf(s, 'start_date') || undefined}
                  onChange={(e) => setDraft(s, 'end_date', e.target.value)} />
                  {isRevision(s) && <div className="small" style={{ color: '#9a6700' }}>Needs approval</div>}</td>
                <td><input className="input" style={{ height: 38, fontSize: 14, minWidth: 160 }} defaultValue={s.note} aria-label="Note" onBlur={(e) => e.target.value !== s.note && save(s.id, { note: e.target.value })} /></td>
                <td style={{ whiteSpace: 'nowrap' }}>
                  <select className="select" style={{ height: 38, fontSize: 14, width: 124 }} value={s.status} aria-label="Status" onChange={(e) => setStage(s, { status: e.target.value })}>
                    <option value="done">Done</option><option value="current">In progress</option><option value="upcoming">Upcoming</option>
                  </select>
                  {s.status === 'current' && (
                    <span style={{ marginLeft: 6 }}>
                      <input key={`${s.id}-${s.progress}`} className="input" type="number" min="0" max="99" inputMode="numeric" style={{ height: 38, width: 64, fontSize: 14 }}
                        defaultValue={s.progress} aria-label={`${s.name} percent complete`} onBlur={(e) => saveProgress(s, e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} /> %
                    </span>
                  )}
                </td>
                <td style={{ whiteSpace: 'nowrap' }}>
                  {s.status !== 'current' && s.status !== 'done' && <><button className="btn ghost small" disabled={busy} onClick={() => start(s)}>Start</button>{' '}</>}
                  {s.status === 'current' && <><button className="btn small" disabled={busy} onClick={() => finish(s)}>Done</button>{' '}</>}
                  <button className="btn ghost small" disabled={busy || i === 0} onClick={() => move(i, -1)} aria-label="Move up">↑</button>{' '}
                  <button className="btn ghost small" disabled={busy || i === rows.length - 1} onClick={() => move(i, 1)} aria-label="Move down">↓</button>{' '}
                  <button className="btn danger small" disabled={busy} onClick={() => remove(s)} aria-label="Delete stage"><Icon name="trash" size={16} /></button>
                </td>
              </tr>
            ))}
            {added.map((a, i) => (
              <tr key={a.key} className="stage-new">
                <td>{rows.length + i + 1}</td>
                <td><input className="input unsaved" style={{ height: 38, fontSize: 14, minWidth: 180 }} value={a.name} aria-label="Stage name" onChange={(e) => setAddedRow(a.key, { name: e.target.value })} /></td>
                <td><input className="input unsaved" type="date" style={{ height: 38, fontSize: 13, width: 138 }} value={a.start} aria-label="Start date" onChange={(e) => setAddedRow(a.key, { start: e.target.value })} /></td>
                <td><input className="input unsaved" type="date" style={{ height: 38, fontSize: 13, width: 138 }} value={a.end} min={a.start || undefined} aria-label="End date" onChange={(e) => setAddedRow(a.key, { end: e.target.value })} /></td>
                <td colSpan={2}><span className="pill due">New · not saved</span></td>
                <td><button className="btn ghost small" onClick={() => setAdded((l) => l.filter((x) => x.key !== a.key))} aria-label="Remove new stage"><Icon name="trash" size={16} /></button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <form className="toolbar" onSubmit={add}>
        <input className="input" style={{ maxWidth: 320 }} required placeholder="New stage name" value={newName} onChange={(e) => setNewName(e.target.value)} aria-label="New stage name" />
        <input className="input" type="date" style={{ width: 160 }} value={newDates.start} onChange={(e) => setNewDates({ ...newDates, start: e.target.value })} aria-label="Start date" title="Start date" />
        <input className="input" type="date" style={{ width: 160 }} value={newDates.end} min={newDates.start || undefined} onChange={(e) => setNewDates({ ...newDates, end: e.target.value })} aria-label="End date" title="End date" />
        <button className="btn outline" disabled={busy}>Add stage</button>
        <button type="button" className="btn" disabled={busy || (!unsaved && !newName.trim()) || (revisions.length > 0 && !reason.trim())} onClick={saveStages}
          title={!unsaved && !newName.trim() ? 'Nothing to save yet' : revisions.length && !reason.trim() ? 'Write the reason below first' : ''}>
          {busy ? 'Saving…' : 'Save stages'}{unsaved ? ` (${unsaved})` : ''}</button>
      </form>
      {unsaved > 0 && (
        <div className="card stage-save">
          <div><b>{unsaved} unsaved change{unsaved === 1 ? '' : 's'}</b>
            <span className="small muted"> · {[added.length && `${added.length} new stage${added.length === 1 ? '' : 's'}`, changed.length && `dates changed on ${changed.length} stage${changed.length === 1 ? '' : 's'}`].filter(Boolean).join(', ')}. Check, then save.</span></div>
          {revisions.length > 0 && (
            <label className="field"><span>Reason for changing saved dates ({revisions.map((s) => s.name).join(', ')}) — goes to the super admin</span>
              <textarea className="input" rows={2} required value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Steel delivery delayed by 5 days; client changed the roof design" /></label>
          )}
          <div className="row" style={{ gap: 8 }}>
            <button className="btn" disabled={busy || (revisions.length > 0 && !reason.trim())} onClick={saveStages}>{busy ? 'Saving…' : revisions.length ? 'Save stages & send for approval' : 'Save stages'}</button>
            <button className="btn ghost" disabled={busy} onClick={discard}>Discard</button>
          </div>
        </div>
      )}
      <ErrorBox error={error} />
    </>
  );
}

// ---------------------------------------------------------------- Updates
export function UpdatesSection({ project, say }) {
  const [rows, reload, error, setError] = useRows('updates', project.id);
  const [photos, setPhotos] = useState([]);
  const [busy, run] = useAction(setError);
  const [period, setPeriod] = useState('');
  const [body, setBody] = useState('');
  const [files, setFiles] = useState([]);
  const [progress, setProgress] = useState('');
  const fileInput = useRef(null);

  const loadPhotos = useCallback(async () => {
    const { data } = await supabase.from('update_photos').select('*').eq('project_id', project.id).order('created_at', { ascending: false }).limit(500);
    setPhotos(data || []);
  }, [project.id]);
  useEffect(() => { loadPhotos(); }, [loadPhotos]);

  async function post(e) {
    e.preventDefault();
    const ok = await run(async () => {
      const u = await must(supabase.from('updates').insert({ project_id: project.id, period: period.trim(), body: body.trim() }).select().single());
      for (let i = 0; i < files.length; i++) {
        setProgress(`Uploading photo ${i + 1} of ${files.length}…`);
        const path = await uploadFile(project.id, 'updates', files[i]);
        await must(supabase.from('update_photos').insert({ update_id: u.id, project_id: project.id, path }));
      }
    });
    setProgress('');
    if (ok) {
      setBody(''); setPeriod(''); setFiles([]);
      if (fileInput.current) fileInput.current.value = '';
      reload(); loadPhotos(); say('Update posted');
    }
  }

  async function remove(u) {
    if (!window.confirm('Delete this update and its photos?')) return;
    const ph = photos.filter((p) => p.update_id === u.id);
    if (await run(() => must(supabase.from('updates').delete().eq('id', u.id)))) {
      await Promise.all(ph.map((p) => removeFile(p.path)));
      reload(); loadPhotos();
    }
  }

  if (!rows) return <Spinner />;
  return (
    <>
      <form className="card" onSubmit={post}>
        <div className="card-title">Post a site update</div>
        <div className="small muted">The newest update shows on the client's home screen as "This week on site".</div>
        <label className="field" style={{ maxWidth: 260 }}><span>Week / period</span><input className="input" placeholder="2–7 Nov" value={period} onChange={(e) => setPeriod(e.target.value)} /></label>
        <label className="field"><span>What happened on site</span>
          <textarea className="textarea" required value={body} onChange={(e) => setBody(e.target.value)}
            placeholder="First floor slab cast on 6 Nov: 38 m³ of M20 concrete. 6 test cubes taken. Brickwork restarts 10 Nov." />
        </label>
        <label className="field"><span>Photos (you can pick many; they're resized automatically)</span>
          <input ref={fileInput} type="file" accept="image/*" multiple onChange={(e) => setFiles([...e.target.files])} />
        </label>
        {files.length > 0 && <div className="small">{files.length} photo{files.length > 1 ? 's' : ''} selected</div>}
        {progress && <div className="small">{progress}</div>}
        <ErrorBox error={error} />
        <div><button className="btn" disabled={busy}>{busy ? 'Posting…' : 'Post update'}</button></div>
      </form>
      {rows.map((u) => (
        <div key={u.id} className="card">
          <div className="between"><b>{u.period || 'Update'}</b><span className="small muted">{longDate(u.created_at)}</span></div>
          <div style={{ whiteSpace: 'pre-wrap', fontSize: 14 }}>{u.body}</div>
          <div className="thumbs">{photos.filter((p) => p.update_id === u.id).map((p) => <Photo key={p.id} path={p.path} alt="" />)}</div>
          <div><button className="btn danger small" disabled={busy} onClick={() => remove(u)}>Delete</button></div>
        </div>
      ))}
    </>
  );
}

// ---------------------------------------------------------------- Cameras + site log
export function CameraSection({ project, say }) {
  const [cams, reloadCams, error, setError] = useRows('cameras', project.id, 'position', true);
  const [events, reloadEvents] = useRows('site_events', project.id, 'happened_at', false);
  const [busy, run] = useAction(setError);
  const blankCam = (type) => ({ name: '', stream_type: type, url: '', serial: '', channel: '1', code: '' });
  const [c, setC] = useState(blankCam('ezviz_app'));
  const [ev, setEv] = useState({ text: '', time: '' });
  const [preview, setPreview] = useState(null);

  async function addCam(e) {
    e.preventDefault();
    let row = { name: c.name.trim(), stream_type: c.stream_type, url: c.url.trim(), project_id: project.id, position: cams.length };
    if (c.stream_type === 'ezviz_app') row = { ...row, url: 'ezviz-app' };
    if (c.stream_type === 'ezviz') {
      const serial = c.serial.replace(/\s/g, '').toUpperCase();
      const channel = Math.max(1, parseInt(c.channel, 10) || 1);
      const code = c.code.trim().toUpperCase();
      if (!/^[A-Z0-9]{6,}$/.test(serial)) { setError(new Error('Enter the camera serial number (letters and numbers, from the camera label or the EZVIZ app).')); return; }
      if (code && !/^[A-Z]{6}$/.test(code)) { setError(new Error('The verification code is the 6 capital letters on the camera label. Leave it empty if video encryption is off.')); return; }
      row = { ...row, url: `ezopen://${code ? `${code}@` : ''}open.ezviz.com/${serial}/${channel}.hd.live`, ezviz_serial: serial, ezviz_channel: channel };
    }
    if (await run(() => must(supabase.from('cameras').insert(row)))) {
      setC(blankCam(c.stream_type)); reloadCams(); say('Camera added');
    }
  }
  const camUpdate = (id, patch) => run(() => must(supabase.from('cameras').update(patch).eq('id', id))).then(reloadCams);
  async function camDelete(cam) {
    if (!window.confirm(`Remove camera "${cam.name}"?`)) return;
    await run(() => must(supabase.from('cameras').delete().eq('id', cam.id)));
    reloadCams();
  }

  async function addEvent(e) {
    e.preventDefault();
    let happened = new Date();
    if (ev.time) {
      // time typed is IST
      const [h, m] = ev.time.split(':').map(Number);
      const istDate = new Date().toLocaleDateString('en-CA', { timeZone: IST });
      happened = new Date(`${istDate}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+05:30`);
    }
    if (await run(() => must(supabase.from('site_events').insert({ project_id: project.id, text: ev.text.trim(), happened_at: happened.toISOString() })))) {
      setEv({ text: '', time: '' }); reloadEvents();
    }
  }
  async function eventDelete(id) {
    await run(() => must(supabase.from('site_events').delete().eq('id', id)));
    reloadEvents();
  }

  if (!cams || !events) return <Spinner />;
  const hint = {
    hls: 'A live stream link ending in .m3u8 (from MediaMTX, a camera cloud service, etc.)',
    embed: 'An embed link, e.g. https://www.youtube.com/embed/VIDEO_ID for an unlisted YouTube Live stream',
    image: 'A snapshot image link the camera updates; the app reloads it every 10 seconds',
    ezviz_app: 'Free. In the company EZVIZ app: Profile → Family & Guests → Add Sharing → enter the client\'s EZVIZ email or phone → pick this site\'s cameras → tick "Authorize encryption password". The client must sign up to EZVIZ with region India and accept the invitation. The client sees a "Watch live in EZVIZ app" button here.',
    ezviz: 'An EZVIZ camera on the company EZVIZ account. The serial number is on the camera label, or in the EZVIZ app under the camera\'s settings. Clients only ever see the cameras of their own site.',
  }[c.stream_type];

  return (
    <>
      <div className="card-title">Site cameras</div>
      <div className="small muted">Clients see the first active camera on the home screen. See README → "Connecting CCTV" for how to get a link.</div>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Name</th><th>Type</th><th>Link</th><th>Showing</th><th /></tr></thead>
          <tbody>
            {cams.map((cam) => (
              <tr key={cam.id}>
                <td><input className="input" style={{ height: 38, fontSize: 14 }} defaultValue={cam.name} aria-label="Camera name" onBlur={(e) => e.target.value !== cam.name && camUpdate(cam.id, { name: e.target.value })} /></td>
                <td>{cam.stream_type === 'ezviz_app' ? 'EZVIZ app' : cam.stream_type}</td>
                <td>{cam.stream_type === 'ezviz_app'
                  ? <label className="row" style={{ gap: 8 }}><input type="checkbox" checked={!!cam.shared_with_client} onChange={(e) => camUpdate(cam.id, { shared_with_client: e.target.checked })} />
                      <span className="small">{cam.shared_with_client ? 'Shared with client ✓' : 'Not shared yet: tick when the client has accepted'}</span></label>
                  : cam.stream_type === 'ezviz'
                  ? <div className="row" style={{ gap: 8 }}><span className="small">Serial {cam.ezviz_serial} · channel {cam.ezviz_channel}</span>
                      <button type="button" className="btn small ghost" onClick={() => setPreview(preview?.id === cam.id ? null : cam)}>{preview?.id === cam.id ? 'Close preview' : 'Preview'}</button></div>
                  : <input className="input" style={{ height: 38, fontSize: 13, minWidth: 260 }} defaultValue={cam.url} aria-label="Camera link" onBlur={(e) => e.target.value !== cam.url && camUpdate(cam.id, { url: e.target.value.trim() })} />}</td>
                <td><input type="checkbox" checked={cam.active} aria-label="Show to client" onChange={(e) => camUpdate(cam.id, { active: e.target.checked })} /></td>
                <td><button className="btn danger small" disabled={busy} onClick={() => camDelete(cam)}>Remove</button></td>
              </tr>
            ))}
            {cams.length === 0 && <tr><td colSpan={5} className="muted">No cameras yet.</td></tr>}
          </tbody>
        </table>
      </div>
      {preview && (
        <div style={{ maxWidth: 560 }}>
          <div className="small muted" style={{ marginBottom: 4 }}>Preview: {preview.name}</div>
          <VideoPlayer camera={preview} />
        </div>
      )}
      <form className="card" onSubmit={addCam}>
        <div className="form-grid">
          <label className="field"><span>Camera name</span><input className="input" required placeholder="Front elevation" value={c.name} onChange={(e) => setC({ ...c, name: e.target.value })} /></label>
          <label className="field"><span>Type</span>
            <select className="select" value={c.stream_type} onChange={(e) => setC({ ...c, stream_type: e.target.value })}>
              <option value="ezviz_app">EZVIZ camera (client watches in EZVIZ app)</option><option value="hls">Live stream (.m3u8)</option><option value="embed">Embed / YouTube Live</option><option value="image">Snapshot image</option>
            </select>
          </label>
        </div>
        {c.stream_type === 'ezviz_app' ? null : c.stream_type === 'ezviz' ? (
          <div className="form-grid">
            <label className="field"><span>Serial number</span><input className="input" required placeholder="e.g. BD1234567" value={c.serial} onChange={(e) => setC({ ...c, serial: e.target.value })} /></label>
            <label className="field"><span>Channel</span><input className="input" inputMode="numeric" value={c.channel} onChange={(e) => setC({ ...c, channel: e.target.value })} /></label>
            <label className="field"><span>Verification code (if video encryption is on)</span><input className="input" placeholder="6 capital letters on the label" value={c.code} onChange={(e) => setC({ ...c, code: e.target.value })} /></label>
          </div>
        ) : (
          <label className="field"><span>Link</span><input className="input" required type="url" value={c.url} onChange={(e) => setC({ ...c, url: e.target.value })} /></label>
        )}
        <div className="small muted">{hint}</div>
        <div><button className="btn" disabled={busy}>Add camera</button></div>
      </form>

      <div className="card-title" style={{ marginTop: 10 }}>Today on site (log)</div>
      <div className="small muted">Short notes the client sees under the camera, e.g. "Cement delivery, 220 bags". Shows the last 36 hours.</div>
      <form className="toolbar" onSubmit={addEvent}>
        <input className="input" style={{ maxWidth: 420 }} required placeholder="Engineer site visit" value={ev.text} onChange={(e) => setEv({ ...ev, text: e.target.value })} aria-label="What happened" />
        <input className="input" style={{ width: 130 }} type="time" value={ev.time} onChange={(e) => setEv({ ...ev, time: e.target.value })} aria-label={`Time (${TZ_LABEL}), blank for now`} />
        <button className="btn" disabled={busy}>Add</button>
      </form>
      <div className="card flush">
        {events.slice(0, 30).map((e) => (
          <div key={e.id} className="list-row">
            <span style={{ flex: 1 }}>{e.text}</span>
            <span className="small muted">{shortDate(e.happened_at)} {timeIn(e.happened_at, IST)}</span>
            <button className="btn danger small" onClick={() => eventDelete(e.id)} aria-label="Delete entry"><Icon name="trash" size={16} /></button>
          </div>
        ))}
        {events.length === 0 && <div className="empty" style={{ padding: 16 }}>Nothing logged yet.</div>}
      </div>
      <ErrorBox error={error} />
    </>
  );
}

// ---------------------------------------------------------------- Bills
const EMPTY_BILL = { id: null, number: '', title: '', amount: '', percent_of_contract: '', details: '', status: 'due', due_date: '', paid_on: '', payment_stage_id: '' };
const EMPTY_PSTAGE = { id: null, name: '', amount: '', percent: '' };

export function BillsSection({ project, say }) {
  const [rows, reload, error, setError] = useRows('bills', project.id, 'number', true);
  const [busy, run] = useAction(setError);
  const [f, setF] = useState(EMPTY_BILL);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

  // Payment stages (stage-wise payments). null = not set up on this database: the feature stays hidden.
  const [pstages, setPstages] = useState([]);
  const [psOk, setPsOk] = useState(false);
  const [ps, setPs] = useState(EMPTY_PSTAGE);
  const loadStages = () => supabase.from('payment_stages').select('*').eq('project_id', project.id).order('position').order('created_at')
    .then(({ data, error: err }) => { setPsOk(!err); setPstages(err ? [] : data || []); });
  useEffect(() => { loadStages(); }, [project.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const contract = Number(project.contract_amount) || 0;
  const stageName = (id) => pstages.find((x) => x.id === id)?.name || '';

  async function saveStage(e) {
    e.preventDefault();
    let amount = ps.amount === '' ? null : Number(ps.amount);
    const percent = ps.percent === '' ? null : Number(ps.percent);
    if (amount == null && percent != null && contract > 0) amount = Math.round((contract * percent) / 100);
    if (amount == null) { setError(new Error('Enter the stage amount, or its % of the contract.')); return; }
    const row = { project_id: project.id, name: ps.name.trim(), amount, percent: percent ?? (contract > 0 ? Number(((amount / contract) * 100).toFixed(2)) : null) };
    if (!ps.id) row.position = pstages.length;
    const ok = await run(() => must(ps.id ? supabase.from('payment_stages').update(row).eq('id', ps.id) : supabase.from('payment_stages').insert(row)));
    if (ok) { say(ps.id ? 'Payment stage updated' : 'Payment stage added'); setPs(EMPTY_PSTAGE); loadStages(); }
  }
  async function removeStage(st) {
    const n = (rows || []).filter((b) => b.payment_stage_id === st.id).length;
    if (!window.confirm(`Delete the payment stage "${st.name}"?${n ? ` Its ${n} bill${n === 1 ? '' : 's'} stay, without a stage.` : ''}`)) return;
    if (await run(() => must(supabase.from('payment_stages').delete().eq('id', st.id)))) { loadStages(); reload(); }
  }
  // choosing a stage for a new bill fills the title: "Foundation" or "Foundation – part 2"
  function pickStage(e) {
    const id = e.target.value;
    const st = pstages.find((x) => x.id === id);
    let title = f.title;
    if (st && (!f.title.trim() || pstages.some((x) => f.title.startsWith(x.name)))) {
      const n = (rows || []).filter((b) => b.payment_stage_id === id && b.id !== f.id).length;
      title = n ? `${st.name} – part ${n + 1}` : st.name;
    }
    // a new bill with no amount yet: suggest what is still left to bill in that stage
    let amount = f.amount;
    if (st && !f.id && !f.amount) {
      const left = Number(st.amount) - (rows || []).filter((b) => b.payment_stage_id === id).reduce((s2, b) => s2 + Number(b.amount), 0);
      if (left > 0) amount = String(left);
    }
    setF({ ...f, payment_stage_id: id, title, amount });
  }

  // Bill no. = the next number after this project's own bills (1, 2, 3 …), counted again whenever the
  // bills change (added or deleted), unless someone typed a number by hand.
  const [numTyped, setNumTyped] = useState(false);
  const nextNo = (list) => String(Math.max(0, ...(list || []).map((b) => Number(b.number) || 0)) + 1);
  useEffect(() => {
    if (rows && !f.id && !numTyped) setF((x) => ({ ...x, number: nextNo(rows) }));
  }, [rows]); // eslint-disable-line react-hooks/exhaustive-deps

  // Fill % from amount when contract amount is known
  const autoPct = () => {
    const c = Number(project.contract_amount);
    if (c > 0 && f.amount && !f.percent_of_contract) setF({ ...f, percent_of_contract: ((Number(f.amount) / c) * 100).toFixed(1) });
  };

  async function save(e) {
    e.preventDefault();
    const row = {
      project_id: project.id, number: Number(f.number), title: f.title.trim(), amount: Number(f.amount),
      percent_of_contract: f.percent_of_contract === '' ? null : Number(f.percent_of_contract), details: f.details.trim(),
      status: f.status, due_date: f.due_date || null, paid_on: f.status === 'paid' ? (f.paid_on || today()) : null,
    };
    if (psOk) row.payment_stage_id = f.payment_stage_id || null;
    const ok = await run(() => must(f.id ? supabase.from('bills').update(row).eq('id', f.id) : supabase.from('bills').insert(row)));
    if (ok) { say(f.id ? 'Bill updated' : 'Bill added'); setNumTyped(false); setF({ ...EMPTY_BILL, number: '' }); reload(); }
  }

  async function detach(b, field, label) {
    if (!window.confirm(`Remove the ${label.toLowerCase()} from Bill ${String(b.number).padStart(2, '0')}? The client will no longer see it.`)) return;
    const old = b[field];
    if (await run(() => must(supabase.from('bills').update({ [field]: null }).eq('id', b.id)))) { await removeFile(old); reload(); say(`${label} removed`); }
  }

  async function attach(b, field, file) {
    if (!file) return;
    const ok = await run(async () => {
      const path = await uploadFile(project.id, 'bills', file);
      await must(supabase.from('bills').update({ [field]: path }).eq('id', b.id));
      if (b[field]) await removeFile(b[field]);
    });
    if (ok) { reload(); say('File uploaded'); }
  }

  async function markPaid(b) {
    const d = window.prompt('Paid on (YYYY-MM-DD)', today());
    if (!d) return;
    if (await run(() => must(supabase.from('bills').update({ status: 'paid', paid_on: d }).eq('id', b.id)))) reload();
  }

  async function remove(b) {
    if (!window.confirm(`Delete Bill ${b.number}?`)) return;
    if (await run(() => must(supabase.from('bills').delete().eq('id', b.id)))) {
      await removeFile(b.bill_path); await removeFile(b.receipt_path); reload();
    }
  }

  if (!rows) return <Spinner />;
  const total = (st) => rows.filter((b) => b.status === st).reduce((s, b) => s + Number(b.amount), 0);
  const sumB = (list, pred = () => true) => list.filter(pred).reduce((s, b) => s + Number(b.amount), 0);
  const stageBills = (id) => rows.filter((b) => b.payment_stage_id === id);
  const noStage = rows.filter((b) => !b.payment_stage_id);
  const selStage = pstages.find((x) => x.id === f.payment_stage_id);
  const selBilled = selStage ? sumB(stageBills(selStage.id), (b) => b.id !== f.id) : 0;

  return (
    <>
      <div className="toolbar small">
        <span>Contract: <b>{inr(project.contract_amount)}</b></span>·
        <span className="green">Paid: <b>{inr(total('paid'))}</b></span>·
        <span className="amber">Due: <b>{inr(total('due'))}</b></span>·
        <span>Upcoming: <b>{inr(total('upcoming'))}</b></span>
      </div>
      {psOk && (
        <div className="card pay-stages">
          <div className="card-title">Payment stages</div>
          <div className="small muted">The stage-wise payment schedule from the agreement. Link each bill to its stage below; a stage paid in parts gets one bill per part.</div>
          {pstages.length > 0 && (
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>#</th><th>Stage</th><th>Stage amount</th><th>Billed</th><th>Received</th><th>Balance</th><th /></tr></thead>
                <tbody>
                  {pstages.map((st, i) => {
                    const list = stageBills(st.id);
                    const billed = sumB(list), got = sumB(list, (b) => b.status === 'paid'), bal = Number(st.amount) - got;
                    return (
                      <tr key={st.id}>
                        <td>{i + 1}</td>
                        <td><b>{st.name}</b>{st.percent != null && <span className="small muted"> · {Number(st.percent)}%</span>}
                          {list.map((b) => <div key={b.id} className="small muted">Bill {b.number} · {inr(b.amount)} · {b.status}{b.status === 'paid' && b.paid_on ? ` ${shortDate(b.paid_on)}` : ''}</div>)}</td>
                        <td style={{ whiteSpace: 'nowrap' }}>{inr(st.amount)}</td>
                        <td style={{ whiteSpace: 'nowrap' }}>{inr(billed)}{billed > Number(st.amount) && <div className="small amber">over by {inr(billed - Number(st.amount))}</div>}</td>
                        <td style={{ whiteSpace: 'nowrap' }} className="green">{inr(got)}</td>
                        <td style={{ whiteSpace: 'nowrap' }}>{bal <= 0 ? <span className="pill done">Fully paid</span> : inr(bal)}</td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          <button className="btn ghost small" onClick={() => setPs({ id: st.id, name: st.name, amount: String(st.amount), percent: st.percent ?? '' })}>Edit</button>{' '}
                          <button className="btn danger small" disabled={busy} onClick={() => removeStage(st)} aria-label="Delete payment stage"><Icon name="trash" size={16} /></button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot><tr>
                  <td /><td><b>Total</b>{noStage.length > 0 && <div className="small muted">{noStage.length} bill{noStage.length === 1 ? '' : 's'} not in a stage ({inr(sumB(noStage))})</div>}</td>
                  <td><b>{inr(pstages.reduce((s, x) => s + Number(x.amount), 0))}</b>{contract > 0 && <div className="small muted">contract {inr(contract)}</div>}</td>
                  <td><b>{inr(sumB(rows, (b) => !!b.payment_stage_id))}</b></td>
                  <td className="green"><b>{inr(sumB(rows, (b) => !!b.payment_stage_id && b.status === 'paid'))}</b></td>
                  <td><b>{inr(pstages.reduce((s, x) => s + Number(x.amount) - sumB(stageBills(x.id), (b) => b.status === 'paid'), 0))}</b></td><td />
                </tr></tfoot>
              </table>
            </div>
          )}
          <form className="toolbar" onSubmit={saveStage}>
            <input className="input" style={{ minWidth: 200, flex: 2 }} required placeholder="Stage, e.g. Roof slab" value={ps.name} onChange={(e) => setPs({ ...ps, name: e.target.value })} aria-label="Payment stage name" />
            <input className="input" style={{ width: 150 }} type="number" step="any" placeholder={`Amount (${COMPANY.symbol.trim()})`} value={ps.amount}
              onChange={(e) => setPs({ ...ps, amount: e.target.value, percent: contract > 0 && e.target.value ? ((Number(e.target.value) / contract) * 100).toFixed(2) : ps.percent })} aria-label="Stage amount" />
            <input className="input" style={{ width: 110 }} type="number" step="any" placeholder="% of contract" value={ps.percent}
              onChange={(e) => setPs({ ...ps, percent: e.target.value, amount: contract > 0 && e.target.value ? String(Math.round((contract * Number(e.target.value)) / 100)) : ps.amount })} aria-label="Percent of contract" />
            <button className="btn" disabled={busy}>{ps.id ? 'Save stage' : 'Add stage'}</button>
            {ps.id && <button type="button" className="btn ghost" onClick={() => setPs(EMPTY_PSTAGE)}>Cancel</button>}
          </form>
        </div>
      )}
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>#</th><th>Title</th><th>Amount</th><th>Status</th><th>Files</th><th /></tr></thead>
          <tbody>
            {rows.map((b) => (
              <tr key={b.id}>
                <td>{b.number}</td>
                <td>{b.title}{b.payment_stage_id && stageName(b.payment_stage_id) && <div className="small"><span className="pill upcoming">Stage: {stageName(b.payment_stage_id)}</span></div>}<div className="small muted">{b.details}</div></td>
                <td style={{ whiteSpace: 'nowrap' }}>{inr(b.amount)}</td>
                <td><span className={`pill ${b.status === 'paid' ? 'done' : b.status === 'due' ? 'due' : 'upcoming'}`}>{b.status}</span>
                  <div className="small muted">{b.status === 'paid' ? longDate(b.paid_on) : b.due_date ? `due ${shortDate(b.due_date)}` : ''}</div></td>
                <td style={{ whiteSpace: 'nowrap' }}>
                  <FileCell label="Bill PDF" path={b.bill_path} onPick={(file) => attach(b, 'bill_path', file)} onRemove={() => detach(b, 'bill_path', 'Bill PDF')} />
                  <FileCell label="Receipt" path={b.receipt_path} onPick={(file) => attach(b, 'receipt_path', file)} onRemove={() => detach(b, 'receipt_path', 'Receipt')} />
                </td>
                <td style={{ whiteSpace: 'nowrap' }}>
                  {b.status !== 'paid' && <><button className="btn small" disabled={busy} onClick={() => markPaid(b)}>Mark paid</button>{' '}</>}
                  <button className="btn ghost small" onClick={() => setF({ ...EMPTY_BILL, ...b, number: String(b.number), amount: String(b.amount), percent_of_contract: b.percent_of_contract ?? '', due_date: b.due_date || '', paid_on: b.paid_on || '', payment_stage_id: b.payment_stage_id || '' })}>Edit</button>{' '}
                  <button className="btn danger small" disabled={busy} onClick={() => remove(b)} aria-label="Delete bill"><Icon name="trash" size={16} /></button>
                </td>
              </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={6} className="muted">No bills yet.</td></tr>}
          </tbody>
        </table>
      </div>
      <form className="card" onSubmit={save}>
        <div className="card-title">{f.id ? `Edit Bill ${f.number}` : 'Add a bill'}</div>
        {psOk && pstages.length > 0 && (
          <label className="field"><span>Payment stage</span>
            <select className="select" value={f.payment_stage_id} onChange={pickStage}>
              <option value="">— Not in a stage —</option>
              {pstages.map((st) => <option key={st.id} value={st.id}>{st.name} ({inr(st.amount)})</option>)}
            </select>
            {selStage && <span className="small muted">Stage {inr(selStage.amount)} · already billed {inr(selBilled)} · left to bill <b>{inr(Math.max(0, Number(selStage.amount) - selBilled))}</b></span>}
          </label>
        )}
        <div className="form-grid">
          <label className="field"><span>Bill no.</span><input className="input" type="number" required value={f.number} onChange={(e) => { setNumTyped(true); set('number')(e); }} /></label>
          <label className="field"><span>Title</span><input className="input" required placeholder="First floor slab" value={f.title} onChange={set('title')} /></label>
          <label className="field"><span>{`Amount (${COMPANY.symbol.trim()}${COMPANY.tax.rate ? `, incl. ${COMPANY.tax.rate * 100}% ${COMPANY.tax.name}` : ''})`}</span><input className="input" type="number" step="any" required value={f.amount} onChange={set('amount')} onBlur={autoPct} /></label>
          <label className="field"><span>% of contract</span><input className="input" type="number" step="any" value={f.percent_of_contract} onChange={set('percent_of_contract')} /></label>
          <label className="field"><span>Status</span>
            <select className="select" value={f.status} onChange={set('status')}><option value="upcoming">Upcoming</option><option value="due">Due now</option><option value="paid">Paid</option></select>
          </label>
          <label className="field"><span>Due date</span><input className="input" type="date" value={f.due_date} onChange={set('due_date')} /></label>
          {f.status === 'paid' && <label className="field"><span>Paid on</span><input className="input" type="date" value={f.paid_on} onChange={set('paid_on')} /></label>}
        </div>
        <label className="field"><span>Details line (optional)</span><input className="input" placeholder="6 BOQ items measured · 24 photos" value={f.details} onChange={set('details')} /></label>
        <div className="small muted">Upload the bill PDF and receipt from the table after saving.</div>
        <ErrorBox error={error} />
        <div className="toolbar">
          <button className="btn" disabled={busy}>{f.id ? 'Save changes' : 'Add bill'}</button>
          {f.id && <button type="button" className="btn ghost" onClick={() => { setNumTyped(false); setF({ ...EMPTY_BILL, number: nextNo(rows) }); }}>Cancel</button>}
        </div>
      </form>
    </>
  );
}

function FileCell({ label, path, onPick, onRemove }) {
  const ref = useRef(null);
  return (
    <span style={{ marginRight: 8 }}>
      <input ref={ref} type="file" accept="application/pdf,image/*" hidden onChange={(e) => { onPick(e.target.files?.[0]); e.target.value = ''; }} />
      {path && <button className="linkish small" style={{ padding: '4px' }} onClick={() => openFile(path)}>{label} ↗</button>}
      <button className="btn ghost small" onClick={() => ref.current?.click()}>{path ? 'Replace' : `Upload ${label.toLowerCase()}`}</button>
      {path && onRemove && <>{' '}<button className="btn ghost small" style={{ color: '#b42318' }} onClick={onRemove} aria-label={`Remove ${label}`}>Remove</button></>}
    </span>
  );
}

// ---------------------------------------------------------------- Variations
const newOpt = () => ({ key: Math.random(), name: '', detail: '', new_rate: '', cost_delta: '', file: null });
const blankVar = { category: 'client_change', title: '', reference: '', due_date: '', original_choice: '', unit: '', quantity: '', original_rate: '', description: '' };

export function VariationsSection({ project, say }) {
  const [rows, reload, error, setError] = useRows('approvals', project.id);
  const [opts, setOpts] = useState([]);
  const [busy, run] = useAction(setError);
  const [f, setF] = useState(blankVar);
  const [options, setOptions] = useState([newOpt()]);

  const loadOpts = useCallback(async () => {
    const { data } = await supabase.from('approval_options').select('*').eq('project_id', project.id).order('position');
    setOpts(data || []);
  }, [project.id]);
  useEffect(() => { loadOpts(); }, [loadOpts]);

  const setOpt = (i, k, v) => setOptions(options.map((o, j) => (j === i ? { ...o, [k]: v } : o)));
  const head = { quantity: f.quantity === '' ? null : Number(f.quantity), original_rate: f.original_rate === '' ? null : Number(f.original_rate) };
  const usesRates = head.quantity != null && head.original_rate != null;
  const optDelta = (o) => (usesRates && o.new_rate !== '' ? rateDelta(head, o) : Number(o.cost_delta || 0));
  const nextRef = `VO-${String((rows || []).length + 1).padStart(2, '0')}`;

  async function create(e) {
    e.preventDefault();
    const filled = options.filter((o) => o.name.trim());
    const ok = await run(async () => {
      if (filled.length < 1) throw new Error('Add the change (at least one option).');
      if (!f.original_choice.trim()) throw new Error('Fill in what the client initially chose.');
      if (usesRates && filled.some((o) => o.new_rate === '')) throw new Error('Enter the new rate for each option (or clear the quantity / original rate to enter amounts directly).');
      const a = await must(supabase.from('approvals').insert({
        project_id: project.id, category: f.category, title: f.title.trim(), reference: (f.reference.trim() || nextRef),
        due_date: f.due_date || null, original_choice: f.original_choice.trim(), unit: f.unit.trim(),
        quantity: head.quantity, original_rate: head.original_rate, description: f.description.trim(),
      }).select().single());
      for (let i = 0; i < filled.length; i++) {
        const o = filled[i];
        const photo_path = o.file ? await uploadFile(project.id, 'decisions', o.file) : null;
        await must(supabase.from('approval_options').insert({
          approval_id: a.id, project_id: project.id, position: i, name: o.name.trim(), detail: o.detail.trim(),
          new_rate: usesRates && o.new_rate !== '' ? Number(o.new_rate) : null, cost_delta: optDelta(o), photo_path,
        }));
      }
    });
    if (ok) { setF(blankVar); setOptions([newOpt()]); reload(); loadOpts(); say('Variation sent to the client for approval'); }
  }

  async function setStatus(a, status) {
    if (status === 'open' && a.status === 'decided') {
      if (await run(async () => { const { error: e } = await supabase.rpc('undo_decision', { p_approval: a.id }); if (e) throw e; })) { reload(); say('Variation reopened; its unpaid invoice (if any) was cancelled'); }
      return;
    }
    const patch = status === 'open' ? { status, chosen_option_id: null, decided_by: null, decided_by_name: '', decided_at: null } : { status };
    if (await run(() => must(supabase.from('approvals').update(patch).eq('id', a.id)))) reload();
  }

  async function remove(a) {
    if (!window.confirm(`Delete "${a.title}"?`)) return;
    const paths = opts.filter((o) => o.approval_id === a.id && o.photo_path).map((o) => o.photo_path);
    if (await run(() => must(supabase.from('approvals').delete().eq('id', a.id)))) {
      await Promise.all(paths.map(removeFile)); reload(); loadOpts();
    }
  }

  const unit = f.unit.trim() || 'unit';
  if (!rows) return <Spinner />;
  return (
    <>
      <form className="card" onSubmit={create}>
        <div className="card-title">New variation for client approval</div>
        <div className="form-grid">
          <label className="field"><span>Why is there a variation?</span>
            <select className="select" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
              {VARIATION_CATEGORIES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </label>
          <label className="field"><span>Title</span><input className="input" required placeholder={f.category === 'price_increase' ? 'Steel price increase' : 'Living room floor tile'} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></label>
          <label className="field"><span>Reference</span><input className="input" placeholder={nextRef} value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></label>
          <label className="field"><span>Approve by</span><input className="input" type="date" value={f.due_date} onChange={(e) => setF({ ...f, due_date: e.target.value })} /></label>
        </div>

        <div className="var-box">
          <b>What the client initially chose</b>
          <label className="field"><span>As in the contract / BOQ</span><input className="input" required placeholder={f.category === 'price_increase' ? 'Fe 500 steel at the contract rate' : 'Kajaria 600 × 600 vitrified, ivory (BOQ F1)'} value={f.original_choice} onChange={(e) => setF({ ...f, original_choice: e.target.value })} /></label>
          <div className="form-grid">
            <label className="field"><span>Quantity (optional)</span><input className="input" type="number" step="any" min="0" placeholder="1200" value={f.quantity} onChange={(e) => setF({ ...f, quantity: e.target.value })} /></label>
            <label className="field"><span>Unit</span><input className="input" placeholder="sqft / kg / bag / nos" value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })} /></label>
            <label className="field"><span>{`Original rate ${COMPANY.symbol.trim()} per ${unit} (optional)`}</span><input className="input" type="number" step="any" min="0" placeholder="55" value={f.original_rate} onChange={(e) => setF({ ...f, original_rate: e.target.value })} /></label>
          </div>
          {usesRates && <div className="small muted">Original cost: {qtyText(head.quantity)} {unit} × {inr(head.original_rate)} = <b>{inr(head.quantity * head.original_rate)}</b>. Enter a new rate for each option and the difference is worked out.</div>}
          {!usesRates && <div className="small muted">Fill quantity and original rate to work out the difference from rates, or leave them empty and enter each option’s difference as an amount.</div>}
        </div>

        <label className="field"><span>Explanation for the client</span>
          <textarea className="textarea" rows={3} placeholder={f.category === 'price_increase' ? `Steel prices have gone up by ${COMPANY.symbol}8/kg since the contract was signed (supplier letter attached in Documents).` : 'Samples were shown on the 7 Nov video call.'}
            value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
        </label>

        {options.map((o, i) => {
          const d = optDelta(o);
          return (
            <div key={o.key} className="card" style={{ background: 'var(--bg)' }}>
              <div className="between"><b>{options.length > 1 ? `Change option ${i + 1}` : 'The change'}</b>
                {options.length > 1 && <button type="button" className="linkish" onClick={() => setOptions(options.filter((_, j) => j !== i))}>Remove</button>}
              </div>
              <div className="form-grid">
                <label className="field"><span>Changes to</span><input className="input" placeholder={f.category === 'price_increase' ? 'Fe 500 steel at today’s rate' : 'Somany 800 × 800 matt, ivory'} value={o.name} onChange={(e) => setOpt(i, 'name', e.target.value)} /></label>
                <label className="field"><span>Detail</span><input className="input" placeholder="Brand, size, supplier quote…" value={o.detail} onChange={(e) => setOpt(i, 'detail', e.target.value)} /></label>
                {usesRates
                  ? <label className="field"><span>{`New rate ${COMPANY.symbol.trim()} per ${unit}`}</span><input className="input" type="number" step="any" min="0" value={o.new_rate} onChange={(e) => setOpt(i, 'new_rate', e.target.value)} /></label>
                  : <label className="field"><span>{`Difference ${COMPANY.symbol.trim()} (extra = plus, saving = minus)`}</span><input className="input" type="number" step="any" value={o.cost_delta} onChange={(e) => setOpt(i, 'cost_delta', e.target.value)} /></label>}
                <label className="field"><span>Photo (optional)</span><input type="file" accept="image/*" onChange={(e) => setOpt(i, 'file', e.target.files?.[0] || null)} /></label>
              </div>
              {usesRates && o.new_rate !== '' && (
                <div className="small">Rate difference {delta(Number(o.new_rate) - head.original_rate).replace('No extra cost', money0())} per {unit} × {qtyText(head.quantity)} {unit} = <b>{delta(d)}</b> · new cost {inr(head.quantity * Number(o.new_rate))}</div>
              )}
              {!usesRates && o.cost_delta !== '' && <div className="small">Cost difference: <b>{delta(d)}</b></div>}
            </div>
          );
        })}
        <div className="small muted">When the client approves (after ticking the confirmation), an invoice for an extra cost, or a credit for a saving, is added to their bills automatically.</div>
        <ErrorBox error={error} />
        <div className="toolbar">
          <button type="button" className="btn ghost" onClick={() => setOptions([...options, newOpt()])}><Icon name="plus" size={18} /> Add another option</button>
          <button className="btn" disabled={busy}>{busy ? 'Sending…' : 'Send to client for approval'}</button>
        </div>
      </form>

      {rows.map((a) => {
        const mine = opts.filter((o) => o.approval_id === a.id);
        const chosen = mine.find((o) => o.id === a.chosen_option_id);
        return (
          <div key={a.id} className="card">
            <div className="between">
              <b>{a.reference ? `${a.reference} · ` : ''}{a.title}</b>
              <span className={`pill ${a.status === 'decided' ? 'done' : a.status === 'open' ? 'due' : 'upcoming'}`}>{a.status === 'open' ? 'Waiting for client' : a.status === 'decided' ? 'Approved' : 'Cancelled'}</span>
            </div>
            <div className="small muted">{categoryLabel(a.category)}{a.due_date ? ` · approve by ${shortDate(a.due_date)}` : ''} · created {longDate(a.created_at)}</div>
            <VariationCompare a={a} options={mine} chosenId={a.chosen_option_id} />
            {chosen && (
              <div className="success">
                Approved "{chosen.name}" ({delta(chosen.cost_delta)}) — {a.decided_by_name || 'client'}, {new Date(a.decided_at).toLocaleString('en-GB', { timeZone: IST })} {TZ_LABEL}
                {a.client_agreement && <div className="small" style={{ marginTop: 4 }}>✔ Client ticked: “{a.client_agreement}”</div>}
              </div>
            )}
            <div className="toolbar">
              {a.status === 'open' && <button className="btn ghost small" disabled={busy} onClick={() => setStatus(a, 'cancelled')}>Cancel request</button>}
              {a.status !== 'open' && <button className="btn ghost small" disabled={busy} onClick={() => { if (window.confirm(a.status === 'decided' ? 'Reopen so the client approves again? Its invoice will be cancelled if it is not paid yet.' : 'Reopen so the client can approve it?')) setStatus(a, 'open'); }}>Reopen</button>}
              <button className="btn danger small" disabled={busy} onClick={() => remove(a)}>Delete</button>
            </div>
          </div>
        );
      })}
    </>
  );
}

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { COMPANY } from '../../company';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../lib/auth';
import { shortDate, longDate, timeIn, IST } from '../../lib/format';
import { todayStr } from '../../lib/schedule';
import { Spinner, ErrorBox, Sheet, useToast } from '../../components/ui';

// Labour time sheets (Dubai only; database: supabase/dubai-only/D06-labour-timesheets-attendance.sql).
// Supervisor fills a daily sheet per site -> admin approves -> accountant approves. Pay is worked out on the server:
// hourly = daily wage / 8; first 8 hours basic; OT x1.25; OT 10 pm-4 am and every hour on Friday / public holiday x1.5.

const STATUS = {
  draft: ['Draft', '#6b7280'], submitted: ['Waiting for admin', '#b45309'], admin_approved: ['Waiting for accountant', '#b45309'],
  approved: ['Approved', '#0f7b3f'], returned: ['Sent back', '#9b1c1c'],
};
const ATT = { present: 'Present', absent: 'Absent', leave: 'Leave' };
const money = (n) => {
  const v = Math.round(Number(n || 0) * 100) / 100;
  return `${COMPANY.symbol}${v.toLocaleString(COMPANY.locale, { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;
};
const hrs = (n) => { const v = Number(n || 0); return v ? `${Math.round(v * 100) / 100}h` : '—'; };
const hhmm = (t) => (t ? String(t).slice(0, 5) : '');
const monthStart = (m) => `${m}-01`;
const monthEnd = (m) => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10); };

// Same rules as public.labour_pay (preview only; the server works out the real figures)
export function calcLine(date, tIn, tOut, brk, wage, holidays) {
  const out = { worked: 0, basic: 0, ot: 0, ot15: 0, pay: 0 };
  if (!tIn || !tOut) return out;
  const [h1, m1] = tIn.split(':').map(Number); const [h2, m2] = tOut.split(':').map(Number);
  const s = h1 * 60 + m1; let e = h2 * 60 + m2; if (e <= s) e += 1440;
  const worked = Math.max((e - s - (Number(brk) || 0)) / 60, 0);
  const d = new Date(`${date}T00:00:00Z`);
  const rest = d.getUTCDay() === 5 || (holidays || []).includes(date);
  const hourly = (Number(wage) || 0) / 8;
  out.worked = worked;
  if (rest) { out.ot15 = worked; }
  else {
    out.basic = Math.min(worked, 8);
    const ot = Math.max(worked - 8, 0);
    if (ot > 0) {
      const otStart = e - ot * 60; let night = 0;
      for (const k of [-1, 0, 1]) {
        const ws = k * 1440 + 22 * 60; const we = ws + 360;
        night += Math.max(0, Math.min(e, we) - Math.max(otStart, ws)) / 60;
      }
      out.ot15 = Math.min(night, ot); out.ot = ot - out.ot15;
    }
  }
  out.pay = hourly * out.basic + hourly * 1.25 * out.ot + hourly * 1.5 * out.ot15;
  return out;
}

function useList(table, select, order, enabled = true) {
  const [list, setList] = useState([]);
  const load = useCallback(() => {
    if (!enabled) return;
    supabase.from(table).select(select).order(order).then(({ data }) => setList(data || []));
  }, [table, select, order, enabled]);
  useEffect(() => { load(); }, [load]);
  return [list, load];
}

export default function Labour() {
  const { user, profile, isAdmin, isSuper } = useAuth();
  const isAcc = profile?.is_accountant === true;
  const seesPay = isAdmin || isAcc;
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') || 'sheets';
  const [sheets, setSheets] = useState(null);
  const [error, setError] = useState(null);
  const [toast, say] = useToast();
  const [edit, setEdit] = useState(null);       // sheet being filled
  const [open, setOpen] = useState(null);       // sheet in the details view
  const [lab, setLab] = useState(null);         // labourer form
  const [projects] = useList('projects', 'id, name', 'name');
  const [picklist, loadPick] = useList('labourer_picklist', 'id, code, full_name, trade, active', 'full_name');
  const [labourers, loadLabourers] = useList('labourers', '*', 'full_name', seesPay);
  const [holidays, loadHolidays] = useList('public_holidays', 'day, name', 'day');
  const holidayDays = useMemo(() => holidays.map((h) => h.day), [holidays]);
  const wageOf = useMemo(() => new Map(labourers.map((l) => [l.id, l.daily_wage])), [labourers]);
  const today = todayStr();

  const load = useCallback(async () => {
    const { data, error: e } = await supabase.from('timesheets').select('*, project:projects(name)')
      .order('work_date', { ascending: false }).order('created_at', { ascending: false }).limit(300);
    if (e) setError(e); else setSheets(data || []);
  }, []);
  useEffect(() => { load(); }, [load]);

  const toApprove = (sheets || []).filter((s) => (isAdmin && s.status === 'submitted' && (s.supervisor_id !== user.id || isSuper))
    || ((isAcc || isSuper) && s.status === 'admin_approved'));
  const tabs = [['sheets', 'Time sheets']];
  if (isAdmin || isAcc) tabs.push(['approve', `To approve${toApprove.length ? ` · ${toApprove.length}` : ''}`]);
  if (seesPay) tabs.push(['wages', 'Wages'], ['labourers', 'Labourers']);
  const current = tabs.some(([k]) => k === tab) ? tab : 'sheets';
  const pick = (k) => setParams(k === 'sheets' ? {} : { tab: k });

  if (!COMPANY.features?.labour) return <Navigate to="/admin" replace />;
  if (!sheets && !error) return <Spinner />;

  async function openSheet(s, editing = false) {
    const { data, error: e } = await supabase.from(seesPay ? 'timesheet_lines' : 'timesheet_line_hours')
      .select('*').eq('timesheet_id', s.id).order('position');
    if (e) { setError(e); return; }
    if (editing) {
      setOpen(null);
      setEdit({ id: s.id, project_id: s.project_id, work_date: s.work_date, note: s.note || '', status: s.status, return_note: s.return_note,
        returned_by_name: s.returned_by_name,
        lines: (data || []).map((l) => ({ key: l.id, labourer_id: l.labourer_id, attendance: l.attendance, time_in: hhmm(l.time_in),
          time_out: hhmm(l.time_out), break_minutes: l.break_minutes, remarks: l.remarks })) });
    } else setOpen({ sheet: s, lines: data || [] });
  }

  async function saveSheet(submit) {
    setError(null);
    if (!edit.project_id) { setError({ message: 'Choose the site.' }); return; }
    if (submit && !edit.lines.length) { setError({ message: 'Add at least one labourer.' }); return; }
    const lines = edit.lines.filter((l) => l.labourer_id).map((l) => ({ labourer_id: l.labourer_id, attendance: l.attendance,
      time_in: l.attendance === 'present' ? l.time_in : null, time_out: l.attendance === 'present' ? l.time_out : null,
      break_minutes: Number(l.break_minutes) || 0, remarks: l.remarks || '' }));
    const { error: e } = await supabase.rpc('timesheet_save', { p_sheet: edit.id, p_project: edit.project_id, p_date: edit.work_date,
      p_note: edit.note, p_lines: lines, p_submit: submit });
    if (e) { setError(e); return; }
    setEdit(null); say(submit ? 'Sent to the admin for approval' : 'Saved as draft'); load();
  }

  async function review(s, approve) {
    const note = approve ? (window.prompt('Note (optional)', '') ?? null) : window.prompt('Why is it sent back? The supervisor sees this.', '');
    if (note === null) return;
    if (!approve && !note.trim()) { setError({ message: 'Write why the sheet is sent back.' }); return; }
    const { error: e } = await supabase.rpc('timesheet_review', { p_sheet: s.id, p_approve: approve, p_note: note.trim() });
    if (e) { setError(e); return; }
    setOpen(null); say(approve ? 'Approved' : 'Sent back'); load();
  }
  async function reopen(s) {
    const note = window.prompt('Why reopen this approved sheet? The supervisor sees this.', '');
    if (note === null || !note.trim()) return;
    const { error: e } = await supabase.rpc('timesheet_reopen', { p_sheet: s.id, p_note: note.trim() });
    if (e) { setError(e); return; }
    setOpen(null); say('Reopened'); load();
  }
  async function remove(s) {
    if (!window.confirm('Delete this time sheet?')) return;
    const { error: e } = await supabase.rpc('timesheet_delete', { p_sheet: s.id });
    if (e) { setError(e); return; }
    setOpen(null); say('Deleted'); load();
  }

  async function saveLabourer(e) {
    e.preventDefault(); setError(null);
    const row = { code: lab.code.trim(), full_name: lab.full_name.trim(), trade: lab.trade.trim(), phone: lab.phone.trim(),
      daily_wage: Number(lab.daily_wage), active: lab.active, notes: lab.notes.trim(), updated_at: new Date().toISOString() };
    const { error: err } = lab.id ? await supabase.from('labourers').update(row).eq('id', lab.id) : await supabase.from('labourers').insert(row);
    if (err) { setError(err); return; }
    setLab(null); say('Labourer saved'); loadLabourers(); loadPick();
  }

  const newSheet = () => setEdit({ id: null, project_id: '', work_date: today, note: '', status: 'draft', lines: [] });
  const sheetRow = (s) => {
    const [label, color] = STATUS[s.status] || [s.status, ''];
    return (
      <button key={s.id} type="button" className="list-row" onClick={() => openSheet(s)}
        style={{ width: '100%', background: 'none', border: 0, textAlign: 'left', cursor: 'pointer', font: 'inherit', color: 'inherit', alignItems: 'center', gap: 10, padding: '12px 0' }}>
        <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
          <b>{s.project?.name || 'Site'} · {shortDate(s.work_date)}{s.rest_day ? ' · rest day' : ''}</b>
          <span className="small muted">{s.labour_count} labour · basic {hrs(s.total_basic_hours)} · OT {hrs(s.total_ot_hours)} · by {s.supervisor_name}</span>
        </span>
        <span style={{ textAlign: 'right', display: 'flex', flexDirection: 'column', gap: 2 }}>
          {seesPay && <b>{money(s.total_pay)}</b>}
          <span className="small" style={{ color, fontWeight: 600 }}>{label}</span>
        </span>
      </button>
    );
  };

  return (
    <>
      <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
        <h1>Labour</h1>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {seesPay && current === 'labourers' && <button className="btn ghost" onClick={() => setLab({ code: '', full_name: '', trade: '', phone: '', daily_wage: '', active: true, notes: '' })}>+ Labourer</button>}
          <button className="btn" onClick={newSheet}>+ Time sheet</button>
        </div>
      </div>
      <div className="small muted">
        Supervisors fill one time sheet per site per day. The admin approves the hours, then the accountant approves the wages.
        8 basic hours a day; overtime ×1.25, night overtime (10 pm–4 am) and Fridays / public holidays ×1.5.
      </div>
      {tabs.length > 1 && (
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {tabs.map(([k, t]) => <button key={k} type="button" className={`chip ${current === k ? 'on' : ''}`} onClick={() => pick(k)}>{t}</button>)}
        </div>
      )}
      <ErrorBox error={error} />

      {current === 'sheets' && (
        <div className="card" style={{ padding: '2px 14px' }}>
          {sheets.map(sheetRow)}
          {sheets.length === 0 && <div className="list-row muted">No time sheets yet. Tap “+ Time sheet” to fill today’s.</div>}
        </div>
      )}
      {current === 'approve' && (
        <div className="card" style={{ padding: '2px 14px' }}>
          {toApprove.map(sheetRow)}
          {toApprove.length === 0 && <div className="list-row muted">Nothing waiting for you.</div>}
        </div>
      )}
      {current === 'wages' && <Wages />}
      {current === 'labourers' && (
        <>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Code</th><th>Name</th><th>Trade</th><th>Daily wage</th><th>Hourly</th><th>Status</th></tr></thead>
              <tbody>
                {labourers.map((l) => (
                  <tr key={l.id} style={{ cursor: 'pointer', opacity: l.active ? 1 : 0.55 }} onClick={() => setLab({ ...l, daily_wage: String(l.daily_wage) })}>
                    <td>{l.code || '—'}</td><td><b>{l.full_name}</b></td><td>{l.trade || '—'}</td>
                    <td>{money(l.daily_wage)}</td><td>{money(l.daily_wage / 8)}</td><td>{l.active ? 'Active' : 'Inactive'}</td>
                  </tr>
                ))}
                {labourers.length === 0 && <tr><td colSpan={6} className="muted">No labourers yet. Tap “+ Labourer”.</td></tr>}
              </tbody>
            </table>
          </div>
          <Holidays list={holidays} reload={loadHolidays} setError={setError} say={say} />
        </>
      )}

      {open && (
        <Sheet title="Time sheet" onClose={() => setOpen(null)}>
          <SheetDetail s={open.sheet} lines={open.lines} seesPay={seesPay} />
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            {(open.sheet.status === 'draft' || open.sheet.status === 'returned') && (open.sheet.supervisor_id === user.id || isAdmin) && (
              <button className="btn" onClick={() => openSheet(open.sheet, true)}>{open.sheet.status === 'returned' ? 'Fix and resend' : 'Edit'}</button>)}
            {toApprove.some((x) => x.id === open.sheet.id) && (
              <>
                <button className="btn" onClick={() => review(open.sheet, true)}>{open.sheet.status === 'submitted' ? 'Approve hours' : 'Approve wages'}</button>
                <button className="btn ghost" onClick={() => review(open.sheet, false)}>Send back</button>
              </>
            )}
            {isSuper && open.sheet.status === 'approved' && <button className="btn ghost" onClick={() => reopen(open.sheet)}>Reopen</button>}
            {open.sheet.status !== 'approved' && open.sheet.status !== 'admin_approved'
              && ((open.sheet.supervisor_id === user.id && open.sheet.status !== 'submitted') || isAdmin) && (
              <button className="btn ghost" onClick={() => remove(open.sheet)}>Delete</button>)}
          </div>
        </Sheet>
      )}

      {edit && (
        <Sheet title={edit.id ? 'Edit time sheet' : 'New time sheet'} onClose={() => setEdit(null)}>
          <SheetEditor edit={edit} setEdit={setEdit} projects={projects} picklist={picklist} holidays={holidayDays}
            wageOf={seesPay ? wageOf : null} today={today} />
          <ErrorBox error={error} />
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button className="btn" onClick={() => saveSheet(true)}>Submit for approval</button>
            <button className="btn ghost" onClick={() => saveSheet(false)}>Save draft</button>
          </div>
        </Sheet>
      )}

      {lab && (
        <Sheet title={lab.id ? 'Edit labourer' : 'Add labourer'} onClose={() => setLab(null)}>
          <form onSubmit={saveLabourer} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="row" style={{ gap: 10 }}>
              <label className="field" style={{ flex: '0 0 110px' }}><span>Code</span>
                <input className="input" value={lab.code} placeholder="L01" onChange={(e) => setLab({ ...lab, code: e.target.value })} /></label>
              <label className="field" style={{ flex: 1 }}><span>Full name</span>
                <input className="input" required value={lab.full_name} onChange={(e) => setLab({ ...lab, full_name: e.target.value })} /></label>
            </div>
            <div className="row" style={{ gap: 10 }}>
              <label className="field" style={{ flex: 1 }}><span>Trade</span>
                <input className="input" list="trades" value={lab.trade} placeholder="Mason, helper, carpenter…" onChange={(e) => setLab({ ...lab, trade: e.target.value })} />
                <datalist id="trades">{['Mason', 'Helper', 'Carpenter', 'Steel fixer', 'Electrician', 'Plumber', 'Painter', 'Tile fixer', 'Foreman'].map((t) => <option key={t} value={t} />)}</datalist></label>
              <label className="field" style={{ flex: 1 }}><span>Daily wage ({COMPANY.currency}, 8 hours)</span>
                <input className="input" type="number" min="0" step="0.01" required value={lab.daily_wage} onChange={(e) => setLab({ ...lab, daily_wage: e.target.value })} /></label>
            </div>
            {lab.daily_wage !== '' && <div className="small muted">Hourly {money(Number(lab.daily_wage) / 8)} · OT {money(Number(lab.daily_wage) / 8 * 1.25)}/h · night or rest-day OT {money(Number(lab.daily_wage) / 8 * 1.5)}/h</div>}
            <label className="field"><span>Phone</span>
              <input className="input" value={lab.phone} onChange={(e) => setLab({ ...lab, phone: e.target.value })} /></label>
            <label className="field"><span>Notes</span>
              <input className="input" value={lab.notes} placeholder="Visa / agency / anything to remember" onChange={(e) => setLab({ ...lab, notes: e.target.value })} /></label>
            <label className="row small" style={{ gap: 8 }}><input type="checkbox" checked={lab.active} onChange={(e) => setLab({ ...lab, active: e.target.checked })} /> Active (shows on new time sheets)</label>
            <ErrorBox error={error} />
            <button className="btn">Save</button>
          </form>
        </Sheet>
      )}
      {toast}
    </>
  );
}

function SheetEditor({ edit, setEdit, projects, picklist, holidays, wageOf, today }) {
  const used = new Set(edit.lines.map((l) => l.labourer_id));
  const rest = new Date(`${edit.work_date}T00:00:00Z`).getUTCDay() === 5 || holidays.includes(edit.work_date);
  const setLine = (i, patch) => setEdit({ ...edit, lines: edit.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) });
  const addLine = (labourer_id = '') => setEdit({ ...edit, lines: [...edit.lines,
    { key: Math.random().toString(36).slice(2), labourer_id, attendance: 'present', time_in: '07:00', time_out: '16:00', break_minutes: 60, remarks: '' }] });
  const addAll = () => {
    const extra = picklist.filter((p) => p.active && !used.has(p.id)).map((p) => ({ key: p.id, labourer_id: p.id, attendance: 'present',
      time_in: '07:00', time_out: '16:00', break_minutes: 60, remarks: '' }));
    setEdit({ ...edit, lines: [...edit.lines, ...extra] });
  };
  const copyFirst = () => {
    const f = edit.lines.find((l) => l.attendance === 'present'); if (!f) return;
    setEdit({ ...edit, lines: edit.lines.map((l) => (l.attendance === 'present' ? { ...l, time_in: f.time_in, time_out: f.time_out, break_minutes: f.break_minutes } : l)) });
  };
  const totals = edit.lines.reduce((t, l) => {
    if (l.attendance !== 'present') return t;
    const c = calcLine(edit.work_date, l.time_in, l.time_out, l.break_minutes, wageOf?.get(l.labourer_id), holidays);
    return { n: t.n + 1, basic: t.basic + c.basic, ot: t.ot + c.ot + c.ot15, pay: t.pay + c.pay };
  }, { n: 0, basic: 0, ot: 0, pay: 0 });
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {edit.status === 'returned' && edit.return_note && <div className="card warn small"><b>Sent back by {edit.returned_by_name}:</b> {edit.return_note}</div>}
      <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
        <label className="field" style={{ flex: '2 1 200px' }}><span>Site</span>
          <select className="select" required value={edit.project_id} onChange={(e) => setEdit({ ...edit, project_id: e.target.value })}>
            <option value="" disabled>Choose the site…</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select></label>
        <label className="field" style={{ flex: '1 1 140px' }}><span>Date</span>
          <input className="input" type="date" max={today} required value={edit.work_date} onChange={(e) => setEdit({ ...edit, work_date: e.target.value })} /></label>
      </div>
      {rest && <div className="card warn small">Rest day (Friday or public holiday): every hour worked is paid ×1.5.</div>}
      <label className="field"><span>Note for the admin (optional)</span>
        <input className="input" value={edit.note} placeholder="Concrete pour, worked late" onChange={(e) => setEdit({ ...edit, note: e.target.value })} /></label>

      {edit.lines.map((l, i) => {
        const c = l.attendance === 'present' ? calcLine(edit.work_date, l.time_in, l.time_out, l.break_minutes, wageOf?.get(l.labourer_id), holidays) : null;
        return (
          <div key={l.key} className="card" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div className="row" style={{ gap: 8 }}>
              <select className="select" style={{ flex: 1 }} value={l.labourer_id} aria-label="Labourer" onChange={(e) => setLine(i, { labourer_id: e.target.value })}>
                <option value="" disabled>Choose labourer…</option>
                {picklist.filter((p) => (p.active && !used.has(p.id)) || p.id === l.labourer_id).map((p) => (
                  <option key={p.id} value={p.id}>{p.full_name}{p.code ? ` (${p.code})` : ''}{p.trade ? ` · ${p.trade}` : ''}</option>))}
              </select>
              <select className="select" style={{ flex: '0 0 110px' }} value={l.attendance} aria-label="Attendance" onChange={(e) => setLine(i, { attendance: e.target.value })}>
                {Object.entries(ATT).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
              </select>
              <button type="button" className="icon-btn" aria-label="Remove" onClick={() => setEdit({ ...edit, lines: edit.lines.filter((_, j) => j !== i) })}>✕</button>
            </div>
            {l.attendance === 'present' && (
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <label className="field" style={{ flex: '1 1 90px' }}><span>Time in</span>
                  <input className="input" type="time" value={l.time_in} onChange={(e) => setLine(i, { time_in: e.target.value })} /></label>
                <label className="field" style={{ flex: '1 1 90px' }}><span>Time out</span>
                  <input className="input" type="time" value={l.time_out} onChange={(e) => setLine(i, { time_out: e.target.value })} /></label>
                <label className="field" style={{ flex: '1 1 80px' }}><span>Break (min)</span>
                  <input className="input" type="number" min="0" max="600" step="5" value={l.break_minutes} onChange={(e) => setLine(i, { break_minutes: e.target.value })} /></label>
              </div>
            )}
            <input className="input" value={l.remarks} placeholder="Remarks (optional)" onChange={(e) => setLine(i, { remarks: e.target.value })} />
            {c && (
              <div className="small muted">
                Worked {hrs(c.worked)} · basic {hrs(c.basic)} · OT ×1.25 {hrs(c.ot)} · OT ×1.5 {hrs(c.ot15)}
                {wageOf && l.labourer_id ? ` · ${money(c.pay)}` : ''}
                {c.ot + c.ot15 > 2 && !rest ? <span style={{ color: '#b45309', fontWeight: 600 }}> · more than 2 h OT</span> : null}
              </div>
            )}
          </div>
        );
      })}
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn ghost small" onClick={() => addLine()}>+ Add labourer</button>
        <button type="button" className="btn ghost small" onClick={addAll}>Add all active labourers</button>
        {edit.lines.length > 1 && <button type="button" className="btn ghost small" onClick={copyFirst}>Copy first times to all</button>}
      </div>
      <div className="card small"><b>{totals.n} present</b> · basic {hrs(totals.basic)} · OT {hrs(totals.ot)}{wageOf ? ` · about ${money(totals.pay)}` : ''}</div>
    </div>
  );
}

function SheetDetail({ s, lines, seesPay }) {
  const [label, color] = STATUS[s.status] || [s.status, ''];
  const stamp = (ts) => (ts ? `${longDate(ts)}, ${timeIn(ts, IST)}` : '');
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div>
        <b style={{ fontSize: 17 }}>{s.project?.name || 'Site'}</b>
        <div className="small muted">{longDate(s.work_date)}{s.rest_day ? ' · rest day (×1.5)' : ''} · supervisor {s.supervisor_name}</div>
        <div className="small" style={{ color, fontWeight: 600 }}>{label}</div>
        {s.note && <div className="small">Note: {s.note}</div>}
        {s.status === 'returned' && <div className="card warn small" style={{ marginTop: 6 }}><b>Sent back by {s.returned_by_name}:</b> {s.return_note}</div>}
      </div>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Labourer</th><th>In–out</th><th>Break</th><th>Worked</th><th>Basic</th><th>OT ×1.25</th><th>OT ×1.5</th>{seesPay && <th>Pay</th>}</tr></thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.id}>
                <td><b>{l.labourer_name}</b><div className="small muted">{[l.labourer_code, l.trade].filter(Boolean).join(' · ')}{l.remarks ? ` · ${l.remarks}` : ''}</div></td>
                {l.attendance === 'present'
                  ? <><td>{hhmm(l.time_in)}–{hhmm(l.time_out)}</td><td>{l.break_minutes ? `${l.break_minutes}m` : '—'}</td><td>{hrs(l.worked_hours)}</td>
                    <td>{hrs(l.basic_hours)}</td><td>{hrs(l.ot_hours)}</td><td>{hrs(l.ot15_hours)}</td></>
                  : <td colSpan={6} className="muted">{ATT[l.attendance]}</td>}
                {seesPay && <td>{l.attendance === 'present' ? money(l.total_pay) : '—'}</td>}
              </tr>
            ))}
          </tbody>
          <tfoot><tr><td><b>{s.labour_count} present</b></td><td /><td /><td /><td><b>{hrs(s.total_basic_hours)}</b></td><td colSpan={2}><b>OT {hrs(s.total_ot_hours)}</b></td>
            {seesPay && <td><b>{money(s.total_pay)}</b></td>}</tr></tfoot>
        </table>
      </div>
      <div className="small muted" style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        {s.submitted_at && <span>Submitted by {s.supervisor_name}, {stamp(s.submitted_at)}</span>}
        {s.admin_at && <span>Hours approved by {s.admin_by_name}, {stamp(s.admin_at)}{s.admin_note ? ` (“${s.admin_note}”)` : ''}</span>}
        {s.acc_at && <span>Wages approved by {s.acc_by_name}, {stamp(s.acc_at)}{s.acc_note ? ` (“${s.acc_note}”)` : ''}</span>}
      </div>
    </div>
  );
}

function Wages() {
  const [month, setMonth] = useState(todayStr().slice(0, 7));
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    setRows(null);
    supabase.from('timesheet_lines').select('*, sheet:timesheets!inner(status, project_id)')
      .eq('sheet.status', 'approved').gte('work_date', monthStart(month)).lte('work_date', monthEnd(month))
      .then(({ data, error: e }) => { if (e) setError(e); setRows((data || []).filter((l) => l.sheet?.status === 'approved')); });
  }, [month]);
  const per = useMemo(() => {
    const m = new Map();
    (rows || []).forEach((l) => {
      const p = m.get(l.labourer_id) || { name: l.labourer_name, code: l.labourer_code, trade: l.trade, days: 0, absent: 0, worked: 0, basic: 0, ot: 0, ot15: 0, basicPay: 0, otPay: 0, total: 0 };
      if (l.attendance === 'present') p.days += 1; else p.absent += 1;
      p.worked += +l.worked_hours; p.basic += +l.basic_hours; p.ot += +l.ot_hours; p.ot15 += +l.ot15_hours;
      p.basicPay += +l.basic_pay; p.otPay += +l.ot_pay; p.total += +l.total_pay;
      m.set(l.labourer_id, p);
    });
    return [...m.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [rows]);
  const sum = per.reduce((t, p) => ({ basicPay: t.basicPay + p.basicPay, otPay: t.otPay + p.otPay, total: t.total + p.total }), { basicPay: 0, otPay: 0, total: 0 });
  const csv = () => {
    const head = ['Code', 'Name', 'Trade', 'Days present', 'Days absent/leave', 'Worked h', 'Basic h', 'OT x1.25 h', 'OT x1.5 h', 'Basic pay', 'OT pay', 'Total'];
    const r2 = (n) => (Math.round(n * 100) / 100).toFixed(2);
    const lines = [head, ...per.map((p) => [p.code, p.name, p.trade, p.days, p.absent, r2(p.worked), r2(p.basic), r2(p.ot), r2(p.ot15), r2(p.basicPay), r2(p.otPay), r2(p.total)])];
    const blob = new Blob([lines.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n')], { type: 'text/csv' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `labour-wages-${month}.csv`; a.click();
  };
  return (
    <>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <input className="input" type="month" style={{ flex: '0 1 180px' }} value={month} onChange={(e) => setMonth(e.target.value)} aria-label="Month" />
        <button type="button" className="btn ghost small" disabled={!per.length} onClick={csv}>Download CSV</button>
        <span className="small muted">Approved time sheets only.</span>
      </div>
      <ErrorBox error={error} />
      {!rows ? <Spinner full={false} /> : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Labourer</th><th>Days</th><th>Basic h</th><th>OT ×1.25</th><th>OT ×1.5</th><th>Basic pay</th><th>OT pay</th><th>Total</th></tr></thead>
            <tbody>
              {per.map((p) => (
                <tr key={p.name + p.code}>
                  <td><b>{p.name}</b><div className="small muted">{[p.code, p.trade].filter(Boolean).join(' · ')}</div></td>
                  <td>{p.days}{p.absent ? <span className="small muted"> (+{p.absent} off)</span> : null}</td>
                  <td>{hrs(p.basic)}</td><td>{hrs(p.ot)}</td><td>{hrs(p.ot15)}</td>
                  <td>{money(p.basicPay)}</td><td>{money(p.otPay)}</td><td><b>{money(p.total)}</b></td>
                </tr>
              ))}
              {per.length === 0 && <tr><td colSpan={8} className="muted">No approved time sheets this month.</td></tr>}
            </tbody>
            {per.length > 0 && <tfoot><tr><td><b>Total</b></td><td /><td /><td /><td /><td><b>{money(sum.basicPay)}</b></td><td><b>{money(sum.otPay)}</b></td><td><b>{money(sum.total)}</b></td></tr></tfoot>}
          </table>
        </div>
      )}
    </>
  );
}

function Holidays({ list, reload, setError, say }) {
  const [day, setDay] = useState(''); const [name, setName] = useState('');
  async function add(e) {
    e.preventDefault();
    const { error } = await supabase.from('public_holidays').upsert({ day, name: name.trim() });
    if (error) { setError(error); return; }
    setDay(''); setName(''); say('Holiday saved'); reload();
  }
  async function del(d) {
    if (!window.confirm(`Remove ${shortDate(d)} as a holiday?`)) return;
    const { error } = await supabase.from('public_holidays').delete().eq('day', d);
    if (error) { setError(error); return; } reload();
  }
  const upcoming = list.filter((h) => h.day >= `${todayStr().slice(0, 4)}-01-01`);
  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <b>Public holidays</b>
      <div className="small muted">Work on these days (and every Friday) is paid ×1.5 for every hour.</div>
      {upcoming.map((h) => (
        <div key={h.day} className="between small"><span>{longDate(h.day)} · {h.name}</span>
          <button type="button" className="btn ghost small" onClick={() => del(h.day)}>Remove</button></div>
      ))}
      <form onSubmit={add} className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <input className="input" type="date" required value={day} onChange={(e) => setDay(e.target.value)} style={{ flex: '0 1 170px' }} aria-label="Holiday date" />
        <input className="input" required value={name} placeholder="Eid Al Fitr" onChange={(e) => setName(e.target.value)} style={{ flex: '1 1 160px' }} aria-label="Holiday name" />
        <button className="btn small">Add</button>
      </form>
    </div>
  );
}

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { COMPANY } from '../../company';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../lib/auth';
import { shortDate, longDate, timeIn, IST } from '../../lib/format';
import { todayStr, addDays } from '../../lib/schedule';
import { Spinner, ErrorBox, Sheet, useToast } from '../../components/ui';

// Staff attendance (Dubai only; database: supabase/dubai-only/D06-labour-timesheets-attendance.sql).
// Staff check in / out on the phone (server time + location). Admins and the accountant see everyone and can correct a day.

const STATUS = { present: 'Present', half_day: 'Half day', absent: 'Absent', leave: 'Leave', off: 'Off' };
const localHM = (ts) => (ts ? timeIn(ts, IST) : '');
const minutesOf = (hm) => { const [h, m] = String(hm).slice(0, 5).split(':').map(Number); return h * 60 + m; };
const mapLink = (lat, lng) => (lat != null && lng != null ? `https://www.google.com/maps?q=${lat},${lng}` : null);
const hoursBetween = (a, b) => (a && b ? Math.max((new Date(b) - new Date(a)) / 3600000, 0) : 0);
const fmtH = (h) => (h ? `${Math.floor(h)}h ${String(Math.round((h % 1) * 60)).padStart(2, '0')}m` : '');

function where() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) { resolve(null); return; }
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }),
      () => resolve(null), { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 });
  });
}

export default function Attendance() {
  const { user, profile, isAdmin } = useAuth();
  const isAcc = profile?.is_accountant === true;
  const seesAll = isAdmin || isAcc;
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') || 'me';
  const today = todayStr();
  const [month, setMonth] = useState(today.slice(0, 7));
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [site, setSite] = useState('');
  const [fix, setFix] = useState(null);
  const [who, setWho] = useState('');
  const [settings, setSettings] = useState({ work_start: '08:00', grace_minutes: 15 });
  const [staff, setStaff] = useState([]);
  const [projects, setProjects] = useState([]);
  const [holidays, setHolidays] = useState([]);
  const [toast, say] = useToast();

  const from = `${month}-01`;
  const monthEnd = month.slice(5) === '12' ? `${month.slice(0, 4)}-12-31`
    : addDays(`${month.slice(0, 4)}-${String(Number(month.slice(5)) + 1).padStart(2, '0')}-01`, -1);
  const load = useCallback(async () => {
    // the chosen month, plus today (for the check-in card and the Today tab)
    const lo = from < today ? from : today;
    const hi = monthEnd > today ? monthEnd : today;
    const { data, error: e } = await supabase.from('staff_attendance').select('*, project:projects(name)')
      .gte('work_date', lo).lte('work_date', hi).order('work_date', { ascending: false });
    if (e) setError(e); else setRows(data || []);
  }, [from, monthEnd, today]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    supabase.from('hr_settings').select('work_start, grace_minutes').maybeSingle().then(({ data }) => data && setSettings(data));
    supabase.from('projects').select('id, name').order('name').then(({ data }) => setProjects(data || []));
    supabase.from('public_holidays').select('day').then(({ data }) => setHolidays((data || []).map((h) => h.day)));
    if (seesAll) supabase.from('profiles').select('id, full_name, email').in('role', ['staff', 'admin']).order('full_name').then(({ data }) => setStaff(data || []));
  }, [seesAll]);

  const lateAfter = minutesOf(settings.work_start) + Number(settings.grace_minutes || 0);
  const isLate = (r) => r.check_in_at && r.status === 'present' && minutesOf(localHM(r.check_in_at)) > lateAfter;
  const mine = (rows || []).filter((r) => r.staff_id === user.id);
  const myToday = mine.find((r) => r.work_date === today);
  const openShift = mine.find((r) => r.check_in_at && !r.check_out_at && Date.now() - new Date(r.check_in_at) < 20 * 3600000);

  const tabs = [['me', 'My attendance']];
  if (seesAll) tabs.push(['today', 'Today'], ['month', 'Month']);
  const current = tabs.some(([k]) => k === tab) ? tab : 'me';
  const pick = (k) => setParams(k === 'me' ? {} : { tab: k });

  if (!COMPANY.features?.labour) return <Navigate to="/admin" replace />;
  if (!rows && !error) return <Spinner />;

  async function punch(kind) {
    setBusy(true); setError(null);
    const pos = await where();
    if (!pos && !window.confirm('Your location could not be read (location may be off for this app). Continue without location?')) { setBusy(false); return; }
    const { error: e } = kind === 'in'
      ? await supabase.rpc('attendance_check_in', { p_lat: pos?.lat ?? null, p_lng: pos?.lng ?? null, p_accuracy: pos?.acc ?? null, p_project: site || null })
      : await supabase.rpc('attendance_check_out', { p_lat: pos?.lat ?? null, p_lng: pos?.lng ?? null, p_accuracy: pos?.acc ?? null });
    setBusy(false);
    if (e) { setError(e); return; }
    say(kind === 'in' ? 'Checked in' : 'Checked out'); load();
  }

  async function saveFix(e) {
    e.preventDefault(); setError(null);
    const { error: err } = await supabase.rpc('attendance_set', { p_staff: fix.staff_id, p_date: fix.work_date, p_status: fix.status,
      p_in: fix.status === 'present' || fix.status === 'half_day' ? fix.in || null : null,
      p_out: fix.status === 'present' || fix.status === 'half_day' ? fix.out || null : null, p_note: fix.note });
    if (err) { setError(err); return; }
    setFix(null); say('Attendance saved'); load();
  }
  async function saveSettings(e) {
    e.preventDefault();
    const { error: err } = await supabase.from('hr_settings').update({ work_start: settings.work_start, grace_minutes: Number(settings.grace_minutes), updated_at: new Date().toISOString() }).eq('id', 1);
    if (err) setError(err); else say('Settings saved');
  }
  const startFix = (staffId, name, date, r) => setFix({ staff_id: staffId, name, work_date: date, status: r?.status || 'present',
    in: r?.check_in_at ? localHM(r.check_in_at) : '', out: r?.check_out_at ? localHM(r.check_out_at) : '', note: '' });

  const dayLine = (r) => {
    const late = isLate(r);
    const h = hoursBetween(r.check_in_at, r.check_out_at);
    return (
      <>
        <span className="small" style={{ fontWeight: 600, color: r.status === 'present' ? (late ? '#b45309' : '#0f7b3f') : r.status === 'absent' ? '#9b1c1c' : undefined }}>
          {STATUS[r.status]}{late ? ' · late' : ''}
        </span>
        <span className="small muted">
          {[r.check_in_at ? `In ${localHM(r.check_in_at)}` : '', r.check_out_at ? `out ${localHM(r.check_out_at)}` : r.check_in_at ? 'not checked out' : '',
            h ? fmtH(h) : '', r.project?.name || '', r.edited_at ? `corrected by ${r.edited_by_name}: ${r.edit_note}` : ''].filter(Boolean).join(' · ')}
        </span>
      </>
    );
  };
  const locLinks = (r) => (
    <span className="small" style={{ display: 'flex', gap: 10 }}>
      {mapLink(r.in_lat, r.in_lng) && <a href={mapLink(r.in_lat, r.in_lng)} target="_blank" rel="noreferrer">In location</a>}
      {mapLink(r.out_lat, r.out_lng) && <a href={mapLink(r.out_lat, r.out_lng)} target="_blank" rel="noreferrer">Out location</a>}
    </span>
  );

  // Month summary per staff member (working days = not Friday, not a public holiday, up to today)
  const workDays = [];
  for (let d = from; d.slice(0, 7) === month && d <= today; d = addDays(d, 1)) {
    if (new Date(`${d}T00:00:00Z`).getUTCDay() !== 5 && !holidays.includes(d)) workDays.push(d);
  }
  const summary = staff.map((s) => {
    const rs = (rows || []).filter((r) => r.staff_id === s.id && r.work_date.slice(0, 7) === month);
    const by = new Map(rs.map((r) => [r.work_date, r]));
    const c = { present: 0, late: 0, half_day: 0, leave: 0, absent: 0, off: 0, hours: 0 };
    rs.forEach((r) => { c[r.status] += 1; if (isLate(r)) c.late += 1; c.hours += hoursBetween(r.check_in_at, r.check_out_at); });
    c.absent += workDays.filter((d) => !by.has(d) && d < today).length;
    return { ...s, ...c };
  });

  return (
    <>
      <h1>Attendance</h1>
      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <b>Today · {longDate(today)}</b>
            {myToday ? dayLine(myToday) : <span className="small muted">Not checked in yet. Work starts {String(settings.work_start).slice(0, 5)}.</span>}
          </div>
          {!openShift && !myToday?.check_in_at && (
            <button className="btn" disabled={busy} onClick={() => punch('in')}>{busy ? 'Reading location…' : 'Check in'}</button>)}
          {openShift && <button className="btn" disabled={busy} onClick={() => punch('out')}>{busy ? 'Reading location…' : 'Check out'}</button>}
        </div>
        {!openShift && !myToday?.check_in_at && (
          <select className="select" value={site} onChange={(e) => setSite(e.target.value)} aria-label="Where are you working today">
            <option value="">Office / no site</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        )}
        <div className="small muted">Your time and phone location are saved when you check in and out.</div>
      </div>

      {tabs.length > 1 && (
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {tabs.map(([k, t]) => <button key={k} type="button" className={`chip ${current === k ? 'on' : ''}`} onClick={() => pick(k)}>{t}</button>)}
        </div>
      )}
      <ErrorBox error={error} />

      {(current === 'me' || current === 'month') && (
        <input className="input" type="month" max={today.slice(0, 7)} style={{ maxWidth: 180 }} value={month} onChange={(e) => setMonth(e.target.value)} aria-label="Month" />
      )}

      {current === 'me' && (
        <div className="card" style={{ padding: '2px 14px' }}>
          {mine.filter((r) => r.work_date.slice(0, 7) === month).map((r) => (
            <div key={r.id} className="list-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 2, padding: '10px 0' }}>
              <b>{shortDate(r.work_date)}</b>{dayLine(r)}
            </div>
          ))}
          {mine.filter((r) => r.work_date.slice(0, 7) === month).length === 0 && <div className="list-row muted">No attendance this month.</div>}
        </div>
      )}

      {current === 'today' && (
        <div className="card" style={{ padding: '2px 14px' }}>
          {staff.map((s) => {
            const r = (rows || []).find((x) => x.staff_id === s.id && x.work_date === today);
            return (
              <div key={s.id} className="list-row" style={{ alignItems: 'center', gap: 10, padding: '10px 0' }}>
                <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <b>{s.full_name || s.email}</b>
                  {r ? dayLine(r) : <span className="small" style={{ color: '#9b1c1c', fontWeight: 600 }}>Not checked in</span>}
                  {r && locLinks(r)}
                </span>
                <button type="button" className="btn ghost small" onClick={() => startFix(s.id, s.full_name || s.email, today, r)}>Correct</button>
              </div>
            );
          })}
        </div>
      )}

      {current === 'month' && (
        <>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Staff</th><th>Present</th><th>Late</th><th>Half day</th><th>Leave</th><th>Absent</th><th>Hours</th></tr></thead>
              <tbody>
                {summary.map((s) => (
                  <tr key={s.id} style={{ cursor: 'pointer' }} onClick={() => setWho(s.id)}>
                    <td><b>{s.full_name || s.email}</b></td><td>{s.present}</td><td>{s.late || '—'}</td><td>{s.half_day || '—'}</td>
                    <td>{s.leave || '—'}</td><td style={{ color: s.absent ? '#9b1c1c' : undefined }}>{s.absent || '—'}</td><td>{fmtH(s.hours) || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="small muted">{workDays.length} working days so far this month (Fridays and public holidays left out). A working day with no check-in counts as absent.</div>
          {isAdmin && (
            <form onSubmit={saveSettings} className="card small" style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end', justifyContent: 'flex-start' }}>
              <b style={{ flexBasis: '100%' }}>Late rule</b>
              <label className="field"><span>Work starts</span>
                <input className="input" type="time" value={String(settings.work_start).slice(0, 5)} onChange={(e) => setSettings({ ...settings, work_start: e.target.value })} /></label>
              <label className="field"><span>Late after (minutes)</span>
                <input className="input" type="number" min="0" max="240" value={settings.grace_minutes} onChange={(e) => setSettings({ ...settings, grace_minutes: e.target.value })} /></label>
              <button className="btn small">Save</button>
            </form>
          )}
        </>
      )}

      {who && (() => {
        const s = staff.find((x) => x.id === who);
        const days = [];
        for (let d = from; d.slice(0, 7) === month && d <= today; d = addDays(d, 1)) days.unshift(d);
        return (
          <Sheet title={`${s?.full_name || 'Staff'} · ${month}`} onClose={() => setWho('')}>
            <div style={{ display: 'flex', flexDirection: 'column' }}>
              {days.map((d) => {
                const r = (rows || []).find((x) => x.staff_id === who && x.work_date === d);
                const rest = new Date(`${d}T00:00:00Z`).getUTCDay() === 5 || holidays.includes(d);
                return (
                  <div key={d} className="list-row" style={{ alignItems: 'center', gap: 10, padding: '8px 0' }}>
                    <span style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
                      <b className="small">{shortDate(d)}{rest ? ' · rest day' : ''}</b>
                      {r ? dayLine(r) : <span className="small muted">{rest ? '—' : d < today ? 'No check-in (absent)' : 'Not checked in'}</span>}
                      {r && locLinks(r)}
                    </span>
                    <button type="button" className="btn ghost small" onClick={() => { setWho(''); startFix(who, s?.full_name, d, r); }}>Correct</button>
                  </div>
                );
              })}
            </div>
          </Sheet>
        );
      })()}

      {fix && (
        <Sheet title={`Correct attendance · ${fix.name}`} onClose={() => setFix(null)}>
          <form onSubmit={saveFix} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="row" style={{ gap: 10 }}>
              <label className="field" style={{ flex: 1 }}><span>Date</span>
                <input className="input" type="date" max={today} required value={fix.work_date} onChange={(e) => setFix({ ...fix, work_date: e.target.value })} /></label>
              <label className="field" style={{ flex: 1 }}><span>Status</span>
                <select className="select" value={fix.status} onChange={(e) => setFix({ ...fix, status: e.target.value })}>
                  {Object.entries(STATUS).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
                </select></label>
            </div>
            {(fix.status === 'present' || fix.status === 'half_day') && (
              <div className="row" style={{ gap: 10 }}>
                <label className="field" style={{ flex: 1 }}><span>In</span>
                  <input className="input" type="time" value={fix.in} onChange={(e) => setFix({ ...fix, in: e.target.value })} /></label>
                <label className="field" style={{ flex: 1 }}><span>Out</span>
                  <input className="input" type="time" value={fix.out} onChange={(e) => setFix({ ...fix, out: e.target.value })} /></label>
              </div>
            )}
            <label className="field"><span>Note (required, the staff member sees it)</span>
              <input className="input" required value={fix.note} placeholder="Forgot phone, confirmed by site engineer" onChange={(e) => setFix({ ...fix, note: e.target.value })} /></label>
            <ErrorBox error={error} />
            <button className="btn">Save</button>
          </form>
        </Sheet>
      )}
      {toast}
    </>
  );
}

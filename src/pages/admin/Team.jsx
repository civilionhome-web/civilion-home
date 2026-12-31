import { useCallback, useEffect, useState } from 'react';
import { COMPANY } from '../../company';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../lib/auth';
import { longDate } from '../../lib/format';
import { Spinner, ErrorBox, useToast } from '../../components/ui';

const appUrl = () => window.location.origin + import.meta.env.BASE_URL.replace(/\/$/, '');

function inviteText(name, role) {
  return `Hello${name ? ' ' + name.split(' ')[0] : ''}, you've been added to the ${COMPANY.appName} staff team.\n\n`
    + `1. Open ${appUrl()}\n2. Enter this email address and tap "Email me a code"\n3. Type the 6-digit code from your email\n\n`
    + (role === 'employee' ? 'You will see your daily duties and tasks. ' : 'You will land in the admin panel. ')
    + 'Tip: use "Add to Home screen" to keep it like an app, and turn on phone alerts.';
}

const WORK = COMPANY.features?.work === true;       // Kerala: Employee role + job titles (work tracking)
const ACC = COMPANY.features?.pettyCash === true || WORK;   // Accountant (Dubai: petty cash; Kerala: client view)
// Role menu value -> profile fields. Kerala: exactly as before. Dubai adds Accountant (Staff + accountant tick).
function roleChange(v) {
  if (v === 'employee') return { role: 'employee', is_office_admin: false, is_pm: false, ...(ACC ? { is_accountant: false } : {}) };
  if (v === 'office_admin') return ACC ? { role: 'staff', is_office_admin: true, is_accountant: false } : { role: 'staff', is_office_admin: true };
  if (v === 'accountant') return { role: 'staff', is_office_admin: false, is_accountant: true };
  if (!ACC) return { role: v, is_office_admin: false };
  return v === 'admin' ? { role: v, is_office_admin: false } : { role: v, is_office_admin: false, is_accountant: false };
}
const ROLE_LABEL = { staff: 'Staff', office_admin: 'an Office admin', admin: 'an Admin', accountant: 'the Accountant', employee: 'an Employee' };

export default function Team() {
  const { user, isSuper, isAdmin } = useAuth();
  const [rows, setRows] = useState(null);
  const [invites, setInvites] = useState([]);
  const [accInvites, setAccInvites] = useState([]);   // Dubai: emails invited as Accountant
  const [q, setQ] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState({ name: '', email: '', role: 'staff', job: '' });
  const [toast, say] = useToast();

  const load = useCallback(async () => {
    const [p, i] = await Promise.all([
      supabase.from('profiles').select('*').order('created_at', { ascending: false }),
      supabase.from('staff_invites').select('*').order('created_at', { ascending: false }),
    ]);
    if (p.error || i.error) setError(p.error || i.error);
    setRows(p.data || []);
    setInvites(i.data || []);
    if (ACC) {
      const a = await supabase.from('accountant_invites').select('email');
      setAccInvites((a.data || []).map((x) => x.email));
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function addStaff(e) {
    e.preventDefault();
    setBusy(true); setError(null);
    const asAcc = ACC && f.role === 'accountant';
    const { data, error: err } = await supabase.rpc('invite_staff', { p_email: f.email, p_name: f.name, p_role: asAcc ? 'staff' : f.role, ...(WORK ? { p_job: f.job.trim() } : {}) });
    if (!err && asAcc) {
      // Accountant = Staff + the accountant tick (now if they already have a login, else at their first sign-in)
      const email = f.email.trim().toLowerCase();
      const r2 = data === 'updated'
        ? await supabase.from('profiles').update({ is_accountant: true, is_office_admin: false }).eq('email', email)
        : await supabase.from('accountant_invites').upsert({ email });
      if (r2.error) { setBusy(false); setError(r2.error); return; }
    }
    setBusy(false);
    if (err) { setError(err); return; }
    say(data === 'updated' ? `${f.name || f.email} is now ${ROLE_LABEL[f.role]}` : 'Added. Send them the invite.');
    setF({ name: '', email: '', role: 'staff', job: '' });
    load();
  }

  async function update(r, patch) {
    setError(null);
    const { error: e } = await supabase.from('profiles').update(patch).eq('id', r.id);
    if (e) { setError(e); return; }
    // Taking someone off the team also cancels their invite
    if (patch.role === 'client' && r.email) await supabase.from('staff_invites').delete().eq('email', r.email.toLowerCase());
    say('Saved');
    load();
  }

  async function removeUser(r) {
    const who = r.full_name || r.email || (r.phone ? `+${r.phone}` : 'this user');
    const extra = r.role === 'client' ? ' They will also be taken off every project\'s client list.' : ' Their staff invite is cancelled too.';
    if (!window.confirm(`Delete ${who}?\n\nTheir login is removed for good and they can no longer open the app.${extra}\nPlans, logs, DPRs and messages they wrote stay, without their name.`)) return;
    setError(null);
    const { data, error: e } = await supabase.rpc('delete_user', { target: r.id });
    if (e) { setError(e); return; }
    say(data || 'Deleted');
    load();
  }

  async function cancelInvite(inv) {
    if (!window.confirm(`Cancel the invite for ${inv.email}?`)) return;
    const { error: e } = await supabase.from('staff_invites').delete().eq('email', inv.email);
    if (!e && ACC) await supabase.from('accountant_invites').delete().eq('email', inv.email);
    if (e) setError(e); else { say('Invite cancelled'); load(); }
  }

  async function copyInvite(inv) {
    try { await navigator.clipboard.writeText(inviteText(inv.full_name, inv.role)); say('Invite message copied'); }
    catch { window.prompt('Copy this message:', inviteText(inv.full_name, inv.role)); }
  }

  if (!rows) return <Spinner />;
  const s = q.trim().toLowerCase();
  const match = (r) => !s || [r.full_name, r.email, r.phone].some((v) => (v || '').toLowerCase().includes(s));
  const staff = rows.filter((r) => r.role !== 'client' && match(r));
  const clients = rows.filter((r) => r.role === 'client' && match(r));
  const signedUp = new Set(rows.map((r) => (r.email || '').toLowerCase()).filter(Boolean));
  const pending = invites.filter((i) => !signedUp.has(i.email));

  const table = (items, pmCol = false) => (
    <div className="table-wrap">
      <table className="table">
        <thead><tr><th>Name</th><th>Phone / email</th><th>Role</th>{pmCol && WORK && <th>Job</th>}{pmCol && <th title="Project manager: approves day plans, site-offs, DPRs and weekly plans for the projects where they are the PM">PM</th>}{pmCol && ACC && <th title="Accountant: records petty cash given and verifies everyone's petty cash expenses">Accounts</th>}<th aria-label="Delete" /></tr></thead>
        <tbody>
          {items.map((r) => (
            <tr key={r.id}>
              <td><input className="input" style={{ height: 38, fontSize: 14 }} defaultValue={r.full_name} aria-label="Name"
                onBlur={(e) => e.target.value !== r.full_name && update(r, { full_name: e.target.value.trim() })} /></td>
              <td className="small">{r.phone ? `+${r.phone}` : ''} {r.email}</td>
              <td>
                <select className="select" style={{ height: 38, fontSize: 14, width: 140 }} value={r.role === 'staff' && r.is_office_admin ? 'office_admin' : ACC && r.role === 'staff' && r.is_accountant ? 'accountant' : r.role} disabled={r.id === user.id}
                  aria-label="Role" onChange={(e) => update(r, roleChange(e.target.value))}>
                  <option value="client">Client</option><option value="staff">Staff</option><option value="office_admin">Office admin</option>{ACC && <option value="accountant">Accountant</option>}<option value="admin">Admin</option>{WORK && <option value="employee">Employee (office)</option>}
                </select>
              </td>
              {pmCol && WORK && (
                <td><input className="input" style={{ height: 38, fontSize: 14, width: 150 }} defaultValue={r.job_title || ''} placeholder="e.g. QS, Driver" aria-label="Job"
                  onBlur={(e) => e.target.value.trim() !== (r.job_title || '') && update(r, { job_title: e.target.value.trim() })} /></td>
              )}
              {pmCol && (
                <td>{r.role !== 'employee' && <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={r.is_pm === true} onChange={(e) => update(r, { is_pm: e.target.checked })} /> PM</label>}</td>
              )}
              {pmCol && ACC && (
                <td>{r.role !== 'employee' && <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={r.is_accountant === true} onChange={(e) => update(r, { is_accountant: e.target.checked })} /> Accountant</label>}</td>
              )}
              <td style={{ textAlign: 'right' }}>
                {isAdmin && r.id !== user.id && !r.is_super && (r.role !== 'admin' || isSuper)
                  ? <button className="btn small danger" onClick={() => removeUser(r)}>Delete</button>
                  : <span className="small muted">{r.id === user.id ? 'You' : r.is_super ? 'Super admin' : ''}</span>}
              </td>
            </tr>
          ))}
          {items.length === 0 && <tr><td colSpan={(pmCol ? 5 : 4) + (pmCol && ACC ? 1 : 0) + (pmCol && WORK ? 1 : 0)} className="muted">Nobody here.</td></tr>}
        </tbody>
      </table>
    </div>
  );

  return (
    <>
      <h1>Team</h1>

      <form className="card" onSubmit={addStaff}>
        <div className="card-title">Add a staff member</div>
        <div className="small muted">They sign in on the normal sign-in screen with this email and a 6-digit code. No password needed. <b>Staff</b> can manage every project; an <b>Office admin</b> has Staff access and also gets a copy of the super admin’s alerts; <b>Admins</b> can also manage this page and delete projects.{ACC && !WORK && <> An <b>Accountant</b> has Staff access and also records petty cash given and verifies everyone’s petty cash expenses.</>}{WORK && <> An <b>Accountant</b> has Staff access and the client view. The client view is only for admins, office admins, PMs and the accountant. An <b>Employee</b> is office staff outside site work: they see only their own duties and tasks.</>}</div>
        <div className="form-grid">
          <label className="field"><span>Name</span><input className="input" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Rahul Nair" /></label>
          <label className="field"><span>Work email</span><input className="input" type="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} placeholder="rahul@example.com" /></label>
          <label className="field"><span>Role</span>
            <select className="select" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>
              <option value="staff">Staff</option><option value="office_admin">Office admin</option>{ACC && <option value="accountant">Accountant</option>}<option value="admin">Admin</option>{WORK && <option value="employee">Employee (office)</option>}
            </select>
          </label>
          {WORK && f.role === 'employee' && <label className="field"><span>Job</span><input className="input" value={f.job} onChange={(e) => setF({ ...f, job: e.target.value })} placeholder="e.g. QS, Store keeper, Driver" /></label>}
        </div>
        <ErrorBox error={error} />
        <div><button className="btn" disabled={busy}>{busy ? 'Adding…' : 'Add to team'}</button></div>
      </form>

      {pending.length > 0 && (
        <>
          <h2 style={{ fontSize: 18 }}>Invited, not signed in yet</h2>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Added</th><th /></tr></thead>
              <tbody>
                {pending.map((i) => (
                  <tr key={i.email}>
                    <td>{i.full_name}</td>
                    <td className="small">{i.email}</td>
                    <td>{i.role === 'admin' ? 'Admin' : i.role === 'employee' ? `Employee${i.job_title ? ` · ${i.job_title}` : ''}` : i.office_admin ? 'Office admin' : ACC && accInvites.includes(i.email) ? 'Accountant' : 'Staff'}</td>
                    <td className="small">{longDate(i.created_at)}</td>
                    <td style={{ whiteSpace: 'nowrap', textAlign: 'right' }}>
                      <a className="btn ghost small" href={`mailto:${i.email}?subject=${encodeURIComponent(`Your ${COMPANY.appName} staff access`)}&body=${encodeURIComponent(inviteText(i.full_name, i.role))}`}>Email invite</a>{' '}
                      <button className="btn ghost small" onClick={() => copyInvite(i)}>Copy invite</button>{' '}
                      <button className="btn danger small" onClick={() => cancelInvite(i)}>Cancel</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      <input className="input" placeholder="Search name, phone or email" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search people" />
      <h2 style={{ fontSize: 18 }}>Staff &amp; admins</h2>
      {table(staff, true)}
      <h2 style={{ fontSize: 18 }}>Signed-in clients</h2>
      <div className="small muted">To give a client access, open their project → <b>Clients</b> tab and add their email or mobile.</div>
      {table(clients)}
      {toast}
    </>
  );
}

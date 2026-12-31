// Work tracking: role checklists (daily duties) and tasks.
import { supabase } from './supabase';
import { shrinkImage } from './files';
import { COMPANY } from '../company';

export const WORK_ON = COMPANY.features?.work === true;

// Checklist groups, in the order the screens show them
export const GROUPS = [
  { key: 'super', label: 'Super admin' },
  { key: 'admin', label: 'Admin' },
  { key: 'office_admin', label: 'Office admin' },
  { key: 'accountant', label: 'Accountant' },
  { key: 'pm', label: 'Project manager (PM)' },
  { key: 'staff', label: 'Site staff' },
  { key: 'employee', label: 'Office employees (all)' },
];
export const groupLabel = (k) => GROUPS.find((g) => g.key === k)?.label || k;

// The checklist groups a person belongs to (same rules as the database's role_keys)
export function roleKeys(p) {
  if (!p) return [];
  const k = [];
  if (p.role === 'admin' && p.is_super) k.push('super');
  if (p.role === 'admin' && !p.is_super) k.push('admin');
  if (p.role === 'staff' && p.is_office_admin) k.push('office_admin');
  if ((p.role === 'staff' || p.role === 'admin') && p.is_accountant) k.push('accountant');
  if ((p.role === 'staff' || p.role === 'admin') && p.is_pm) k.push('pm');
  if (p.role === 'staff' && !p.is_office_admin && !p.is_accountant) k.push('staff');
  if (p.role === 'employee') k.push('employee');
  return k;
}
export function roleName(p) {
  if (!p) return '';
  if (p.role === 'employee') return p.job_title || 'Employee';
  const k = roleKeys(p).filter((x) => x !== 'pm');
  const base = k.length ? groupLabel(k[0]) : 'Staff';
  return p.is_pm ? `${base} · PM` : base;
}
export const appliesTo = (item, p) => item.active && (item.target_user ? item.target_user === p.id : roleKeys(p).includes(item.target_role));

// India date helpers
export const todayIST = () => new Date().toLocaleDateString('en-CA', { timeZone: COMPANY.tz });
export function isoDow(dateStr) { const d = new Date(`${dateStr}T12:00:00Z`).getUTCDay(); return d === 0 ? 7 : d; }
export const nowTimeIST = () => new Date().toLocaleTimeString('en-GB', { timeZone: COMPANY.tz, hour12: false }).slice(0, 5);
export function timeIST(ts) { return ts ? new Date(ts).toLocaleTimeString('en-GB', { timeZone: COMPANY.tz, hour: '2-digit', minute: '2-digit' }) : ''; }
export function fmtTime(t) {
  if (!t) return '';
  const [h, m] = t.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}
export function fmtDue(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleString('en-IN', { timeZone: COMPANY.tz, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}
// done after the item's "done by" time?
export function tickLate(item, tick) { return !!(item.due_time && tick && timeIST(tick.done_at) > item.due_time.slice(0, 5)); }

// Proof photos live in the private "work" bucket under <user id>/
export async function uploadWorkPhoto(uid, file) {
  const f = await shrinkImage(file);
  const ext = (f.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg';
  const path = `${uid}/${crypto.randomUUID()}.${ext}`;
  const { error } = await supabase.storage.from('work').upload(path, f, { contentType: f.type || undefined, upsert: false });
  if (error) throw error;
  return path;
}
export async function openWorkPhoto(path) {
  const { data } = await supabase.storage.from('work').createSignedUrl(path, 3600);
  if (data?.signedUrl) window.open(data.signedUrl, '_blank', 'noopener');
}

// Suggested daily duties per role (from the team duty list); India time
export const STARTER = {
  super: [
    ['Approve day plans changed after approval and stage date requests', '21:00'],
    ['Read the lead summary', '19:00'],
    ['Check the team work summary', '20:00'],
  ],
  admin: [
    ['Chase planned sites with no daily log', '10:30'],
    ['Every client chat message answered', '17:00'],
    ['All plans and site-offs for tomorrow approved', '20:30'],
    ['Consolidated DPR sent in the app', '21:00'],
  ],
  office_admin: [
    ['Check the company Gmail inbox for client replies', '10:00'],
    ['New enquiries added as leads with a follow-up date', '18:00'],
    ['Today’s lead follow-ups done (note written)', '18:00'],
    ['Client chat messages answered or passed to the PM', '18:00'],
  ],
  accountant: [
    ['Yesterday’s bills and payments entered in Tally', '12:00'],
    ['Bill status (paid / due) updated in the app', '17:00'],
    ['Due payments followed up with clients', '17:00'],
    ['Bank balance checked', '18:00', true],
  ],
  pm: [
    ['Stage delay alert checked and acted on', '11:00'],
    ['Stage % updated for every running stage', '18:00'],
    ['Plans and site-offs for my sites approved', '20:00'],
    ['DPRs of my sites reviewed', '21:00'],
  ],
  staff: [
    ['Today’s plan rechecked and PDF shared', '09:30'],
    ['Daily log posted for every planned site', '10:00'],
    ['DPR sent for every planned site', '19:00'],
    ['Tomorrow’s plan or site-off added for every site', '19:30'],
  ],
  employee: [],
};

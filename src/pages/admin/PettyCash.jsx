import { useCallback, useEffect, useMemo, useState } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { COMPANY } from '../../company';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../lib/auth';
import { uploadFile, openFile } from '../../lib/files';
import { shortDate, longDate, timeIn, IST } from '../../lib/format';
import { todayStr } from '../../lib/schedule';
import { Spinner, ErrorBox, Sheet, Photo, Lightbox, useToast } from '../../components/ui';

// Petty cash (Dubai only; database: supabase/dubai-only/D01-petty-cash.sql).
// Staff book expenses with a bill; the accountant records cash given / returned and verifies every expense.

const CATEGORIES = [
  ['material', 'Material'], ['transport', 'Transport'], ['fuel', 'Fuel'], ['food', 'Food / tea'],
  ['labour', 'Labour'], ['tools', 'Tools'], ['office', 'Office'], ['other', 'Other'],
];
const catLabel = (v) => (CATEGORIES.find(([k]) => k === v) || [v, v || ''])[1];
const STATUS = { pending: ['To verify', 'due'], verified: ['Verified', 'done'], rejected: ['Sent back', 'changes'] };
const isPdf = (p) => /\.pdf$/i.test(p || '');
// Petty cash keeps fils: AED 45.50 (whole amounts without decimals)
const money = (n) => {
  const v = Math.round(Number(n || 0) * 100) / 100;
  const abs = Math.abs(v).toLocaleString(COMPANY.locale, { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 });
  return `${v < 0 ? '−' : ''}${COMPANY.symbol}${abs}`;
};

const EMPTY_EXP = { id: null, entry_date: '', amount: '', project_id: '', category: '', description: '', bill_path: null, file: null, noBill: false, no_bill_reason: '' };

function useProjects() {
  const [list, setList] = useState([]);
  useEffect(() => { supabase.from('projects').select('id, name').order('name').then(({ data }) => setList(data || [])); }, []);
  return list;
}

function useStaff(enabled) {
  const [list, setList] = useState([]);
  useEffect(() => {
    if (!enabled) return;
    supabase.from('profiles').select('id, full_name, email, role, is_accountant').in('role', ['staff', 'admin']).order('full_name')
      .then(({ data }) => setList(data || []));
  }, [enabled]);
  return list;
}

export default function PettyCash() {
  const { user, profile, isAdmin, isSuper } = useAuth();
  const isAccountant = profile?.is_accountant === true;
  const canVerify = isAccountant || isSuper;
  const seesAll = isAccountant || isAdmin;
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') || 'mine';
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  const [toast, say] = useToast();
  const [exp, setExp] = useState(null);         // expense form value when open
  const [cash, setCash] = useState(null);       // cash form value when open
  const [box, setBox] = useState(null);         // bill in the lightbox
  const [who, setWho] = useState('');           // staff filter on "Transactions"
  const [q, setQ] = useState('');               // search
  const [kindF, setKindF] = useState('');       // type filter
  const [txn, setTxn] = useState(null);         // transaction open in the details sheet
  const projects = useProjects();
  const staff = useStaff(true);                  // everyone: needed to choose who receives a transfer
  const [tr, setTr] = useState(null);           // transfer form value when open
  const [dels, setDels] = useState([]);         // delete requests (D05)
  const today = todayStr();

  const load = useCallback(async () => {
    const { data, error: e } = await supabase.from('petty_cash').select('*, project:projects(name)')
      .order('entry_date', { ascending: false }).order('created_at', { ascending: false });
    if (e) setError(e); else setRows(data || []);
    const { data: d } = await supabase.from('petty_cash_delete_requests').select('*').order('requested_at', { ascending: false });
    setDels(d || []);
  }, []);
  useEffect(() => { load(); }, [load]);

  const mine = useMemo(() => (rows || []).filter((r) => r.staff_id === user.id || r.to_staff_id === user.id), [rows, user.id]);
  const toVerify = useMemo(() => (rows || []).filter((r) => r.kind === 'expense' && r.status === 'pending' && r.staff_id !== user.id
    && (isAccountant || (isSuper && staffIsAccountant(r, staff)))).sort((a, b) => a.entry_date.localeCompare(b.entry_date)), [rows, user.id, isAccountant, isSuper, staff]);
  const balances = useMemo(() => {
    const m = new Map();
    const bucket = (id, name) => {
      const k = id || name;
      if (!m.has(k)) m.set(k, { id, name, opening: 0, given: 0, returned: 0, transIn: 0, transOut: 0, verified: 0, pending: 0, pendingN: 0, rejectedN: 0 });
      return m.get(k);
    };
    (rows || []).forEach((r) => {
      const k = r.staff_id || r.staff_name;
      const b = bucket(r.staff_id, r.staff_name);
      const a = Number(r.amount);
      if (r.kind === 'transfer') { b.transOut += a; bucket(r.to_staff_id, r.to_staff_name).transIn += a; return; }
      if (r.kind === 'opening') b.opening += a;
      else if (r.kind === 'given') b.given += a;
      else if (r.kind === 'returned') b.returned += a;
      else if (r.status === 'verified') b.verified += a;
      else if (r.status === 'pending') { b.pending += a; b.pendingN += 1; }
      else b.rejectedN += 1;
      m.set(k, b);
    });
    return [...m.values()].map((b) => ({ ...b, inHand: b.opening + b.given + b.transIn - b.returned - b.transOut - b.verified - b.pending }))
      .sort((x, y) => (x.name || '').localeCompare(y.name || ''));
  }, [rows]);
  const myBal = balances.find((b) => b.id === user.id) || { opening: 0, given: 0, returned: 0, transIn: 0, transOut: 0, verified: 0, pending: 0, pendingN: 0, rejectedN: 0, inHand: 0 };

  if (!COMPANY.features?.pettyCash) return <Navigate to="/admin" replace />;
  if (!rows && !error) return <Spinner />;

  async function saveExpense(e) {
    e.preventDefault();
    const f = exp;
    if (!f.noBill && !f.file && !f.bill_path) { setError({ message: 'Attach the bill photo, or tick “No bill” and write why.' }); return; }
    setExp({ ...f, busy: true }); setError(null);
    try {
      let bill = f.noBill ? null : f.bill_path;
      if (!f.noBill && f.file) bill = await uploadFile('petty-cash', user.id, f.file);
      const body = {
        entry_date: f.entry_date || today, amount: Number(f.amount), project_id: f.project_id || null,
        category: f.category, description: f.description.trim(),
        bill_path: bill, no_bill_reason: f.noBill ? f.no_bill_reason.trim() : null,
      };
      const q = f.id ? supabase.from('petty_cash').update(body).eq('id', f.id) : supabase.from('petty_cash').insert({ ...body, kind: 'expense' });
      const { error: err } = await q;
      if (err) throw err;
      setExp(null); say(f.id ? 'Saved and sent for verification' : 'Expense booked'); load();
    } catch (err) { setError(err); setExp({ ...f, busy: false }); }
  }

  async function saveCash(e) {
    e.preventDefault();
    setCash({ ...cash, busy: true }); setError(null);
    const amt = Number(cash.amount) * (cash.kind === 'opening' && cash.owes ? -1 : 1);   // opening: negative = office owes the staff member
    const body = { kind: cash.kind, staff_id: cash.staff_id, amount: amt, entry_date: cash.entry_date || today, description: cash.description.trim() };
    const { error: err } = cash.id
      ? await supabase.from('petty_cash').update({ amount: body.amount, entry_date: body.entry_date, description: body.description }).eq('id', cash.id)
      : await supabase.from('petty_cash').insert(body);
    if (err) { setError(err); setCash({ ...cash, busy: false }); return; }
    setCash(null); say(cash.kind === 'opening' ? 'Opening balance saved' : cash.kind === 'given' ? 'Cash given recorded' : 'Cash returned recorded'); load();
  }

  async function saveTransfer(e) {
    e.preventDefault();
    setTr({ ...tr, busy: true }); setError(null);
    const body = { amount: Number(tr.amount), entry_date: tr.entry_date || today, description: tr.description.trim() };
    const { error: err } = tr.id
      ? await supabase.from('petty_cash').update(body).eq('id', tr.id)
      : await supabase.from('petty_cash').insert({ ...body, kind: 'transfer', staff_id: tr.from || user.id, to_staff_id: tr.to });
    if (err) { setError(err); setTr({ ...tr, busy: false }); return; }
    setTr(null); say(tr.id ? 'Transfer updated' : 'Transfer booked'); load();
  }

  async function verify(r) {
    setError(null);
    const { error: err } = await supabase.from('petty_cash').update({ status: 'verified' }).eq('id', r.id);
    if (err) setError(err); else { say('Verified'); load(); }
  }
  async function sendBack(r) {
    const note = window.prompt('Why is it sent back? The staff member sees this.', r.accountant_note || '');
    if (note === null) return;
    if (!note.trim()) { setError({ message: 'Write why it is sent back.' }); return; }
    setError(null);
    const { error: err } = await supabase.from('petty_cash').update({ status: 'rejected', accountant_note: note.trim() }).eq('id', r.id);
    if (err) setError(err); else { say('Sent back'); load(); }
  }
  async function reopen(r) {
    const { error: err } = await supabase.from('petty_cash').update({ status: 'pending' }).eq('id', r.id);
    if (err) setError(err); else { say('Back to “to verify”'); load(); }
  }
  async function remove(r) {
    if (!window.confirm(r.kind === 'expense' ? 'Delete this expense?' : r.kind === 'opening' ? 'Delete this opening balance?' : r.kind === 'transfer' ? `Delete this transfer to ${r.to_staff_name}? Both balances change back.` : `Delete this cash ${r.kind} entry?`)) return;
    const { error: err } = await supabase.from('petty_cash').delete().eq('id', r.id);
    if (err) setError(err); else { say('Deleted'); load(); }
  }
  async function askDelete(r) {
    const reason = window.prompt(isAccountant
      ? 'Why should this entry be deleted? It goes to the super admin for approval.'
      : 'Why should this entry be deleted? The accountant checks it, then the super admin approves.');
    if (reason === null) return;
    if (!reason.trim()) { setError({ message: 'Write why the entry should be deleted.' }); return; }
    setError(null);
    const { error: err } = await supabase.rpc('petty_cash_request_delete', { p_entry: r.id, p_reason: reason.trim() });
    if (err) setError(err); else { say(isAccountant ? 'Sent to the super admin for approval' : 'Delete request sent to the accountant'); load(); }
  }
  async function checkDelete(d, forward) {
    const note = window.prompt(forward ? 'Note for the super admin (optional)' : 'Why is the request declined? The staff member sees this.', '');
    if (note === null) return;
    if (!forward && !note.trim()) { setError({ message: 'Write why the request is declined.' }); return; }
    setError(null);
    const { error: err } = await supabase.rpc('petty_cash_delete_check', { p_request: d.id, p_forward: forward, p_note: note.trim() });
    if (err) setError(err); else { say(forward ? 'Sent for approval' : 'Request declined'); load(); }
  }
  async function decideDelete(d, approve) {
    const note = approve
      ? (window.confirm(`Delete ${entryText(d.entry)}? Balances change at once. A copy stays in the Deleted list.`) ? '' : null)
      : window.prompt('Why is the delete rejected? The staff member and the accountant see this.', '');
    if (note === null) return;
    if (!approve && !note.trim()) { setError({ message: 'Write why the delete is rejected.' }); return; }
    setError(null);
    const { error: err } = await supabase.rpc('petty_cash_delete_decide', { p_request: d.id, p_approve: approve, p_note: note.trim() });
    if (err) setError(err); else { say(approve ? 'Entry deleted' : 'Delete rejected'); load(); }
  }
  async function withdrawDelete(d) {
    if (!window.confirm('Withdraw this delete request?')) return;
    const { error: err } = await supabase.rpc('petty_cash_delete_withdraw', { p_request: d.id });
    if (err) setError(err); else { say('Request withdrawn'); load(); }
  }
  const editExpense = (r) => setExp({ ...EMPTY_EXP, ...r, amount: String(r.amount), project_id: r.project_id || '', noBill: !r.bill_path, no_bill_reason: r.no_bill_reason || '', file: null });

  const tabs = [['mine', 'My transactions']];
  if (canVerify) tabs.push(['verify', `To verify${toVerify.length ? ` · ${toVerify.length}` : ''}`]);
  if (seesAll) tabs.push(['balances', 'Balances'], ['all', 'Transactions']);
  const openDel = new Map(dels.filter((d) => d.status === 'requested' || d.status === 'forwarded').map((d) => [d.entry_id, d]));
  const lastDel = new Map();
  dels.forEach((d) => { if (!lastDel.has(d.entry_id)) lastDel.set(d.entry_id, d); });   // newest first
  const delsForMe = dels.filter((d) => (isAccountant && d.status === 'requested') || (isSuper && d.status === 'forwarded'));
  if (seesAll) tabs.push(['deletes', `Delete requests${delsForMe.length ? ` · ${delsForMe.length}` : ''}`]);
  const pick = (k) => setParams(k === 'mine' ? {} : { tab: k });
  const current = tabs.some(([k]) => k === tab) ? tab : 'mine';

  const close = (fn) => (r) => { setTxn(null); fn(r); };
  // entries this person can already delete without approval (same rules as the database)
  const canDeleteNow = (r) => (r.kind === 'expense' && r.staff_id === user.id && r.status !== 'verified')
    || (r.kind === 'transfer' && (r.staff_id === user.id || isAccountant))
    || (r.kind !== 'expense' && r.kind !== 'transfer' && isAccountant);
  const actionsFor = (r, opts = {}) => {
    const verify2 = close(verify), sendBack2 = close(sendBack), reopen2 = close(reopen), remove2 = close(remove), editExpense2 = close(editExpense);
    const askDelete2 = close(askDelete), withdraw2 = close(withdrawDelete);
    return (
        <>
          {(opts.verify || (r.kind === 'expense' && r.status === 'pending' && r.staff_id !== user.id && canVerify && (isAccountant || staffIsAccountant(r, staff))))
            && <button className="btn small" onClick={() => verify2(r)}>Verify</button>}
          {(opts.verify || (r.kind === 'expense' && r.status === 'pending' && r.staff_id !== user.id && canVerify && (isAccountant || staffIsAccountant(r, staff))))
            && <button className="btn small ghost" onClick={() => sendBack2(r)}>Send back</button>}
          {!opts.verify && canVerify && r.kind === 'expense' && r.staff_id !== user.id && r.status !== 'pending'
            && (isAccountant || staffIsAccountant(r, staff)) && <button className="btn small ghost" onClick={() => reopen2(r)}>Undo</button>}
          {r.kind === 'expense' && r.staff_id === user.id && r.status !== 'verified' && !openDel.has(r.id) && (
            <>
              <button className="btn small ghost" onClick={() => editExpense2(r)}>{r.status === 'rejected' ? 'Fix & resend' : 'Edit'}</button>
              <button className="btn small ghost" onClick={() => remove2(r)}>Delete</button>
            </>
          )}
          {r.kind === 'transfer' && (r.staff_id === user.id || isAccountant) && !openDel.has(r.id) && (
            <>
              <button className="btn small ghost" onClick={() => { setTxn(null); setTr({ id: r.id, from: r.staff_id, to: r.to_staff_id, amount: String(r.amount), entry_date: r.entry_date, description: r.description }); }}>Edit</button>
              <button className="btn small ghost" onClick={() => remove2(r)}>Delete</button>
            </>
          )}
          {r.kind !== 'expense' && r.kind !== 'transfer' && isAccountant && !openDel.has(r.id) && (
            <>
              <button className="btn small ghost" onClick={() => { setTxn(null); setCash({ id: r.id, kind: r.kind, staff_id: r.staff_id, amount: String(Math.abs(Number(r.amount))), owes: Number(r.amount) < 0, entry_date: r.entry_date, description: r.description }); }}>Edit</button>
              <button className="btn small ghost" onClick={() => remove2(r)}>Delete</button>
            </>
          )}
          {!opts.verify && !openDel.has(r.id) && !canDeleteNow(r) && (r.staff_id === user.id || r.to_staff_id === user.id || isAccountant) && (
            <button className="btn small ghost" onClick={() => askDelete2(r)}>{isAccountant ? 'Request delete' : 'Ask to delete'}</button>
          )}
          {openDel.get(r.id)?.requested_by === user.id && (
            <button className="btn small ghost" onClick={() => withdraw2(openDel.get(r.id))}>Withdraw delete request</button>
          )}
        </>
    );
  };
  const row = (r, opts = {}) => <EntryRow key={r.id} r={r} me={user.id} showName={opts.showName} onBill={setBox} actions={actionsFor(r, opts)} />;

  const hasOpening = new Set((rows || []).filter((r) => r.kind === 'opening').map((r) => r.staff_id));
  const match = (r) => {
    if (kindF && r.kind !== kindF) return false;
    if (!q.trim()) return true;
    const t = q.trim().toLowerCase();
    return [r.description, r.staff_name, r.to_staff_name, catLabel(r.category), r.project?.name, r.no_bill_reason, r.accountant_note, String(r.amount)]
      .some((x) => (x || '').toLowerCase().includes(t));
  };
  const allShown = (rows || []).filter((r) => (!who || (r.staff_id || r.staff_name) === who || (r.to_staff_id || r.to_staff_name) === who) && match(r));
  const mineShown = mine.filter(match);
  const filters = (
    <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
      <input className="input" style={{ flex: '1 1 180px' }} placeholder="Search description, name, site, amount" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search transactions" />
      <select className="select" style={{ flex: '0 1 170px' }} value={kindF} onChange={(e) => setKindF(e.target.value)} aria-label="Type">
        <option value="">All types</option><option value="expense">Expenses</option><option value="transfer">Transfers</option>
        <option value="given">Cash given</option><option value="returned">Cash returned</option><option value="opening">Opening balance</option>
      </select>
    </div>
  );

  return (
    <>
      <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
        <h1>Petty cash</h1>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {isAccountant && <button className="btn ghost" onClick={() => setCash({ kind: 'given', staff_id: '', amount: '', entry_date: today, description: '' })}>Cash entry</button>}
          <button className="btn ghost" onClick={() => setTr({ from: user.id, to: '', amount: '', entry_date: today, description: '' })}>Transfer</button>
          <button className="btn" onClick={() => setExp({ ...EMPTY_EXP, entry_date: today })}>+ Add expense</button>
        </div>
      </div>
      <div className="small muted">
        Book every expense with its bill. The accountant checks them every day.
        {isAccountant ? ' You verify everyone’s expenses except your own (another accountant or the super admin does those). At 7 pm you get one alert for what is still to verify.' : ''}
      </div>

      {tabs.length > 1 && (
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {tabs.map(([k, t]) => <button key={k} type="button" className={`chip ${current === k ? 'on' : ''}`} onClick={() => pick(k)}>{t}</button>)}
        </div>
      )}
      <ErrorBox error={error} />

      {current === 'mine' && (
        <>
          <div className="card">
            <div className="between"><span className="muted">Cash in hand</span><b style={{ fontSize: 22, color: myBal.inHand < 0 ? 'var(--red, #b42318)' : undefined }}>{money(myBal.inHand)}</b></div>
            <div className="small muted" style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
              {myBal.opening !== 0 && <span>Opening {money(myBal.opening)}</span>}
              <span>Given {money(myBal.given)}</span>
              {myBal.transIn > 0 && <span>Received from staff {money(myBal.transIn)}</span>}
              {myBal.transOut > 0 && <span>Handed to staff {money(myBal.transOut)}</span>}
              <span>Spent {money(myBal.verified + myBal.pending)}</span>
              {myBal.returned > 0 && <span>Returned {money(myBal.returned)}</span>}
              {myBal.pendingN > 0 && <span>{myBal.pendingN} to verify ({money(myBal.pending)})</span>}
              {myBal.rejectedN > 0 && <span style={{ color: '#9b1c1c', fontWeight: 600 }}>{myBal.rejectedN} sent back: fix and resend</span>}
            </div>
            {myBal.inHand < 0 && <div className="small muted">You have spent more than you were given. The office owes you {money(-myBal.inHand)}.</div>}
          </div>
          {mine.length > 0 && filters}
          <TxnList rows={mineShown} me={user.id} onOpen={setTxn} dels={openDel}
            empty={mine.length === 0 ? 'Nothing yet. Tap “+ Add expense” when you spend petty cash.' : 'No transactions match.'} />
        </>
      )}

      {current === 'verify' && (
        <div className="card" style={{ padding: '4px 16px' }}>
          {toVerify.map((r) => row(r, { showName: true, verify: true }))}
          {toVerify.length === 0 && <div className="list-row muted">All verified. Nothing waiting.</div>}
        </div>
      )}

      {current === 'balances' && (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Staff</th><th>Opening</th><th>Given</th><th>Transfers</th><th>Returned</th><th>Spent</th><th>In hand</th><th>To verify</th></tr></thead>
            <tbody>
              {balances.map((b) => (
                <tr key={b.id || b.name} style={{ cursor: 'pointer' }} onClick={() => { setWho(b.id || b.name); pick('all'); }}>
                  <td><b>{b.name || 'Staff'}</b></td>
                  <td>{b.opening ? money(b.opening) : '—'}</td>
                  <td>{money(b.given)}</td>
                  <td>{b.transIn || b.transOut ? `${b.transIn - b.transOut >= 0 ? '+' : ''}${money(b.transIn - b.transOut)}` : '—'}</td>
                  <td>{money(b.returned)}</td>
                  <td>{money(b.verified + b.pending)}</td>
                  <td style={{ fontWeight: 700, color: b.inHand < 0 ? '#9b1c1c' : undefined }}>{money(b.inHand)}</td>
                  <td>{b.pendingN ? `${b.pendingN} · ${money(b.pending)}` : '—'}</td>
                </tr>
              ))}
              {balances.length === 0 && <tr><td colSpan={8} className="muted">No petty cash yet.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {current === 'all' && (
        <>
          <select className="select" value={who} onChange={(e) => setWho(e.target.value)} aria-label="Staff member">
            <option value="">Everyone</option>
            {balances.map((b) => <option key={b.id || b.name} value={b.id || b.name}>{b.name || 'Staff'}</option>)}
          </select>
          {filters}
          <TxnList rows={allShown} me={user.id} everyone onOpen={setTxn} dels={openDel} empty="No transactions match." />
        </>
      )}

      {current === 'deletes' && (
        <DeleteRequests dels={dels} me={user.id} isAccountant={isAccountant} isSuper={isSuper} onBill={setBox}
          onCheck={checkDelete} onDecide={decideDelete} onWithdraw={withdrawDelete} />
      )}

      {exp && (
        <Sheet title={exp.id ? 'Edit expense' : 'Add expense'} onClose={() => setExp(null)}>
          <form onSubmit={saveExpense} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {exp.status === 'rejected' && exp.accountant_note && <div className="card warn small"><b>Sent back:</b> {exp.accountant_note}</div>}
            <div className="row" style={{ gap: 10 }}>
              <label className="field" style={{ flex: 1 }}><span>Amount ({COMPANY.currency})</span>
                <input className="input" type="number" inputMode="decimal" min="0.01" step="0.01" required value={exp.amount} onChange={(e) => setExp({ ...exp, amount: e.target.value })} /></label>
              <label className="field" style={{ flex: 1 }}><span>Date</span>
                <input className="input" type="date" max={today} required value={exp.entry_date} onChange={(e) => setExp({ ...exp, entry_date: e.target.value })} /></label>
            </div>
            <label className="field"><span>Spent for</span>
              <select className="select" value={exp.project_id} onChange={(e) => setExp({ ...exp, project_id: e.target.value })}>
                <option value="">Office / general</option>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select></label>
            <label className="field"><span>Category</span>
              <select className="select" required value={exp.category} onChange={(e) => setExp({ ...exp, category: e.target.value })}>
                <option value="" disabled>Choose…</option>
                {CATEGORIES.map(([k, t]) => <option key={k} value={k}>{t}</option>)}
              </select></label>
            <label className="field"><span>What was it for?</span>
              <input className="input" required placeholder="2 bags cement from Al Futtaim, Port Saeed" value={exp.description} onChange={(e) => setExp({ ...exp, description: e.target.value })} /></label>
            {!exp.noBill && (
              <label className="field"><span>Bill photo</span>
                <input className="input" type="file" accept="image/*,application/pdf" onChange={(e) => setExp({ ...exp, file: e.target.files?.[0] || null })} />
                {exp.bill_path && !exp.file && <span className="small muted">A bill is attached. Choose a new photo only to replace it.</span>}
              </label>
            )}
            <label className="row small" style={{ gap: 8 }}>
              <input type="checkbox" checked={exp.noBill} onChange={(e) => setExp({ ...exp, noBill: e.target.checked })} /> No bill for this expense
            </label>
            {exp.noBill && (
              <label className="field"><span>Why is there no bill?</span>
                <input className="input" required placeholder="Tea shop gives no bill" value={exp.no_bill_reason} onChange={(e) => setExp({ ...exp, no_bill_reason: e.target.value })} /></label>
            )}
            <ErrorBox error={error} />
            <button className="btn" disabled={exp.busy}>{exp.busy ? 'Saving…' : exp.id ? 'Save and send for verification' : 'Book expense'}</button>
          </form>
        </Sheet>
      )}

      {tr && (
        <Sheet title={tr.id ? 'Edit transfer' : 'Transfer petty cash'} onClose={() => setTr(null)}>
          <form onSubmit={saveTransfer} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {!tr.id && <div className="small muted">Cash handed from one staff member to another. It comes off the giver’s cash in hand and is added to the receiver’s straight away; the receiver gets an alert.</div>}
            {!tr.id && isAccountant && (
              <label className="field"><span>Given by</span>
                <select className="select" required value={tr.from} onChange={(e) => setTr({ ...tr, from: e.target.value, to: tr.to === e.target.value ? '' : tr.to })}>
                  {staff.map((p) => <option key={p.id} value={p.id}>{(p.full_name || p.email) + (p.id === user.id ? ' (you)' : '')}</option>)}
                </select></label>
            )}
            {!tr.id && (
              <label className="field"><span>Given to</span>
                <select className="select" required value={tr.to} onChange={(e) => setTr({ ...tr, to: e.target.value })}>
                  <option value="" disabled>Choose…</option>
                  {staff.filter((p) => p.id !== (tr.from || user.id)).map((p) => <option key={p.id} value={p.id}>{p.full_name || p.email}</option>)}
                </select></label>
            )}
            {tr.id && <div className="small"><b>{(staff.find((p) => p.id === tr.from) || {}).full_name || 'Giver'}</b> → <b>{(staff.find((p) => p.id === tr.to) || {}).full_name || 'Receiver'}</b></div>}
            <div className="row" style={{ gap: 10 }}>
              <label className="field" style={{ flex: 1 }}><span>Amount ({COMPANY.currency})</span>
                <input className="input" type="number" inputMode="decimal" min="0.01" step="0.01" required value={tr.amount} onChange={(e) => setTr({ ...tr, amount: e.target.value })} /></label>
              <label className="field" style={{ flex: 1 }}><span>Date</span>
                <input className="input" type="date" max={today} required value={tr.entry_date} onChange={(e) => setTr({ ...tr, entry_date: e.target.value })} /></label>
            </div>
            <label className="field"><span>Note</span>
              <input className="input" placeholder="For tiles pickup at Villa JBR" value={tr.description} onChange={(e) => setTr({ ...tr, description: e.target.value })} /></label>
            <ErrorBox error={error} />
            <button className="btn" disabled={tr.busy}>{tr.busy ? 'Saving…' : tr.id ? 'Save' : 'Book transfer'}</button>
          </form>
        </Sheet>
      )}

      {cash && (
        <Sheet title={cash.id ? (cash.kind === 'opening' ? 'Edit opening balance' : 'Edit cash entry') : 'Petty cash entry'} onClose={() => setCash(null)}>
          <form onSubmit={saveCash} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {!cash.id && (
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <button type="button" className={`chip ${cash.kind === 'opening' ? 'on' : ''}`} onClick={() => setCash({ ...cash, kind: 'opening' })}>Opening balance</button>
                <button type="button" className={`chip ${cash.kind === 'given' ? 'on' : ''}`} onClick={() => setCash({ ...cash, kind: 'given' })}>Cash given to staff</button>
                <button type="button" className={`chip ${cash.kind === 'returned' ? 'on' : ''}`} onClick={() => setCash({ ...cash, kind: 'returned' })}>Cash returned to office</button>
              </div>
            )}
            {!cash.id && (
              <label className="field"><span>Staff member</span>
                <select className="select" required value={cash.staff_id} onChange={(e) => setCash({ ...cash, staff_id: e.target.value })}>
                  <option value="" disabled>Choose…</option>
                  {staff.map((p) => {
                    const has = cash.kind === 'opening' && hasOpening.has(p.id);
                    return <option key={p.id} value={p.id} disabled={has}>{(p.full_name || p.email) + (has ? ' (already has one)' : '')}</option>;
                  })}
                </select></label>
            )}
            {cash.kind === 'opening' && (
              <>
                <div className="small muted">The petty cash this person already holds today, before using the app. Recorded once per person; you can edit it later.</div>
                <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <button type="button" className={`chip ${!cash.owes ? 'on' : ''}`} onClick={() => setCash({ ...cash, owes: false })}>Staff holds cash</button>
                  <button type="button" className={`chip ${cash.owes ? 'on' : ''}`} onClick={() => setCash({ ...cash, owes: true })}>Office owes staff</button>
                </div>
              </>
            )}
            <div className="row" style={{ gap: 10 }}>
              <label className="field" style={{ flex: 1 }}><span>Amount ({COMPANY.currency})</span>
                <input className="input" type="number" inputMode="decimal" min="0.01" step="0.01" required value={cash.amount} onChange={(e) => setCash({ ...cash, amount: e.target.value })} /></label>
              <label className="field" style={{ flex: 1 }}><span>Date</span>
                <input className="input" type="date" max={today} required value={cash.entry_date} onChange={(e) => setCash({ ...cash, entry_date: e.target.value })} /></label>
            </div>
            <label className="field"><span>Note</span>
              <input className="input" placeholder={cash.kind === 'opening' ? 'Cash counted on 17 Dec' : 'For Villa JBR site this week'} value={cash.description} onChange={(e) => setCash({ ...cash, description: e.target.value })} /></label>
            <ErrorBox error={error} />
            <button className="btn" disabled={cash.busy}>{cash.busy ? 'Saving…' : 'Save'}</button>
          </form>
        </Sheet>
      )}

      {txn && (
        <Sheet title="Transaction details" onClose={() => setTxn(null)}>
          <TxnDetail r={txn} me={user.id} staff={staff} onBill={setBox} del={lastDel.get(txn.id)} actions={actionsFor(txn)} />
        </Sheet>
      )}

      {box && <Lightbox path={box.path} caption={box.caption} onClose={() => setBox(null)} />}
      {toast}
    </>
  );
}

function staffIsAccountant(r, staffList) {
  // The super admin verifies an accountant's own expenses; staffList carries is_accountant only when loaded.
  return staffList.some((p) => p.id === r.staff_id && p.is_accountant);
}

function EntryRow({ r, me, showName, onBill, actions }) {
  const KIND = { opening: ['Opening balance', 'current'], given: ['Cash given', 'current'], returned: ['Cash returned', 'upcoming'] };
  const amt = Number(r.amount);
  const tIn = r.kind === 'transfer' && r.to_staff_id === me, tOut = r.kind === 'transfer' && r.staff_id === me;
  const [label, cls] = r.kind === 'expense' ? STATUS[r.status]
    : r.kind === 'transfer' ? (tIn ? ['Received', 'current'] : tOut ? ['Handed over', 'upcoming'] : ['Transfer', 'current'])
    : KIND[r.kind];
  const sign = r.kind === 'transfer' ? (tIn ? '+' : tOut ? '−' : '') : r.kind === 'given' || (r.kind === 'opening' && amt > 0) ? '+' : '−';
  return (
    <div className="list-row" style={{ alignItems: 'flex-start' }}>
      {r.kind === 'expense' && (
        <div style={{ width: 56, height: 56, flex: 'none', borderRadius: 10, overflow: 'hidden', background: 'var(--bg)', display: 'grid', placeItems: 'center' }}>
          {r.bill_path
            ? (isPdf(r.bill_path)
              ? <button type="button" className="btn small ghost" style={{ padding: 0, width: '100%', height: '100%' }} onClick={() => openFile(r.bill_path)}>PDF</button>
              : <Photo path={r.bill_path} alt="Bill" style={{ width: 56, height: 56, objectFit: 'cover' }} onClick={() => onBill({ path: r.bill_path, caption: `${r.staff_name} · ${money(r.amount)} · ${r.description}` })} />)
            : <span className="small muted" style={{ textAlign: 'center', fontSize: 11 }}>No bill</span>}
        </div>
      )}
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
        <div className="between" style={{ gap: 8 }}>
          <b>{sign}{money(Math.abs(amt))}</b>
          <span className={`pill ${cls}`}>{label}</span>
        </div>
        <div className="small">
          {[r.kind === 'transfer' ? (tIn ? `From ${r.staff_name}` : tOut ? `To ${r.to_staff_name}` : `${r.staff_name} → ${r.to_staff_name}`)
            : showName ? (r.staff_id === me ? 'You' : r.staff_name) : null, shortDate(r.entry_date),
            r.kind === 'expense' ? catLabel(r.category) : null, r.kind === 'expense' ? (r.project?.name || 'Office / general') : null]
            .filter(Boolean).join(' · ')}
        </div>
        {r.kind === 'opening' && amt < 0 && <div className="small">Office owes {r.staff_name || 'them'} this amount</div>}
        {r.description && <div className="small muted">{r.description}</div>}
        {r.kind === 'expense' && !r.bill_path && r.no_bill_reason && <div className="small"><b>No bill:</b> {r.no_bill_reason}</div>}
        {r.status === 'rejected' && r.accountant_note && <div className="small" style={{ color: '#9b1c1c' }}><b>Sent back:</b> {r.accountant_note}</div>}
        {r.kind === 'expense' && r.status === 'verified' && r.verified_at && <div className="small muted">Verified {longDate(r.verified_at.slice(0, 10))}</div>}
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>{actions}</div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- transaction history (Google Pay style)

const dayLabel = (d) => new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const monthLabel = (d) => new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
const bookedDay = (ts) => new Date(ts).toLocaleDateString('en-CA', { timeZone: IST });   // YYYY-MM-DD in company time
const whenText = (r) => {
  const t = r.created_at ? timeIn(r.created_at, IST) : '';
  if (!r.created_at || bookedDay(r.created_at) === r.entry_date) return `${shortDate(r.entry_date)}${t ? `, ${t}` : ''}`;
  return `${shortDate(r.entry_date)} · booked ${shortDate(bookedDay(r.created_at))}, ${t}`;
};

// How a transaction reads for the person looking at it (or, on the everyone list, for the staff member it belongs to)
function describe(r, me, everyone) {
  const amt = Number(r.amount);
  const self = !everyone;
  if (r.kind === 'transfer') {
    if (self && r.to_staff_id === me) return { title: `Received from ${r.staff_name}`, icon: '⇄', dir: 'in' };
    if (self && r.staff_id === me) return { title: `Paid to ${r.to_staff_name}`, icon: '⇄', dir: 'out' };
    return { title: `${r.staff_name} → ${r.to_staff_name}`, icon: '⇄', dir: '' };
  }
  if (r.kind === 'given') return { title: self ? 'Cash from the accountant' : `Cash given to ${r.staff_name}`, icon: '↓', dir: 'in' };
  if (r.kind === 'returned') return { title: self ? 'Returned to the office' : `${r.staff_name} returned cash`, icon: '↑', dir: 'out' };
  if (r.kind === 'opening') return { title: self ? 'Opening balance' : `Opening balance · ${r.staff_name}`, icon: '◎', dir: amt < 0 ? 'out' : 'in' };
  return { title: r.description || catLabel(r.category), icon: (catLabel(r.category) || '?').charAt(0), dir: 'out' };
}

function TxnList({ rows, me, everyone, onOpen, empty, dels }) {
  if (!rows.length) return <div className="card muted">{empty}</div>;
  const groups = [];
  const sorted = [...rows].sort((a, b) => b.entry_date.localeCompare(a.entry_date) || (b.created_at || '').localeCompare(a.created_at || ''));
  sorted.forEach((r) => {
    const m = monthLabel(r.entry_date);
    if (!groups.length || groups[groups.length - 1].m !== m) groups.push({ m, items: [] });
    groups[groups.length - 1].items.push(r);
  });
  return groups.map((g) => (
    <div key={g.m}>
      <div className="small muted" style={{ fontWeight: 600, margin: '6px 4px' }}>{g.m}</div>
      <div className="card" style={{ padding: '2px 12px' }}>
        {g.items.map((r) => <TxnRow key={r.id} r={r} me={me} everyone={everyone} onOpen={onOpen} delOpen={dels?.has(r.id)} />)}
      </div>
    </div>
  ));
}

function TxnRow({ r, me, everyone, onOpen, delOpen }) {
  const d = describe(r, me, everyone);
  const amt = Math.abs(Number(r.amount));
  const color = d.dir === 'in' ? '#0f7b3f' : undefined;
  const sign = d.dir === 'in' ? '+' : d.dir === 'out' ? '−' : '';
  const sub = [everyone && r.kind === 'expense' ? r.staff_name : null, whenText(r),
    r.kind === 'expense' ? (r.project?.name || 'Office / general') : null].filter(Boolean).join(' · ');
  const st = r.kind === 'expense' ? { pending: ['To verify', '#b45309'], rejected: ['Sent back', '#9b1c1c'], verified: ['Verified', '#0f7b3f'] }[r.status] : null;
  return (
    <button type="button" onClick={() => onOpen(r)} className="list-row"
      style={{ width: '100%', background: 'none', border: 0, textAlign: 'left', cursor: 'pointer', alignItems: 'center', gap: 12, padding: '12px 0', font: 'inherit', color: 'inherit' }}>
      <span aria-hidden style={{ width: 40, height: 40, flex: 'none', borderRadius: '50%', display: 'grid', placeItems: 'center', fontWeight: 700,
        background: d.dir === 'in' ? '#e7f6ee' : 'var(--bg, #f3f1ee)', color: d.dir === 'in' ? '#0f7b3f' : 'var(--brand, #8a1c22)' }}>{d.icon}</span>
      <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
        <b style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.title}</b>
        <span className="small muted" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{sub}</span>
      </span>
      <span style={{ textAlign: 'right', flex: 'none', display: 'flex', flexDirection: 'column', gap: 2 }}>
        <b style={{ color }}>{sign}{money(amt)}</b>
        {delOpen ? <span className="small" style={{ color: '#9b1c1c', fontWeight: 600 }}>Delete requested</span>
          : st && <span className="small" style={{ color: st[1], fontWeight: 600 }}>{st[0]}</span>}
      </span>
    </button>
  );
}

function TxnDetail({ r, me, staff, onBill, actions, del }) {
  const d = describe(r, me, !(r.staff_id === me || r.to_staff_id === me));
  const amt = Math.abs(Number(r.amount));
  const nameOf = (id) => (staff.find((p) => p.id === id) || {}).full_name || '';
  const TYPE = { expense: 'Expense', transfer: 'Transfer between staff', given: 'Cash given by the accountant', returned: 'Cash returned to the office', opening: 'Opening balance' };
  const STATUS_TXT = { pending: 'Waiting for the accountant', verified: 'Verified', rejected: 'Sent back' };
  const lines = [
    ['Type', TYPE[r.kind]],
    r.kind === 'transfer' ? ['From', r.staff_name] : ['Staff member', r.staff_name],
    r.kind === 'transfer' ? ['To', r.to_staff_name] : null,
    ['Date', dayLabel(r.entry_date)],
    r.created_at ? ['Booked', `${longDate(r.created_at)}, ${timeIn(r.created_at, IST)}${nameOf(r.created_by) ? ` by ${nameOf(r.created_by)}` : ''}`] : null,
    r.kind === 'expense' ? ['Category', catLabel(r.category)] : null,
    r.kind === 'expense' ? ['Site', r.project?.name || 'Office / general'] : null,
    ['Description', r.description || '—'],
    r.kind === 'opening' && Number(r.amount) < 0 ? ['Note', `Office owes ${r.staff_name} this amount`] : null,
    r.kind === 'expense' ? ['Status', STATUS_TXT[r.status]] : null,
    r.kind === 'expense' && r.status !== 'pending' && r.verified_at ? [r.status === 'rejected' ? 'Sent back' : 'Verified',
      `${longDate(r.verified_at)}, ${timeIn(r.verified_at, IST)}${nameOf(r.verified_by) ? ` by ${nameOf(r.verified_by)}` : ''}`] : null,
    r.accountant_note ? ['Accountant’s note', r.accountant_note] : null,
    r.kind === 'expense' && !r.bill_path ? ['Bill', `No bill: ${r.no_bill_reason || '—'}`] : null,
    ['Reference', r.id.slice(0, 8).toUpperCase()],
    del ? ['Delete request', delStatus(del)] : null,
  ].filter(Boolean);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ textAlign: 'center' }}>
        <div className="muted">{d.title}</div>
        <div style={{ fontSize: 32, fontWeight: 800, color: d.dir === 'in' ? '#0f7b3f' : undefined }}>
          {d.dir === 'in' ? '+' : d.dir === 'out' ? '−' : ''}{money(amt)}
        </div>
      </div>
      <div className="card" style={{ padding: '4px 14px' }}>
        {lines.map(([k, v]) => (
          <div key={k} className="between" style={{ gap: 12, padding: '9px 0', borderBottom: '1px solid var(--line, #eee)', alignItems: 'flex-start' }}>
            <span className="small muted" style={{ flex: 'none' }}>{k}</span>
            <span className="small" style={{ textAlign: 'right', fontWeight: 600 }}>{v}</span>
          </div>
        ))}
      </div>
      {r.kind === 'expense' && r.bill_path && (
        isPdf(r.bill_path)
          ? <button type="button" className="btn ghost" onClick={() => openFile(r.bill_path)}>Open bill (PDF)</button>
          : <Photo path={r.bill_path} alt="Bill" style={{ width: '100%', maxHeight: 320, objectFit: 'contain', borderRadius: 12, background: 'var(--bg)' }}
              onClick={() => onBill({ path: r.bill_path, caption: `${r.staff_name} · ${money(amt)} · ${r.description}` })} />
      )}
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>{actions}</div>
    </div>
  );
}

// ---------------------------------------------------------------- delete requests (D05)

const KIND_TXT = { expense: 'Expense', transfer: 'Transfer', given: 'Cash given', returned: 'Cash returned', opening: 'Opening balance' };
const stamp = (ts) => (ts ? `${shortDate(new Date(ts).toLocaleDateString('en-CA', { timeZone: IST }))}, ${timeIn(ts, IST)}` : '');
function entryText(e) {
  if (!e) return 'this entry';
  const amt = money(Math.abs(Number(e.amount)));
  if (e.kind === 'transfer') return `transfer ${amt} ${e.staff_name} → ${e.to_staff_name}`;
  return `${(KIND_TXT[e.kind] || 'entry').toLowerCase()} ${amt} · ${e.staff_name}${e.description ? ` · ${e.description}` : ''}`;
}
function delStatus(d) {
  if (d.status === 'requested') return `Asked by ${d.requested_by_name} on ${stamp(d.requested_at)} · waiting for the accountant`;
  if (d.status === 'forwarded') return `Asked by ${d.requested_by_name} · checked by ${d.accountant_name} · waiting for the super admin`;
  if (d.status === 'declined') return `Declined by ${d.accountant_name}: ${d.accountant_note}`;
  if (d.status === 'rejected') return `Rejected by ${d.decided_by_name}: ${d.decision_note}`;
  return `Deleted · approved by ${d.decided_by_name}`;
}

function DeleteRequests({ dels, me, isAccountant, isSuper, onBill, onCheck, onDecide, onWithdraw }) {
  const groups = [
    ['requested', 'Waiting for the accountant'],
    ['forwarded', 'Waiting for the super admin'],
    ['approved', 'Deleted'],
    ['done', 'Declined or rejected'],
  ];
  const inGroup = (k) => dels.filter((d) => (k === 'done' ? d.status === 'declined' || d.status === 'rejected' : d.status === k));
  return (
    <>
      <div className="small muted">
        Staff ask to delete an entry with a reason. The accountant checks it and sends it on; the super admin approves. Approved entries are removed
        and balances update at once; a copy stays in “Deleted”.
      </div>
      {groups.map(([k, title]) => {
        const list = inGroup(k);
        if (!list.length && (k === 'done' || k === 'approved')) return null;
        return (
          <div key={k}>
            <div className="small muted" style={{ fontWeight: 600, margin: '6px 4px' }}>{title} · {list.length}</div>
            <div className="card" style={{ padding: '2px 14px' }}>
              {list.length === 0 && <div className="list-row muted">Nothing waiting.</div>}
              {list.map((d) => (
                <div key={d.id} className="list-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 6, padding: '12px 0' }}>
                  <div className="between" style={{ gap: 10, alignItems: 'flex-start' }}>
                    <b style={{ minWidth: 0 }}>{KIND_TXT[d.entry?.kind] || 'Entry'} · {d.entry?.kind === 'transfer' ? `${d.entry.staff_name} → ${d.entry.to_staff_name}` : d.entry?.staff_name}</b>
                    <b style={{ flex: 'none' }}>{money(Math.abs(Number(d.entry?.amount || 0)))}</b>
                  </div>
                  <div className="small muted">
                    {d.entry?.entry_date ? shortDate(d.entry.entry_date) : ''}{d.entry?.description ? ` · ${d.entry.description}` : ''}
                    {d.entry?.kind === 'expense' ? ` · ${catLabel(d.entry.category)} · ${d.entry.status === 'verified' ? 'was verified' : d.entry.status}` : ''}
                  </div>
                  <div className="small"><b>Reason:</b> {d.reason}</div>
                  <div className="small muted">
                    Asked by {d.requested_by_name}, {stamp(d.requested_at)}
                    {d.accountant_name && d.status !== 'declined' ? ` · checked by ${d.accountant_name}, ${stamp(d.forwarded_at)}` : ''}
                    {d.accountant_note && d.status !== 'declined' ? ` (“${d.accountant_note}”)` : ''}
                    {d.status === 'declined' ? ` · declined by ${d.accountant_name}, ${stamp(d.decided_at)}: ${d.accountant_note}` : ''}
                    {d.status === 'approved' ? ` · approved by ${d.decided_by_name}, ${stamp(d.decided_at)}` : ''}
                    {d.status === 'rejected' ? ` · rejected by ${d.decided_by_name}, ${stamp(d.decided_at)}: ${d.decision_note}` : ''}
                  </div>
                  <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                    {d.entry?.bill_path && (isPdf(d.entry.bill_path)
                      ? <button type="button" className="btn small ghost" onClick={() => openFile(d.entry.bill_path)}>Bill (PDF)</button>
                      : <button type="button" className="btn small ghost" onClick={() => onBill({ path: d.entry.bill_path, caption: entryText(d.entry) })}>Bill photo</button>)}
                    {d.status === 'requested' && isAccountant && d.requested_by !== me && (
                      <>
                        <button type="button" className="btn small" onClick={() => onCheck(d, true)}>Send for approval</button>
                        <button type="button" className="btn small ghost" onClick={() => onCheck(d, false)}>Decline</button>
                      </>
                    )}
                    {d.status === 'forwarded' && isSuper && (
                      <>
                        <button type="button" className="btn small" style={{ background: '#9b1c1c' }} onClick={() => onDecide(d, true)}>Approve delete</button>
                        <button type="button" className="btn small ghost" onClick={() => onDecide(d, false)}>Reject</button>
                      </>
                    )}
                    {(d.status === 'requested' || d.status === 'forwarded') && d.requested_by === me && (
                      <button type="button" className="btn small ghost" onClick={() => onWithdraw(d)}>Withdraw</button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </>
  );
}

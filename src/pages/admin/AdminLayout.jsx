import { NavLink, Outlet, Link } from 'react-router-dom';
import { COMPANY } from '../../company';
import { useAuth } from '../../lib/auth';
import { StaffBell } from './StaffAlerts';

export default function AdminLayout() {
  const { isAdmin, isWorkManager, canClientView, profile, signOut } = useAuth();
  const work = COMPANY.features?.work === true;
  return (
    <div className="admin">
      <header className="admin-top">
        <Link to="/admin" className="brand">{COMPANY.appName} · Admin</Link>
        <NavLink to="/admin" end>Projects</NavLink>
        <NavLink to="/admin/planner">Day planner</NavLink>
        <NavLink to="/admin/weekly">Weekly plan</NavLink>
        <NavLink to="/admin/dpr">DPR</NavLink>
        <NavLink to="/admin/leads">Leads</NavLink>
        {COMPANY.features?.pettyCash && <NavLink to="/admin/petty-cash">Petty cash</NavLink>}
        {COMPANY.features?.labour && <NavLink to="/admin/labour">Labour</NavLink>}
        {COMPANY.features?.labour && <NavLink to="/admin/attendance">Attendance</NavLink>}
        {work && <NavLink to="/admin/my-work">My work</NavLink>}
        {work && isWorkManager && <NavLink to="/admin/work">Team work</NavLink>}
        {isAdmin && <NavLink to="/admin/team">Team</NavLink>}
        {canClientView && <Link to="/">Client view</Link>}
        <StaffBell />
        <button className="btn small" style={{ background: 'rgba(255,255,255,0.15)' }} onClick={signOut}>
          Sign out{profile?.full_name ? ` (${profile.full_name.split(' ')[0]})` : ''}
        </button>
      </header>
      <main className="admin-main">
        <Outlet />
      </main>
    </div>
  );
}

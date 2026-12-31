import { Link } from 'react-router-dom';
import { COMPANY } from '../../company';
import { useAuth } from '../../lib/auth';
import { PhoneAlertsCard } from '../admin/StaffAlerts';
import MyWork from './MyWork';

// Office employees: only their own work
export default function EmployeeLayout() {
  const { profile, signOut } = useAuth();
  return (
    <div className="admin">
      <header className="admin-top">
        <Link to="/me" className="brand">{COMPANY.appName}</Link>
        <span style={{ flex: 1 }} />
        <button className="btn small" style={{ background: 'rgba(255,255,255,0.15)' }} onClick={signOut}>
          Sign out{profile?.full_name ? ` (${profile.full_name.split(' ')[0]})` : ''}
        </button>
      </header>
      <main className="admin-main">
        <PhoneAlertsCard compact />
        <MyWork />
      </main>
    </div>
  );
}

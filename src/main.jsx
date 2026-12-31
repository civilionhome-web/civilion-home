import React, { useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import './styles.css';
import { AuthProvider, useAuth } from './lib/auth';
import { isConfigured } from './lib/supabase';
import { Spinner } from './components/ui';
import Login from './pages/Login';
import ClientLayout from './pages/client/ClientLayout';
import Home from './pages/client/Home';
import LiveSite from './pages/client/LiveSite';
import Progress from './pages/client/Progress';
import Payments from './pages/client/Payments';
import Approvals from './pages/client/Approvals';
import Chat from './pages/client/Chat';
import Documents from './pages/client/Documents';
import SiteLog from './pages/client/SiteLog';
import Notifications from './pages/client/Notifications';
import AdminLayout from './pages/admin/AdminLayout';
import ProjectsList from './pages/admin/ProjectsList';
import ProjectAdmin from './pages/admin/ProjectAdmin';
import Team from './pages/admin/Team';
import DayPlanner from './pages/admin/DayPlanner';
import StaffAlerts from './pages/admin/StaffAlerts';
import DprPage from './pages/admin/DprPage';
import WeeklyPlanner from './pages/admin/WeeklyPlanner';
import Leads, { LeadDetail } from './pages/admin/Leads';
import PettyCash from './pages/admin/PettyCash';
import Labour from './pages/admin/Labour';
import Attendance from './pages/admin/Attendance';
import MyWork from './pages/work/MyWork';
import WorkTeam from './pages/work/WorkTeam';
import EmployeeLayout from './pages/work/EmployeeLayout';

// Loading screen; if it takes too long (bad network, or the app open in many tabs),
// offer a reload instead of leaving a blank page.
function SlowLoading() {
  const [slow, setSlow] = useState(false);
  useEffect(() => { const t = setTimeout(() => setSlow(true), 12000); return () => clearTimeout(t); }, []);
  if (!slow) return <Spinner />;
  return (
    <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 24, textAlign: 'center' }}>
      <div style={{ maxWidth: 340, display: 'flex', flexDirection: 'column', gap: 12, alignItems: 'center' }}>
        <div style={{ fontWeight: 700, fontSize: 18 }}>Still loading…</div>
        <div className="muted" style={{ fontSize: 14 }}>Check your internet connection. If the app is open in other tabs, close them.</div>
        <button className="btn" onClick={() => window.location.reload()}>Reload</button>
      </div>
    </div>
  );
}

function RequireAuth({ children, staff = false, client = false, employee = false }) {
  const { session, loading, isStaff, isEmployee, canClientView, profile } = useAuth();
  const loc = useLocation();
  if (loading || (session && !profile)) return <SlowLoading />;
  if (!session) return <Navigate to="/login" replace state={{ from: loc.pathname }} />;
  // office employees only have their own work screen
  if (isEmployee && !employee) return <Navigate to="/me" replace />;
  if (employee && !isEmployee) return <Navigate to={isStaff ? '/admin' : '/'} replace />;
  if (staff && !isStaff) return <Navigate to="/" replace />;
  // the client view is only for the roles allowed to see it
  if (client && isStaff && !canClientView) return <Navigate to="/admin" replace />;
  return children;
}

function NotConfigured() {
  return (
    <div style={{ maxWidth: 560, margin: '60px auto', padding: 20, lineHeight: 1.6 }}>
      <h1 style={{ fontFamily: 'var(--display)' }}>Almost there</h1>
      <p>The app isn't connected to its database yet. Copy <code>.env.example</code> to <code>.env</code>, paste your Supabase URL and anon key, then restart. See <b>README.md</b>, step 2.</p>
    </div>
  );
}

function App() {
  if (!isConfigured) return <NotConfigured />;
  return (
    <AuthProvider>
      <BrowserRouter basename={import.meta.env.BASE_URL.replace(/\/$/, '')}>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/admin" element={<RequireAuth staff><AdminLayout /></RequireAuth>}>
            <Route index element={<ProjectsList />} />
            <Route path="project/:id" element={<ProjectAdmin />} />
            <Route path="team" element={<Team />} />
            <Route path="planner" element={<DayPlanner />} />
            <Route path="alerts" element={<StaffAlerts />} />
            <Route path="dpr" element={<DprPage />} />
            <Route path="weekly" element={<WeeklyPlanner />} />
            <Route path="leads" element={<Leads />} />
            <Route path="leads/:id" element={<LeadDetail />} />
            <Route path="petty-cash" element={<PettyCash />} />
            <Route path="labour" element={<Labour />} />
            <Route path="attendance" element={<Attendance />} />
            <Route path="my-work" element={<MyWork />} />
            <Route path="work" element={<WorkTeam />} />
          </Route>
          <Route path="/me" element={<RequireAuth employee><EmployeeLayout /></RequireAuth>} />
          <Route element={<RequireAuth client><ClientLayout /></RequireAuth>}>
            <Route path="/" element={<Home />} />
            <Route path="/live" element={<LiveSite />} />
            <Route path="/progress" element={<Progress />} />
            <Route path="/payments" element={<Payments />} />
            <Route path="/approvals" element={<Approvals />} />
            <Route path="/chat" element={<Chat />} />
            <Route path="/documents" element={<Documents />} />
            <Route path="/site-log" element={<SiteLog />} />
            <Route path="/notifications" element={<Notifications />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}

ReactDOM.createRoot(document.getElementById('root')).render(<React.StrictMode><App /></React.StrictMode>);

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {}));
}

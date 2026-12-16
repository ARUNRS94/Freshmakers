import { lazy } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from './lib/auth';
import { Layout } from './components/Layout';
import { Spinner } from './components/ui';
import Login from './pages/Login';
import ChangePasswordPage from './pages/ChangePassword';
const Dashboard = lazy(() => import('./pages/Dashboard'));
const Alerts = lazy(() => import('./pages/Alerts'));
const Stock = lazy(() => import('./pages/Stock'));
const Consumption = lazy(() => import('./pages/Consumption'));
const Indents = lazy(() => import('./pages/Indents'));
const IndentForm = lazy(() => import('./pages/IndentForm'));
const IndentDetail = lazy(() => import('./pages/IndentDetail'));
const MilkIndents = lazy(() => import('./pages/MilkIndents'));
const MilkForm = lazy(() => import('./pages/MilkForm'));
const Planner = lazy(() => import('./pages/Planner'));
const PurchaseOrders = lazy(() => import('./pages/PurchaseOrders'));
const POForm = lazy(() => import('./pages/POForm'));
const PODetail = lazy(() => import('./pages/PODetail'));
const Dispatches = lazy(() => import('./pages/Dispatches'));
const DispatchForm = lazy(() => import('./pages/DispatchForm'));
const DispatchDetail = lazy(() => import('./pages/DispatchDetail'));
const LocalPurchases = lazy(() => import('./pages/LocalPurchases'));
const LocalPurchaseForm = lazy(() => import('./pages/LocalPurchaseForm'));
const StockCounts = lazy(() => import('./pages/StockCounts'));
const Transfers = lazy(() => import('./pages/Transfers'));
const Payables = lazy(() => import('./pages/Payables'));
const Receivables = lazy(() => import('./pages/Receivables'));
const Attendance = lazy(() => import('./pages/Attendance'));
const Employees = lazy(() => import('./pages/Employees'));
const Reports = lazy(() => import('./pages/Reports'));
const Masters = lazy(() => import('./pages/Masters'));
const MastersHub = lazy(() => import('./pages/MastersHub'));
const Users = lazy(() => import('./pages/Users'));
const Hierarchy = lazy(() => import('./pages/Hierarchy'));
const MyAttendance = lazy(() => import('./pages/MyAttendance'));
const SiteGrnForm = lazy(() => import('./pages/SiteGrnForm'));
const AuditLog = lazy(() => import('./pages/AuditLog'));
const Problems = lazy(() => import('./pages/Problems'));

export default function App() {
  const { user, ready, offline, retry, allowed } = useAuth();
  if (!ready) return <Spinner label="Starting…" />;
  if (!user && offline) return (
    <div className="login-wrap" style={{ gridTemplateColumns: '1fr', padding: '1rem' }}>
      <div className="card card-body stack" style={{ maxWidth: 420, margin: 'auto' }} role="alert">
        <h3>Fresh Maker could not start</h3>
        <p className="muted">{offline}</p>
        <div><button className="btn" onClick={retry}>Try again</button></div>
      </div>
    </div>
  );
  if (!user) return <Login />;
  if (user.must_change_password) return <ChangePasswordPage />;
  const home = user.role === 'VENDOR' ? <Navigate to="/purchase-orders" replace /> : allowed('dashboard') ? <Dashboard /> : <Navigate to="/alerts" replace />;
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={home} />
        <Route path="alerts" element={<Alerts />} />
        <Route path="stock" element={<Stock />} />
        <Route path="consumption" element={<Consumption />} />
        <Route path="indents" element={<Indents />} />
        <Route path="indents/new" element={<IndentForm />} />
        <Route path="indents/:id/edit" element={<IndentForm />} />
        <Route path="indents/:id" element={<IndentDetail />} />
        <Route path="indents/:id/receive" element={<SiteGrnForm />} />
        <Route path="milk" element={<MilkIndents />} />
        <Route path="milk/new" element={<MilkForm />} />
        <Route path="milk/:id/edit" element={<MilkForm />} />
        <Route path="milk/reports" element={<Reports key="milk" milk />} />
        <Route path="planner" element={<Planner />} />
        <Route path="purchase-orders" element={<PurchaseOrders />} />
        <Route path="purchase-orders/new" element={<POForm />} />
        <Route path="purchase-orders/:id" element={<PODetail />} />
        <Route path="dispatches" element={<Dispatches />} />
        <Route path="dispatches/new" element={<DispatchForm />} />
        <Route path="dispatches/:id" element={<DispatchDetail />} />
        <Route path="local-purchases" element={<LocalPurchases />} />
        <Route path="local-purchases/new" element={<LocalPurchaseForm />} />
        <Route path="stock-counts" element={<StockCounts />} />
        <Route path="transfers" element={<Transfers />} />
        <Route path="finance/payables" element={<Payables />} />
        <Route path="finance/receivables" element={<Navigate to="/sales/invoices" replace />} />
        <Route path="sales/:tab" element={<Receivables />} />
        <Route path="attendance" element={<Attendance />} />
        <Route path="my-attendance" element={<MyAttendance />} />
        <Route path="audit" element={<AuditLog />} />
        <Route path="problems" element={<Problems />} />
        <Route path="employees" element={<Employees />} />
        <Route path="reports" element={<Reports key="all" />} />
        <Route path="masters" element={<MastersHub />} />
        <Route path="masters/users" element={<Users />} />
        <Route path="masters/hierarchy" element={<Hierarchy />} />
        <Route path="masters/:kind" element={<Masters />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

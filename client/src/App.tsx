import { lazy, type ComponentType } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from './lib/auth';
import { Layout } from './components/Layout';
import { Spinner } from './components/ui';
import Login from './pages/Login';
import ChangePasswordPage from './pages/ChangePassword';
/** After an update, the file of a page not opened yet is gone and the app reloads itself (see watchErrors); keep the spinner up until it does */
const page = <T extends ComponentType<any>>(load: () => Promise<{ default: T }>) => lazy(() => load().then((m) => m ?? new Promise<never>(() => {})));
const Dashboard = page(() => import('./pages/Dashboard'));
const Alerts = page(() => import('./pages/Alerts'));
const Stock = page(() => import('./pages/Stock'));
const Consumption = page(() => import('./pages/Consumption'));
const Indents = page(() => import('./pages/Indents'));
const IndentForm = page(() => import('./pages/IndentForm'));
const IndentDetail = page(() => import('./pages/IndentDetail'));
const MilkIndents = page(() => import('./pages/MilkIndents'));
const MilkForm = page(() => import('./pages/MilkForm'));
const Planner = page(() => import('./pages/Planner'));
const PurchaseOrders = page(() => import('./pages/PurchaseOrders'));
const POForm = page(() => import('./pages/POForm'));
const PODetail = page(() => import('./pages/PODetail'));
const Dispatches = page(() => import('./pages/Dispatches'));
const DispatchForm = page(() => import('./pages/DispatchForm'));
const DispatchDetail = page(() => import('./pages/DispatchDetail'));
const LocalPurchases = page(() => import('./pages/LocalPurchases'));
const LocalPurchaseForm = page(() => import('./pages/LocalPurchaseForm'));
const BuyLocally = page(() => import('./pages/BuyLocally'));
const LocalGrn = page(() => import('./pages/LocalGrn'));
const StockCounts = page(() => import('./pages/StockCounts'));
const Transfers = page(() => import('./pages/Transfers'));
const Payables = page(() => import('./pages/Payables'));
const Receivables = page(() => import('./pages/Receivables'));
const Attendance = page(() => import('./pages/Attendance'));
const Employees = page(() => import('./pages/Employees'));
const Reports = page(() => import('./pages/Reports'));
const Masters = page(() => import('./pages/Masters'));
const MastersHub = page(() => import('./pages/MastersHub'));
const Users = page(() => import('./pages/Users'));
const Hierarchy = page(() => import('./pages/Hierarchy'));
const MyAttendance = page(() => import('./pages/MyAttendance'));
const SiteGrnForm = page(() => import('./pages/SiteGrnForm'));
const AuditLog = page(() => import('./pages/AuditLog'));
const Problems = page(() => import('./pages/Problems'));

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
  const home = user.role === 'VENDOR' ? <Navigate to="/purchase-orders" replace /> : allowed('dashboard') ? <Dashboard /> : <Navigate to={allowed('milk_indents') ? '/milk' : '/alerts'} replace />;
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
        <Route path="milk/:id" element={<IndentDetail />} />
        <Route path="milk/:id/receive" element={<SiteGrnForm />} />
        <Route path="milk/reports" element={<Reports key="milk" milk />} />
        <Route path="planner" element={<Planner />} />
        <Route path="purchase-orders" element={<PurchaseOrders />} />
        <Route path="purchase-orders/new" element={<POForm />} />
        <Route path="purchase-orders/:id" element={<PODetail />} />
        <Route path="dispatches" element={<Dispatches />} />
        <Route path="dispatches/new" element={<DispatchForm />} />
        <Route path="dispatches/:id" element={<DispatchDetail />} />
        <Route path="local-purchases" element={<LocalPurchases />} />
        <Route path="local-purchases/new" element={<BuyLocally />} />
        <Route path="local-purchases/against-indent" element={<LocalPurchaseForm />} />
        <Route path="local-purchases/:id" element={<IndentDetail />} />
        <Route path="local-purchases/:id/receive" element={<LocalGrn />} />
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
        <Route path="reports" element={<Navigate to="/milk/reports" replace />} />
        <Route path="masters" element={<MastersHub />} />
        <Route path="masters/users" element={<Users />} />
        <Route path="masters/hierarchy" element={<Hierarchy />} />
        <Route path="masters/:kind" element={<Masters />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

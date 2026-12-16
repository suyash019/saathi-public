import { lazy, Suspense } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router";
import { useSession } from "./lib/session";
import Layout from "./components/Layout";
import LoginPage from "./pages/LoginPage";
import WelcomePage from "./pages/WelcomePage";

// Screens load on demand to keep the first download small.
const SchedulePage = lazy(() => import("./pages/SchedulePage"));
const CareCircle = lazy(() => import("./components/parent/CareCircle"));
const DocumentsPage = lazy(() => import("./pages/DocumentsPage"));
const DocumentViewerPage = lazy(() => import("./pages/DocumentViewerPage"));
const SettingsPage = lazy(() => import("./pages/SettingsPage"));
const AboutPage = lazy(() => import("./pages/AboutPage"));
const FamilyNotesPage = lazy(() => import("./pages/FamilyNotesPage"));
const ParentCalendar = lazy(() => import("./components/parent/ParentCalendar"));
const ParentHome = lazy(() => import("./components/parent/ParentHome"));
const ChildrenPage = lazy(() => import("./pages/ChildrenPage"));
const ChildProfilePage = lazy(() => import("./pages/ChildProfilePage"));
const InvitePage = lazy(() => import("./pages/InvitePage"));
const AdminPage = lazy(() => import("./pages/AdminPage"));
const ReviewPage = lazy(() => import("./pages/ParentPages").then((m) => ({ default: m.ReviewPage })));

function RequireAuth({ children }: { children: React.ReactNode }) {
  const { me, loading } = useSession();
  const loc = useLocation();
  if (loading) return <PendingRoute />;
  if (!me) return <Navigate to="/login" replace state={{ from: `${loc.pathname}${loc.search}` }} />;
  return <>{children}</>;
}

function RequirePatient({ children }: { children: React.ReactNode }) {
  const { activePatient, loading } = useSession();
  const loc = useLocation();
  if (loading) return <PendingRoute />;
  if (!activePatient) return <Navigate to="/profiles" replace state={loc.pathname === "/calendar" ? { calendarSearch: loc.search } : null} />;
  return <>{children}</>;
}

/** The admin area is only for admins (the server answers 404 to everyone else anyway). */
function RequireAdmin({ children }: { children: React.ReactNode }) {
  const { me, loading } = useSession();
  if (loading) return <PendingRoute />;
  if (!me?.is_admin) return <Navigate to="/" replace />;
  return <>{children}</>;
}

// Router transitions retain the current screen while the next route loads.
// On a cold start or account change, never show stale family data.
const PendingRoute = () => <span className="sr-only" role="status">Opening Saathi</span>;

export default function App() {
  return (
    <Suspense fallback={<PendingRoute />}>
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      {/* No active child: add your first child, or pick one. */}
      <Route path="/profiles" element={<RequireAuth><WelcomePage /></RequireAuth>} />
      <Route path="/onboarding" element={<Navigate to="/profiles?add=1" replace />} />
      {/* Family access: children you look after, one child's profile, and the QR invite (public preview). */}
      <Route path="/children" element={<RequireAuth><ChildrenPage /></RequireAuth>} />
      <Route path="/children/:patientId" element={<RequireAuth><ChildProfilePage /></RequireAuth>} />
      <Route path="/invite/:token" element={<InvitePage />} />
      <Route path="/admin" element={<RequireAuth><RequireAdmin><AdminPage /></RequireAdmin></RequireAuth>} />
      <Route
        element={
          <RequireAuth>
            <RequirePatient>
              <Layout />
            </RequirePatient>
          </RequireAuth>
        }
      >
        <Route index element={<SchedulePage />} />
        <Route path="family" element={<CareCircle />} />
        <Route path="contacts" element={<AboutPage />} />
        <Route path="documents" element={<DocumentsPage />} />
        <Route path="documents/:documentId" element={<DocumentViewerPage />} />
        <Route path="settings" element={<SettingsPage />} />
        {/* Family shell: Today (index), About, Notes & update; parent: Today, Calendar, Records, Family. */}
        <Route path="about" element={<AboutPage />} />
        <Route path="notes" element={<FamilyNotesPage />} />
        <Route path="calendar" element={<ParentCalendar />} />
        <Route path="prepare" element={<ParentHome />} />
        <Route path="review" element={<ReviewPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    </Suspense>
  );
}

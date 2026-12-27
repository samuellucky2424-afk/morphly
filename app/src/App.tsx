import { lazy, Suspense } from 'react';
import { HashRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { AuthProvider } from '@/context/AuthContext';
import { UIProvider } from '@/context/UIContext';
import { AppProvider } from '@/context/AppContext';
import { AdminRoute, ProtectedRoute, PublicRoute, UserRoute } from '@/components/ProtectedRoute';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { Toaster } from '@/components/ui/sonner';
import { isMorphlyDesktopRuntime } from '@/lib/api-client';
import { STUDIO_EDIT_ENABLED } from '../shared/offline-studio.js';
import Layout from '@/components/Layout';
import LoadingScreen from '@/components/LoadingScreen';
import { ROUTES } from '@/lib/routes';
import { useAuth } from '@/context/AuthContext';

const Login = lazy(() => import('@/pages/Login'));
const ResetPassword = lazy(() => import('@/pages/ResetPassword'));
const AdminDashboard = lazy(() => import('@/pages/AdminDashboard'));
const Dashboard = lazy(() => import('@/pages/Dashboard'));
const Wallet = lazy(() => import('@/pages/Wallet'));
const OfflineAvatar = lazy(() => import('@/pages/OfflineAvatar'));
const OfflineEdit = lazy(() => import('@/pages/OfflineEdit'));
const Subscription = lazy(() => import('@/pages/Subscription'));
const Settings = lazy(() => import('@/pages/Settings'));
const Affiliate = lazy(() => import('@/pages/Affiliate'));
const NotFound = lazy(() => import('@/pages/NotFound'));

function DefaultRouteRedirect() {
  const { defaultRoute } = useAuth();
  return <Navigate to={defaultRoute} replace />;
}

function RouteAwareToaster() {
  const { pathname } = useLocation();

  if (pathname === ROUTES.PROTECTED.DASHBOARD) {
    return null;
  }

  return <Toaster />;
}

function App() {
  return (
    <ErrorBoundary>
      <HashRouter>
        <AuthProvider>
          <UIProvider>
            <AppProvider>
              <Suspense fallback={<LoadingScreen />}>
                <Routes>
                  <Route path={ROUTES.PUBLIC.RESET_PASSWORD} element={<ResetPassword />} />
                  <Route
                    path={ROUTES.PUBLIC.LOGIN}
                    element={
                      <PublicRoute>
                        <Login />
                      </PublicRoute>
                    }
                  />
                  <Route
                    path={ROUTES.PUBLIC.SIGNUP}
                    element={
                      <PublicRoute>
                        <Login />
                      </PublicRoute>
                    }
                  />
                  <Route
                    path={ROUTES.PROTECTED.SUBSCRIPTION}
                    element={<Subscription />}
                  />
                  <Route
                    path={ROUTES.PROTECTED.ADMIN}
                    element={
                      <AdminRoute>
                        <AdminDashboard />
                      </AdminRoute>
                    }
                  />
                  <Route
                    path="/"
                    element={
                      <ProtectedRoute>
                        <Layout />
                      </ProtectedRoute>
                    }
                  >
                    <Route index element={<DefaultRouteRedirect />} />
                    <Route
                      path={ROUTES.PROTECTED.WALLET}
                      element={
                        <UserRoute>
                          <Wallet />
                        </UserRoute>
                      }
                    />
                    <Route
                      path={ROUTES.PROTECTED.SETTINGS}
                      element={
                        <UserRoute>
                          <Settings />
                        </UserRoute>
                      }
                    />
                    <Route
                      path={ROUTES.PROTECTED.AFFILIATE}
                      element={
                        <UserRoute>
                          <Affiliate />
                        </UserRoute>
                      }
                    />
                  </Route>
                  <Route
                    path={ROUTES.PROTECTED.DASHBOARD}
                    element={
                      <UserRoute>
                        <Dashboard />
                      </UserRoute>
                    }
                  />
                  {/* Offline videos need the desktop app to upload and save large files. */}
                  <Route
                    path={ROUTES.PROTECTED.OFFLINE_AVATAR}
                    element={<UserRoute>{isMorphlyDesktopRuntime() ? <OfflineAvatar /> : <DefaultRouteRedirect />}</UserRoute>}
                  />
                  <Route
                    path={ROUTES.PROTECTED.OFFLINE_EDIT}
                    element={<UserRoute>{isMorphlyDesktopRuntime() && STUDIO_EDIT_ENABLED ? <OfflineEdit /> : <DefaultRouteRedirect />}</UserRoute>}
                  />
                  <Route path="*" element={<NotFound />} />
                </Routes>
              </Suspense>
              <RouteAwareToaster />
            </AppProvider>
          </UIProvider>
        </AuthProvider>
      </HashRouter>
    </ErrorBoundary>
  );
}

export default App;

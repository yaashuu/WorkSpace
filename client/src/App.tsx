import { useState, useEffect } from 'react';
import { RouterProvider, useRouter, AppRoute } from './context/RouterContext';
import { AuthProvider, useAuth } from './context/AuthContext';
import { LandingPage } from './pages/LandingPage';
import { LoginPage } from './pages/LoginPage';
import { ChangePasswordPage } from './pages/ChangePasswordPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { AppShell } from './components/layout/AppShell';
import { NavigationItem } from './components/layout/Sidebar';
import { DashboardPage } from './pages/DashboardPage';
import { MyProfilePage } from './pages/MyProfilePage';
import { EmployeesPage } from './pages/EmployeesPage';
import { EmployeeDetailsPage } from './pages/EmployeeDetailsPage';
import { TeamPage } from './pages/TeamPage';
import { MyAttendancePage, MyAttendanceTab } from './pages/MyAttendancePage';
import { TeamAttendancePage } from './pages/TeamAttendancePage';
import { AttendanceAdminPage, AdminAttendanceTab } from './pages/AttendanceAdminPage';
import { LeavePage, LeavePageTab } from './pages/LeavePage';
import { ProjectsPage } from './pages/ProjectsPage';
import { ProjectDetailsPage } from './pages/ProjectDetailsPage';
import { TasksPage } from './pages/TasksPage';
import { ChatPage } from './pages/ChatPage';
import { NotificationsPage } from './pages/NotificationsPage';
import { ActivityPage } from './pages/ActivityPage';
import { InviteAcceptancePage } from './pages/InviteAcceptancePage';
import { CreateProjectModal } from './components/projects/CreateProjectModal';
import { ToastContainer, ToastItem } from './components/ui/Toast';
import { Spinner } from './components/ui/Spinner';
import { Layers, WifiOff } from 'lucide-react';
import { notificationApi } from './lib/notificationApi';
import { NotificationResponse } from './types/notification';
import { connectSocket, disconnectSocket, subscribeToNotification } from './lib/socket';
import { getToken } from './lib/api';

function AppContent() {
  const { user, isLoading, isAuthenticated, logout, networkError } = useAuth();
  const { currentPath, navigate } = useRouter();

  const [searchQuery, setSearchQuery] = useState('');
  const [notifications, setNotifications] = useState<NotificationResponse[]>([]);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [isNewProjectModalOpen, setIsNewProjectModalOpen] = useState(false);

  const triggerToast = (
    type: 'success' | 'info' | 'warning' | 'error',
    title: string,
    message?: string
  ) => {
    const id = Date.now().toString() + Math.random().toString().substring(2, 6);
    setToasts((prev) => [...prev, { id, type, title, message }]);
  };

  const handleDismissToast = (id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  };

  // Socket.IO Real-Time Connection Lifecycle (blocked until password change is completed)
  useEffect(() => {
    if (isAuthenticated && user && !user.mustChangePassword) {
      const token = getToken();
      if (token) {
        connectSocket(token);

        const unsub = subscribeToNotification((incoming) => {
          setNotifications((prev) => {
            if (prev.some((n) => n._id === incoming._id)) return prev;
            return [incoming, ...prev];
          });
          triggerToast('info', incoming.title, incoming.body);
        });

        return () => {
          unsub();
        };
      }
    } else {
      disconnectSocket();
      setNotifications([]);
    }
  }, [isAuthenticated, user]);

  // Initial Notifications Load from MongoDB (blocked until password change is completed)
  useEffect(() => {
    if (!isAuthenticated || !user || user.mustChangePassword) return;
    let isMounted = true;
    async function loadInitialNotifications() {
      try {
        const data = await notificationApi.getNotifications({ limit: 20 });
        if (isMounted) {
          setNotifications(data.notifications);
        }
      } catch (err) {
        console.error('Failed to load initial notifications:', err);
      }
    }
    loadInitialNotifications();
    return () => {
      isMounted = false;
    };
  }, [isAuthenticated, user]);

  const pathnameOnly = currentPath.split('?')[0] || '/';
  const rawSearch = currentPath.includes('?') ? currentPath.split('?')[1] : window.location.search;
  const queryParams = new URLSearchParams(rawSearch);

  // Route Synchronization & Protection
  useEffect(() => {
    if (isLoading) return;

    if (!isAuthenticated) {
      if (pathnameOnly.startsWith('/invite') || pathnameOnly.startsWith('/invitations/accept')) {
        const params = new URLSearchParams(rawSearch);
        const inviteToken = params.get('token');
        if (inviteToken) {
          sessionStorage.setItem('workspace_pending_invite_token', inviteToken);
        }
        navigate('/login', { replace: true });
      } else if (pathnameOnly === '/register') {
        navigate('/login', { replace: true });
      }
    } else if (user?.mustChangePassword) {
      // Mandatory first-login password change gate
      if (pathnameOnly !== '/change-password') {
        navigate('/change-password', { replace: true });
      }
    } else {
      if (
        pathnameOnly === '/login' ||
        pathnameOnly === '/register' ||
        pathnameOnly === '/change-password' ||
        pathnameOnly === '/'
      ) {
        const pendingToken = sessionStorage.getItem('workspace_pending_invite_token');
        if (pendingToken) {
          navigate(`/invite?token=${pendingToken}`, { replace: true });
        } else {
          navigate('/dashboard', { replace: true });
        }
      }
    }
  }, [isLoading, isAuthenticated, user, pathnameOnly, rawSearch, navigate]);

  const getActiveNavFromPath = (path: string): NavigationItem => {
    if (path.startsWith('/profile')) return 'profile';
    if (path.startsWith('/employees')) return 'employees';
    if (path.startsWith('/team-attendance')) return 'team-attendance';
    if (path.startsWith('/my-attendance')) {
      const tab = queryParams.get('tab');
      if (tab === 'history') return 'my-attendance-history';
      if (tab === 'corrections') return 'my-corrections';
      return 'my-attendance';
    }
    if (path.startsWith('/attendance')) {
      const tab = queryParams.get('tab');
      if (tab === 'records') return 'attendance-records';
      if (tab === 'corrections') return 'attendance-corrections';
      if (tab === 'reports') return 'attendance-reports';
      if (tab === 'settings') return 'attendance-settings';
      if (tab === 'holidays') return 'attendance-holidays';
      return 'attendance-dashboard';
    }
    if (path.startsWith('/leave')) {
      const tab = queryParams.get('tab');
      if (
        tab === 'manage-leave' &&
        (user?.globalRole === 'ADMIN' || user?.globalRole === 'HR_MANAGER')
      ) {
        return 'leave-management';
      }
      if (tab === 'team-leave' && user?.globalRole === 'MANAGER') {
        return 'leave-team';
      }
      return user?.globalRole === 'ADMIN' ? 'leave-management' : 'leave-my';
    }
    if (path.startsWith('/team')) return 'team';
    if (path.startsWith('/projects') || path.startsWith('/invite')) {
      return 'projects';
    }
    if (path.startsWith('/tasks')) return 'tasks';
    if (path.startsWith('/chat')) return 'chat';
    if (path.startsWith('/notifications')) return 'notifications';
    if (path.startsWith('/activity')) return 'activity';
    return 'dashboard';
  };

  const activeNav = getActiveNavFromPath(pathnameOnly);

  const handleSelectNav = (item: NavigationItem) => {
    switch (item) {
      case 'attendance-dashboard':
        navigate('/attendance');
        return;
      case 'attendance-records':
        navigate('/attendance?tab=records');
        return;
      case 'attendance-corrections':
        navigate('/attendance?tab=corrections');
        return;
      case 'attendance-reports':
        navigate('/attendance?tab=reports');
        return;
      case 'attendance-settings':
        navigate('/attendance?tab=settings');
        return;
      case 'attendance-holidays':
        navigate('/attendance?tab=holidays');
        return;
      case 'my-attendance':
        navigate('/my-attendance');
        return;
      case 'my-attendance-history':
        navigate('/my-attendance?tab=history');
        return;
      case 'my-corrections':
        navigate('/my-attendance?tab=corrections');
        return;
      case 'leave-management':
        navigate('/leave?tab=manage-leave');
        return;
      case 'leave-team':
        navigate('/leave?tab=team-leave');
        return;
      case 'leave-my':
        navigate('/leave?tab=my-leave');
        return;
      default: {
        const targetRoute: AppRoute = `/${item}` as AppRoute;
        navigate(targetRoute);
      }
    }
  };

  const isProjectDetailsRoute = pathnameOnly.startsWith('/projects/') && pathnameOnly.length > 10;
  const currentProjectId = isProjectDetailsRoute
    ? pathnameOnly.replace('/projects/', '').split('/')[0]
    : null;
  const isEmployeeDetailsRoute = pathnameOnly.startsWith('/employees/') && pathnameOnly.length > 11;
  const currentEmployeeId = isEmployeeDetailsRoute
    ? pathnameOnly.replace('/employees/', '').split('/')[0]
    : null;
  const currentTaskId = queryParams.get('taskId');
  const rawTabParam = queryParams.get('tab')?.toUpperCase();
  const currentTab: 'OVERVIEW' | 'KANBAN' | 'MEMBERS' | 'REQUESTS' =
    rawTabParam === 'KANBAN' || rawTabParam === 'MEMBERS' || rawTabParam === 'REQUESTS'
      ? rawTabParam
      : currentTaskId
      ? 'KANBAN'
      : pathnameOnly.endsWith('/join-requests')
      ? 'REQUESTS'
      : 'OVERVIEW';
  const isInviteRoute =
    pathnameOnly === '/invite' || pathnameOnly.startsWith('/invitations/accept');

  const isEmployeesAllowed =
    user?.globalRole === 'ADMIN' ||
    user?.globalRole === 'HR_MANAGER' ||
    user?.globalRole === 'MANAGER';
  const isTeamAllowed =
    user?.globalRole === 'MANAGER' || user?.globalRole === 'ADMIN';
  const isAdminAttendanceAllowed =
    user?.globalRole === 'ADMIN' || user?.globalRole === 'HR_MANAGER';
  const isTeamAttendanceAllowed =
    user?.globalRole === 'MANAGER' || user?.globalRole === 'ADMIN';
  const isMyAttendanceAllowed =
    user?.globalRole === 'EMPLOYEE' ||
    user?.globalRole === 'MANAGER' ||
    user?.globalRole === 'HR_MANAGER';

  const isKnownRoute =
    isInviteRoute ||
    (isProjectDetailsRoute && !!currentProjectId && user?.globalRole !== 'HR_MANAGER') ||
    (isEmployeeDetailsRoute && !!currentEmployeeId) ||
    pathnameOnly === '/dashboard' ||
    pathnameOnly === '/profile' ||
    (pathnameOnly === '/employees' && isEmployeesAllowed) ||
    (pathnameOnly === '/team' && isTeamAllowed) ||
    (pathnameOnly === '/attendance' && isAdminAttendanceAllowed) ||
    (pathnameOnly === '/team-attendance' && isTeamAttendanceAllowed) ||
    (pathnameOnly === '/my-attendance' && isMyAttendanceAllowed) ||
    pathnameOnly === '/leave' ||
    (pathnameOnly === '/projects' && user?.globalRole !== 'HR_MANAGER') ||
    (pathnameOnly === '/tasks' && user?.globalRole !== 'HR_MANAGER') ||
    (pathnameOnly === '/chat' && user?.globalRole !== 'HR_MANAGER') ||
    pathnameOnly === '/notifications' ||
    (pathnameOnly === '/activity' && user?.globalRole !== 'HR_MANAGER');

  // 1. Loading State
  if (isLoading) {
    return (
      <div className="min-h-screen w-full flex flex-col items-center justify-center bg-slate-50 font-sans">
        <div className="w-12 h-12 rounded-2xl bg-gradient-to-tr from-primary to-indigo-500 flex items-center justify-center text-white shadow-lg shadow-primary/30 animate-pulse mb-4">
          <Layers className="w-6 h-6" />
        </div>
        <div className="flex items-center gap-2.5 text-sm font-semibold text-slate-700">
          <Spinner size="sm" />
          <span>Verifying authentication session...</span>
        </div>
        <span className="text-xs text-slate-400 mt-1">Connecting to WorkSpace Express API</span>
      </div>
    );
  }

  // 2. Unauthenticated State
  if (!isAuthenticated || !user) {
    if (currentPath === '/') {
      return (
        <>
          <ToastContainer toasts={toasts} onDismiss={handleDismissToast} />
          <LandingPage />
        </>
      );
    }
    if (currentPath === '/login' || currentPath === '/register') {
      return (
        <>
          <ToastContainer toasts={toasts} onDismiss={handleDismissToast} />
          <LoginPage onTriggerToast={triggerToast} onClearToasts={() => setToasts([])} />
        </>
      );
    }
    return (
      <>
        <ToastContainer toasts={toasts} onDismiss={handleDismissToast} />
        <NotFoundPage standalone />
      </>
    );
  }

  // 3. Mandatory Password Change Gate
  if (user.mustChangePassword) {
    return (
      <>
        <ToastContainer toasts={toasts} onDismiss={handleDismissToast} />
        <ChangePasswordPage onTriggerToast={triggerToast} />
      </>
    );
  }

  // 4. Authenticated State: Handlers
  const handleMarkNotificationRead = async (id: string) => {
    try {
      await notificationApi.markAsRead(id);
      setNotifications((prev) =>
        prev.map((notif) => (notif._id === id ? { ...notif, isRead: true } : notif))
      );
    } catch (err) {
      console.error('Failed to mark notification read:', err);
    }
  };

  const handleMarkAllNotificationsRead = async () => {
    try {
      await notificationApi.markAllAsRead();
      setNotifications((prev) => prev.map((notif) => ({ ...notif, isRead: true })));
      triggerToast('success', 'Notifications Cleared', 'All active alerts marked as read.');
    } catch (err) {
      console.error('Failed to mark all notifications read:', err);
    }
  };

  const handleNavigateToLink = (link: string) => {
    if (!link) return;
    if (link.startsWith('/invitations/accept')) {
      navigate(`/invite${link.slice('/invitations/accept'.length)}` as AppRoute);
      return;
    }
    if (link.includes('/join-requests')) {
      const projPart = link.replace('/projects/', '').split('/')[0];
      navigate(`/projects/${projPart}?tab=REQUESTS` as AppRoute);
      return;
    }
    if (link.includes('/tasks/')) {
      const parts = link.split('/tasks/');
      const projPart = parts[0].replace('/projects/', '');
      const taskPart = parts[1];
      navigate(`/tasks?projectId=${projPart}&taskId=${taskPart}`);
      return;
    }
    navigate(link as AppRoute);
  };

  const handleOpenNewProject = () => {
    if (user.globalRole !== 'ADMIN') {
      triggerToast(
        'warning',
        'Administrator Permission Required',
        'Only Organization Administrators can create new project workstreams.'
      );
      return;
    }
    setIsNewProjectModalOpen(true);
  };

  return (
    <>
      <ToastContainer toasts={toasts} onDismiss={handleDismissToast} />

      {networkError && (
        <div className="bg-amber-500 text-white text-xs px-4 py-2 flex items-center justify-center gap-2 select-none shadow-sm z-50">
          <WifiOff className="w-4 h-4 shrink-0" />
          <span>
            <strong>Connection Warning:</strong> Backend server unreachable. Check that the Express server is running on port 5000.
          </span>
        </div>
      )}

      <AppShell
        activeNav={activeNav}
        onSelectNav={handleSelectNav}
        onOpenNewProjectModal={handleOpenNewProject}
        currentUser={user}
        onLogout={() => {
          disconnectSocket();
          logout();
          setNotifications([]);
          setSearchQuery('');
          setIsNewProjectModalOpen(false);
          triggerToast('info', 'Signed Out', 'Your session has been securely ended.');
          navigate('/login', { replace: true });
        }}
        notifications={notifications}
        onMarkNotificationRead={handleMarkNotificationRead}
        onMarkAllNotificationsRead={handleMarkAllNotificationsRead}
        onNavigateToLink={handleNavigateToLink}
        onViewAllNotifications={() => navigate('/notifications')}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        onTriggerToast={triggerToast}
      >
        {!isKnownRoute ? (
          <NotFoundPage />
        ) : isInviteRoute ? (
          <InviteAcceptancePage
            currentUser={user}
            onNavigateToProject={(projId) => navigate(`/projects/${projId}`)}
            onNavigateToProjects={() => navigate('/projects')}
            onTriggerToast={triggerToast}
          />
        ) : isProjectDetailsRoute && currentProjectId ? (
          <ProjectDetailsPage
            projectId={currentProjectId}
            currentUser={user}
            initialTab={currentTab}
            initialTaskId={currentTaskId}
            onBackToProjects={() => navigate('/projects')}
            onNavigateToChat={(projId) => navigate(`/chat?projectId=${projId}`)}
            onTriggerToast={triggerToast}
          />
        ) : isEmployeeDetailsRoute && currentEmployeeId ? (
          <EmployeeDetailsPage
            employeeId={currentEmployeeId}
            currentUser={user}
            onBack={() => {
              if (isEmployeesAllowed) {
                navigate('/employees');
              } else if (isTeamAllowed) {
                navigate('/team');
              } else {
                navigate('/dashboard');
              }
            }}
            onNavigateToEmployee={(empId) => navigate(`/employees/${empId}`)}
            onNavigateToProject={(projId) => navigate(`/projects/${projId}`)}
            onNavigateToMyProfile={() => navigate('/profile')}
            onTriggerToast={triggerToast}
          />
        ) : activeNav === 'profile' ? (
          <MyProfilePage
            onNavigateToProject={(projId) => navigate(`/projects/${projId}`)}
            onTriggerToast={triggerToast}
          />
        ) : activeNav === 'employees' && isEmployeesAllowed ? (
          <EmployeesPage
            currentUser={user}
            onSelectEmployee={(empId) => navigate(`/employees/${empId}`)}
            onTriggerToast={triggerToast}
          />
        ) : activeNav === 'team' && isTeamAllowed ? (
          <TeamPage onSelectEmployee={(empId) => navigate(`/employees/${empId}`)} />
        ) : pathnameOnly === '/attendance' && isAdminAttendanceAllowed ? (
          <AttendanceAdminPage
            initialTab={(queryParams.get('tab') as AdminAttendanceTab) || 'overview'}
            onTabChange={(tab) =>
              navigate(tab === 'overview' ? '/attendance' : `/attendance?tab=${tab}`)
            }
            onTriggerToast={triggerToast}
          />
        ) : pathnameOnly === '/team-attendance' && isTeamAttendanceAllowed ? (
          <TeamAttendancePage />
        ) : pathnameOnly === '/my-attendance' && isMyAttendanceAllowed ? (
          <MyAttendancePage
            initialTab={(queryParams.get('tab') as MyAttendanceTab) || 'today'}
            onTabChange={(tab) =>
              navigate(tab === 'today' ? '/my-attendance' : `/my-attendance?tab=${tab}`)
            }
            onTriggerToast={triggerToast}
          />
        ) : pathnameOnly === '/leave' ? (
          <LeavePage
            initialTab={(queryParams.get('tab') as LeavePageTab) || undefined}
            onTabChange={(tab) => navigate(`/leave?tab=${tab}`)}
            onTriggerToast={triggerToast}
          />
        ) : activeNav === 'projects' ? (
          <ProjectsPage
            currentUser={user}
            onOpenNewProjectModal={handleOpenNewProject}
            onSelectProject={(projId) => navigate(`/projects/${projId}`)}
            onTriggerToast={triggerToast}
          />
        ) : activeNav === 'dashboard' ? (
          <DashboardPage
            currentUser={user}
            searchQuery={searchQuery}
            onClearSearch={() => setSearchQuery('')}
            onNavigateToProjects={() => handleSelectNav('projects')}
            onNavigateToTasks={() => handleSelectNav('tasks')}
            onNavigateToActivity={() => handleSelectNav('activity')}
            onNavigateToEmployees={() => handleSelectNav('employees')}
            onNavigateToTeam={() => handleSelectNav('team')}
            onNavigateToLeave={() => handleSelectNav(user.globalRole === 'ADMIN' ? 'leave-management' : 'leave-my')}
            onNavigateToProject={(projId) => navigate(`/projects/${projId}`)}
            onNavigateToTask={(projId, taskId) =>
              navigate(`/projects/${projId}?tab=kanban&taskId=${taskId}`)
            }
            onOpenNewProjectModal={handleOpenNewProject}
            onTriggerToast={triggerToast}
          />
        ) : activeNav === 'tasks' ? (
          <TasksPage
            currentUser={user}
            initialProjectId={queryParams.get('projectId')}
            initialTaskId={queryParams.get('taskId')}
            onNavigateToProjects={() => navigate('/projects')}
            onTriggerToast={triggerToast}
          />
        ) : activeNav === 'chat' ? (
          <ChatPage
            currentUser={user}
            initialProjectId={queryParams.get('projectId')}
            onNavigateToProject={(projId) => navigate(`/projects/${projId}`)}
            onTriggerToast={triggerToast}
          />
        ) : activeNav === 'notifications' ? (
          <NotificationsPage
            onNavigateToLink={handleNavigateToLink}
            onTriggerToast={triggerToast}
            onUnreadCountChange={() => {
              notificationApi
                .getNotifications({ limit: 20 })
                .then((d) => setNotifications(d.notifications))
                .catch(() => {});
            }}
          />
        ) : activeNav === 'activity' ? (
          <ActivityPage
            initialProjectId={queryParams.get('projectId')}
            onTriggerToast={triggerToast}
          />
        ) : null}
      </AppShell>

      {user.globalRole === 'ADMIN' && (
        <CreateProjectModal
          isOpen={isNewProjectModalOpen}
          onClose={() => setIsNewProjectModalOpen(false)}
          onProjectCreated={(created) => {
            navigate(`/projects/${created._id}`);
          }}
          onTriggerToast={triggerToast}
        />
      )}
    </>
  );
}

export function App() {
  return (
    <RouterProvider>
      <AuthProvider>
        <AppContent />
      </AuthProvider>
    </RouterProvider>
  );
}

export default App;

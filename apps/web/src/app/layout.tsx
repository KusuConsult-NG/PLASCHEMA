"use client";
import './globals.css';
import { OfficerPhone } from '@/components/OfficerPhone';
import React, { useEffect, useState, useRef } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  Home,
  BarChart3,
  MessageCircle,
  Users,
  BookOpen,
  Settings,
  Building2,
  LogOut,
  Calendar,
  PhoneCall,
  ChevronRight,
  Bell,
  Menu,
  X,
  Sun,
  Moon,
  Landmark,
  Flag,
  Bot,
  Activity,
  Headphones,
  Megaphone,
  Phone,
  Plus,
  CreditCard,
  UserCheck,
  Globe,
  ShieldCheck,
} from 'lucide-react';
import { io } from 'socket.io-client';

import { API_URL, clearSession, refreshSession } from '@/lib/api';
import { ToastProvider } from '@/components/ui/Toast';
import { canView, defaultHome, SCREENS, storedRole, type Role } from '@/lib/roles';
import { AGENCY_FULL_NAME, AGENCY_SHORT_NAME, HELPLINE_NAME } from '@/lib/brand';

/**
 * Routes reachable without a session.
 */
const PUBLIC_ROUTES = [
  '/login',
  '/register',
  '/forgot-password',
  '/reset-password',
  '/verify-email',
  '/setup-account',
  '/selfie',
  '/portal',
];

export default function RootLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [mounted, setMounted] = useState(false);
  // Clinical & calm: light-first by default; respects saved preference.
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [user, setUser] = useState<{
    fullName?: string;
    email?: string;
    role?: string;
    organizationName?: string;
    isPlatformAdmin?: boolean;
    logoUrl?: string;
  } | null>(null);
  const role: Role | undefined = (user?.role as Role | undefined) ?? storedRole();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [notifications, setNotifications] = useState<any[]>([]);
  const [showNotifications, setShowNotifications] = useState(false);
  const didRedirect = useRef(false);

  const unreadCount = notifications.filter(n => !n.read).length;

  useEffect(() => {
    const savedTheme = localStorage.getItem('ace_theme') as 'light' | 'dark' | null;
    if (savedTheme === 'light' || savedTheme === 'dark') {
      setTheme(savedTheme);
    }
  }, []);

  const toggleTheme = () => {
    const nextTheme = theme === 'dark' ? 'light' : 'dark';
    setTheme(nextTheme);
    localStorage.setItem('ace_theme', nextTheme);
  };

  useEffect(() => {
    const token = localStorage.getItem('ace_token');
    const r = storedRole();
    // Only agency staff (OWNER/ADMIN/AGENT) connect to the live call/ticket feed.
    if (!token || r === 'PROVIDER' || r === 'VIEWER') return;

    const socket = io(`${API_URL}/events`, {
      auth: { token },
      transports: ['websocket', 'polling'],
    });

    const push = (type: string, text: string) => {
      setNotifications(prev => [
        { type, text, timestamp: new Date().toISOString(), read: false },
        ...prev,
      ].slice(0, 20));
    };

    socket.on('new_message_received', (data: any) =>
      push('message', data?.message?.content ? `New message: ${String(data.message.content).slice(0, 60)}` : 'New message received'));
    socket.on('call_status_updated', (data: any) =>
      push('call', `Call ${data?.status ?? 'updated'}`));
    socket.on('conversation_takeover_updated', () =>
      push('handoff', 'A conversation was handed to an officer'));
    socket.on('new_ticket', (data: any) =>
      push('ticket', data?.subject ? `New complaint: ${data.subject}` : 'New complaint logged'));
    socket.on('new_lead', () => push('lead', 'New enrollee enquiry captured'));
    socket.on('unauthorized', () => socket.disconnect());

    return () => { socket.disconnect(); };
  }, []);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    const readUser = () => {
      try {
        const stored = localStorage.getItem('ace_user');
        setUser(stored ? JSON.parse(stored) : null);
      } catch {
        setUser(null);
      }
    };

    readUser();
    window.addEventListener('storage', readUser);
    return () => window.removeEventListener('storage', readUser);
  }, [pathname]);

  useEffect(() => {
    const checkAuth = async () => {
      const token = localStorage.getItem('ace_token');
      const refreshToken = localStorage.getItem('ace_refresh_token');
      const isPublic = PUBLIC_ROUTES.some(r => pathname === r || pathname.startsWith(r + '/'));

      if (!token && !isPublic) {
        if (refreshToken) {
          const refreshed = await refreshSession();
          if (refreshed) return;
        }
        if (!didRedirect.current) {
          didRedirect.current = true;
          router.replace('/login');
        }
      } else if (token && pathname === '/login') {
        router.replace(defaultHome(storedRole()));
      } else if (token && !isPublic) {
        const currentRole = storedRole();
        if (currentRole && !canView(pathname, currentRole)) {
          router.replace(defaultHome(currentRole));
        }
      }
    };

    checkAuth();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);

  const handleLogout = async () => {
    const token = localStorage.getItem('ace_token');
    if (token) {
      try {
        await fetch(`${API_URL}/api/auth/logout`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        });
      } catch {
        // Network failure must not trap the user in a signed-in UI.
      }
    }
    clearSession();
    router.replace('/login');
  };

  const isAuthPage = PUBLIC_ROUTES.some(r => pathname === r || pathname?.startsWith(r + '/'));

  const initials = user?.fullName
    ? user.fullName.split(' ').map((n: string) => n[0]).join('').slice(0, 2).toUpperCase()
    : 'PL';

  const currentScreenLabel =
    SCREENS[pathname]?.label ??
    (pathname === '/platform'
      ? 'Platform Console'
      : pathname === '/'
        ? 'Overview'
        : pathname.slice(1).replace(/-/g, ' '));

  return (
    <html lang="en" className={theme}>
      <head>
        <title>{HELPLINE_NAME}</title>
        <meta
          name="description"
          content={`The ${HELPLINE_NAME} console for the ${AGENCY_FULL_NAME}: enrollee calls, WhatsApp chats, complaints, callbacks and reporting.`}
        />
        {/* No webfont is fetched from a CDN — keeps offline/low-bandwidth Nigerian offices fast and private. */}
      </head>
      <body className="min-h-screen flex flex-col antialiased bg-paper-100 text-[#0e2a2d] dark:bg-surface-canvas dark:text-[#f1f7f6] transition-colors duration-200">
        <ToastProvider>
          {!mounted ? (
            <div className="flex min-h-screen items-center justify-center bg-paper-100 dark:bg-surface-canvas">
              <div className="flex flex-col items-center gap-4">
                <div className="w-12 h-12 rounded-2xl flex items-center justify-center shadow-lg bg-coral-500 animate-pulse">
                  <Plus className="w-6 h-6 text-white stroke-[2.8]" />
                </div>
                <div className="w-6 h-6 rounded-full border-2 border-brand-600 dark:border-brand-400 border-t-transparent animate-spin" />
              </div>
            </div>
          ) : isAuthPage ? (
            <div className="w-full min-h-screen flex flex-col">
              {children}
            </div>
          ) : (
            <div className="flex h-screen overflow-hidden relative bg-paper-100 dark:bg-surface-canvas">
              {(role === 'OWNER' || role === 'ADMIN' || role === 'AGENT') && <OfficerPhone />}

              {/* Sidebar Mobile Overlay */}
              {sidebarOpen && (
                <div
                  className="fixed inset-0 bg-[#082c2e]/60 backdrop-blur-sm z-40 md:hidden"
                  onClick={() => setSidebarOpen(false)}
                />
              )}

              {/* Clinical Deep-Teal Sidebar */}
              <aside
                className={`fixed md:relative z-50 w-[256px] h-full flex-shrink-0 flex flex-col justify-between bg-brand-950 text-[#dcebe8] transition-transform duration-300 ${
                  sidebarOpen ? 'translate-x-0' : '-translate-x-full'
                } md:translate-x-0`}
                style={{
                  backgroundImage:
                    'radial-gradient(circle at 120% -10%, rgba(238,116,87,0.20), transparent 45%), radial-gradient(circle at -30% 110%, rgba(28,149,139,0.32), transparent 50%)',
                }}
              >
                <button
                  className="md:hidden absolute top-4 right-4 text-[#cfe3df] hover:text-white z-50 p-1.5 rounded-lg hover:bg-white/10"
                  onClick={() => setSidebarOpen(false)}
                  aria-label="Close navigation"
                >
                  <X className="w-5 h-5" />
                </button>

                <div className="flex flex-col h-full">
                  {/* Brand Header */}
                  <div className="flex items-center gap-3 px-5 pt-5 pb-4">
                    <div className="w-10 h-10 rounded-2xl flex items-center justify-center bg-coral-500 shadow-md shrink-0">
                      {user?.logoUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={user.logoUrl} alt="" className="w-6 h-6 object-contain" />
                      ) : (
                        <Plus className="w-5 h-5 text-white stroke-[2.8]" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1 leading-tight">
                      <h1 className="font-semibold text-[15px] tracking-wide text-white truncate">
                        {AGENCY_SHORT_NAME}
                      </h1>
                      <p className="text-[11.5px] text-[#99c2bc] truncate mt-0.5">
                        Helpline Console
                      </p>
                    </div>
                  </div>

                  {/* Role-aware Navigation */}
                  <nav className="flex-1 px-3 py-2 overflow-y-auto space-y-0.5">
                    {(() => {
                      const link = (href: string, icon: React.ReactNode, label: string) =>
                        canView(href, role) ? (
                          <SidebarLink
                            key={href}
                            href={href}
                            icon={icon}
                            label={label}
                            pathname={pathname}
                            onClick={() => setSidebarOpen(false)}
                          />
                        ) : null;

                      const section = (title: string, links: React.ReactNode[]) =>
                        links.some(Boolean) ? (
                          <div key={title} className="pt-3 first:pt-1">
                            <p className="text-[10.5px] font-semibold uppercase tracking-[0.16em] text-[#8eb8b2] px-3 pb-1.5">
                              {title}
                            </p>
                            <div className="space-y-0.5">{links}</div>
                          </div>
                        ) : null;

                      return (
                        <>
                          {section('Today', [
                            link('/', <Home className="w-4 h-4" />, 'Overview'),
                            link('/conversations', <MessageCircle className="w-4 h-4" />, 'Live Conversations'),
                            link('/agent-console', <Headphones className="w-4 h-4" />, 'Officer Desk'),
                            link('/callbacks', <Phone className="w-4 h-4" />, 'Callbacks'),
                          ])}

                          {section('Enrollees', [
                            link('/crm', <Users className="w-4 h-4" />, 'Enrollees'),
                            link('/enrolments', <UserCheck className="w-4 h-4" />, 'Enrolments & Renewals'),
                            link('/payments', <CreditCard className="w-4 h-4" />, 'Payments & Revenue'),
                            link('/scheduling', <Calendar className="w-4 h-4" />, 'Enrolment Appointments'),
                            link('/cases', <Flag className="w-4 h-4" />, 'Complaints & Cases'),
                            link('/broadcasts', <Megaphone className="w-4 h-4" />, 'Enrollee Notices'),
                          ])}

                          {section('Network', [
                            link('/services', <Building2 className="w-4 h-4" />, 'Facilities Directory'),
                            link('/provider-portal', <ShieldCheck className="w-4 h-4" />, 'Provider Verification'),
                            (role === 'OWNER' || role === 'ADMIN') ? (
                              <SidebarLink
                                key="/portal"
                                href="/portal"
                                icon={<Globe className="w-4 h-4" />}
                                label="Citizen Self-Service"
                                pathname={pathname}
                                onClick={() => setSidebarOpen(false)}
                              />
                            ) : null,
                          ])}

                          {section('Assistant', [
                            link('/knowledge', <BookOpen className="w-4 h-4" />, 'Knowledge Base'),
                            link('/analytics', <BarChart3 className="w-4 h-4" />, 'Insights'),
                          ])}

                          {user?.isPlatformAdmin && (
                            <div className="pt-3">
                              <p className="text-[10.5px] font-semibold uppercase tracking-[0.16em] text-[#8eb8b2] px-3 pb-1.5">
                                Platform
                              </p>
                              <SidebarLink
                                href="/platform"
                                icon={<Landmark className="w-4 h-4" />}
                                label="Platform Console"
                                pathname={pathname}
                                onClick={() => setSidebarOpen(false)}
                              />
                            </div>
                          )}

                          {section('Administration', [
                            link('/telephony', <PhoneCall className="w-4 h-4" />, 'Telephone Service'),
                            link('/agent-provisioning', <Bot className="w-4 h-4" />, 'Agent Provisioning'),
                            link('/settings', <Settings className="w-4 h-4" />, 'Settings'),
                            link('/system-health', <Activity className="w-4 h-4" />, 'System Health'),
                          ])}
                        </>
                      );
                    })()}
                  </nav>

                  {/* User Footer */}
                  <div className="p-3">
                    <div className="rounded-2xl p-3 bg-white/[0.06] border border-white/[0.08]">
                      <div className="flex items-center gap-3">
                        <div className="w-9 h-9 rounded-full bg-brand-200 text-brand-900 font-bold flex items-center justify-center text-xs shrink-0">
                          {initials}
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-[13px] font-semibold text-white truncate">
                            {user?.fullName || 'Staff Member'}
                          </p>
                          <p className="text-[11px] text-[#99c2bc] truncate">
                            {user?.role ? user.role.charAt(0) + user.role.slice(1).toLowerCase() : 'Administrator'}
                          </p>
                        </div>
                        <button
                          onClick={handleLogout}
                          title="Sign out"
                          aria-label="Sign out"
                          className="p-1.5 rounded-lg text-[#b9d3cf] hover:text-white hover:bg-white/10 transition-colors shrink-0"
                        >
                          <LogOut className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </aside>

              {/* Main Workspace */}
              <div className="flex-1 flex flex-col min-w-0 overflow-hidden relative">
                {/* Top Bar */}
                <header className="h-16 flex-shrink-0 flex items-center justify-between px-5 md:px-8 border-b border-paper-300 dark:border-surface-border bg-paper-100/90 dark:bg-surface-canvas/90 backdrop-blur-md z-20">
                  <div className="flex items-center gap-2.5 text-sm min-w-0">
                    <button
                      className="md:hidden mr-1 p-2 rounded-xl bg-brand-900 text-white hover:bg-brand-800"
                      onClick={() => setSidebarOpen(true)}
                      aria-label="Open navigation"
                    >
                      <Menu className="w-4 h-4" />
                    </button>
                    <span className="font-semibold text-brand-700 dark:text-brand-300 truncate max-w-[12rem] hidden sm:inline">
                      {user?.organizationName || HELPLINE_NAME}
                    </span>
                    <ChevronRight className="w-3.5 h-3.5 text-[#556b6d] dark:text-[#8fb5b0] hidden sm:inline shrink-0" />
                    <span className="font-semibold text-[#0e2a2d] dark:text-white truncate">
                      {currentScreenLabel}
                    </span>
                  </div>

                  <div className="flex items-center gap-2.5">
                    {/* Theme Toggle */}
                    <button
                      onClick={toggleTheme}
                      className="px-3 py-2 rounded-xl border border-paper-300 dark:border-surface-border bg-white dark:bg-surface-card text-[#0e2a2d] dark:text-[#dcebe8] hover:border-brand-300 dark:hover:border-brand-600 transition-colors flex items-center gap-2 text-xs font-semibold"
                      title={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
                    >
                      {theme === 'dark' ? (
                        <>
                          <Sun className="w-3.5 h-3.5 text-brand-300" />
                          <span className="hidden sm:inline">Light</span>
                        </>
                      ) : (
                        <>
                          <Moon className="w-3.5 h-3.5 text-brand-700" />
                          <span className="hidden sm:inline">Dark</span>
                        </>
                      )}
                    </button>

                    {/* Notifications Bell */}
                    <div className="relative">
                      <button
                        className="relative p-2 rounded-xl border border-paper-300 dark:border-surface-border bg-white dark:bg-surface-card text-[#0e2a2d] dark:text-[#dcebe8] hover:border-brand-300 dark:hover:border-brand-600 transition-colors"
                        onClick={() => setShowNotifications(!showNotifications)}
                        aria-label="Notifications"
                      >
                        <Bell className="w-4 h-4" />
                        {unreadCount > 0 && (
                          <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-coral-600 text-white text-[10px] font-bold flex items-center justify-center">
                            {unreadCount}
                          </span>
                        )}
                      </button>
                      {showNotifications && (
                        <div className="absolute right-0 mt-2 w-80 border border-paper-300 dark:border-surface-border rounded-2xl shadow-xl z-50 bg-white dark:bg-surface-card text-[#0e2a2d] dark:text-white overflow-hidden">
                          <div className="p-4 border-b border-paper-200 dark:border-surface-border flex justify-between items-center">
                            <span className="text-sm font-bold">Notifications</span>
                            <button
                              onClick={() => setNotifications(prev => prev.map(n => ({ ...n, read: true })))}
                              className="text-xs text-brand-700 dark:text-brand-300 hover:underline font-semibold"
                            >
                              Mark all read
                            </button>
                          </div>
                          <div className="max-h-72 overflow-y-auto">
                            {notifications.length === 0 ? (
                              <div className="p-6 text-sm text-[#556b6d] dark:text-[#94b3b0] text-center">
                                No new notifications
                              </div>
                            ) : (
                              notifications.map((n, i) => (
                                <div
                                  key={i}
                                  className="p-3.5 border-b border-paper-200 dark:border-surface-border/60 flex items-start gap-3 hover:bg-paper-50 dark:hover:bg-surface-raised"
                                >
                                  <div
                                    className="w-2 h-2 mt-1.5 rounded-full bg-coral-600 flex-shrink-0"
                                    style={{ opacity: n.read ? 0.3 : 1 }}
                                  />
                                  <div>
                                    <div className="text-xs font-medium">{n.text}</div>
                                    <div className="text-[11px] text-[#556b6d] dark:text-[#94b3b0] mt-1">
                                      {new Date(n.timestamp).toLocaleTimeString()}
                                    </div>
                                  </div>
                                </div>
                              ))
                            )}
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Avatar */}
                    <div className="w-9 h-9 rounded-full bg-brand-700 text-white font-bold flex items-center justify-center text-xs shadow-sm">
                      {initials}
                    </div>
                  </div>
                </header>

                <main className="flex-1 overflow-y-auto px-5 md:px-8 py-6 relative">
                  {role && !canView(pathname, role) ? null : children}
                </main>
              </div>
            </div>
          )}
        </ToastProvider>
      </body>
    </html>
  );
}

function SidebarLink({
  href,
  icon,
  label,
  pathname,
  onClick,
}: {
  href: string;
  icon: React.ReactNode;
  label: string;
  pathname: string;
  onClick?: () => void;
}) {
  const isActive = pathname === href || (href !== '/' && pathname.startsWith(href));
  return (
    <Link
      href={href}
      onClick={onClick}
      className={`flex items-center gap-3 px-3 py-2 rounded-xl text-[13.5px] transition-all ${
        isActive
          ? 'bg-paper-100 text-brand-900 font-semibold shadow-sm'
          : 'text-[#c4dcd8] hover:text-white hover:bg-white/[0.07] font-medium'
      }`}
    >
      <span className={isActive ? 'text-coral-600' : 'text-[#8eb8b2]'}>
        {icon}
      </span>
      <span className="truncate">{label}</span>
    </Link>
  );
}

"use client";

import { useState, useEffect, Suspense } from "react";
import dynamic from "next/dynamic";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { LockIcon, LogOutIcon, LayoutDashboardIcon, BedDoubleIcon, TableIcon, CalendarDaysIcon, WrenchIcon, BookOpenIcon, KeyIcon, XIcon, WalletIcon, MenuIcon, StarIcon, WarehouseIcon, UtensilsIcon, SplitIcon, EyeIcon, EyeOffIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useTabWithHistory } from "@/hooks/useTabWithHistory";
// import { DarkModeToggle } from "@/components/DarkModeToggle";
import { AdminPrintProvider } from "@/components/kitchen/KitchenAutoPrintControl";
import { AdminToastProvider } from "@/components/admin/AdminToast";
import { useActionProgress } from "@/components/ui/ActionProgressProvider";
import type { Role, AdminSection, ManagementTab } from "@/components/admin/types";
import { PwaInstallBanner } from "@/components/admin/PwaInstallBanner";
import { StaffWhatsAppProvider } from "@/components/admin/StaffWhatsAppProvider";
import { clearStaffWhatsAppDraft } from "@/lib/staffWhatsApp";
import { SyncStatusBar } from "@/components/admin/SyncStatusBar";
import { firstVisibleAdminSection, isSplitsSectionEnabled } from "@/lib/adminNav";

const tabLoader = () => <div className="flex items-center justify-center py-20" role="status" aria-live="polite" aria-label="Loading admin section"><div className="h-6 w-6 animate-spin rounded-full border-2 border-brand-green-dark border-t-transparent" /></div>;

const AdminDashboard = dynamic(() => import("@/components/admin/AdminDashboard").then((m) => m.AdminDashboard), { loading: tabLoader, ssr: false });
const AdminRecords = dynamic(() => import("@/components/admin/AdminRecords").then((m) => m.AdminRecords), { loading: tabLoader, ssr: false });
const AdminBeds = dynamic(() => import("@/components/admin/AdminBeds").then((m) => m.AdminBeds), { loading: tabLoader, ssr: false });
const BookingDashboard = dynamic(() => import("@/components/admin/booking-dashboard").then((m) => ({ default: m.BookingDashboard })), { loading: tabLoader, ssr: false });
const AdminManagement = dynamic(() => import("@/components/admin/AdminManagement").then((m) => m.AdminManagement), { loading: tabLoader, ssr: false });
const AdminTimeline = dynamic(() => import("@/components/admin/AdminTimeline").then((m) => m.AdminTimeline), { loading: tabLoader, ssr: false });
const AdminFoodOrders = dynamic(() => import("@/components/admin/AdminFoodOrders").then((m) => m.AdminFoodOrders), { loading: tabLoader, ssr: false });
const AdminExpenditure = dynamic(() => import("@/components/admin/AdminExpenditure").then((m) => m.AdminExpenditure), { loading: tabLoader, ssr: false });
const AdminReviews = dynamic(() => import("@/components/admin/AdminReviews").then((m) => m.AdminReviews), { loading: tabLoader, ssr: false });
const InventoryRatePlan = dynamic(() => import("@/components/admin/InventoryRatePlan").then((m) => m.InventoryRatePlan), { loading: tabLoader, ssr: false });
const AdminSplits = dynamic(() => import("@/components/admin/AdminSplits").then((m) => m.AdminSplits), { loading: tabLoader, ssr: false });

export default function AdminPage() {
  return (
    <Suspense fallback={
      <section className="flex min-h-screen items-center justify-center bg-brand-sand dark:bg-background">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-brand-green-dark border-t-transparent" />
      </section>
    }>
      <AdminToastProvider>
        <AdminPageInner />
      </AdminToastProvider>
    </Suspense>
  );
}

function AdminPageInner() {
  const { runAction } = useActionProgress();
  const [password, setPassword] = useState("");
  const [username, setUsername] = useState("");
  const [role, setRole] = useState<Role | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [section, setSection] = useTabWithHistory<AdminSection>("section", "dashboard", {
    clearParams: ["tab"],
    validValues: ["dashboard", "bookings", "beds", "timeline", "inventory", "records", "foodOrders", "expenditure", "splits", "reviews", "management"],
  });
  const [channelManagerTab, setChannelManagerTab] = useState<"sync" | undefined>();
  const [managementTab, setManagementTab] = useState<ManagementTab | undefined>();
  const [pendingAssignCheckinId, setPendingAssignCheckinId] = useState<number | null>(null);
  const [pendingBookingId, setPendingBookingId] = useState<number | null>(null);
  const [pendingCheckinId, setPendingCheckinId] = useState<number | null>(null);
  const [pendingRecordCheckinId, setPendingRecordCheckinId] = useState<number | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(false);
  const [autoLogging, setAutoLogging] = useState(true);
  const [showChangePassword, setShowChangePassword] = useState(false);
  const [cpCurrent, setCpCurrent] = useState("");
  const [cpNew, setCpNew] = useState("");
  const [cpConfirm, setCpConfirm] = useState("");
  const [cpLoading, setCpLoading] = useState(false);
  const [cpError, setCpError] = useState("");
  const [cpSuccess, setCpSuccess] = useState("");
  const [permissions, setPermissions] = useState<Record<string, boolean>>({});

  useEffect(() => {
    // Close after section URL commits so Base UI Sheet focus-restore cannot cancel router.push.
    setMobileMenuOpen(false);
  }, [section]);

  const handleChangePassword = async () => {
    await runAction("Saving password…", async () => {
      setCpError("");
      setCpSuccess("");
      if (!cpNew || !cpCurrent) { setCpError("All fields are required"); return; }
      if (cpNew !== cpConfirm) { setCpError("New passwords do not match"); return; }
      if (!cpNew) { setCpError("Password cannot be empty"); return; }
      setCpLoading(true);
      try {
        const res = await fetch("/api/admin/checkins", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password, username, action: "changeMyPassword", currentPassword: cpCurrent, newPassword: cpNew }),
        });
        const data = await res.json();
        if (!res.ok) { setCpError(data.error || "Failed to change password"); return; }
        setCpSuccess("Password changed successfully!");
        setCpCurrent(""); setCpNew(""); setCpConfirm("");
      } catch {
        setCpError("Something went wrong");
      } finally {
        setCpLoading(false);
      }
    });
  };

  useEffect(() => {
    fetch("/api/auth/session")
      .then(async (res) => {
        if (!res.ok) return;
        const data = await res.json();
        const nextSection = firstVisibleAdminSection(data.role, data.permissions || {}, section);
        if (nextSection) {
          setUsername(data.username || "");
          setRole(data.role);
          setPermissions(data.permissions || {});
          if (nextSection !== section) setSection(nextSection);
        }
      })
      .catch(() => {})
      .finally(() => setAutoLogging(false));
  }, [section, setSection]);

  useEffect(() => {
    if (!role || role === "admin") return;
    const next = firstVisibleAdminSection(role, permissions, section);
    if (next && next !== section) setSection(next);
  }, [role, permissions, section, setSection]);

  const login = async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password, username, scope: "admin", rememberMe }),
      });
      if (res.status === 401) { setError("Incorrect credentials"); return; }
      if (!res.ok) throw new Error("Failed");
      const data = await res.json();
      const nextSection = firstVisibleAdminSection(data.role, data.permissions || {}, section);
      if (!nextSection) {
        setError("This account has no admin sections assigned.");
        return;
      }
      setRole(data.role);
      setPermissions(data.permissions || {});
      setUsername(data.username || username);
      setPassword("");
      if (nextSection !== section) setSection(nextSection);
    } catch {
      setError("Something went wrong. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  const handleLogout = () => {
    void fetch("/api/auth/logout?scope=admin", { method: "POST" });
    clearStaffWhatsAppDraft();
    setRole(null);
    setPassword("");
    setUsername("");
    setSection("dashboard");
    setPermissions({});
  };

  if (autoLogging) {
    return (
      <section className="flex min-h-screen items-center justify-center bg-brand-sand dark:bg-background">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-brand-green-dark border-t-transparent" />
      </section>
    );
  }

  if (!role) {
    return (
      <section className="flex min-h-screen items-center justify-center bg-brand-sand dark:bg-background">
        <div className="mx-4 w-full max-w-sm rounded-3xl border border-brand-mist bg-white dark:bg-card p-6 shadow-card dark:shadow-none sm:mx-auto sm:p-8">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-brand-green/[0.07]">
            <LockIcon className="h-6 w-6 text-brand-green" />
          </div>
          <h1 className="mt-5 text-center font-display text-xl font-bold text-brand-green">
            Goko Check-in Panel
          </h1>

          <form
            onSubmit={(e) => { e.preventDefault(); login(); }}
            className="mt-6 space-y-4"
          >
            <p className="text-center text-sm text-brand-green-dark/70 dark:text-zinc-400">Sign in to continue</p>
            <div>
              <Label htmlFor="admin-user">Username</Label>
              <Input
                id="admin-user"
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Enter username"
                autoFocus
                autoComplete="username"
              />
            </div>
            <div>
              <Label htmlFor="admin-pw">Password</Label>
              <div className="relative">
                <Input
                  id="admin-pw"
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter password"
                  className="pr-10"
                  autoComplete="current-password"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((visible) => !visible)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-brand-green-dark/60 transition-colors hover:text-brand-green focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-green/40"
                >
                  {showPassword ? <EyeOffIcon className="h-4 w-4" /> : <EyeIcon className="h-4 w-4" />}
                </button>
              </div>
            </div>
            <label className="flex items-center gap-2 text-sm text-brand-green-dark/80 dark:text-zinc-400">
              <input type="checkbox" checked={rememberMe} onChange={(e) => setRememberMe(e.target.checked)} />
              Remember me for 15 days
            </label>
            {error && <p className="text-sm text-red-500" role="alert">{error}</p>}
            <Button type="submit" variant="cta" className="w-full" disabled={loading || !password || !username}>
              {loading ? "Verifying..." : "Login"}
            </Button>
          </form>
        </div>
      </section>
    );
  }

  const NAV_ITEMS: { id: AdminSection; label: string; icon: React.ReactNode; adminOnly?: boolean; permission?: string }[] = [
    { id: "dashboard", label: "Dashboard", icon: <LayoutDashboardIcon className="h-4 w-4" />, permission: "canViewDashboard" },
    { id: "bookings", label: "Bookings", icon: <BookOpenIcon className="h-4 w-4" />, permission: "canViewBookings" },
    { id: "beds", label: "Beds", icon: <BedDoubleIcon className="h-4 w-4" />, permission: "canViewBeds" },
    { id: "timeline", label: "Timeline", icon: <CalendarDaysIcon className="h-4 w-4" />, permission: "canViewTimeline" },
    { id: "inventory", label: "Inventory", icon: <WarehouseIcon className="h-4 w-4" />, permission: "canManageInventory" },
    { id: "records", label: "Records", icon: <TableIcon className="h-4 w-4" />, permission: "canViewRecords" },
    { id: "foodOrders", label: "Food Orders", icon: <UtensilsIcon className="h-4 w-4" />, permission: "canViewFoodOrders" },
    { id: "expenditure", label: "Accounts", icon: <WalletIcon className="h-4 w-4" />, permission: "canViewAccounts" },
    ...(isSplitsSectionEnabled() ? [{ id: "splits" as const, label: "Splits", icon: <SplitIcon className="h-4 w-4" />, permission: "canViewSplits" }] : []),
    { id: "reviews", label: "Reviews", icon: <StarIcon className="h-4 w-4" />, permission: "canViewReviews" },
    { id: "management", label: "Management", icon: <WrenchIcon className="h-4 w-4" />, permission: "canViewManagement" },
  ];

  const visibleNavItems = NAV_ITEMS.filter((item) => {
    if (item.adminOnly && role !== "admin") return false;
    if (item.id === "management") return true;
    if (item.permission && role !== "admin" && !permissions[item.permission]) return false;
    return true;
  });

  const fillViewport = section === "inventory";

  return (
    <StaffWhatsAppProvider key={username} username={username}>
    <section className={cn(
      "flex flex-col bg-brand-sand dark:bg-background",
      fillViewport ? "h-dvh" : "min-h-screen",
    )}>
      {/* Top navigation */}
      <nav className="sticky top-0 z-30 shrink-0 border-b border-brand-mist dark:border-zinc-800 bg-white/90 dark:bg-zinc-900/90 backdrop-blur-md shadow-[0_1px_3px_rgba(0,0,0,0.04)] dark:shadow-none">
        <div className="mx-auto flex max-w-[1400px] items-center justify-between px-4 py-2 sm:px-6">
          {/* Mobile/Tablet hamburger */}
          <button
            type="button"
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
            aria-label={mobileMenuOpen ? "Close navigation" : "Open navigation"}
            aria-expanded={mobileMenuOpen}
            aria-controls="admin-mobile-navigation"
            className="min-h-11 min-w-11 rounded-lg p-2 text-brand-green-dark/70 dark:text-zinc-400 transition-colors hover:bg-brand-green/[0.06] dark:hover:bg-zinc-800 lg:hidden"
          >
            {mobileMenuOpen ? <XIcon className="h-5 w-5" /> : <MenuIcon className="h-5 w-5" />}
          </button>

          {/* Desktop nav */}
          <div className="hidden items-center gap-1 overflow-x-auto lg:flex">
            {visibleNavItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setSection(item.id)}
                className={cn(
                  "relative flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors",
                  section === item.id
                    ? "bg-brand-green text-white"
                    : "text-brand-green-dark/70 dark:text-zinc-400 hover:bg-brand-green/[0.06] dark:hover:bg-zinc-800"
                )}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            ))}
          </div>

          {/* Active section label on mobile/tablet */}
          <span className="text-sm font-semibold text-brand-green-dark dark:text-zinc-200 lg:hidden">
            {NAV_ITEMS.find((i) => i.id === section)?.label || "Admin"}
          </span>

          <div className="flex items-center gap-3">
            <PwaInstallBanner password={password} username={username} />
            <span className="hidden text-xs font-medium uppercase tracking-wide text-brand-green-dark/50 dark:text-zinc-500 sm:inline">
              {username ? `${username} · ${role}` : role}
            </span>
            {username && role !== "admin" && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => { setShowChangePassword(true); setCpError(""); setCpSuccess(""); }}
                className="gap-1 text-xs"
              >
                <KeyIcon className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Change Password</span>
              </Button>
            )}
            {/* <DarkModeToggle className="text-brand-green-dark/70 hover:bg-brand-green/[0.06] dark:text-foreground dark:hover:bg-muted" /> */}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={handleLogout}
            >
              <LogOutIcon className="h-4 w-4" />
            </Button>
          </div>
        </div>

        <Sheet open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
          <SheetContent
            id="admin-mobile-navigation"
            side="right"
            onClick={(event) => {
              if (!(event.target instanceof Element) || !event.target.closest("button")) {
                setMobileMenuOpen(false);
              }
            }}
            className="h-dvh gap-0 overflow-x-hidden border-brand-mist bg-white/95 p-0 backdrop-blur-md dark:bg-zinc-900/95 lg:hidden data-[side=right]:w-screen data-[side=right]:max-w-none data-[side=right]:sm:max-w-none"
          >
            <SheetHeader className="shrink-0 border-b border-brand-mist px-4 py-3 text-left dark:border-zinc-800">
              <SheetTitle className="font-display text-lg font-bold text-brand-green dark:text-zinc-100">Admin navigation</SheetTitle>
            </SheetHeader>
            <nav className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3" aria-label="Admin sections">
              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 md:grid-cols-4">
                {visibleNavItems.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    aria-current={section === item.id ? "page" : undefined}
                    onClick={() => {
                      if (section === item.id) {
                        setMobileMenuOpen(false);
                        return;
                      }
                      setSection(item.id);
                    }}
                    className={cn(
                      "flex min-h-12 min-w-0 items-center gap-2 rounded-lg px-3 py-2.5 text-left text-sm font-medium transition-all duration-200",
                      section === item.id
                        ? "bg-brand-green text-white dark:text-zinc-900 shadow-sm"
                        : "text-brand-green-dark/70 dark:text-zinc-400 hover:bg-brand-green/[0.06] dark:hover:bg-zinc-800"
                    )}
                  >
                    <span className="shrink-0">{item.icon}</span>
                    <span className="min-w-0 truncate">{item.label}</span>
                  </button>
                ))}
              </div>
            </nav>
          </SheetContent>
        </Sheet>
      </nav>

      {/* Sync status bar */}
      {role === "admin" && (
        <div className="shrink-0">
          <SyncStatusBar
            password={password}
            username={username}
            role={role}
            onNavigateToSync={() => { setManagementTab("serverSync"); setSection("management"); }}
          />
        </div>
      )}

      <AdminPrintProvider key={username} password={password}>
      {/* Section content — animated tab transitions */}
      <div className={cn(
        "mx-auto w-full max-w-[1400px] px-4 py-6 sm:px-6",
        fillViewport && "flex min-h-0 flex-1 flex-col",
      )}>
        <div className={cn(fillViewport && "flex h-full min-h-0 flex-1 flex-col")}>
            {section === "dashboard" && <AdminDashboard password={password} username={username} role={role} onNavigate={(s, opts) => { if (opts?.assignGuestCheckinId) setPendingAssignCheckinId(opts.assignGuestCheckinId); if (opts?.bookingId) setPendingBookingId(opts.bookingId); if (opts?.recordCheckinId) setPendingRecordCheckinId(opts.recordCheckinId); if (opts?.managementTab) setManagementTab(opts.managementTab); setChannelManagerTab(opts?.channelManagerTab); setSection(s); }} permissions={permissions} />}
            {section === "bookings" && <BookingDashboard password={password} username={username} role={role} permissions={permissions} initialBookingId={pendingBookingId} onInitialBookingConsumed={() => setPendingBookingId(null)} initialCheckinId={pendingCheckinId} onInitialCheckinConsumed={() => setPendingCheckinId(null)} />}
            {section === "beds" && <AdminBeds password={password} username={username} role={role} permissions={permissions} pendingAssignCheckinId={pendingAssignCheckinId} onPendingAssignConsumed={() => setPendingAssignCheckinId(null)} />}
            {section === "timeline" && <AdminTimeline password={password} username={username} role={role} permissions={permissions} />}
            {section === "inventory" && <InventoryRatePlan password={password} username={username} role={role} permissions={permissions} />}
            {section === "records" && <AdminRecords password={password} username={username} role={role} permissions={permissions} initialCheckinId={pendingRecordCheckinId} onInitialCheckinConsumed={() => setPendingRecordCheckinId(null)} onNavigate={(s, opts) => { if (opts?.checkinId) setPendingCheckinId(opts.checkinId); setSection(s); }} />}
            {section === "foodOrders" && <AdminFoodOrders password={password} username={username} role={role} permissions={permissions} />}
            {section === "expenditure" && <AdminExpenditure password={password} username={username} role={role} permissions={permissions} />}
            {section === "splits" && isSplitsSectionEnabled() && <AdminSplits password={password} username={username} role={role} permissions={permissions} />}
            {section === "reviews" && <AdminReviews password={password} username={username} role={role} permissions={permissions} />}
            {section === "management" && <AdminManagement password={password} username={username} role={role} permissions={permissions} initialTab={managementTab} initialChannelTab={channelManagerTab} onTabUsed={() => setManagementTab(undefined)} />}
        </div>
      </div>

      </AdminPrintProvider>
      {/* Change Password Modal — animated */}
      {showChangePassword && (
        <>
          <div
            onClick={() => setShowChangePassword(false)}
            className="fixed inset-0 z-50 bg-black/40 backdrop-blur-sm"
          />
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 pointer-events-none">
            <div className="pointer-events-auto w-full max-w-sm rounded-2xl border border-brand-mist bg-white dark:bg-card p-5 shadow-xl dark:shadow-none sm:p-6">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-lg font-bold text-brand-green-dark dark:text-zinc-100">Change Password</h3>
                <button type="button" onClick={() => setShowChangePassword(false)} className="rounded-md p-1 text-brand-green-dark/40 dark:text-zinc-500 transition-colors hover:text-brand-green-dark dark:hover:text-zinc-200">
                  <XIcon className="h-5 w-5" />
                </button>
              </div>
              <div className="mt-4 space-y-3">
                <div>
                  <Label htmlFor="cp-current">Current Password</Label>
                  <Input id="cp-current" type="password" value={cpCurrent} onChange={(e) => setCpCurrent(e.target.value)} placeholder="Enter current password" />
                </div>
                <div>
                  <Label htmlFor="cp-new">New Password</Label>
                  <Input id="cp-new" type="password" value={cpNew} onChange={(e) => setCpNew(e.target.value)} placeholder="Enter new password" />
                </div>
                <div>
                  <Label htmlFor="cp-confirm">Confirm New Password</Label>
                  <Input id="cp-confirm" type="password" value={cpConfirm} onChange={(e) => setCpConfirm(e.target.value)} placeholder="Confirm new password" />
                </div>
                {cpError && <p className="text-sm text-red-500" role="alert">{cpError}</p>}
                {cpSuccess && <p className="text-sm text-green-600" role="status">{cpSuccess}</p>}
                <Button type="button" variant="cta" className="w-full" onClick={handleChangePassword} disabled={cpLoading}>
                  {cpLoading ? "Saving..." : "Save New Password"}
                </Button>
              </div>
            </div>
          </div>
        </>
      )}
    </section>
    </StaffWhatsAppProvider>
  );
}

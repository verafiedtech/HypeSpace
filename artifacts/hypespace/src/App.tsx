import type { ReactNode } from "react";
import { Switch, Route, Router as WouterRouter, Redirect, useParams } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AuthProvider, useAuth } from "@/components/auth-provider";
import { ModuleGate } from "@/components/module-gate";

import NotFound from "@/pages/not-found";
import Landing from "@/pages/landing";
import Login from "@/pages/login";
import Register from "@/pages/register";
import Dashboard from "@/pages/dashboard";
import EventList from "@/pages/events/event-list";
import EventDetail from "@/pages/events/event-detail";
import EventEdit from "@/pages/events/event-edit";
import CampaignList from "@/pages/campaigns/campaign-list";
import CampaignAi from "@/pages/campaigns/campaign-ai";
import CampaignEdit from "@/pages/campaigns/campaign-edit";
import SocialList from "@/pages/social/social-list";
import TeamList from "@/pages/team/team-list";
import Settings from "@/pages/settings";
import Onboarding from "@/pages/onboarding";
import Profile from "@/pages/profile";
import AcceptInvite from "@/pages/accept-invite";
import ForgotPassword from "@/pages/forgot-password";
import ResetPassword from "@/pages/reset-password";
import CalendarPage from "@/pages/calendar";
import PublicEvent from "@/pages/public-event";
import Unsubscribe from "@/pages/unsubscribe";
import ContactList from "@/pages/contacts/contact-list";
import ReferralList from "@/pages/referrals/referral-list";
import ReferralDetail from "@/pages/referrals/referral-detail";
import VisitLog from "@/pages/referrals/visit-log";
import Territory from "@/pages/referrals/territory";
import StockList from "@/pages/inventory/stock-list";
import StockDetail from "@/pages/inventory/stock-detail";
import OrderList from "@/pages/inventory/order-list";
import OrderDetail from "@/pages/inventory/order-detail";
import SupplierList from "@/pages/inventory/supplier-list";
import ContactDetail from "@/pages/contacts/contact-detail";
import About from "@/pages/about";
import Careers from "@/pages/careers";
import AdminDashboard from "@/pages/admin";

const queryClient = new QueryClient();

function SetupRedirect() {
  const { id } = useParams<{ id: string }>();
  return <Redirect to={`/events/${id}`} />;
}

function Events({ children }: { children: ReactNode }) {
  return <ModuleGate module="events">{children}</ModuleGate>;
}

function Referrals({ children }: { children: ReactNode }) {
  return <ModuleGate module="referrals">{children}</ModuleGate>;
}

function Inventory({ children }: { children: ReactNode }) {
  return <ModuleGate module="inventory">{children}</ModuleGate>;
}

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, isAuthPending } = useAuth();
  // While /api/auth/me is in flight, render nothing — avoids flashing /login
  // on hard refresh, and avoids bouncing someone who has just signed in while
  // the session is being re-read.
  if (isAuthPending) return null;
  if (!user) return <Redirect to="/login" />;
  return <>{children}</>;
}

function Router() {
  return (
    <Switch>
      {/* Public routes — no auth required */}
      <Route path="/" component={Landing} />
      <Route path="/login" component={Login} />
      <Route path="/register" component={Register} />
      <Route path="/about" component={About} />
      <Route path="/careers" component={Careers} />
      <Route path="/accept-invite" component={AcceptInvite} />
      <Route path="/forgot-password" component={ForgotPassword} />
      <Route path="/reset-password" component={ResetPassword} />
      <Route path="/e/:slug" component={PublicEvent} />
      {/* Opened from a link in an email — no sign-in, the token is the identifier */}
      <Route path="/unsubscribe/:token" component={Unsubscribe} />
      {/* /admin has its own admin-credential gate — intentionally public from the user-auth guard's perspective */}
      <Route path="/admin" component={AdminDashboard} />

      {/* Everything else requires authentication */}
      <Route>
        <RequireAuth>
          <Switch>
            <Route path="/onboarding" component={Onboarding} />

            {/* Events module — blocked in the app and the API without a licence */}
            <Route path="/dashboard"><Events><Dashboard /></Events></Route>
            <Route path="/calendar"><Events><CalendarPage /></Events></Route>
            <Route path="/events"><Events><EventList /></Events></Route>
            <Route path="/events/new"><Redirect to="/events" /></Route>
            <Route path="/events/:id/setup"><SetupRedirect /></Route>
            <Route path="/events/:id"><Events><EventDetail /></Events></Route>
            <Route path="/events/:id/edit"><Events><EventEdit /></Events></Route>
            <Route path="/campaigns"><Events><CampaignList /></Events></Route>
            <Route path="/campaigns/ai"><Events><CampaignAi /></Events></Route>
            <Route path="/campaigns/:id/edit"><Events><CampaignEdit /></Events></Route>
            <Route path="/social"><Events><SocialList /></Events></Route>
            {/* Platform core — available whatever modules the org has */}
            {/* Referrals module — licensed separately from events */}
            <Route path="/referrals"><Referrals><ReferralList /></Referrals></Route>
            <Route path="/referrals/:id"><Referrals><ReferralDetail /></Referrals></Route>
            <Route path="/visits"><Referrals><VisitLog /></Referrals></Route>
            <Route path="/territory"><Referrals><Territory /></Referrals></Route>

            {/* Inventory module — licensed separately again */}
            <Route path="/stock"><Inventory><StockList /></Inventory></Route>
            <Route path="/stock/:id"><Inventory><StockDetail /></Inventory></Route>
            <Route path="/orders"><Inventory><OrderList /></Inventory></Route>
            <Route path="/orders/:id"><Inventory><OrderDetail /></Inventory></Route>
            <Route path="/suppliers"><Inventory><SupplierList /></Inventory></Route>

            <Route path="/contacts" component={ContactList} />
            <Route path="/contacts/:id" component={ContactDetail} />
            <Route path="/team" component={TeamList} />
            <Route path="/settings" component={Settings} />
            <Route path="/profile" component={Profile} />
            <Route component={NotFound} />
          </Switch>
        </RequireAuth>
      </Route>
    </Switch>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <TooltipProvider>
          <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
            <Router />
          </WouterRouter>
          <Toaster />
        </TooltipProvider>
      </AuthProvider>
    </QueryClientProvider>
  );
}

export default App;

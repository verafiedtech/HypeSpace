import {
  Boxes, Building2, Calendar, CalendarDays, ClipboardList, LayoutDashboard, Mail, MapPin, Share2,
  TrendingUp, Truck,
  type LucideIcon,
} from "lucide-react";

/**
 * Icon names the server's module catalogue uses, resolved to components.
 *
 * The catalogue sends a name rather than a component because it is data, not
 * code. Both the sidebar and the app launcher read this one map, so adding a
 * module means adding it server-side and nothing here — unless it wants an
 * icon that is not in this list yet.
 */
export const MODULE_ICONS: Record<string, LucideIcon> = {
  Boxes,
  Building2,
  Calendar,
  CalendarDays,
  ClipboardList,
  LayoutDashboard,
  Mail,
  MapPin,
  Share2,
  TrendingUp,
  Truck,
};

export const FALLBACK_MODULE_ICON = Boxes;

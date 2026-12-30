import { Link } from "wouter";
import {
  LayoutGrid,
  Calendar,
  CalendarDays,
  LayoutDashboard,
  Mail,
  Share2,
  Boxes,
  Lock,
  type LucideIcon,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Badge } from "@/components/ui/badge";
import { useModules, type AppModule } from "@/hooks/use-modules";

/** Icon names the server may send, resolved client-side. */
const ICONS: Record<string, LucideIcon> = {
  Calendar,
  CalendarDays,
  LayoutDashboard,
  Mail,
  Share2,
  Boxes,
};

function ModuleRow({ mod }: { mod: AppModule }) {
  const Icon = ICONS[mod.icon] ?? Boxes;
  const open = mod.status === "active" || mod.status === "read_only";

  const body = (
    <div
      className={`flex items-start gap-3 rounded-lg p-2.5 ${
        open ? "cursor-pointer hover:bg-muted/60" : "opacity-55"
      }`}
    >
      <div className="mt-0.5 rounded-md bg-primary/10 p-2 text-primary shrink-0">
        {open ? <Icon className="h-4 w-4" /> : <Lock className="h-4 w-4" />}
      </div>
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium">{mod.name}</span>
          {mod.status === "read_only" && (
            <Badge variant="secondary" className="text-[10px]">Read-only</Badge>
          )}
          {(mod.status === "not_licensed" || mod.status === "disabled") && (
            <Badge variant="outline" className="text-[10px]">Not included</Badge>
          )}
        </div>
        <p className="text-xs text-muted-foreground line-clamp-2">{mod.description}</p>
      </div>
    </div>
  );

  return open ? <Link href={mod.path}>{body}</Link> : body;
}

/**
 * The app launcher: every module on the platform, with the ones this
 * organization does not have shown locked rather than hidden, so an admin can
 * see what else exists.
 */
export function ModuleLauncher() {
  const { modules, isLoading } = useModules();
  if (isLoading || modules.length === 0) return null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          className="w-full flex items-center gap-2 px-3 py-2 rounded-xl text-sm font-medium bg-muted/40 hover:bg-muted/70 transition-colors text-left"
          aria-label="Open the app launcher"
        >
          <LayoutGrid className="h-4 w-4 text-primary shrink-0" />
          <span className="truncate flex-1">Apps</span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-80">
        <DropdownMenuLabel className="text-xs text-muted-foreground">Your apps</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <div className="p-1">
          {modules.map((mod) => (
            <ModuleRow key={mod.key} mod={mod} />
          ))}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

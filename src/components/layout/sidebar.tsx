"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  ArrowLeftRight, BarChart3, ChevronDown, ClipboardList, LayoutDashboard, MessageSquare, Package, PackagePlus,
  Settings, ShoppingCart, Store, Truck, UserCheck, UserCog, Users, Warehouse, type LucideIcon,
} from "lucide-react";
import { NAV, DELIVERED_PHASE, SELF_SERVICE_OPEN_NAV_MODULES } from "@/lib/nav";
import { hasPerm } from "@/lib/api-client";
import { cn } from "@/lib/cn";

const ICONS: Record<string, LucideIcon> = {
  LayoutDashboard, Package, PackagePlus, ClipboardList, ShoppingCart, Warehouse, Truck, UserCheck, Store,
  ArrowLeftRight, Users, BarChart3, MessageSquare, UserCog, Settings,
};

export function Sidebar({ permissions, selfService, open, onNavigate }: { permissions: string[]; selfService: boolean; open: boolean; onNavigate: () => void }) {
  const pathname = usePathname();
  // An SR self-service account (P5-Q5) sees only the pages that apply its rep scope (the others refuse it).
  const scoped = (x: { module: string; selfService?: boolean }) => !selfService || !!x.selfService || SELF_SERVICE_OPEN_NAV_MODULES.includes(x.module as never);
  const items = NAV.filter((i) => i.phase <= DELIVERED_PHASE && hasPerm(permissions, `${i.module}:VIEW`) && scoped(i));
  const isActive = (href: string) => (href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`));

  return (
    <aside
      className={cn(
        "no-print fixed inset-y-0 left-0 z-40 flex w-64 flex-col bg-brand-900 text-brand-100 transition-transform lg:translate-x-0",
        open ? "translate-x-0" : "-translate-x-full",
      )}
    >
      <div className="flex h-16 items-center gap-2 border-b border-white/10 px-5">
        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/15 font-bold text-white">D</div>
        <div>
          <p className="text-sm font-semibold text-white">DMS</p>
          <p className="text-[11px] text-brand-300">Distribution Management</p>
        </div>
      </div>
      <nav aria-label="Main navigation" className="flex-1 overflow-y-auto px-3 py-4">
        <ul className="space-y-0.5">
          {items.map((item) => {
            const Icon = ICONS[item.icon] ?? LayoutDashboard;
            const children = item.children?.filter((c) => hasPerm(permissions, `${c.module}:VIEW`) && scoped(c)) ?? [];
            const sectionActive = isActive(item.href) || children.some((c) => isActive(c.href));
            return (
              <li key={item.href}>
                <Link
                  href={children[0]?.href ?? item.href}
                  onClick={onNavigate}
                  aria-current={sectionActive && !children.length ? "page" : undefined}
                  className={cn(
                    "flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors",
                    sectionActive ? "bg-white/15 text-white" : "text-brand-200 hover:bg-white/10 hover:text-white",
                  )}
                >
                  <Icon className="h-4 w-4 shrink-0" aria-hidden />
                  <span className="flex-1">{item.label}</span>
                  {children.length > 0 && <ChevronDown className={cn("h-4 w-4 transition-transform", sectionActive && "rotate-180")} aria-hidden />}
                </Link>
                {children.length > 0 && sectionActive && (
                  <ul className="mt-0.5 space-y-0.5 pb-1 pl-10">
                    {children.map((c) => {
                      const active = c.href === item.href ? pathname === c.href : isActive(c.href);
                      return (
                        <li key={c.href}>
                          <Link
                            href={c.href}
                            onClick={onNavigate}
                            aria-current={active ? "page" : undefined}
                            className={cn("block rounded-md px-2 py-1.5 text-[13px]", active ? "bg-white/10 text-white" : "text-brand-300 hover:text-white")}
                          >
                            {c.label}
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      </nav>
      <p className="border-t border-white/10 px-5 py-3 text-[11px] text-brand-300">Phase {DELIVERED_PHASE} · modules appear as they are delivered</p>
    </aside>
  );
}

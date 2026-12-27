import { Outlet, useLocation } from "react-router-dom";
import { AppShell, NavigationProvider, type NavItem } from "@warehouse/ui-kit";
import { NoticeBar } from "../components/NoticeBar";
import { OfflineBanner } from "../components/OfflineBanner";
import { StuckOutboxBanner } from "../components/StuckOutboxBanner";
import { EquipmentNotice } from "../features/equipment/EquipmentNotice";
import { useStation } from "../features/station/stationState";
import { RouterLink } from "./RouterLink";
import { SettledNotices } from "./SettledNotices";

/**
 * App chrome: the ui-kit shell (brand + nav), then, above every screen, the
 * offline banner, the last action's result and the answers of replayed
 * commands whose own screen was not in view. They are always visible so an
 * operator never has to scroll to learn the connection is down, or that
 * something saved earlier was refused.
 */
export function Layout() {
  const { pathname } = useLocation();
  const { held } = useStation();
  const nav: NavItem[] = [
    { id: "station", label: "Station", href: "/", active: pathname === "/" },
    { id: "task", label: held ? "Task \u2022" : "Task", href: "/task", active: pathname === "/task" },
    { id: "counts", label: "Counts", href: "/counts", active: pathname === "/counts" },
    { id: "receiving", label: "Receiving", href: "/receiving", active: pathname.startsWith("/receiving") },
    { id: "yard-gate", label: "Gate", href: "/yard/gate", active: pathname === "/yard/gate" },
    { id: "yard-hostler", label: "Hostler", href: "/yard/hostler", active: pathname === "/yard/hostler" },
    { id: "yard-dock", label: "Dock", href: "/yard/dock", active: pathname === "/yard/dock" },
  ];
  return (
    <NavigationProvider link={RouterLink}>
      <AppShell nav={nav} brand="Warehouse Floor">
        <div className="floor-page">
          <OfflineBanner />
          <StuckOutboxBanner />
          <NoticeBar />
          <EquipmentNotice />
          <SettledNotices />
          <Outlet />
        </div>
      </AppShell>
    </NavigationProvider>
  );
}

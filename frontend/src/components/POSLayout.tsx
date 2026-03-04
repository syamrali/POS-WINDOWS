import { UtensilsCrossed, TableProperties, Settings, LogOut, FileText, BarChart3, FolderPlus, Tag, Home, Package, LayoutDashboard, BadgePercent, Clock } from "lucide-react";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import { Button } from "./ui/button";
import * as api from "../services/api";

interface POSLayoutProps {
  user: api.User | null;
  onLogout: () => void;
}

interface NavItem {
  id: string;
  label: string;
  path: string;
  icon: any;
  allowStaff?: boolean;
  openInNewTab?: boolean;
}

export function POSLayout({ user, onLogout }: POSLayoutProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const isLocalMode = api.IS_LOCAL_MODE;

  const openInNewTab = (path: string) => {
    if (window.location.protocol === 'file:') {
      window.open(`#${path}`, "_blank", "noopener,noreferrer");
      return;
    }
    window.open(path, "_blank", "noopener,noreferrer");
  };

  // Define which pages are accessible for each role
  const isOwner = user?.role === 'restaurant_owner';

  const navItems: NavItem[] = [
    { id: "dashboard", label: "Dashboard", path: "/dashboard", icon: LayoutDashboard, allowStaff: true },
    { id: "dine-in", label: "Dine In", path: "/dine-in", icon: Home, allowStaff: true },
    { id: "takeaway", label: "Take Away", path: "/takeaway", icon: Package, allowStaff: true },
    { id: "menu", label: "Menu", path: "/menu", icon: UtensilsCrossed, allowStaff: false },
    { id: "offers", label: "Offer Zone", path: "/offers", icon: BadgePercent, allowStaff: false },
    { id: "happy-hours", label: "Happy Hours", path: "/happy-hours", icon: Clock, allowStaff: false },
    { id: "departments", label: "Departments", path: "/departments", icon: FolderPlus, allowStaff: false },
    { id: "categories", label: "Categories", path: "/categories", icon: Tag, allowStaff: false },
    { id: "tables", label: "Tables", path: "/tables", icon: TableProperties, allowStaff: false },
    { id: "invoices", label: "Invoices", path: "/invoices", icon: FileText, allowStaff: true },
    { id: "reports", label: "Reports", path: "/reports", icon: BarChart3, allowStaff: false },
    { id: "settings", label: "Settings", path: "/settings", icon: Settings, allowStaff: false },
  ];

  const localNavItems: NavItem[] = [
    { id: "dine-in", label: "Dine In", path: "/dine-in", icon: Home },
    { id: "takeaway", label: "Take Away", path: "/takeaway", icon: Package },
    { id: "invoices", label: "Invoices", path: "/invoices", icon: FileText },
    { id: "menu", label: "Menu", path: "/menu", icon: UtensilsCrossed },
    { id: "departments", label: "Departments", path: "/departments", icon: FolderPlus },
    { id: "categories", label: "Categories", path: "/categories", icon: Tag },
    { id: "tables", label: "Tables", path: "/tables", icon: TableProperties },
    { id: "settings", label: "Settings", path: "/settings", icon: Settings },
  ];

  // Filter navigation items based on mode and role
  const filteredNavItems = isLocalMode
    ? localNavItems
    : (isOwner ? navItems : navItems.filter(item => item.allowStaff));

  return (
    <div className="flex h-screen w-full bg-gray-50">
      {/* Sidebar - Fixed with solid green color */}
      <aside 
        className="fixed left-0 top-0 w-64 text-white flex flex-col overflow-y-auto shadow-2xl z-40" 
        style={{ 
          height: '100vh',
          backgroundColor: '#6D9773'
        }}
      >
        <div className="p-6 flex-shrink-0">
          <h1 className="text-2xl font-bold text-white">Restaurant POS</h1>
          <p className="text-base" style={{ color: '#FFBA00' }}>Point of Sale System</p>
        </div>

        <nav className="flex-1 px-3 overflow-y-auto">
          {filteredNavItems.map((item) => {
            const Icon = item.icon;
            const isActive = !item.openInNewTab && location.pathname === item.path;
            return (
              <button
                key={item.id}
                onClick={() => {
                  if (item.openInNewTab) {
                    openInNewTab(item.path);
                    return;
                  }
                  navigate(item.path);
                }}
                className={`w-full flex items-center gap-3 px-4 py-3 rounded-lg mb-2 transition-all ${
                  isActive
                    ? "bg-white shadow-lg font-medium"
                    : "text-white hover:bg-white/10"
                }`}
                style={{
                  color: isActive ? '#0C3B2E' : 'white'
                }}
              >
                <Icon className="size-5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        {!isLocalMode && (
          <div className="p-3 flex-shrink-0">
            <Button
              variant="ghost"
              className="w-full justify-start text-white hover:bg-white/10 hover:text-white"
              onClick={onLogout}
            >
              <LogOut className="size-5 mr-3" />
              Logout
            </Button>
          </div>
        )}
      </aside>

      {/* Main Content */}
      <main className="flex-1 h-screen overflow-y-auto bg-gray-50" style={{ marginLeft: '256px' }}>
        <Outlet />
      </main>
    </div>
  );
}

import { useEffect, useState } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import { RestaurantProvider } from "./contexts/RestaurantContext";
import { POSLayout } from "./components/POSLayout";
import { DineInPage } from "./components/pages/DineInPage";
import { TakeawayPage } from "./components/pages/TakeawayPage";
import { InvoicesPage } from "./components/pages/InvoicesPage";
import { MenuPage } from "./components/pages/MenuPage";
import { DepartmentsPage } from "./components/pages/DepartmentsPage";
import { CategoriesPage } from "./components/pages/CategoriesPage";
import { TablesPage } from "./components/pages/TablesPage";
import { SettingsPage } from "./components/pages/SettingsPage";
import { Alert, AlertDescription, AlertTitle } from "./components/ui/alert";
import { AlertCircle } from "lucide-react";
import * as api from "./services/api";

const LOCAL_FALLBACK_USER: api.User = {
  id: "user_1",
  name: "Local POS",
  email: "local@pos.local",
  role: "restaurant_owner",
  restaurantId: "rest_1",
  isActive: true,
  createdAt: new Date(0).toISOString(),
};

export default function App() {
  const [user, setUser] = useState<api.User>(LOCAL_FALLBACK_USER);
  const [bootstrapped, setBootstrapped] = useState(false);
  const [apiError, setApiError] = useState(false);

  useEffect(() => {
    const bootstrap = async () => {
      try {
        const userData = await api.getCurrentUser();
        if (userData?.user) {
          setUser(userData.user);
        }
      } catch (error) {
        console.warn("Using local fallback user", error);
      } finally {
        setBootstrapped(true);
      }
    };

    void bootstrap();
  }, []);

  useEffect(() => {
    const checkApi = async () => {
      try {
        const apiBaseUrl = api.API_BASE_URL;
        await fetch(`${apiBaseUrl}/health`, { method: "GET" });
        setApiError(false);
      } catch (error) {
        console.error("API connection error:", error);
        setApiError(true);
      }
    };

    void checkApi();
  }, []);

  if (!bootstrapped) {
    return (
      <div className="flex items-center justify-center h-screen bg-gray-100">
        <p className="text-gray-500">Loading local POS...</p>
      </div>
    );
  }

  return (
    <div className="size-full">
      {apiError && (
        <Alert variant="destructive" className="m-4">
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>Backend Starting</AlertTitle>
          <AlertDescription>
            Waiting for local POS backend at {api.API_BASE_URL}. Please wait a few seconds.
          </AlertDescription>
        </Alert>
      )}

      <Routes>
        <Route
          element={(
            <RestaurantProvider>
              <POSLayout user={user} onLogout={() => undefined} />
            </RestaurantProvider>
          )}
        >
          <Route index element={<Navigate to="/dine-in" replace />} />
          <Route path="dine-in" element={<DineInPage />} />
          <Route path="orders" element={<Navigate to="/dine-in" replace />} />
          <Route path="takeaway" element={<TakeawayPage />} />
          <Route path="invoices" element={<InvoicesPage />} />
          <Route path="menu" element={<MenuPage />} />
          <Route path="departments" element={<DepartmentsPage />} />
          <Route path="categories" element={<CategoriesPage />} />
          <Route path="tables" element={<TablesPage />} />
          <Route path="settings" element={<SettingsPage />} />
        </Route>
        <Route path="*" element={<Navigate to="/dine-in" replace />} />
      </Routes>
    </div>
  );
}

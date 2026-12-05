import React from "react";
import { BrowserRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AuthProvider } from "./contexts/AuthContext";
import { CartProvider } from "./contexts/CartContext";
import { TenantProvider } from "./contexts/TenantContext";
import { AppRoutes } from "./routes/AppRoutes";
import { ReloadPrompt } from "./components/ReloadPrompt";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      staleTime: 1000 * 60 * 5,
    },
  },
});

export const App: React.FC = () => {
  return (
    <QueryClientProvider client={queryClient}>
      <TenantProvider>
        <AuthProvider>
          <CartProvider>
            <BrowserRouter
              future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
            >
              <AppRoutes />
              <ReloadPrompt />
            </BrowserRouter>
          </CartProvider>
        </AuthProvider>
      </TenantProvider>
    </QueryClientProvider>
  );
};

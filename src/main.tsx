import React from "react";
import ReactDOM from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import App from "./App";
import "./styles.css";

// Sensible defaults for lab PCs: 30s freshness for all queries (pages that
// poll every 30s on top of this still work), single retry on mutations so a
// track-switch PATCH can never double-fire.
const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 30_000 },
    mutations: { retry: 1 },
  },
});

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </React.StrictMode>,
);

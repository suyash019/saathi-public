import { Component, StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SessionProvider } from "./lib/session";
import App from "./App";
import { Button } from "./components/ui";
import "./index.css";

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 30_000, refetchOnWindowFocus: true, retry: 1 } },
});

// A tab can still reference the previous build’s lazy pages after a deploy.
// A full reload gets the new entry point. Leave it to the user so a network
// outage cannot cause a reload loop or repeat the action that opened the page.
class PageRecovery extends Component<{ children: ReactNode }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="mx-auto max-w-md px-5 py-12">
        <div role="alert">
          <h1 className="text-xl font-semibold text-ink">Saathi couldn’t open this page</h1>
          <p className="mt-2 mb-5 text-muted">Check your connection, then reload to try again.</p>
        </div>
        <Button type="button" onClick={() => window.location.reload()}>Reload Saathi</Button>
        {window.location.pathname !== "/login" && (
          <a className="ml-4 inline-block py-3 text-sm font-medium text-primary underline" href="/login">
            Back to sign in
          </a>
        )}
      </main>
    );
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <SessionProvider>
          <PageRecovery>
            <App />
          </PageRecovery>
        </SessionProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);

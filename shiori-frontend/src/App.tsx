import { QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter } from "react-router-dom";
import AppRouter from "./app/router";
import Providers from "./app/providers";
import { queryClient } from "./services/queryClient";

// The router wraps Providers because the auth hook navigates (sign out returns to the sign in page).
// The query cache sits above both and is emptied whenever the signed-in account changes (services/queryClient.ts).
function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter unstable_useTransitions={false}>
        <Providers>
          <AppRouter />
        </Providers>
      </BrowserRouter>
    </QueryClientProvider>
  );
}

export default App;

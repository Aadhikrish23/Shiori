import { BrowserRouter } from "react-router-dom";
import AppRouter from "./app/router";
import Providers from "./app/providers";

// The router wraps Providers because the auth hook navigates (sign out returns to the sign in page).
function App() {
  return (
    <BrowserRouter>
      <Providers>
        <AppRouter />
      </Providers>
    </BrowserRouter>
  );
}

export default App;

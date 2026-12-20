import { create } from "zustand";

export interface User {
  id: string;
  /** Null for an account that has no email of its own. */
  email: string | null;
  displayName?: string | null;
}

interface AuthStore {
  user: User | null;
  loading: boolean;
  /** Set when "Sign out" failed and the person is still signed in; shown by the app shell. */
  signOutError: string | null;
  /**
   * True from a deliberate sign out until the next sign in. A protected page that loses its user because of it must
   * send the person to sign in WITHOUT remembering that page: the next sign in may be someone else.
   */
  signedOutOnPurpose: boolean;

  setUser: (user: User | null) => void;
  setLoading: (val: boolean) => void;
}

export const useAuthStore = create<AuthStore>((set) => ({
  user: null,
  loading: true,
  signOutError: null,
  signedOutOnPurpose: false,

  setUser: (user) => set({ user }),
  setLoading: (val) => set({ loading: val }),
}));

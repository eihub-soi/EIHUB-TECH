// Authenticated D1 session & own-profile REST helper
import { getAuthHeaders, buildApiUrl } from "../utils/api";

export const isD1Configured = true;

export interface FetchOwnProfileResult {
  data: any | null;
  error: { status?: number; message: string } | null;
}

export async function fetchCurrentUserProfile(): Promise<FetchOwnProfileResult> {
  try {
    const authHeaders = await getAuthHeaders();
    const response = await fetch(buildApiUrl("/api/auth/me"), {
      method: "GET",
      headers: {
        ...authHeaders,
        "Content-Type": "application/json",
      },
    });

    if (!response.ok) {
      if (response.status === 401 && typeof window !== "undefined") {
        window.dispatchEvent(new Event("ei_hub_auth_invalid"));
      }
      let detail = `HTTP error! status: ${response.status}`;
      try {
        const errBody = await response.json();
        if (errBody?.detail) detail = String(errBody.detail);
      } catch {}
      return { data: null, error: { status: response.status, message: detail } };
    }

    const payload = await response.json();
    const profile =
      payload && typeof payload === "object" && payload.user && !payload.role
        ? payload.user
        : payload;
    return { data: profile, error: null };
  } catch (err: any) {
    return {
      data: null,
      error: { message: err?.message || "Failed to load user profile" },
    };
  }
}

export const d1 = {
  // Fallback authentication session handler (Firebase Auth is primary)
  auth: {
    async getSession() {
      const sessionStr = localStorage.getItem("d1_auth_session");
      if (sessionStr) {
        try {
          const session = JSON.parse(sessionStr);
          return { data: { session }, error: null };
        } catch {}
      }
      return { data: { session: null }, error: null };
    },

    onAuthStateChange(callback: (event: string, session: any) => void) {
      const handler = () => {
        const sessionStr = localStorage.getItem("d1_auth_session");
        let session = null;
        try {
          session = sessionStr ? JSON.parse(sessionStr) : null;
        } catch {}
        callback("SIGNED_IN", session);
      };
      window.addEventListener("d1_auth_change", handler);

      const sessionStr = localStorage.getItem("d1_auth_session");
      let session = null;
      try {
        session = sessionStr ? JSON.parse(sessionStr) : null;
      } catch {}
      setTimeout(() => callback("INITIAL_SESSION", session), 0);

      return {
        data: {
          subscription: {
            unsubscribe() {
              window.removeEventListener("d1_auth_change", handler);
            },
          },
        },
      };
    },

    async signInWithPassword({ email, password }: any) {
      return { data: null as any, error: { message: "Please use Firebase Authentication instead." } };
    },

    async signUp({ email, password }: any) {
      return { data: null as any, error: { message: "Please use Firebase Authentication instead." } };
    },

    async resetPassword(email: string, newPassword: string) {
      return { error: { message: "Please use Firebase Authentication instead." } };
    },

    async signOut() {
      localStorage.removeItem("d1_auth_session");
      window.dispatchEvent(new Event("d1_auth_change"));
      return { error: null };
    },
  },
};

import React, { createContext, useContext, useState, useEffect } from "react";
import { Profile, UserRole } from "../types";
import { mockEngine } from "../services/mockEngine";
import { d1, fetchCurrentUserProfile, isD1Configured } from "../lib/d1_client";
import { clearAdminProfilesCache, getCachedAdminProfiles, isAdminRole, prefetchAdminProfiles } from "../services/adminProfilesCache";
import {
  auth as firebaseAuth,
  isFirebaseConfigured,
} from "../firebase/client";
import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut as firebaseSignOut,
  GoogleAuthProvider,
  signInWithPopup,
  updateProfile,
} from "firebase/auth";
import { apiRequest } from "../utils/api";
import { realtimeClient } from "../services/realtimeClient";

let registrationInProgressFlag = false;

export function setRegistrationInProgress(active: boolean): void {
  registrationInProgressFlag = active;
}
import { validateEmail } from "../utils/emailValidation";
import {
  checkLoginCooldown,
  clearLoginFailures,
  recordLoginFailure,
} from "../utils/loginThrottle";
import { toast } from "sonner";

interface AuthContextType {
  user: Profile | null;
  setUser: (user: Profile | null) => void;
  role: UserRole;
  isLoading: boolean;
  isAuthReady: boolean;
  authError: string | null;
  retryAuth: () => void;
  syncError: string | null;
  retryInitialization: () => Promise<void>;
  switchRole: (newRole: UserRole) => void;
  loginWithEmail: (
    email: string,
    password: string,
    role: UserRole,
  ) => Promise<void>;
  loginWithGoogle: (role: UserRole) => Promise<void>;
  logout: () => void;
  demoProfiles: Profile[];
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const demoProfiles = mockEngine.getProfiles();

  const clearAuthStorage = () => {
    clearAdminProfilesCache();
    mockEngine.clearCache();
    localStorage.removeItem("ei_hub_auth_token");
    localStorage.removeItem("ei_hub_active_user_id");
    localStorage.removeItem("ei_hub_active_user_profile");
    localStorage.removeItem("ei_hub_profiles_v2");
    localStorage.removeItem("d1_auth_session");
    sessionStorage.clear();
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("ei_hub_auth_logout"));
    }
  };

  // Hydrate cached user profile on initial load so browser refresh keeps layout visible
  // while Firebase onAuthStateChanged verifies the active session in the background.
  const getSavedUser = (): Profile | null => {
    if (typeof window === "undefined") return null;
    const savedId = localStorage.getItem("ei_hub_active_user_id");
    if (savedId) {
      const savedProfileStr = localStorage.getItem(
        "ei_hub_active_user_profile",
      );
      if (savedProfileStr) {
        try {
          const parsed = JSON.parse(savedProfileStr);
          if (parsed && typeof parsed.id === "string" && parsed.id === savedId && typeof parsed.role === "string") {
            return parsed;
          }
        } catch (e) {
          // ignore
        }
      }
      if (mockEngine.isMockEnabled()) {
        const found = demoProfiles.find((p) => p.id === savedId);
        if (found) return found;
      }
    }
    return null;
  };

  const [user, setUser] = useState<Profile | null>(getSavedUser());
  const userRef = React.useRef<Profile | null>(user);
  userRef.current = user;
  const [isLoading, setIsLoading] = useState<boolean>(() => !getSavedUser());
  const [isAuthReady, setIsAuthReady] = useState<boolean>(
    () => !(isFirebaseConfigured && firebaseAuth) && !isD1Configured,
  );
  const [authError, setAuthError] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);

  const isMountedRef = React.useRef<boolean>(true);
  const activeFetchControllerRef = React.useRef<AbortController | null>(null);
  const verifiedSessionUidRef = React.useRef<string | null>(null);
  const lastActiveUserIdRef = React.useRef<string | null>(
    typeof window !== "undefined" ? localStorage.getItem("ei_hub_active_user_id") : null,
  );

  const retryAuth = React.useCallback(async () => {
    if (!firebaseAuth?.currentUser) {
      setAuthError(null);
      setIsLoading(false);
      return;
    }
    if (activeFetchControllerRef.current) {
      activeFetchControllerRef.current.abort();
    }
    const controller = new AbortController();
    activeFetchControllerRef.current = controller;
    verifiedSessionUidRef.current = null;
    setAuthError(null);
    setIsLoading(true);
    try {
      const profile = await fetchProfileWithRetry(controller.signal);
      if (profile && isMountedRef.current && !controller.signal.aborted) {
        const fullProfile = {
          ...profile,
          email: profile.email || firebaseAuth.currentUser.email || "",
        } as Profile;
        verifiedSessionUidRef.current = firebaseAuth.currentUser.uid;
        lastActiveUserIdRef.current = fullProfile.id;
        setUser(fullProfile);
        localStorage.setItem("ei_hub_active_user_id", profile.id);
        localStorage.setItem("ei_hub_active_user_profile", JSON.stringify(fullProfile));
      }
    } catch (err: any) {
      if (isMountedRef.current && !controller.signal.aborted) {
        setAuthError(err?.message || "Unable to verify session with server.");
      }
    } finally {
      if (isMountedRef.current && !controller.signal.aborted) {
        setIsLoading(false);
      }
    }
  }, []);

  const preloadSessionData = React.useCallback(async (activeProfile: Profile) => {
    const tasks: Promise<unknown>[] = [mockEngine.syncWithD1(true)];
    if (isAdminRole(activeProfile.role)) {
      const adminPrefetch = prefetchAdminProfiles({
        userId: activeProfile.id,
        role: activeProfile.role,
      });
      if (adminPrefetch) {
        tasks.push(adminPrefetch);
      }
    }
    await Promise.allSettled(tasks);
    if (isMountedRef.current) {
      setSyncError(mockEngine.getSyncState().lastSyncError);
    }
  }, []);

  const retryInitialization = React.useCallback(async () => {
    if (!user) return;
    await preloadSessionData(user);
  }, [user, preloadSessionData]);

  const fetchProfileWithRetry = async (
    signal: AbortSignal,
    maxRetries = 2,
    delayMs = 400
  ): Promise<any> => {
    let attempt = 0;
    while (attempt < maxRetries) {
      try {
        return await apiRequest("/api/profiles", { signal, timeout: 5000 });
      } catch (err: any) {
        if (err.name === 'AbortError' || signal.aborted) {
          throw err;
        }
        
        const message = err.message || "";
        const is4xx = 
          message.includes("Unauthorized") || 
          message.includes("Forbidden") || 
          message.includes("Not Found") || 
          message.includes("Conflict") || 
          message.includes("Validation Error");
          
        if (is4xx) {
          throw err;
        }
        
        attempt++;
        if (attempt >= maxRetries) {
          throw err;
        }
        
        const backoffDelay = delayMs * Math.pow(2, attempt) + Math.random() * 200;
        console.warn("[AuthContext] Temporary error fetching profile, retrying attempt", attempt, "/", maxRetries, "in", backoffDelay.toFixed(0), "ms...", err);
        await new Promise((resolve) => setTimeout(resolve, backoffDelay));
      }
    }
  };

  useEffect(() => {
    isMountedRef.current = true;
    
    if (isFirebaseConfigured && firebaseAuth) {
      if (!userRef.current) setIsLoading(true);
      const unsubscribe = onAuthStateChanged(firebaseAuth, async (fbUser) => {
        // Cancel any existing request
        if (activeFetchControllerRef.current) {
          activeFetchControllerRef.current.abort();
        }
        
        // Create new AbortController
        const controller = new AbortController();
        activeFetchControllerRef.current = controller;
        
        try {
          if (fbUser) {
            if (registrationInProgressFlag) {
              // Registration is still persisting the D1 profile via /api/profiles/sync;
              // skip premature GET /api/profiles so we never trigger a 403 or sign out mid-signup.
              return;
            }
            if (fbUser.email && !validateEmail(fbUser.email).isValid) {
              try {
                await fbUser.delete();
              } catch {
                // Ignore delete error
              }
              await firebaseSignOut(firebaseAuth!);
              if (isMountedRef.current) {
                setUser(null);
                clearAuthStorage();
                setIsLoading(false);
              }
              return;
            }
            if (verifiedSessionUidRef.current === fbUser.uid && userRef.current) {
              if (isMountedRef.current) {
                setAuthError(null);
                setIsLoading(false);
              }
              return;
            }
            let profile = null;
            let authRejected = false;
            let transientErrorMessage: string | null = null;
            try {
              profile = await fetchProfileWithRetry(controller.signal);
            } catch (err: any) {
              if (err?.name === "AbortError" || controller.signal.aborted) {
                return;
              }
              const msg = String(err?.message || "");
              if (
                msg.includes("Unauthorized") ||
                msg.includes("Forbidden") ||
                msg.includes("deactivated") ||
                msg.includes("401") ||
                msg.includes("403")
              ) {
                authRejected = true;
              } else {
                transientErrorMessage = msg || "Unable to verify session with server.";
              }
            }

            if (authRejected) {
              verifiedSessionUidRef.current = null;
              try {
                await firebaseSignOut(firebaseAuth!);
              } catch {
                // Ignore signout error
              }
              if (isMountedRef.current) {
                setUser(null);
                setAuthError(null);
                clearAuthStorage();
                setIsLoading(false);
              }
              return;
            }

            // Local fallback if FastAPI query failed (only in dev mock mode)
            if (!profile && !controller.signal.aborted && mockEngine.isMockEnabled()) {
              const localProfiles = mockEngine.getProfiles();
              profile =
                localProfiles.find(
                  (p) =>
                    p.id === fbUser.uid ||
                    (p as any).firebase_uid === fbUser.uid ||
                    (fbUser.email && p.email && p.email === fbUser.email),
                ) || null;
            }

            if (profile && !controller.signal.aborted) {
              if (profile.is_active === false) {
                try {
                  await firebaseSignOut(firebaseAuth!);
                } catch {}
                if (isMountedRef.current) {
                  setUser(null);
                  clearAuthStorage();
                }
                return;
              }
              const fullProfile = {
                ...profile,
                email: profile.email || fbUser.email || "",
              } as Profile;

              if (
                lastActiveUserIdRef.current &&
                lastActiveUserIdRef.current !== fullProfile.id
              ) {
                clearAuthStorage();
              }
              lastActiveUserIdRef.current = fullProfile.id;

              if (isMountedRef.current) {
                verifiedSessionUidRef.current = fbUser.uid;
                setAuthError(null);
                setUser(fullProfile);
                localStorage.setItem("ei_hub_active_user_id", profile.id);
                localStorage.setItem(
                  "ei_hub_active_user_profile",
                  JSON.stringify(fullProfile),
                );
              }

              await preloadSessionData(fullProfile);

              if (isMountedRef.current && !controller.signal.aborted) {
                setIsLoading(false);
              }

              // Sync D1 profile details to Firebase Auth login details in background
              const needsUpdate =
                fbUser.displayName !== fullProfile.full_name ||
                fbUser.photoURL !== fullProfile.avatar_url;
              if (needsUpdate) {
                void updateProfile(fbUser, {
                  displayName: fullProfile.full_name,
                  photoURL: fullProfile.avatar_url || undefined,
                }).catch(() => {});
              }
            } else if (!profile && !controller.signal.aborted && !mockEngine.isMockEnabled()) {
              if (isMountedRef.current) {
                if (transientErrorMessage) {
                  setAuthError(transientErrorMessage);
                } else {
                  verifiedSessionUidRef.current = null;
                  setUser(null);
                  setAuthError(null);
                  clearAuthStorage();
                }
              }
            }
          } else {
            // No fbUser
            verifiedSessionUidRef.current = null;
            if (isMountedRef.current) {
              setUser(null);
              setAuthError(null);
              clearAuthStorage();
            }
          }
        } catch {
          // Ignore auth listener error
        } finally {
          if (isMountedRef.current && !controller.signal.aborted) {
            setIsLoading(false);
            setIsAuthReady(true);
          }
        }
      });
      
      return () => {
        isMountedRef.current = false;
        if (activeFetchControllerRef.current) {
          activeFetchControllerRef.current.abort();
        }
        unsubscribe();
      };
    } else if (isD1Configured) {
      setIsLoading(true);
      const initAuth = async () => {
        try {
          const {
            data: { session },
          } = await d1.auth.getSession();
          if (session?.user) {
            const { data, error } = await fetchCurrentUserProfile();
            if (data) {
              setUser(data as Profile);
              localStorage.setItem(
                "ei_hub_active_user_profile",
                JSON.stringify(data),
              );
            } else if (error?.status === 401 || error?.status === 403 || error?.status === 404) {
              if (error?.status === 403 && error?.message) {
                toast.error(error.message);
              }
              await d1.auth.signOut();
              localStorage.removeItem("ei_hub_auth_token");
              localStorage.removeItem("ei_hub_active_user_id");
              localStorage.removeItem("ei_hub_active_user_profile");
              setUser(null);
            }
          }
        } catch {
          // ignore
        } finally {
          setIsLoading(false);
          setIsAuthReady(true);
        }
      };

      initAuth();

      const { data: authListener } = d1.auth.onAuthStateChange(
        (event, session) => {
          if (event === "SIGNED_OUT") {
            clearAuthStorage();
            setUser(null);
            return;
          }
          if (session?.user) {
            fetchCurrentUserProfile().then(({ data, error }) => {
              if (data) {
                setUser(data as Profile);
                localStorage.setItem(
                  "ei_hub_active_user_profile",
                  JSON.stringify(data),
                );
              } else if (error?.status === 401 || error?.status === 403 || error?.status === 404) {
                if (error?.status === 403 && error?.message) {
                  toast.error(error.message);
                }
                d1.auth.signOut();
                clearAuthStorage();
                setUser(null);
              }
            });
          }
        },
      );

      return () => {
        authListener.subscription.unsubscribe();
      };
    } else {
      setIsLoading(false);
    }
  }, []);

  const switchRole = (newRole: UserRole) => {
    if (!mockEngine.isMockEnabled()) {
      return;
    }
    const target = demoProfiles.find((p) => p.role === newRole);
    if (target) {
      const oldRole = user?.role;
      setUser(target);
      localStorage.setItem("ei_hub_active_user_id", target.id);
      localStorage.setItem(
        "ei_hub_active_user_profile",
        JSON.stringify(target),
      );
      mockEngine.logActivity("ROLE_SWITCH", "USER", target.id, {
        from: oldRole,
        to: newRole,
      });
    }
  };

  const loginWithEmail = async (
    email: string,
    password: string,
    role: UserRole,
  ) => {
    const t0 = performance.now();
    setIsLoading(true);
    const emailValidation = validateEmail(email);
    if (!emailValidation.isValid) {
      setIsLoading(false);
      throw new Error(emailValidation.error);
    }
    if (!password) {
      setIsLoading(false);
      throw new Error("Password cannot be empty.");
    }
    try {
      if (isFirebaseConfigured && firebaseAuth) {
        const cooldown = checkLoginCooldown(email);
        if (cooldown.blocked) {
          throw new Error(
            `Too many failed login attempts. Please wait ${cooldown.retryAfterSec}s before trying again.`,
          );
        }
        let userCredential;
        try {
          userCredential = await signInWithEmailAndPassword(
            firebaseAuth,
            email,
            password,
          );
          clearLoginFailures(email);
        } catch (err: any) {
          const { message } = recordLoginFailure(email, err?.code);
          throw new Error(message);
        }

        if (userCredential?.user) {
          const t1 = performance.now();

          let profile = null;
          try {
            profile = await apiRequest("/api/profiles", { timeout: 3000 });
          } catch (err: any) {
            if (err?.status === 403) {
              try {
                await firebaseSignOut(firebaseAuth);
              } catch {
                // Ignore signout error
              }
              clearAuthStorage();
              setUser(null);
              throw new Error(err?.message || "Access denied.");
            }
            // Fallback lookup
          }

          if (!profile && mockEngine.isMockEnabled()) {
            const localProfiles = mockEngine.getProfiles();
            profile =
              localProfiles.find(
                (p) =>
                  p.id === userCredential.user.uid ||
                  (p as any).firebase_uid === userCredential.user.uid ||
                  (userCredential.user.email &&
                    p.email &&
                    p.email === userCredential.user.email),
              ) || null;
          }

          if (!profile) {
            const emailLower = email.toLowerCase();
            let newRole: UserRole = "student";
            let fullName = "User";
            let dept = "Electronics & Communication Engineering";

            if (emailLower === "faculty-01@kgkite.ac.in") {
              newRole = "faculty";
              fullName = "Faculty Coordinator";
            } else if (emailLower === "admin-02@kgkite.ac.in") {
              newRole = "admin";
              fullName = "System Administrator";
              dept = "System Administration";
            }

            const newId = crypto.randomUUID();

            try {
              profile = await apiRequest("/api/profiles/sync", {
                timeout: 3000,
                method: "POST",
                body: JSON.stringify({
                  id: newId,
                  firebase_uid: userCredential.user.uid,
                  email: userCredential.user.email || email,
                  full_name: fullName,
                  role: newRole,
                  department: dept,
                  phone: "+91 98765 43210",
                  register_number:
                    newRole === "student"
                      ? `7117${Math.floor(21100000 + Math.random() * 900000)}`
                      : null,
                  username: userCredential.user.email || email,
                }),
              });
            } catch {
              // Ignore profile sync failure
            }

            if (!profile && mockEngine.isMockEnabled()) {
              const localProfiles = mockEngine.getProfiles();
              const newLocalProfile = {
                id: newId,
                firebase_uid: userCredential.user.uid,
                email: userCredential.user.email || email,
                full_name: fullName,
                role: newRole,
                department: dept,
                phone: "+91 98765 43210",
                register_number:
                  newRole === "student"
                    ? `7117${Math.floor(21100000 + Math.random() * 900000)}`
                    : null,
                is_active: true,
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
                username: userCredential.user.email || email,
              } as Profile;
              localProfiles.push(newLocalProfile);
              localStorage.setItem(
                "ei_hub_profiles",
                JSON.stringify(localProfiles),
              );
              profile = newLocalProfile;
            }
          }

          const t2 = performance.now();
          if (profile) {
            if (profile.role !== role) {
              try {
                await firebaseSignOut(firebaseAuth);
              } catch {
                // Ignore signout error
              }
              localStorage.removeItem("ei_hub_auth_token");
              localStorage.removeItem("ei_hub_active_user_id");
              localStorage.removeItem("ei_hub_active_user_profile");
              setUser(null);
              throw new Error("Invalid ID/password");
            }
            const fullProfile = {
              ...profile,
              email: profile.email || userCredential.user.email || email,
            } as Profile;
            verifiedSessionUidRef.current = userCredential.user.uid;
            lastActiveUserIdRef.current = fullProfile.id;
            setAuthError(null);
            setUser(fullProfile);
            localStorage.setItem("ei_hub_active_user_id", profile.id);
            localStorage.setItem(
              "ei_hub_active_user_profile",
              JSON.stringify(fullProfile),
            );
            await preloadSessionData(fullProfile);
            const t3 = performance.now();
            (window as any).__lastLoginMetrics = {
              t0,
              t1,
              t2,
              t3,
              totalMs: t3 - t0,
            };
            return;
          } else {
            throw new Error("Invalid ID/password");
          }
        }
      } else if (isD1Configured) {
        const { data: authData, error: authError } =
          await d1.auth.signInWithPassword({
            email,
            password,
          });

        if (authError || !authData?.user) {
          throw new Error("Invalid ID/password");
        }

        const { data: profile, error: profileError } = await fetchCurrentUserProfile();
        if (profileError) {
          d1.auth.signOut();
          localStorage.removeItem("ei_hub_auth_token");
          localStorage.removeItem("ei_hub_active_user_id");
          localStorage.removeItem("ei_hub_active_user_profile");
          setUser(null);
          throw new Error(profileError.status === 403 ? profileError.message : "Invalid ID/password");
        }

        if (profile) {
          if (profile.role !== role) {
            d1.auth.signOut();
            localStorage.removeItem("ei_hub_auth_token");
            localStorage.removeItem("ei_hub_active_user_id");
            localStorage.removeItem("ei_hub_active_user_profile");
            setUser(null);
            throw new Error("Invalid ID/password");
          }
          lastActiveUserIdRef.current = profile.id;
          setAuthError(null);
          setUser(profile as Profile);
          localStorage.setItem("ei_hub_active_user_id", profile.id);
          localStorage.setItem(
            "ei_hub_active_user_profile",
            JSON.stringify(profile),
          );
          await preloadSessionData(profile as Profile);
          return;
        } else {
          throw new Error("Invalid ID/password");
        }
      } else if (mockEngine.isMockEnabled()) {
        const credentials = JSON.parse(
          localStorage.getItem("ei_hub_mock_credentials") || "{}",
        );
        if (!credentials["faculty-01@kgkite.ac.in"])
          credentials["faculty-01@kgkite.ac.in"] = "24faculty@71";
        if (!credentials["admin-02@kgkite.ac.in"])
          credentials["admin-02@kgkite.ac.in"] = "24admin@71";

        const correctPassword = credentials[email];
        if (!correctPassword || correctPassword !== password) {
          throw new Error("Invalid ID/password");
        }

        const currentProfiles = mockEngine.getProfiles();
        const found = currentProfiles.find(
          (p) => p.email && typeof p.email === "string" && p.email === email,
        );
        if (!found || found.role !== role) {
          throw new Error("Invalid ID/password");
        }

        setUser(found);
        localStorage.setItem("ei_hub_active_user_id", found.id);
        localStorage.setItem(
          "ei_hub_active_user_profile",
          JSON.stringify(found),
        );
      } else {
        throw new Error("Authentication service is not configured.");
      }
    } catch (err: any) {
      if (
        err.message === "ID/email cannot be empty." ||
        err.message === "Password cannot be empty." ||
        err.message === "Authentication service is not configured." ||
        err.message?.includes("must be") ||
        err.message?.includes("lowercase")
      ) {
        throw err;
      }
      throw new Error("Invalid ID/password");
    } finally {
      setIsLoading(false);
    }
  };

  const loginWithGoogle = async (role: UserRole) => {
    if (role !== "student") {
      throw new Error("Google Sign-In is restricted to Students only.");
    }
    setIsLoading(true);
    try {
      if (!isFirebaseConfigured || !firebaseAuth) {
        throw new Error("Firebase Authentication is not configured.");
      }

      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: "select_account" });

      const userCredential = await signInWithPopup(firebaseAuth, provider);
      const user = userCredential.user;

      if (user.email) {
        const googleEmailCheck = validateEmail(user.email);
        if (!googleEmailCheck.isValid) {
          try {
            await user.delete();
          } catch (e) {
            console.error("Error deleting unauthorized Google user:", e);
          }
          await firebaseSignOut(firebaseAuth);
          throw new Error(googleEmailCheck.error);
        }
      }

      // Retrieve the profile from FastAPI / Fallback
      let profile = null;
      try {
        profile = await apiRequest("/api/profiles", { timeout: 5000 });
      } catch (err: any) {
        if (err?.status === 403) {
          await firebaseSignOut(firebaseAuth);
          clearAuthStorage();
          setUser(null);
          throw new Error(err?.message || "Access denied.");
        }
        console.warn(
          "[AuthContext] Failed to query profile from FastAPI backend during Google sign-in:",
          err,
        );
      }

      if (!profile && mockEngine.isMockEnabled()) {
        const localProfiles = mockEngine.getProfiles();
        profile =
          localProfiles.find(
            (p) =>
              p.id === user.uid ||
              (p as any).firebase_uid === user.uid ||
              (user.email && p.email && p.email === user.email),
          ) || null;
      }

      if (profile && profile.is_active === false) {
        await firebaseSignOut(firebaseAuth);
        clearAuthStorage();
        throw new Error("Account has been deactivated. Access denied.");
      }

      if (profile && profile.role !== "student") {
        await firebaseSignOut(firebaseAuth);
        throw new Error(
          "Google Sign-In is restricted to Students only. Faculty and Admin accounts must sign in using Email & Password.",
        );
      }

      if (!profile) {
        // Create new profile record for first-time Google sign-up via authoritative FastAPI/D1 backend
        // (Firestore authorization profile is provisioned server-side by Admin SDK after D1 sync, never by client)
        const newProfileId = crypto.randomUUID();

        // Sync Google profile with FastAPI backend
        try {
          profile = await apiRequest("/api/profiles/sync", {
            timeout: 5000,
            method: "POST",
            body: JSON.stringify({
              id: newProfileId,
              firebase_uid: user.uid,
              email: user.email,
              full_name: user.displayName || "Google User",
              role: "student",
              department: "Electronics & Communication Engineering",
              phone: user.phoneNumber || "",
              register_number: `7117${Math.floor(21100000 + Math.random() * 900000)}`,
              username: user.email?.toLowerCase(),
            }),
          });
        } catch (err) {
          console.error(
            "[AuthContext] Error syncing Google profile with FastAPI backend:",
            err,
          );
        }

        if (!profile) {
          throw new Error("Failed to create or synchronize profile in database.");
        }
      }

      if (profile) {
        const fullProfile = {
          ...profile,
          email: profile.email || user.email || "",
        } as Profile;
        verifiedSessionUidRef.current = user.uid;
        lastActiveUserIdRef.current = fullProfile.id;
        setAuthError(null);
        setUser(fullProfile);
        localStorage.setItem("ei_hub_active_user_id", profile.id);
        localStorage.setItem(
          "ei_hub_active_user_profile",
          JSON.stringify(fullProfile),
        );
        await preloadSessionData(fullProfile);
        mockEngine.logActivity("LOGIN", "USER", profile.id, {
          email: fullProfile.email,
          role: fullProfile.role,
          provider: "google",
        });
      }
    } catch (err: any) {
      console.error("Google sign-in error:", err);
      throw err;
    } finally {
      setIsLoading(false);
    }
  };

  const logout = () => {
    if (user) {
      mockEngine.logActivity("LOGOUT", "USER", user.id, {
        email: user.email,
        role: user.role,
      });
    }
    if (isFirebaseConfigured && firebaseAuth) {
      firebaseSignOut(firebaseAuth);
    } else if (isD1Configured) {
      d1.auth.signOut();
    }
    mockEngine.stopAutoSync();
    setUser(null);
    clearAuthStorage();
  };

  useEffect(() => {
    const handleInvalidAuth = () => {
      mockEngine.stopAutoSync();
      if (isFirebaseConfigured && firebaseAuth) {
        firebaseSignOut(firebaseAuth).catch(() => {});
      }
      setUser(null);
      clearAuthStorage();
    };
    window.addEventListener("ei_hub_auth_invalid", handleInvalidAuth);
    return () => {
      window.removeEventListener("ei_hub_auth_invalid", handleInvalidAuth);
    };
  }, []);

  useEffect(() => {
    if (user?.id) {
      mockEngine.startAutoSync(undefined, {
        runImmediately: !mockEngine.getSyncState().hasSyncedOnce,
      });
      if (isAdminRole(user.role) && !getCachedAdminProfiles({ userId: user.id })?.isFresh) {
        void prefetchAdminProfiles({
          userId: user.id,
          role: user.role,
        });
      }
      return () => {
        mockEngine.stopAutoSync();
      };
    }
    mockEngine.stopAutoSync();
    return undefined;
  }, [user?.id, user?.role]);

  useEffect(() => {
    const handleProfilesChange = () => {
      if (user?.id) {
        const latestProfiles = mockEngine.getProfiles();
        const updatedProfile = latestProfiles.find((p) => p.id === user.id);
        if (updatedProfile) {
          const hasEssentialChanges =
            updatedProfile.role !== user.role ||
            updatedProfile.full_name !== user.full_name ||
            updatedProfile.email !== user.email ||
            updatedProfile.department !== user.department ||
            updatedProfile.is_active !== user.is_active;

          if (hasEssentialChanges) {
            console.log(
              "[AuthContext] Active profile change detected. Syncing session details.",
            );
            setUser({ ...user, ...updatedProfile });
            localStorage.setItem(
              "ei_hub_active_user_profile",
              JSON.stringify({ ...user, ...updatedProfile }),
            );
          }
        }
      }
    };

    const unsubscribe = mockEngine.subscribe(handleProfilesChange);
    const unsubscribeRealtime = realtimeClient.subscribe(["users", "academic"], () => {
      const current = userRef.current;
      if (!current || localStorage.getItem("ei_hub_demo_mode") === "true") return;
      void fetchCurrentUserProfile().then(({ data }) => {
        if (!data) return;
        const latest = userRef.current;
        if (!latest || data.id !== latest.id) return;
        const changed =
          data.role !== latest.role ||
          data.full_name !== latest.full_name ||
          data.email !== latest.email ||
          data.department !== latest.department ||
          data.phone !== latest.phone ||
          data.is_active !== latest.is_active;
        if (changed) {
          const merged = { ...latest, ...data };
          setUser(merged);
          localStorage.setItem("ei_hub_active_user_profile", JSON.stringify(merged));
        }
      }).catch(() => {});
    });
    return () => {
      unsubscribe();
      unsubscribeRealtime();
    };
  }, [user?.id, user?.role, user?.full_name, user?.email, user?.department, user?.is_active]);

  return (
    <AuthContext.Provider
      value={{
        user,
        setUser,
        role: user ? user.role : "student",
        isLoading,
        isAuthReady,
        authError,
        retryAuth,
        syncError,
        retryInitialization,
        switchRole,
        loginWithEmail,
        loginWithGoogle,
        logout,
        demoProfiles,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
};

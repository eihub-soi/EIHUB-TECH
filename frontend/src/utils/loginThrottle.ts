interface LoginAttemptState {
  failures: number;
  lockedUntilMs: number;
}

const MEMORY_ATTEMPTS = new Map<string, LoginAttemptState>();
const STORAGE_PREFIX = "ei_hub_login_throttle:";

function normalizeKey(email: string): string {
  return String(email || "").trim().toLowerCase();
}

function readState(key: string): LoginAttemptState {
  const mem = MEMORY_ATTEMPTS.get(key);
  if (typeof sessionStorage !== "undefined") {
    try {
      const raw = sessionStorage.getItem(`${STORAGE_PREFIX}${key}`);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<LoginAttemptState>;
        return {
          failures: Number(parsed.failures || 0),
          lockedUntilMs: Number(parsed.lockedUntilMs || 0),
        };
      }
    } catch {
      // Ignore storage read errors
    }
  }
  return mem || { failures: 0, lockedUntilMs: 0 };
}

function writeState(key: string, state: LoginAttemptState): void {
  MEMORY_ATTEMPTS.set(key, state);
  if (typeof sessionStorage !== "undefined") {
    try {
      sessionStorage.setItem(`${STORAGE_PREFIX}${key}`, JSON.stringify(state));
    } catch {
      // Ignore storage quota/private-mode errors
    }
  }
}

export function checkLoginCooldown(
  email: string,
  nowMs = Date.now(),
): { blocked: boolean; retryAfterSec: number } {
  const key = normalizeKey(email);
  if (!key) return { blocked: false, retryAfterSec: 0 };
  const state = readState(key);
  if (state.lockedUntilMs > nowMs) {
    return {
      blocked: true,
      retryAfterSec: Math.max(1, Math.ceil((state.lockedUntilMs - nowMs) / 1000)),
    };
  }
  return { blocked: false, retryAfterSec: 0 };
}

export function recordLoginFailure(
  email: string,
  firebaseErrorCode?: string,
  nowMs = Date.now(),
): { retryAfterSec: number; message: string } {
  const key = normalizeKey(email);
  const prev = key ? readState(key) : { failures: 0, lockedUntilMs: 0 };
  const failures = prev.failures + 1;

  if (firebaseErrorCode === "auth/too-many-requests") {
    const cooldownSec = 60;
    if (key) writeState(key, { failures: Math.max(failures, 5), lockedUntilMs: nowMs + cooldownSec * 1000 });
    return {
      retryAfterSec: cooldownSec,
      message: `Too many failed login attempts. Please wait ${cooldownSec}s before trying again, or reset your password.`,
    };
  }

  let cooldownSec = 0;
  if (failures >= 8) {
    cooldownSec = 60;
  } else if (failures >= 5) {
    cooldownSec = 30;
  }

  if (key) {
    writeState(key, {
      failures,
      lockedUntilMs: cooldownSec > 0 ? nowMs + cooldownSec * 1000 : 0,
    });
  }

  if (cooldownSec > 0) {
    return {
      retryAfterSec: cooldownSec,
      message:
        cooldownSec >= 60
          ? `Too many failed login attempts. Please wait ${cooldownSec}s before trying again, or reset your password.`
          : `Too many failed login attempts. Please wait ${cooldownSec}s before trying again.`,
    };
  }

  return { retryAfterSec: 0, message: "Invalid ID/password" };
}

export function clearLoginFailures(email: string): void {
  const key = normalizeKey(email);
  if (!key) return;
  MEMORY_ATTEMPTS.delete(key);
  if (typeof sessionStorage !== "undefined") {
    try {
      sessionStorage.removeItem(`${STORAGE_PREFIX}${key}`);
    } catch {
      // Ignore storage errors
    }
  }
}

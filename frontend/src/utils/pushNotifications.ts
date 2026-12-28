import { apiRequest } from "./api";

export interface NotificationPreferences {
  pushEnabled: boolean;
  requestUpdates: boolean;
  returnUpdates: boolean;
  dueSoonReminders: boolean;
  overdueReminders: boolean;
  emailUpdates: boolean;
}

export type PushSupportState =
  | "supported"
  | "ios-install-required"
  | "unsupported"
  | "permission-denied";

export function isIosDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  return /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

export function isAndroidDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Android/i.test(navigator.userAgent);
}

export function getPlatformInfo(): {
  deviceType: "ios" | "android" | "desktop";
  isStandalone: boolean;
  platformLabel: string;
} {
  const ios = isIosDevice();
  const android = !ios && isAndroidDevice();
  const standalone = isStandalonePwa();
  const deviceType: "ios" | "android" | "desktop" = ios ? "ios" : android ? "android" : "desktop";
  const platformLabel = ios
    ? standalone
      ? "iPhone/iPad Home Screen PWA"
      : "iPhone/iPad Browser (Install Required)"
    : android
      ? standalone
        ? "Android Installed PWA"
        : "Android Chrome Browser"
      : standalone
        ? "Desktop Installed PWA"
        : "Desktop Web Browser";
  return { deviceType, isStandalone: standalone, platformLabel };
}

export function isStandalonePwa(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.matchMedia?.("(display-mode: standalone)")?.matches ||
    (window.navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

export function getPushSupportState(): PushSupportState {
  if (typeof window === "undefined") return "unsupported";
  if (isIosDevice() && !isStandalonePwa()) {
    return "ios-install-required";
  }
  if (!("Notification" in window) || !("serviceWorker" in navigator) || !("PushManager" in window)) {
    return "unsupported";
  }
  if (Notification.permission === "denied") {
    return "permission-denied";
  }
  return "supported";
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i++) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export async function getActivePushSubscription(): Promise<PushSubscription | null> {
  if (getPushSupportState() !== "supported") return null;
  try {
    const reg = await navigator.serviceWorker.ready;
    return await reg.pushManager.getSubscription();
  } catch {
    return null;
  }
}

export async function subscribeToWebPush(deviceLabel?: string): Promise<{
  subscribed: boolean;
  reason?: string;
}> {
  const support = getPushSupportState();
  if (support === "ios-install-required") {
    return {
      subscribed: false,
      reason: "On iOS, install this app via Share -> Add to Home Screen first to enable push notifications.",
    };
  }
  if (support === "unsupported") {
    return { subscribed: false, reason: "Push notifications are not supported on this browser." };
  }
  if (support === "permission-denied") {
    return {
      subscribed: false,
      reason: "Notification permission is blocked in browser settings. Please allow notifications and try again.",
    };
  }

  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    return {
      subscribed: false,
      reason: "Notification permission was not granted.",
    };
  }

  const vapid = (await apiRequest("/api/notifications/vapid-public-key")) as {
    configured?: boolean;
    publicKey?: string | null;
  };
  if (!vapid?.configured || !vapid.publicKey) {
    return {
      subscribed: false,
      reason: "Server push VAPID keys are not configured yet. In-app and email notifications remain active.",
    };
  }

  const reg = (await navigator.serviceWorker.getRegistration()) || (await navigator.serviceWorker.ready);
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(vapid.publicKey) as unknown as BufferSource,
    });
  }

  const json = sub.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
    throw new Error("Browser returned an incomplete push subscription.");
  }

  const regRes = (await apiRequest("/api/notifications/push-subscribe", {
    method: "POST",
    timeout: 20000,
    body: JSON.stringify({
      endpoint: json.endpoint,
      keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
      deviceLabel: deviceLabel || getPlatformInfo().platformLabel,
    }),
  })) as { subscribed?: boolean; device_count?: number } | null;

  if (!regRes?.subscribed || Number(regRes?.device_count ?? 0) < 1) {
    throw new Error("Backend did not confirm push subscription registration.");
  }

  return { subscribed: true };
}

export async function unsubscribeFromWebPush(): Promise<void> {
  if ("serviceWorker" in navigator) {
    const reg = await navigator.serviceWorker.ready.catch(() => null);
    const sub = reg ? await reg.pushManager.getSubscription().catch(() => null) : null;
    if (sub) {
      await apiRequest("/api/notifications/push-unsubscribe", {
        method: "POST",
        body: JSON.stringify({ endpoint: sub.endpoint }),
      }).catch(() => {});
      await sub.unsubscribe().catch(() => {});
    }
  }
}

export async function fetchNotificationPreferences(): Promise<NotificationPreferences> {
  return (await apiRequest("/api/notifications/preferences")) as NotificationPreferences;
}

export async function updateNotificationPreferences(
  patch: Partial<NotificationPreferences>,
): Promise<NotificationPreferences> {
  return (await apiRequest("/api/notifications/preferences", {
    method: "PUT",
    body: JSON.stringify(patch),
  })) as NotificationPreferences;
}

export interface PushDiagnostics {
  deviceType: "ios" | "android" | "desktop";
  isStandalone: boolean;
  platformLabel: string;
  permission: NotificationPermission | "unsupported";
  serviceWorkerStatus: "active" | "registered" | "not-registered" | "unsupported";
  serviceWorkerCount: number;
  pushSubscribed: boolean;
  endpointHost: string | null;
  vapidConfigured: boolean;
  backendSubscriptionCount: number;
  backendDevices: Array<{ id: string; deviceLabel?: string; updatedAt: string }>;
  lastDelivery: {
    ok: boolean;
    status: number;
    endpointHost?: string;
    error?: string;
    timestamp: string;
  } | null;
}

export async function fetchPushDiagnostics(signal?: AbortSignal): Promise<PushDiagnostics> {
  const permission: NotificationPermission | "unsupported" =
    typeof window !== "undefined" && "Notification" in window ? Notification.permission : "unsupported";

  let serviceWorkerStatus: PushDiagnostics["serviceWorkerStatus"] = "unsupported";
  let serviceWorkerCount = 0;
  let pushSubscribed = false;
  let endpointHost: string | null = null;

  if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
    try {
      const [reg, allRegs] = await Promise.all([
        navigator.serviceWorker.getRegistration(),
        navigator.serviceWorker.getRegistrations().catch(() => []),
      ]);
      serviceWorkerCount = Array.isArray(allRegs) ? allRegs.length : reg ? 1 : 0;
      if (!reg) {
        serviceWorkerStatus = "not-registered";
      } else {
        serviceWorkerStatus = reg.active ? "active" : "registered";
        if ("PushManager" in window) {
          const sub = await reg.pushManager.getSubscription().catch(() => null);
          if (sub) {
            pushSubscribed = true;
            try {
              endpointHost = new URL(sub.endpoint).host;
            } catch {}
          }
        }
      }
    } catch {
      serviceWorkerStatus = "not-registered";
    }
  }

  let vapidConfigured = false;
  let backendSubscriptionCount = 0;
  let backendDevices: Array<{ id: string; deviceLabel?: string; updatedAt: string }> = [];
  let lastDelivery: PushDiagnostics["lastDelivery"] = null;
  try {
    const status = (await apiRequest("/api/notifications/push-status", {
      signal,
      timeout: 20000,
    })) as {
      vapid_configured?: boolean;
      subscription_count?: number;
      subscriptions?: Array<{ id: string; deviceLabel?: string; updatedAt: string }>;
      last_delivery?: PushDiagnostics["lastDelivery"];
    };
    vapidConfigured = Boolean(status?.vapid_configured);
    backendSubscriptionCount = Number(status?.subscription_count ?? 0);
    backendDevices = Array.isArray(status?.subscriptions) ? status.subscriptions : [];
    lastDelivery = status?.last_delivery ?? null;
  } catch {
    // Ignore transient status fetch error
  }

  const platform = getPlatformInfo();
  return {
    deviceType: platform.deviceType,
    isStandalone: platform.isStandalone,
    platformLabel: platform.platformLabel,
    permission,
    serviceWorkerStatus,
    serviceWorkerCount,
    pushSubscribed,
    endpointHost,
    vapidConfigured,
    backendSubscriptionCount,
    backendDevices,
    lastDelivery,
  };
}

export async function triggerLocalServiceWorkerNotification(urlPath = "/"): Promise<{ ok: boolean; error?: string }> {
  if (typeof window === "undefined" || !("Notification" in window) || !("serviceWorker" in navigator)) {
    return { ok: false, error: "Service Worker or Notifications API unsupported in this browser." };
  }
  const permission = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
  if (permission !== "granted") {
    return { ok: false, error: `Browser notification permission is '${permission}'.` };
  }
  const reg = (await navigator.serviceWorker.getRegistration()) || (await navigator.serviceWorker.ready);
  const targetSw = reg?.active || reg?.waiting || reg?.installing;
  if (!targetSw) {
    return { ok: false, error: "No active Service Worker found." };
  }
  targetSw.postMessage({
    type: "EI_HUB_LOCAL_TEST_NOTIFICATION",
    title: "EI HUB Local SW Test",
    body: "OS notification from local Service Worker showNotification() (not remote Web Push).",
    url: urlPath,
  });
  return { ok: true };
}

export async function sendTestPushNotification(): Promise<{
  ok: boolean;
  status: number;
  sent: number;
  failed: number;
  expired: number;
  subscriptionCount: number;
  error?: string;
  timestamp: string;
}> {
  return (await apiRequest("/api/notifications/test-push", {
    method: "POST",
    body: JSON.stringify({}),
  })) as {
    ok: boolean;
    status: number;
    sent: number;
    failed: number;
    expired: number;
    subscriptionCount: number;
    error?: string;
    timestamp: string;
  };
}

export function resolveSafeNotificationRoute(
  link?: string | null,
  role?: string | null,
): string {
  const r = (role || "student").toLowerCase();
  const prefix = r === "admin" ? "/admin" : r === "faculty" ? "/faculty" : "/student";
  if (link && link.startsWith("/")) {
    if (r === "student" && link.startsWith("/student/")) return link;
    if (r === "faculty" && link.startsWith("/faculty/")) return link;
    if (r === "admin" && link.startsWith("/admin/")) return link;
  }
  return `${prefix}/notifications`;
}

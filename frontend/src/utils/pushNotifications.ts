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

  const reg = await navigator.serviceWorker.ready;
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

  await apiRequest("/api/notifications/push-subscribe", {
    method: "POST",
    body: JSON.stringify({
      endpoint: json.endpoint,
      keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
      deviceLabel: deviceLabel || (isStandalonePwa() ? "Installed PWA" : "Web Browser"),
    }),
  });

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

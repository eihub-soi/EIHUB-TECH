/* EI HUB Web Push Service Worker Handler */
async function broadcastPushDiagnostic(detail) {
  try {
    const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of clients) {
      client.postMessage({ type: "EI_HUB_SW_PUSH_LOG", detail, timestamp: new Date().toISOString() });
    }
  } catch {
    // Ignore client broadcast errors
  }
}

self.addEventListener("push", (event) => {
  console.info("[SW-Push] push event received", { hasData: Boolean(event.data) });
  let payload = {};
  if (event.data) {
    try {
      payload = event.data.json();
      console.info("[SW-Push] payload parsed", { title: payload.title || null, tag: payload.tag || null });
    } catch {
      payload = { title: "EI HUB Notification", body: event.data.text() };
      console.info("[SW-Push] payload parsed as text");
    }
  } else {
    payload = { title: "EI HUB Innoventry", body: "You have a new laboratory notification." };
  }

  const title = payload.title || "EI HUB Innoventry";
  const body = payload.body || "You have a new laboratory notification.";
  const url = payload.url || (payload.data && payload.data.url) || "/";
  const tag = payload.tag || "ei-hub-notification";

  event.waitUntil(
    (async () => {
      await broadcastPushDiagnostic(`Push event received -> calling showNotification("${title}")`);
      try {
        console.info("[SW-Push] calling showNotification", { title, tag });
        await self.registration.showNotification(title, {
          body,
          icon: "/pwa-icons/manifest-icon-192.maskable.png",
          badge: "/pwa-icons/manifest-icon-96.maskable.png",
          tag,
          renotify: true,
          silent: false,
          requireInteraction: false,
          data: { url, ...(payload.data || {}) },
        });
        console.info("[SW-Push] showNotification resolved", { title, tag });
        await broadcastPushDiagnostic(`showNotification() succeeded for "${title}"`);
      } catch (err) {
        const msg = err && err.message ? err.message : String(err);
        console.error("[SW-Push] showNotification failed", msg);
        await broadcastPushDiagnostic(`showNotification() FAILED: ${msg}`);
      }
    })(),
  );
});

self.addEventListener("message", (event) => {
  if (!event.data || event.data.type !== "EI_HUB_LOCAL_TEST_NOTIFICATION") return;
  const title = event.data.title || "EI HUB Local SW Test";
  const body = event.data.body || "Direct Service Worker showNotification() test (not Web Push).";
  const url = event.data.url || "/notifications";
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: "/pwa-icons/manifest-icon-192.maskable.png",
      badge: "/pwa-icons/manifest-icon-96.maskable.png",
      tag: `local-sw-test-${Date.now()}`,
      renotify: true,
      silent: false,
      requireInteraction: false,
      data: { url },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl =
    (event.notification.data && event.notification.data.url) || "/";
  const safePath = String(targetUrl).startsWith("/") ? targetUrl : "/";

  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((clientList) => {
        for (const client of clientList) {
          if ("focus" in client) {
            client.focus();
            if ("navigate" in client) {
              return client.navigate(safePath);
            }
            return client;
          }
        }
        if (self.clients.openWindow) {
          return self.clients.openWindow(safePath);
        }
        return undefined;
      }),
  );
});

/* EI HUB TECH Web Push Service Worker Handler */
self.addEventListener("push", (event) => {
  if (!event.data) return;
  let payload = {};
  try {
    payload = event.data.json();
  } catch {
    payload = { title: "EI HUB Notification", body: event.data.text() };
  }

  const title = payload.title || "EI HUB Innoventry";
  const body = payload.body || "You have a new laboratory notification.";
  const url = payload.url || (payload.data && payload.data.url) || "/";
  const tag = payload.tag || "ei-hub-notification";

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: "/pwa-icons/manifest-icon-192.maskable.png",
      badge: "/pwa-icons/manifest-icon-96.maskable.png",
      tag,
      renotify: true,
      data: { url, ...(payload.data || {}) },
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

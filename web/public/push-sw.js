// Web push handlers, imported into the generated Workbox service worker (vite.config.ts
// workbox.importScripts). Payload: { title, body, url, tag?, icon? } from server/integrations/webpush.js.
// Links are same-origin only: anything else opens the app's home page.
/* eslint-disable no-restricted-globals */
self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = { body: event.data ? event.data.text() : "" };
  }
  const title = typeof data.title === "string" && data.title ? data.title : "Saathi";
  const options = {
    body: typeof data.body === "string" ? data.body : "",
    icon: "/icon.svg",
    badge: "/icon.svg",
    tag: typeof data.tag === "string" ? data.tag : undefined,
    renotify: Boolean(data.tag),
    data: { url: typeof data.url === "string" ? data.url : "/" },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

function safeUrl(raw) {
  try {
    const u = new URL(raw || "/", self.location.origin);
    return u.origin === self.location.origin ? u.href : new URL("/", self.location.origin).href;
  } catch (e) {
    return new URL("/", self.location.origin).href;
  }
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = safeUrl(event.notification.data && event.notification.data.url);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      // Prefer a tab already on the target page, then any open tab of the app.
      const exact = windows.find((c) => c.url === target);
      if (exact && "focus" in exact) return exact.focus();
      const any = windows.find((c) => new URL(c.url).origin === self.location.origin);
      if (any && "navigate" in any) {
        try {
          const nav = await any.navigate(target);
          return (nav || any).focus();
        } catch (e) {
          /* navigate can fail for uncontrolled clients; fall back to a new window */
        }
      }
      return self.clients.openWindow(target);
    })(),
  );
});

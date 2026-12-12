self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { body: event.data ? event.data.text() : '' };
  }
  event.waitUntil(self.registration.showNotification(payload.title || 'Nuevo pedido para cocina', {
    body: payload.body || 'Hay un pedido nuevo. Abre Cocina para verlo.',
    icon: '/assets/logo-las-mesas.jpeg',
    badge: '/assets/logo-las-mesas.jpeg',
    tag: payload.tag || 'pedido-cocina',
    renotify: false,
    requireInteraction: true,
    vibrate: [300, 120, 300, 120, 500],
    data: { url: payload.url || '/admin/cocina' },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/admin/cocina', self.location.origin);
  const destino = url.origin === self.location.origin && ['/admin/cocina', '/admin/barra', '/camarero', '/admin/repartidor'].includes(url.pathname)
    ? url : new URL('/admin/cocina', self.location.origin);
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (clientes) => {
    const existente = clientes.find((cliente) => {
      const current = new URL(cliente.url);
      return current.origin === destino.origin && current.pathname === destino.pathname;
    });
    if (!existente) return self.clients.openWindow(destino.href);
    if (existente.url !== destino.href) {
      const updated = await existente.navigate(destino.href).catch(() => null);
      return (updated || existente).focus();
    }
    return existente.focus();
  }));
});

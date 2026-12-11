(function () {
  'use strict';
  var perfiles = {
    web: { name: 'Las Mesas Café Bar', manifest: '/pwa/las-mesas.webmanifest', icon: '/pwa/las-mesas-192.png' },
    admin: { name: 'Administración Las Mesas', manifest: '/pwa/admin.webmanifest', icon: '/pwa/admin-192.png' },
    camarero: { name: 'Camarero', manifest: '/pwa/camarero.webmanifest', icon: '/pwa/camarero-192.png' },
    barra: { name: 'Barra', manifest: '/pwa/barra.webmanifest', icon: '/pwa/barra-192.png' },
    cocina: { name: 'Cocina', manifest: '/manifest.webmanifest', icon: '/pwa/cocina-192.png' }
  };
  var panel = '', instalacion = null;
  var tituloWeb = document.title;
  var link, icon, title, capable;
  function agregar(tag, fields) {
    var el = document.createElement(tag);
    Object.keys(fields).forEach(function (k) { el.setAttribute(k, fields[k]); });
    document.head.appendChild(el);
    return el;
  }
  function sync() {
    var path = location.pathname.toLowerCase().replace(/\/+$/, '');
    var siguiente = path === '/camarero' ? 'camarero' : path === '/admin/barra' ? 'barra' : path === '/admin/cocina' ? 'cocina' :
      (path === '/admin' || (path.startsWith('/admin/') && path !== '/admin/vincular')) ? 'admin' : (path.startsWith('/admin/') ? '' : 'web');
    if (siguiente === panel) return;
    panel = siguiente;
    instalacion = null;
    [link, icon, title, capable].forEach(function (el) { if (el) el.remove(); });
    if (!panel) { document.title = tituloWeb; return; }
    var info = perfiles[panel];
    document.title = panel === 'web' ? tituloWeb : info.name + ' · Las Mesas';
    link = agregar('link', { rel: 'manifest', href: info.manifest });
    icon = agregar('link', { rel: 'apple-touch-icon', href: info.icon });
    title = agregar('meta', { name: 'apple-mobile-web-app-title', content: info.name });
    capable = agregar('meta', { name: 'apple-mobile-web-app-capable', content: 'yes' });
    if (panel !== 'cocina' && 'serviceWorker' in navigator) {
      navigator.serviceWorker.register('/service-worker.js', { scope: '/' }).catch(function () {});
    }
  }
  window.addEventListener('beforeinstallprompt', function (event) {
    if (panel !== 'admin' && panel !== 'barra' && panel !== 'camarero' && panel !== 'web') return;
    event.preventDefault();
    instalacion = event;
  });
  window.addEventListener('appinstalled', function () { instalacion = null; });
  window.lasMesasPwa = {
    sync: sync,
    takePrompt: function (target) {
      if (panel !== target) return null;
      var p = instalacion;
      instalacion = null;
      return p;
    }
  };
  sync();
})();

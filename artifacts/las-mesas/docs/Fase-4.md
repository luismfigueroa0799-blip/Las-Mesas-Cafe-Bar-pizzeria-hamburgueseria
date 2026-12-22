# Las Mesas · Fase 4 · 22 de diciembre de 2026

Rama local `codex/fase4-integraciones-22dic`. Las rutas se expresan desde `artifacts/las-mesas`. La base local `7b3f72f` tiene el mismo árbol que `main` en `08ac1c60`. Para ver los cambios exactos, ejecutar `git diff 7b3f72f HEAD -- api src tests vercel.json`. La prioridad indica el orden de verificación operativa.

| Prioridad | Control y ubicación | Finalidad y cambio | Verificación |
|---|---|---|---|
| Alta | Stripe · api/checkout.ts:404, api/_pagos.ts:43 y 64, api/pedido.ts:89, api/webhook.ts:15 | Limitar el tiempo de creación de sesión y no seguir redirecciones de la API. Mantener la validación del pago y su confirmación transaccional. | tests/checkout-recogida.mjs y tests/pagos.mjs con respuestas simuladas. F4.4 conserva el primer evento con dos confirmaciones. |
| Alta | Neon · api/_neon-tls.ts:2 y api/admin-productos.ts:152 | Mantener verify-full. Devolver dirección únicamente durante el reparto sin borrar el historial. | tests/neon-tls.mjs y tests/fase4-db.mjs:21 con PostgreSQL local PGlite. |
| Alta | Repartidor · src/admin/Repartidor.tsx:19 y 29 | Descartar en pantalla los datos anteriores si falla la consulta. El panel abre una ruta en Maps y registra la entrega. No hay seguimiento en directo implementado en esta versión. | F4.4 verifica la respuesta del servidor al consultar, entregar y volver a consultar. Dispositivo simulado. |
| Alta | n8n · api/checkout-mesa.ts:199, api/solicitud-celebracion.ts:310, api/_avisos-reserva.ts:26 | Exigir HTTPS en la salida de mesa, limitar la espera y rechazar redirecciones. En reservas se conserva la referencia al reintentar. | tests/fase4.mjs:15 simula una reserva fallida y un reintento correcto. Pendiente comprobar mesa y celebración en staging y coordinar autenticación del emisor con el receptor de reservas. La referencia identifica la operación, no acredita al emisor. |
| Alta | Telegram · api/_avisos-reserva.ts:41 y 48 | Mantener separados el aviso al local y el de incidencias. | F4.1 exige un solo aviso de incidencia sin nombre, contacto ni comentarios. Sin envío real. |
| Alta | Push · api/_aviso-comanda.ts:21 | Conservar destinos separados y enlaces de barra y cocina. | tests/fase4.mjs:42, tests/avisos-panel.ts y tests/comandas-camarero.ts. Falta comprobar sonido y pantalla bloqueada. |
| Alta | QR y NFC · src/App.tsx:180, api/_servicios.ts:43 | Conservar la restricción de mesas por wifi y la configuración del bar sin cambios. | tests/servicios.mjs y tests/comandas-camarero.ts. NFC confirmado por el negocio. Sin lectura física nueva. |
| Media | Cloudinary · api/admin/upload.ts:151 | Evitar redirecciones al subir imágenes. | tests/fase4.mjs:51 simula los cinco perfiles y una subida por administración. Autenticación y proveedor simulados. |
| Alta | Vercel y ubicación del cliente · vercel.json:50, src/CartSidebar.tsx:203 y 600 | Permitir que el propio sitio solicite ubicación. El carrito la pide al pulsar el botón en domicilio y descarta respuestas tardías. Solo incluye distancia en el campo GPS del pedido. | F4.5 revisa configuración y código. En el móvil comprobar permiso aceptado, denegado, reintento, cierre del carrito y cambio a recogida. La distancia corresponde al dispositivo y puede diferir del destino escrito. |
| Alta | Vercel Cron y cola · api/_avisos-reserva.ts:12, api/_recordar-cobro.ts:4 | Mantener el disparador único y el reintento identificado por referencia y versión. | tests/fase3.mjs y F4.1 con la cola simulada. |

## Resultado local

49 pruebas MJS superadas con Node 24, PGLITE_ENTRY apuntando a la instalación local de PGlite y node --experimental-transform-types --test --test-concurrency=2 tests/*.mjs. También pasaron los cinco scripts TS de tests con resolución de módulos locales .js a .ts, pnpm run typecheck y pnpm run build. No se generaron cobros reales, notificaciones externas ni cambios en producción.

## Cierre operativo

Antes de publicar, probar el recorrido de domicilio en una vista previa HTTPS, la subida a Cloudinary y la entrega a n8n sin redirecciones. Para Stripe comprobar la activación del titular por separado y realizar una compra de prueba con su webhook de prueba. Verificar los avisos en los dispositivos y el enlace de reparto durante y después de una entrega. No activar seguimiento continuo como parte de esta revisión.

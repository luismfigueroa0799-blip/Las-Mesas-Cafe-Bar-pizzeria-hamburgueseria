# Efectivo en mesa: activación y pruebas

El QR de tarjeta existente sigue funcionando. Los enlaces antiguos que solo dicen `?mesa=2` no abren efectivo: esos números se pueden inventar fuera del local. Para efectivo se imprime en cada mesa un QR firmado. El QR evita inventar el acceso, pero como cualquier QR impreso se puede fotografiar y compartir. No publiques los enlaces de mesa en redes. Si hay un abuso, deshabilita temporalmente el efectivo retirando la variable y redeplegando; si se rota, regenera los QR con la nueva clave.

## Antes de habilitar para clientes

1. Prueba en una rama de Neon aislada, con catálogo y cuentas/dispositivos de prueba, sin enganchar las automatizaciones ni Stripe reales. Separa las variables de Preview y Production.
2. En la base de esa vista previa, ejecuta [efectivo-mesas.sql](migrations/efectivo-mesas.sql). No borra filas ni marca pagados los pedidos existentes.
3. Genera una clave aleatoria de al menos 32 caracteres (por ejemplo 32 bytes aleatorios codificados en hexadecimal). Guárdala en Vercel como variable **de servidor** `CASH_TABLE_QR_SECRET`; nada de `VITE_`, tiempo de cliente ni texto en el repositorio. Usa un secreto distinto entre pruebas y producción. Redepliega para aplicar cambios al entorno.
4. Con esa misma clave en el entorno de una terminal privada, usa `node scripts/qr-efectivo-mesas.mjs https://TU-WEB` para generar las 9 URLs. Pon cada una en el QR de su mesa; no uses un generador online al que le tengas que enviar las URLs. Los enlaces deben apuntar a la web de pedidos, no a otra copia. En producción, repite primero el SQL compatible y luego configura la clave, despliega y sustituye los QR.
5. En la tablet aprobada de Barra, abre el panel y toca **Activar sonido de cobros**. El sonido depende de mantener Barra abierta y puede requerir reactivarse al recargar; la alerta visual se recupera consultando la base de datos. No hay un push de efectivo con Barra cerrada.

## Prueba de aceptación (entorno aislado)

- Sin QR firmado, confirma que no sale el botón de efectivo; con un QR firmado de otra mesa, la API no acepta el pedido.
- Envía una comanda con extras desde un QR de pruebas. Comprueba el precio de carta, que aparece una sola vez en Barra y Cocina y que no hubo una sesión de Stripe. Reintentar el mismo envío reutiliza el intento.
- Marca la comanda **Lista**: no hay aviso. Márcala **Servida** en Cocina y espera cinco minutos. Barra consulta cada tres segundos mientras está visible. Aparece un aviso pendiente, con un sonido por ciclo si el sonido está activado.
- Añade una segunda comanda a esa mesa: crece el importe sin otra alerta del mismo ciclo. Intenta confirmar un importe viejo: debe pedirte que revises la mesa y no cobrar lo nuevo.
- En una tablet autorizada de Barra, toca **Mesa cobrada** y confirma solo cuando se haya recibido el dinero. Comprueba que quita el aviso y registra importe, fecha y actor para las comandas en efectivo, sin tocar las de tarjeta.
- El aviso es un recordatorio de cobro, no cancela los pedidos. Los premios de ruleta siguen el flujo de tarjeta ya existente. Domicilio y recogida no cambian.

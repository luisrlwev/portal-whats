# Portal WhatsApp

Piloto de atención manual con dos negocios. Cada cuenta abre su propia bandeja y base de conocimiento. El portal usa Next.js (Pages Router), React, TypeScript, Node.js 22 y PostgreSQL en Vercel. La demo local conserva SQLite y su archivo existente. Es una aplicación independiente del panel interno de Hago Páginas Web.

## Demo local

Desde `C:\xampp\htdocs\portal-whats`, ejecuta `npm.cmd ci` y luego `npm.cmd run demo`. Abre [el portal local](http://127.0.0.1:8787) y selecciona **Flor de Marea** o **Taller Horizonte** en la pantalla de acceso. Los números, cuentas y mensajes de la demo son ficticios. La demo conserva sus cambios en `hpw-portal-whats-demo.sqlite`, en la carpeta temporal del usuario, y usa el mismo archivo que el piloto anterior.

- Abre una conversación y responde manualmente con **Enviar**.
- Usa **Simular mensaje** para recibir un texto de ejemplo. El texto «Hola, ¿puedo hablar con una persona?» crea un pendiente en **Piden atención**.
- Abre **Base de conocimiento** para consultar la guía del equipo, editar información y guardar preguntas frecuentes.
- Cierra sesión para ingresar al otro negocio. El contacto de ejemplo Mariana aparece en ambas bandejas con conversaciones independientes.

`npm.cmd run typecheck` comprueba TypeScript y `npm.cmd run build` genera la compilación de producción. `npm.cmd test` verifica el recorrido desde la API con eventos firmados y un proveedor simulado. Comprueba separación de accesos e historial, envío desde cada conexión, separación de las guías, manejo de reintentos y estados de entrega, identificación de contactos y cierre de pendientes.

## Activar los accesos en Vercel

1. Conecta una base PostgreSQL exclusiva de `portal-whats`, por ejemplo Neon desde Vercel Marketplace. En las variables de entorno de **Production**, configura la URL privada con credenciales del servicio. El portal prefiere `DATABASE_URL_POOLED`, seguido de `DATABASE_URL` y `POSTGRES_URL`. El rol necesita permiso para crear y utilizar el esquema `portal_whats`. [PostgreSQL en Vercel](https://vercel.com/docs/postgres)
2. Configura `PORTAL_ORIGIN=https://portal-whats.vercel.app`. Conserva las variables de los dos negocios del piloto durante esta actualización. El portal incorpora sus cuentas y sesiones existentes al nuevo modelo y mantiene los identificadores de los negocios y sus datos.
3. Despliega esta revisión usando Next.js y la salida predeterminada de compilación. Los negocios nuevos se crean desde el portal sin añadir variables a Vercel. Si empiezas con una base vacía, puedes dejar los bloques `BUSINESS_A_*` y `BUSINESS_B_*` sin definir.

## Dar de alta al superadministrador

1. En tu equipo, guarda `PORTAL_ORIGIN` y la conexión PostgreSQL de `portal-whats` (`DATABASE_URL` o `DATABASE_URL_POOLED`) en un archivo privado fuera del repositorio. Puedes obtener la conexión desde el proveedor de la base. Usa un correo propio que sea distinto de los correos de los negocios.
2. Desde el directorio del proyecto, ejecuta este comando. Sustituye la ruta y el correo por los tuyos.

   ```powershell
   node --experimental-strip-types --env-file='C:\portal-private\portal-whats-admin.env' scripts/bootstrap-admin.mjs admin@ejemplo.com
   ```

3. Abre el enlace que aparece en tu terminal y elige tu contraseña. Es privado, vence en 48 horas y solo se puede usar una vez. Si vence antes de activarlo, puedes repetir el comando con el mismo correo para emitir otro. Después de activarlo, el comando rechaza nuevas altas de superadministrador.
4. Inicia sesión con ese correo. En **Negocios y usuarios**, da de alta un negocio con el correo de su primer usuario, o invita a otro usuario a un negocio existente. Copia el enlace generado y compártelo directamente con esa persona. El portal no envía correo. Cada usuario activo entra únicamente al negocio asignado.

Para practicar en la demo local, usa `node --experimental-strip-types scripts/bootstrap-admin.mjs admin@demo.example --demo` con la demo en ejecución.

En **Negocios y usuarios**, puedes suspender una cuenta para cerrar sus sesiones y detener su acceso, o reactivarla para que vuelva a iniciar sesión. Si suspendes una invitación pendiente, genera otra después de reactivar la cuenta. **Borrar** elimina el acceso del usuario después de confirmarlo. La bandeja y la base de conocimiento siguen disponibles en el negocio.

Usa **Abrir soporte** cuando necesites consultar las conversaciones o la base de conocimiento de un negocio. La vista es de solo lectura, dura hasta 15 minutos y registra el acceso con la identidad del superadministrador. Usa **Volver a administración** para terminar el acceso.

Si el correo del primer superadministrador ya pertenece a una cuenta activa de un negocio, despliega primero esta revisión en Production. Luego ejecuta el comando con `--move-business-account-to` y un correo libre para el negocio.

```powershell
node --experimental-strip-types --env-file='C:\portal-private\portal-whats-admin.env' scripts/bootstrap-admin.mjs actual@ejemplo.com --move-business-account-to nuevo-negocio@ejemplo.com
```

En una sola transacción, el comando cambia el correo de la cuenta del negocio y genera la invitación de superadministrador para el correo anterior. El negocio conserva su contraseña, bandeja y base de conocimiento. Si necesitas renovar la invitación, ejecuta el comando sin `--move-business-account-to`. En PostgreSQL el acceso de una cuenta ya registrada se toma de la base de datos.

Puedes ejecutar la prueba contra PostgreSQL definiendo `PORTAL_TEST_DATABASE_URL` con una base de pruebas vacía y ejecutando `npm.cmd test`. La prueba crea sus dos cuentas de ejemplo, verifica la persistencia después de reiniciar el servidor y escribe datos de prueba en esa base.

## Conectar WhatsApp Cloud API

1. Cuando tengas las credenciales de Meta, configura `META_GRAPH_VERSION`, `META_APP_SECRET` y `META_VERIFY_TOKEN`. Para cada negocio que quieras conectar, completa `DISPLAY_PHONE`, `WABA_ID`, `PHONE_NUMBER_ID` y `ACCESS_TOKEN` con el prefijo `BUSINESS_A_` o `BUSINESS_B_`. Ambos números deben pertenecer a cuentas accesibles por la app de Meta del piloto. [WhatsApp Business Platform](https://developers.facebook.com/documentation/business-messaging/whatsapp/overview/)
2. Despliega los cambios de entorno y registra el webhook del dominio del portal en `/api/whatsapp/webhook` con tu `META_VERIFY_TOKEN`. Suscribe el campo `messages` y la app a las cuentas de WhatsApp correspondientes. El servidor valida la firma y enruta cada cambio según el ID de cuenta y el ID de número. [Webhooks de Meta](https://developers.facebook.com/docs/graph-api/webhooks/getting-started/)
3. Escribe desde un celular de prueba a ambos números y responde desde cada cuenta del portal. Comprueba que cada respuesta llega del número correcto y que se actualizan los estados de entrega.

En un servidor propio, también puedes usar `PORTAL_DB_PATH` con una ruta SQLite persistente fuera de la carpeta pública. Ejecuta `npm.cmd run build`, inicia el portal con `npm.cmd start` y conecta su puerto de loopback desde un proxy HTTPS. Para cargar un archivo privado de variables, usa `node --env-file=RUTA_PRIVADA scripts/run-next.mjs --production`.

La bandeja envía texto cuando el contacto escribió dentro de las últimas 24 horas. Los adjuntos entrantes aparecen por tipo. La base de conocimiento es una guía para el equipo que atiende manualmente. El estado **Sin confirmación** indica que el proveedor pudo recibir el envío y se resolverá si llega un estado de entrega.

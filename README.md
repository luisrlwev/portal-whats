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
2. Configura `PORTAL_ORIGIN=https://portal-whats.vercel.app` y define `BUSINESS_A_NAME`, `BUSINESS_A_EMAIL`, `BUSINESS_A_PASSWORD` y sus equivalentes `BUSINESS_B_*`. Cada cuenta requiere correo y contraseña distintos y cada contraseña debe tener al menos 16 caracteres. Guarda los valores solo en las variables privadas del proyecto.
3. Despliega esta revisión usando Next.js y la salida predeterminada de compilación. En la primera petición a la API, el portal crea las tablas y las dos cuentas iniciales. Abre el portal e inicia sesión con cada correo. Ya puedes editar ambas bases de conocimiento. En PostgreSQL, las contraseñas de entorno sirven para el alta inicial. Un redeploy conserva las contraseñas, sesiones y datos guardados en la base.

Puedes ejecutar la prueba contra PostgreSQL definiendo `PORTAL_TEST_DATABASE_URL` con una base de pruebas vacía y ejecutando `npm.cmd test`. La prueba crea sus dos cuentas de ejemplo, verifica la persistencia después de reiniciar el servidor y escribe datos de prueba en esa base.

## Conectar WhatsApp Cloud API

1. Cuando tengas las credenciales de Meta, configura `META_GRAPH_VERSION`, `META_APP_SECRET` y `META_VERIFY_TOKEN`. Para cada negocio que quieras conectar, completa `DISPLAY_PHONE`, `WABA_ID`, `PHONE_NUMBER_ID` y `ACCESS_TOKEN` con el prefijo `BUSINESS_A_` o `BUSINESS_B_`. Ambos números deben pertenecer a cuentas accesibles por la app de Meta del piloto. [WhatsApp Business Platform](https://developers.facebook.com/documentation/business-messaging/whatsapp/overview/)
2. Despliega los cambios de entorno y registra el webhook del dominio del portal en `/api/whatsapp/webhook` con tu `META_VERIFY_TOKEN`. Suscribe el campo `messages` y la app a las cuentas de WhatsApp correspondientes. El servidor valida la firma y enruta cada cambio según el ID de cuenta y el ID de número. [Webhooks de Meta](https://developers.facebook.com/docs/graph-api/webhooks/getting-started/)
3. Escribe desde un celular de prueba a ambos números y responde desde cada cuenta del portal. Comprueba que cada respuesta llega del número correcto y que se actualizan los estados de entrega.

En un servidor propio, también puedes usar `PORTAL_DB_PATH` con una ruta SQLite persistente fuera de la carpeta pública. Ejecuta `npm.cmd run build`, inicia el portal con `npm.cmd start` y conecta su puerto de loopback desde un proxy HTTPS. Para cargar un archivo privado de variables, usa `node --env-file=RUTA_PRIVADA scripts/run-next.mjs --production`.

La bandeja envía texto cuando el contacto escribió dentro de las últimas 24 horas. Los adjuntos entrantes aparecen por tipo. La base de conocimiento es una guía para el equipo que atiende manualmente. El estado **Sin confirmación** indica que el proveedor pudo recibir el envío y se resolverá si llega un estado de entrega.

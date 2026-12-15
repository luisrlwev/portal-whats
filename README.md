# Portal WhatsApp

Piloto de atención manual con dos negocios. Cada cuenta abre su propia bandeja y base de conocimiento. El portal usa Next.js (Pages Router), React, TypeScript, Node.js 22.16 o posterior y SQLite. Es una aplicación independiente del panel interno de Hago Páginas Web.

## Demo local

Desde `C:\xampp\htdocs\portal-whats`, ejecuta `npm.cmd ci` y luego `npm.cmd run demo`. Abre [el portal local](http://127.0.0.1:8787) y selecciona **Flor de Marea** o **Taller Horizonte** en la pantalla de acceso. Los números, cuentas y mensajes de la demo son ficticios. La demo conserva sus cambios en `hpw-portal-whats-demo.sqlite`, en la carpeta temporal del usuario, y usa el mismo archivo que el piloto anterior.

- Abre una conversación y responde manualmente con **Enviar**.
- Usa **Simular mensaje** para recibir un texto de ejemplo. El texto «Hola, ¿puedo hablar con una persona?» crea un pendiente en **Piden atención**.
- Abre **Base de conocimiento** para consultar la guía del equipo, editar información y guardar preguntas frecuentes.
- Cierra sesión para ingresar al otro negocio. El contacto de ejemplo Mariana aparece en ambas bandejas con conversaciones independientes.

`npm.cmd run typecheck` comprueba TypeScript y `npm.cmd run build` genera la compilación de producción. `npm.cmd test` verifica el recorrido desde la API con eventos firmados y un proveedor simulado. Comprueba separación de accesos e historial, envío desde cada conexión, separación de las guías, manejo de reintentos y estados de entrega, identificación de contactos y cierre de pendientes.

## Vista pública en Vercel

Despliega la raíz del repositorio con el framework Next.js y conserva la salida predeterminada de compilación. La portada contiene el formulario de acceso en el HTML estático. En Vercel, la API de modo funciona sin credenciales y el inicio de sesión avisa que falta almacenamiento persistente. La demo sigue disponible en el servidor local. Para operar con mensajes reales en Vercel, el backend necesita una base de datos externa persistente.

## Conexión con WhatsApp Cloud API en un servidor con almacenamiento persistente

1. Configura las variables de `.env.example` como secretos del servicio, o en un archivo de entorno privado. Para cada negocio necesitas nombre, correo, contraseña inicial única, número visible, ID de la cuenta de WhatsApp Business, ID del número y token de acceso con permiso de envío para ese número. Ambos números deben pertenecer a cuentas accesibles por la app de Meta del piloto. La contraseña y el correo se establecen al iniciar el servicio y cambiarlos invalida las sesiones de esa cuenta. [WhatsApp Business Platform](https://developers.facebook.com/documentation/business-messaging/whatsapp/overview/)
2. Usa un dominio HTTPS exclusivo del portal como `PORTAL_ORIGIN` y una ruta persistente fuera del directorio público como `PORTAL_DB_PATH`. Ejecuta `npm.cmd run build`, inicia una instancia de `npm.cmd start` y conecta su puerto de loopback desde un proxy HTTPS de ese dominio. Si guardas la configuración fuera del proyecto, ejecuta `node --env-file=RUTA_PRIVADA scripts/run-next.mjs --production` desde el directorio del portal. Mantén la demo local y usa una base distinta para la operación real.
3. Registra `/api/whatsapp/webhook` en la app de Meta del piloto con el valor de `META_VERIFY_TOKEN`. Suscribe el campo `messages` para cada cuenta que corresponda. El servidor valida las notificaciones con `META_APP_SECRET` y enruta cada cambio según el ID de cuenta y el ID de número. [Webhooks de Meta](https://developers.facebook.com/docs/graph-api/webhooks/getting-started/)
4. Escribe desde un celular de prueba a ambos números y responde desde cada cuenta del portal. Comprueba que cada respuesta llega del número correcto y que los estados de entrega se actualizan. Da de alta la guía de cada negocio antes de entregar sus accesos.

La bandeja envía texto cuando el contacto escribió dentro de las últimas 24 horas. Los adjuntos entrantes aparecen por tipo. La base de conocimiento es una guía para el equipo que atiende manualmente. El estado **Sin confirmación** indica que el proveedor pudo recibir el envío y se resolverá si llega un estado de entrega.

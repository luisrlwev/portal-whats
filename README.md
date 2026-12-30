# Citas por Whats

Portal de atención por WhatsApp con respuestas automáticas de IA y atención humana. Cada negocio tiene su propia bandeja y base de conocimiento. El portal usa Next.js (Pages Router), React, TypeScript, Node.js 22 y PostgreSQL en Vercel. La demo local conserva SQLite y su archivo existente. Es una aplicación independiente del panel interno de Hago Páginas Web.

La portada comercial vive en `/`, el inicio de sesión en `/login` y el panel en `/dashboard`. Los botones **Solicitar una demo** llevan a un formulario que prepara un mensaje para el WhatsApp del asistente de la agencia. Para cambiar el número público de destino, configura `DEMO_WHATSAPP_NUMBER` en Vercel con el nuevo número en formato internacional y vuelve a desplegar. El visitante confirma el envío desde WhatsApp. Si falta el número, la portada ofrece solicitar la demo por correo. El dominio principal es `https://citasporwhats.com`. La portada usa una foto generada con ImageGen de una dueña de estudio consultando su celular junto a un mostrador, con luz de tarde y tonos oliva y crema (`public/citas-por-whats-portada.webp`).

## Demo guiada

Abre **Probar demo guiada** desde el inicio de sesión o entra a `/demo`. Puedes cambiar entre **Flor de Marea** y **Taller Horizonte**, filtrar la bandeja, simular mensajes y responder como parte del equipo. En el tercer paso puedes conversar con el asistente simulado y ver cuándo solicitaría atención humana.

La demo funciona en el navegador con datos ficticios, funciona sin cuenta y no consume la API de OpenAI ni envía mensajes de WhatsApp. **Reiniciar demo**, cambiar de negocio o recargar la página restaura los ejemplos. La ruta queda disponible cuando se despliega el portal.

## Demo local

Desde `C:\xampp\htdocs\portal-whats`, ejecuta `npm.cmd ci` y luego `npm.cmd run demo`. Abre [el acceso local](http://127.0.0.1:8787/login) y selecciona **Flor de Marea** o **Taller Horizonte**. Los números, cuentas y mensajes de la demo son ficticios. La demo conserva sus cambios en `hpw-portal-whats-demo.sqlite`, en la carpeta temporal del usuario, y usa el mismo archivo que el piloto anterior.

- Abre una conversación y responde manualmente con **Enviar**.
- Usa **Simular mensaje** para recibir un texto de ejemplo. El texto «Hola, ¿puedo hablar con una persona?» crea un pendiente en **Piden atención**.
- Abre **Base de conocimiento** para consultar la guía del equipo, editar información y guardar preguntas frecuentes.
- Cierra sesión para ingresar al otro negocio. El contacto de ejemplo Mariana aparece en ambas bandejas con conversaciones independientes.
- Para probar la agenda, entra a **Clínica Dental Demo** y abre el chat de Lucía. Usa **Simular mensaje** con «Quiero agendar una cita» y vuelve a simular un mensaje con el número del horario que prefieras. La reserva aparece en **Agenda**. En esta clínica de prueba se simulan tanto la solicitud como el envío de WhatsApp, con datos ficticios.

`npm.cmd run typecheck` comprueba TypeScript y `npm.cmd run build` genera la compilación de producción. `npm.cmd test` verifica el recorrido desde la API con eventos firmados y un proveedor simulado. Comprueba separación de accesos e historial, envío desde cada conexión, separación de las guías, manejo de reintentos y estados de entrega, identificación de contactos y cierre de pendientes.

## Activar los accesos en Vercel

1. Conecta una base PostgreSQL exclusiva de `portal-whats`, por ejemplo Neon desde Vercel Marketplace. En las variables de entorno de **Production**, configura la URL privada con credenciales del servicio. El portal prefiere `DATABASE_URL_POOLED`, seguido de `DATABASE_URL` y `POSTGRES_URL`. El rol necesita permiso para crear y utilizar el esquema `portal_whats`. [PostgreSQL en Vercel](https://vercel.com/docs/postgres)
2. Configura `PORTAL_ORIGIN=https://citasporwhats.com` para generar los enlaces del portal con el dominio principal y despliega usando Next.js. Los formularios de acceso admiten el dominio principal y el temporal `https://portal-whats.vercel.app` cuando ambos apuntan al mismo proyecto. Las cuentas y sus datos se cargan desde PostgreSQL. En una instalación nueva, da de alta al superadministrador y crea los negocios desde **Negocios y usuarios**.
3. Si todavía tienes las variables del piloto, verifica los accesos de los negocios guardados en la base después de desplegar esta revisión. Luego elimina `BUSINESS_A_*` y `BUSINESS_B_*` de la configuración de `portal-whats` en Vercel y vuelve a desplegar.

## Dar de alta al superadministrador

1. En tu equipo, guarda `PORTAL_ORIGIN` y la conexión PostgreSQL de `portal-whats` (`DATABASE_URL` o `DATABASE_URL_POOLED`) en un archivo privado fuera del repositorio. Puedes obtener la conexión desde el proveedor de la base. Usa un correo propio que sea distinto de los correos de los negocios.
2. Desde el directorio del proyecto, ejecuta este comando. Sustituye la ruta y el correo por los tuyos.

   ```powershell
   node --experimental-strip-types --env-file='C:\portal-private\portal-whats-admin.env' scripts/bootstrap-admin.mjs admin@ejemplo.com
   ```

3. Abre el enlace que aparece en tu terminal y elige tu contraseña. Es privado, vence en 48 horas y solo se puede usar una vez. Si vence antes de activarlo, puedes repetir el comando con el mismo correo para emitir otro. Después de activarlo, el comando rechaza nuevas altas de superadministrador.
4. [Configura la verificación en dos pasos](#verificación-en-dos-pasos-del-superadministrador) e inicia sesión con ese correo. En **Negocios y usuarios**, da de alta un negocio con el correo de su primer usuario, o invita a otro usuario a un negocio existente. Copia el enlace generado y compártelo directamente con esa persona. El portal no envía correo. Cada usuario activo entra únicamente al negocio asignado.

Para practicar en la demo local, usa `node --experimental-strip-types scripts/bootstrap-admin.mjs admin@demo.example --demo` con la demo en ejecución.

En **Negocios y usuarios**, puedes suspender una cuenta para cerrar sus sesiones y detener su acceso, o reactivarla para que vuelva a iniciar sesión. Si suspendes una invitación pendiente, genera otra después de reactivar la cuenta. **Borrar** elimina el acceso del usuario después de confirmarlo. La bandeja y la base de conocimiento siguen disponibles en el negocio.

Desde la ficha de un negocio, el superadministrador puede usar **Suspender negocio** para cerrar las sesiones de todo su equipo, pausar la recepción y el envío de mensajes en el portal y detener la activación de invitaciones. El historial y la guía se conservan durante la suspensión. **Reactivar negocio** restablece el acceso de las cuentas habilitadas. Cada persona vuelve a iniciar sesión con su contraseña habitual.

En un negocio suspendido aparece **Eliminar negocio**. Al confirmar se borran de Citas por Whats sus cuentas, mensajes, citas, archivos y conexión guardada. La acción es irreversible y se limita a los datos del portal.

El primer usuario de un negocio nuevo es su dueño. Las cuentas iniciales del piloto y las de negocios previamente registrados con un solo usuario reciben ese perfil. Si un negocio tiene varios usuarios existentes y requiere asignar a su dueño, el superadministrador puede hacerlo en **Negocios y usuarios**.

El dueño administra a sus colaboradores en **Equipo**. El superadministrador también puede hacerlo en **Negocios y usuarios**. Un colaborador puede responder conversaciones y agregar preguntas frecuentes de su negocio. El dueño puede editar la guía completa. Cambiar el correo de un colaborador cierra sus sesiones y requiere que active su cuenta con una invitación al correo nuevo. Si la cuenta está suspendida, reactívala y genera su invitación.

En **Personalización**, el dueño elige el color del portal y puede subir un logotipo PNG, JPG o WebP de hasta 5 MB. El navegador reduce las imágenes grandes al tamaño del logotipo antes de enviarlas. El equipo ve la identidad del negocio al entrar en su portal. El dueño puede quitar el logotipo o volver al color predeterminado.

Usa **Abrir soporte** cuando necesites consultar las conversaciones o la base de conocimiento de un negocio. La vista es de solo lectura, dura hasta 15 minutos y registra el acceso con la identidad del superadministrador. Usa **Volver a administración** para terminar el acceso.

Si el correo del primer superadministrador ya pertenece a una cuenta activa de un negocio, despliega primero esta revisión en Production. Luego ejecuta el comando con `--move-business-account-to` y un correo libre para el negocio.

```powershell
node --experimental-strip-types --env-file='C:\portal-private\portal-whats-admin.env' scripts/bootstrap-admin.mjs actual@ejemplo.com --move-business-account-to nuevo-negocio@ejemplo.com
```

En una sola transacción, el comando cambia el correo de la cuenta del negocio y genera la invitación de superadministrador para el correo anterior. El negocio conserva su contraseña, bandeja y base de conocimiento. Si necesitas renovar la invitación, ejecuta el comando sin `--move-business-account-to`. En PostgreSQL el acceso de una cuenta ya registrada se toma de la base de datos.

Puedes ejecutar la prueba contra PostgreSQL definiendo `PORTAL_TEST_DATABASE_URL` con una base de pruebas vacía y ejecutando `npm.cmd test`. La prueba crea sus dos cuentas de ejemplo, verifica la persistencia después de reiniciar el servidor y escribe datos de prueba en esa base.

## Verificación en dos pasos del superadministrador

El superadministrador usa su contraseña y un código de seis dígitos de una app autenticadora. Se puede usar cualquier app compatible con TOTP. Los propietarios y colaboradores siguen entrando con su contraseña.

1. Genera la clave de cifrado en una terminal privada con `node -p "require('node:crypto').randomBytes(32).toString('base64')"`. Guarda el mismo valor como `PORTAL_ADMIN_MFA_KEY` en las variables sensibles de **Production** en Vercel y en tu archivo privado de mantenimiento. Este archivo también contiene el origen y la conexión de PostgreSQL.
2. Con la cuenta de superadministrador activa, ejecuta el siguiente comando. En una instalación existente, puedes preparar el autenticador antes del despliegue con este comando.

   ```powershell
   node --experimental-strip-types --env-file='C:\portal-private\portal-whats-admin.env' scripts/configure-admin-mfa.mjs admin@ejemplo.com
   ```

3. En el autenticador, agrega una cuenta llamada **Citas por Whats**, selecciona la opción basada en tiempo e introduce la clave que aparece en la terminal. El código usa seis dígitos, un periodo de 30 segundos y SHA-1. Conserva la clave en un lugar privado.
4. Después de desplegar con esa variable, entra en `/login` con tu contraseña y el código del autenticador. Las sesiones administrativas anteriores se cierran al configurar la clave y los códigos aceptados solo se pueden usar una vez.

Si pierdes el autenticador, repite el comando con `--replace` desde el equipo de mantenimiento. Se invalida la clave anterior y se cierran las sesiones administrativas activas. Si pierdes o cambias `PORTAL_ADMIN_MFA_KEY`, guarda primero el valor nuevo en ambos entornos y vuelve a configurar el autenticador con `--replace`.

Para practicar localmente, configura otra clave con `PORTAL_ADMIN_MFA_KEY` en la terminal de la demo y ejecuta `node --experimental-strip-types scripts/configure-admin-mfa.mjs admin@demo.example --demo` desde una terminal con la misma variable.

## Probar y activar la IA

Cada pregunta frecuente admite un archivo PDF, JPG, PNG o WebP de hasta 4 MB, por ejemplo un menú. Al guardar la pregunta, el portal crea un enlace que puede abrir cualquier persona que lo reciba. Al quitar el archivo y guardar, el enlace deja de funcionar. La IA puede compartir el enlace en el chat de prueba y por WhatsApp usando el texto de la pregunta frecuente como referencia. Escribe en la guía los horarios, precios y otros datos que la IA deba contestar directamente. Las URL de las respuestas se muestran como enlaces clicables.

1. Crea una clave de API de OpenAI para la agencia. Guarda `OPENAI_API_KEY` como variable sensible en **Production** de Vercel y vuelve a desplegar. El modelo predeterminado es `gpt-6.1-terra`. `OPENAI_MODEL` permite elegir otro modelo compatible con Responses, Structured Outputs y el nivel de razonamiento `low`. [Guía inicial de OpenAI](https://developers.openai.com/api/docs/quickstart) · [Modelo predeterminado](https://developers.openai.com/api/docs/models/gpt-6.1-terra)
2. El dueño guarda su **Base de conocimiento** y usa **Asistente de IA → Chat de prueba**. Puede hacer preguntas de seguimiento, revisar cuándo el asistente pediría apoyo humano y elegir **Nuevo chat** para volver a probar desde cero tras ajustar la guía. La prueba usa la guía guardada y hasta los ocho mensajes previos. El historial se conserva en la página actual y el chat no envía mensajes a WhatsApp.
3. Cuando la agencia configura OpenAI, las respuestas automáticas quedan activadas por defecto para los negocios sin una preferencia guardada. Con WhatsApp conectado, la IA contesta en texto y canaliza al equipo cuando se necesita atención humana. El dueño puede desactivarlas en **Base de conocimiento → Asistente de IA**.
4. Con la atención automática activa, el portal descarga las notas de voz de WhatsApp, las transcribe con `gpt-transcribe` y guarda el texto en la bandeja. La IA usa la transcripción y la guía del negocio para responder. Se procesan formatos compatibles, como OGG/Opus, M4A y MP3, hasta 16 MiB. Si el audio falla o supera los límites de formato, tamaño o cupo, el equipo encuentra la conversación en **Piden atención**. [Transcripción en OpenAI](https://developers.openai.com/api/docs/guides/speech-to-text)

En **Superadministrador → Uso de IA**, la agencia puede comparar negocios, consultar el gasto estimado y ajustar el cupo mensual de cada negocio. El reporte de OpenAI registra llamadas de prueba, respuestas automáticas, transcripciones, tokens y gasto estimado en USD. La transcripción y la respuesta usan el mismo lugar del cupo de conversaciones. Las solicitudes sin datos de uso o con un modelo sin tarifa configurada quedan por estimar. El reporte y la configuración del cupo son exclusivos del superadministrador. [Tarifas de GPT-6.1 Terra](https://developers.openai.com/api/docs/models/gpt-6.1-terra) · [Tarifas de GPT-Transcribe](https://developers.openai.com/api/docs/models/gpt-transcribe)

El cupo predeterminado es de **1,000 conversaciones automáticas por negocio y por mes UTC**. El primer intento automático de cada conversación ocupa un lugar en el mes y sus siguientes mensajes usan el mismo lugar. El chat de prueba queda fuera del cupo. La migración del mes en curso recupera las conversaciones que ya tienen mensajes de IA guardados.

El dueño recibe un aviso dentro del portal al llegar al **80%** y otro al agotar el cupo. Las conversaciones nuevas que exceden el límite quedan en **Piden atención** para el equipo. La IA puede continuar con las conversaciones que ya contaron ese mes. Un cupo de **0** pausa las respuestas automáticas del negocio. El contador se renueva al empezar el mes siguiente.

## Conectar un número que ya usa WhatsApp Business

1. En la app de Meta de la agencia, agrega WhatsApp y crea una configuración de **Facebook Login for Business → WhatsApp Embedded Signup**. Para autorizar números desde el dominio principal, agrega `https://citasporwhats.com` al SDK y `https://citasporwhats.com/conectar-whatsapp` en **Valid OAuth redirect URIs**. Conserva la configuración del dominio temporal mientras la uses en las pruebas. Prueba con una cuenta que tenga un rol en la app de Meta. Para dueños externos, completa la verificación de acceso como Tech Provider y solicita acceso avanzado a `whatsapp_business_management` y `whatsapp_business_messaging`. [Configurar Embedded Signup](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/implementation) · [Verificación de Tech Provider](https://developers.facebook.com/docs/development/release/tech-providers)
2. En **Production** de Vercel, captura `META_APP_ID`, `META_APP_SECRET`, `META_GRAPH_VERSION` (por ejemplo `v27.0`), `META_VERIFY_TOKEN`, `META_WHATSAPP_TOKEN_KEY` y `META_WHATSAPP_CONFIG_ID`. El token de verificación lo eliges tú y debe tener al menos 24 caracteres. Genera una clave permanente de 32 bytes con `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"`. Guarda los secretos en las variables sensibles de Vercel. La clave cifra los tokens que se guardan por negocio.
3. Despliega el portal y registra `https://portal-whats.vercel.app/api/whatsapp/webhook` como callback del objeto `whatsapp_business_account`, usando tu `META_VERIFY_TOKEN`. Activa los campos `messages`, `smb_message_echoes` y `account_update`. [Webhooks de Coexistencia](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users)
4. El dueño abre **Conexión de WhatsApp**, elige en Meta el número que ya usa en WhatsApp Business y completa la autorización. Para este piloto de mensajes nuevos, omite compartir el historial cuando Meta te lo pregunte. Prueba enviando un mensaje al negocio desde otro número y respondiendo una vez desde el portal y otra desde el celular.
5. El dueño consulta la vigencia y el último mensaje en **Conexión de WhatsApp**. El superadministrador ve el estado de cada número en **Negocios y usuarios**. Los avisos en el portal aparecen a partir de los 14 días anteriores al vencimiento. Para renovar, el dueño pulsa **Reconectar este número** y selecciona el mismo número y la misma cuenta en Meta. Las conversaciones guardadas permanecen en la bandeja.

### Pendientes antes de abrir a clientes

- Validar Coexistencia con un número real en atención manual y grabar el recorrido de alta y mensajería para App Review. Completar la verificación de la agencia y obtener acceso avanzado a `whatsapp_business_management` y `whatsapp_business_messaging`. Probar la autorización con un dueño externo. Si se adopta un dominio definitivo, actualizar `PORTAL_ORIGIN`, los dominios y redireccionamientos de Meta y el callback del webhook. [Requisitos de Tech Provider](https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/get-started-for-tech-providers)
- Crear una configuración de Embedded Signup con token de usuario del sistema de integración empresarial y caducidad **Nunca**, si Meta ofrece esa opción. Comprobar en el servidor la validez, los permisos y la fecha efectiva de caducidad del token emitido antes de usar la configuración con clientes. El cambio de configuración se aplica a autorizaciones nuevas. Los tokens de 60 días del piloto requieren reautorización para sustituirlos. [Tipos de token de Meta](https://developers.facebook.com/documentation/facebook-login/facebook-login-for-business#supported-access-tokens) · [Consulta de vigencia del token](https://developers.facebook.com/docs/graph-api/reference/debug_token/)
- Agregar en el portal una opción para que el dueño vuelva a autorizar el mismo número y avisos por negocio cuando un token esté por vencer o pierda acceso. Validar que el nuevo token corresponda al negocio y número antes de sustituirlo, conservar el token anterior hasta confirmar la nueva autorización y preservar el historial y la base de conocimiento. Probar la reautorización y los mensajes en ambos sentidos antes de renovar las conexiones del piloto.

La demo local permite probar la bandeja y responder con mensajes simulados.

En un servidor propio, también puedes usar `PORTAL_DB_PATH` con una ruta SQLite persistente fuera de la carpeta pública. Ejecuta `npm.cmd run build`, inicia el portal con `npm.cmd start` y conecta su puerto de loopback desde un proxy HTTPS. Para cargar un archivo privado de variables, usa `node --env-file=RUTA_PRIVADA scripts/run-next.mjs --production`.

La bandeja envía texto cuando el contacto escribió dentro de las últimas 24 horas. Los adjuntos entrantes aparecen por tipo. La base de conocimiento es una guía para el equipo que atiende manualmente. El estado **Sin confirmación** indica que el proveedor pudo recibir el envío y se resolverá si llega un estado de entrega.

## Bandeja de equipo

En **Conversaciones**, busca por nombre, número, usuario o texto de cualquier mensaje del negocio. Puedes combinar la búsqueda con **Piden atención**, el estado de la conversación o el filtro de asignación.

El dueño puede elegir a cualquier integrante activo de su equipo en **Responsable**. Un colaborador puede tomar una conversación sin asignar y actualizar o liberar las que tiene a su cargo. Si se suspende o se retira el acceso de un integrante, sus conversaciones quedan sin responsable.

Cada conversación puede quedar **Abierta**, **En seguimiento** o **Resuelta**. Al resolverla, se retira de **Piden atención**. Si el contacto vuelve a escribir, el portal la reabre y conserva su responsable e historial. En modo soporte se puede consultar este seguimiento.

## Avisos push para el dueño

Genera un par de claves con `npm exec -- web-push generate-vapid-keys`. Guarda ambas en Production de Vercel como `PUSH_VAPID_PUBLIC_KEY` y `PUSH_VAPID_PRIVATE_KEY` y vuelve a desplegar. Conserva el mismo par entre despliegues para mantener las suscripciones existentes.

Desde cada dispositivo, el dueño entra en **Mi cuenta → Notificaciones de atención → Activar avisos** y acepta el permiso del navegador. En iPhone o iPad con iOS o iPadOS 16.4 en adelante, primero agrega Citas por Whats a la pantalla de inicio y abre el portal desde su icono. [Compatibilidad con Web Push en iPhone y iPad](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)

El aviso se envía cuando un chat pasa a **Piden atención**. Al tocarlo, el portal abre ese filtro. El aviso oculta el nombre, el número y el contenido de los mensajes. El dueño puede desactivarlo en el mismo dispositivo desde **Mi cuenta**.

## Agenda propia

En **Agenda → Calendario**, el equipo puede recorrer las semanas y elegir un día para consultar sus horarios libres, ocupados y bloqueados. En **Próximas citas** puede consultar el contacto y el estado de la confirmación. Desde ambas vistas, **Ver ficha** abre el nombre, el número de WhatsApp y el historial del cliente, con citas programadas, pasadas y canceladas. El dueño puede bloquear y desbloquear días desde el calendario, o usar **Disponibilidad** para definir los días de atención, el horario, la duración de la cita, la zona horaria y las reservas por WhatsApp. Cada negocio tiene su propia agenda.

Con WhatsApp conectado y la atención automática activa, el asistente interpreta las solicitudes de cita, turno o reserva y consulta la agenda del negocio. Ofrece hasta tres horarios numerados en los próximos 14 días. El cliente puede responder «1», «2» o «3» según la lista de su conversación, que vence en 15 minutos. Al recibir el número, el portal verifica la disponibilidad y guarda la cita y su confirmación en una sola transacción. Si otro contacto ya reservó, ofrece opciones nuevas. El portal limita el piloto a una cita futura activa por conversación.

**Agenda** muestra el estado del envío de la confirmación. El dueño puede cancelar una cita y liberar el horario. Los cambios que el equipo gestione desde la agenda se comunican al cliente desde **Conversaciones**. La agenda se guarda en la base de datos del portal.

Para compartir la ubicación al confirmar una cita, el dueño guarda la dirección y el enlace de Google Maps en **Base de conocimiento** y activa **Incluir la ubicación en la confirmación por WhatsApp** en **Agenda → Disponibilidad**. La opción empieza desactivada por negocio. La confirmación agrega los datos disponibles al momento de reservar.

### Resumen diario por WhatsApp

1. Guarda un `CRON_SECRET` aleatorio como variable de **Production** en Vercel y despliega la revisión. La programación `agenda-digest` revisa cada 15 minutos los negocios que tienen el resumen habilitado. Usa la zona horaria de la agenda y en Hobby puede enviar el aviso dentro del intervalo siguiente a la hora elegida. [Configurar una ruta de Vercel Schedules](https://vercel.com/docs/schedules/handle-runs#path-targets) · [Frecuencia y límites por plan](https://vercel.com/docs/schedules/limits#frequency-and-jitter)
2. En la cuenta de WhatsApp Business del negocio, crea y solicita aprobación para una **plantilla de texto** con parámetros posicionales en el cuerpo. Usa el nombre `resumen_diario_citas` e idioma Español (México), `es_MX`, o indica el nombre y el código de la plantilla aprobada en el portal. Usa cuatro variables, sin cabecera ni botones con variables. [Plantillas de texto de WhatsApp](https://www.postman.com/meta/whatsapp-business-platform/request/o65u5m5/send-message-template-text)

   ```text
   Resumen de la agenda para el {{1}}. Tienes {{2}} citas programadas.
   Horarios y clientes: {{3}}.
   Consulta {{4}} para ver la agenda completa o desactivar este aviso.
   ```

   Ejemplos en ese orden: `17 de diciembre de 2026`, `2`, `09:00 Ana · 11:30 Luis`, `https://citasporwhats.com/dashboard`.

3. El dueño abre **Agenda → Resumen diario**, elige la hora, escribe su número receptor con código de país y activa el resumen. El receptor debe ser distinto del WhatsApp que el negocio usa como remitente. La vista muestra el estado del último intento. El resumen usa las citas de ese día, omite las canceladas e incluye un enlace al portal para ver el listado completo. Si el día está vacío, el resumen indica que hay cero citas. El horario y el destinatario se guardan por negocio.

## Prioridades del portal

1. **Privacidad y eliminación de datos.** Configurar `PORTAL_PRIVACY_RESPONSIBLE_NAME` y `PORTAL_PRIVACY_ADDRESS` en Production de Vercel con el nombre y domicilio aprobados para el aviso. El siguiente despliegue los muestra públicamente en `/privacidad`. Registrar esa ruta como política y `/eliminacion-de-datos` como URL de instrucciones en **Configuración de la app → Básica** de Meta. [Campos de Meta](https://developers.facebook.com/documentation/development/create-an-app/app-dashboard/basic-settings)
2. **Estado y reconexión de WhatsApp.** Mostrar el estado del número, la actividad y la vigencia de la autorización por negocio. Permitir reautorizar el mismo número.
3. **Demo guiada.** Probar la bandeja, la atención manual y el asistente con datos ficticios.
4. **Bandeja de equipo.** Buscar conversaciones, asignarlas y dar seguimiento a su estado.
5. **Cupo mensual de IA.** El superadministrador ajusta el límite de conversaciones automáticas por negocio. El dueño recibe avisos dentro del portal.

### Integraciones para una fase futura

Después de validar WhatsApp con un negocio externo, retomar **Facebook Messenger** e **Instagram Direct**. Cada dueño podrá conectar su Página de Facebook o su cuenta profesional de Instagram desde el portal. La integración aprovechará la bandeja, la base de conocimiento, el asistente y la atención humana de cada negocio. Antes de ofrecerla a clientes, probar ambos canales con cuentas propias y tramitar los permisos de mensajería correspondientes en Meta.

**Stripe Checkout y Billing** para suscripciones mensuales en MXN. Aplicar la promoción de $999 durante los primeros dos meses a los primeros tres negocios y cobrar $1,299 al mes a partir del tercero. Al confirmar el primer pago, crear el negocio y enviar al dueño la invitación para activar su acceso. Gestionar renovaciones, pagos fallidos, cancelaciones y reactivaciones conservando la agenda y el historial del negocio. Probar en modo de prueba y habilitar cobros reales después de validar la conexión de WhatsApp con un negocio externo.

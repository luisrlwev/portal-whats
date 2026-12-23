import Link from 'next/link';
import { PrivacyPage } from '../components/PrivacyPage.tsx';
import { dataDeletionPath } from '../privacy.ts';
import type { PrivacyDetails } from '../privacy.ts';
import { getPrivacyDetails } from '../server/privacy.ts';

export const getStaticProps = getPrivacyDetails;

export default function PrivacyNotice({ details }: { details: PrivacyDetails }) {
  return <PrivacyPage title="Aviso de privacidad">
    <p>Citas por Whats es un servicio de {details.responsibleName}, que opera bajo la marca Hago Páginas Web, con domicilio en {details.publicAddress}.
      Para asuntos de privacidad, escribe a <a className="text-link" href={`mailto:${details.contactEmail}`}>{details.contactEmail}</a>.</p>

    <h2>Datos que tratamos</h2>
    <p>El portal usa el correo, el rol y los datos de acceso de los usuarios, así como el nombre del negocio.
      Al vincular WhatsApp Business, guarda los identificadores de la cuenta y del número y almacena cifrada la autorización de Meta.
      La bandeja procesa los nombres, números o identificadores disponibles de los contactos, el contenido de los mensajes y los datos necesarios para registrar su envío y entrega.
      El negocio también puede incluir texto y adjuntos en su base de conocimiento. Los mensajes y los archivos pueden contener datos sensibles si una persona los comparte con el negocio.</p>

    <h2>Para qué usamos los datos</h2>
    <p>Usamos estos datos para administrar las cuentas del portal, vincular WhatsApp Business, recibir y enviar mensajes, mostrar el historial al personal autorizado,
      organizar y confirmar citas cuando la agenda está habilitada, operar el servicio y atender solicitudes de soporte.
      Si escribiste a un negocio por WhatsApp, también puedes consultar el aviso de ese negocio para saber cómo usa tu información.</p>

    <h2>Solicitudes de demostración</h2>
    <p>Usamos tu nombre y correo electrónico para identificar y responder tu solicitud, coordinar la demostración y dar seguimiento a esa solicitud.
      El formulario también pide el nombre de tu negocio y te permite indicar un horario de contacto para preparar la demo.
      Al pulsar «Continuar en WhatsApp», los datos que ingresaste se incluyen en un mensaje prellenado.
      Recibimos tu solicitud en el WhatsApp de Hago Páginas Web cuando tú envías el mensaje.</p>

    <h2>Medición del sitio público</h2>
    <p>Usamos Google Analytics mediante Google Tag Manager para medir visitas y entender cómo se usan la portada, la guía de citas y la demo. Google Analytics puede utilizar cookies para esa medición.</p>

    <h2>Proveedores y funciones opcionales</h2>
    <p>Usamos Meta para integrar WhatsApp Business, Vercel para alojar el portal y Prisma Postgres para guardar datos.
      Si el negocio activa el resumen diario de citas, se envían por WhatsApp los horarios y los nombres disponibles de los contactos al número indicado por su dueño.
      Cuando la atención con IA está activa o el dueño usa el chat de prueba, el portal envía a OpenAI la pregunta, el contexto reciente y la información de la guía necesaria para generar la respuesta.
      Para atender una nota de voz con IA, el portal envía el audio a OpenAI para transcribirlo. Guarda el texto en la conversación del negocio y usa esa transcripción para preparar la respuesta.
      Las personas que reciban el enlace de un archivo publicado en las preguntas frecuentes pueden abrirlo.</p>

    <h2>Conservación y seguridad</h2>
    <p>Conservamos los datos durante el tiempo necesario para prestar el servicio y atender las solicitudes relacionadas con él.
      Cuando corresponda eliminarlos, solo conservamos temporalmente la información que debamos retener para cumplir obligaciones aplicables.</p>
    <p>El acceso se limita por negocio y por rol. El portal usa una cookie de sesión para mantener el acceso y protege las contraseñas mediante un hash.</p>

    <h2>Tus derechos y opciones</h2>
    <p>Puedes solicitar acceso, rectificación, cancelación u oposición al tratamiento de tus datos. También puedes solicitar la limitación de su uso o revocar tu consentimiento cuando corresponda.
      Sigue las <Link href={dataDeletionPath} className="text-link">instrucciones para enviar tu solicitud</Link> e indica el derecho que quieres ejercer.</p>
    <p>Publicaremos las actualizaciones de este aviso en esta página. Este aviso se actualizó el {details.publishedOn}.</p>
  </PrivacyPage>;
}

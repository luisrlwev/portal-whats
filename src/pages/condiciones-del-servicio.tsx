import Link from 'next/link';
import { PrivacyPage } from '../components/PrivacyPage.tsx';
import { dataDeletionPath, privacyNoticePath } from '../privacy.ts';
import { getPrivacyAvailability } from '../server/privacy.ts';
import { agencyEmail, agencyName, siteName } from '../site.ts';

export const getStaticProps = getPrivacyAvailability;

export default function TermsOfService({ privacyAvailable }: { privacyAvailable: boolean }) {
  return <PrivacyPage title="Condiciones del servicio" privacyAvailable={privacyAvailable}>
    <p>{siteName} es un servicio de {agencyName} para negocios que atienden conversaciones y gestionan citas por WhatsApp.
      Estas condiciones se aplican al uso del portal y a los planes que contrates con nosotros.
      Para dudas sobre el servicio, escribe a <a className="text-link" href={`mailto:${agencyEmail}`}>{agencyEmail}</a>.</p>

    <h2>Qué incluye el servicio</h2>
    <p>El portal reúne una bandeja compartida, una base de conocimiento y una agenda por negocio. El plan mensual incluye la configuración inicial y
      está pensado para un negocio con un número de WhatsApp. Las funciones de mensajería requieren que el negocio autorice la conexión de su número
      en WhatsApp Business y que la integración esté disponible para su cuenta.</p>

    <h2>Acceso y uso de WhatsApp</h2>
    <p>El titular de la cuenta debe tener autorización para conectar el número del negocio y dar acceso a su equipo.
      Mantén las credenciales en privado y avísanos si detectas un acceso indebido. Envía mensajes a personas a las que puedas contactar
      y respeta sus solicitudes para dejar de recibirlos, así como las reglas de WhatsApp Business sobre mensajes y plantillas.</p>

    <h2>Asistente y agenda</h2>
    <p>El asistente usa la información que tu negocio configura en la base de conocimiento. Mantén al día los horarios y servicios,
      y revisa las respuestas y citas que requieran confirmación de tu equipo. Puedes ajustar la atención automática y responder manualmente.
      Si se alcanza el límite mensual de conversaciones con IA del plan, las conversaciones nuevas pasan a atención manual.</p>

    <h2>Precios, pago y cancelación</h2>
    <p><Link href="/#lanzamiento" className="text-link">Contáctanos para consultar el plan mensual y las promociones vigentes</Link>.
      Antes de contratar, te confirmaremos el importe total, el periodo de servicio y la forma de pago.
      Los cargos de Meta por mensajes de plantilla se aplican por separado cuando correspondan.</p>
    <p>Para cancelar el servicio o solicitar la reactivación de un negocio suspendido por falta de pago, escribe al correo de contacto.
      Te confirmaremos la fecha en que se hará efectivo el cambio según las condiciones de tu contratación y los derechos que te correspondan.</p>

    <h2>Privacidad y soporte</h2>
    <p>El negocio debe informar a sus contactos sobre el uso de sus datos y gestionar los permisos que correspondan para atender sus conversaciones y citas.
      {privacyAvailable && <> Consulta el <Link href={privacyNoticePath} className="text-link">aviso de privacidad</Link> para conocer cómo se tratan los datos
        y las <Link href={dataDeletionPath} className="text-link">instrucciones de eliminación</Link> para enviar una solicitud.</>}</p>
    <p>Para reportar un problema o enviar una queja, escribe a <a className="text-link" href={`mailto:${agencyEmail}`}>{agencyEmail}</a> e indica el nombre de tu negocio.</p>
  </PrivacyPage>;
}

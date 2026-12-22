import Link from 'next/link';
import { PrivacyPage } from '../components/PrivacyPage.tsx';
import { privacyNoticePath } from '../privacy.ts';
import type { PrivacyDetails } from '../privacy.ts';
import { getPrivacyDetails } from '../server/privacy.ts';

export const getStaticProps = getPrivacyDetails;

export default function DataDeletionInstructions({ details }: { details: PrivacyDetails }) {
  const emailLink = `mailto:${details.contactEmail}?subject=${encodeURIComponent('Eliminación de datos de Citas por Whats')}`;

  return <PrivacyPage title="Eliminación de datos">
    <p>Puedes pedir la eliminación de los datos que Citas por Whats guarda sobre tu cuenta o una conversación atendida desde el portal.</p>

    <h2>Cómo enviar la solicitud</h2>
    <ol>
      <li>Escribe a <a className="text-link" href={emailLink}>{details.contactEmail}</a> con el asunto <strong>Eliminación de datos de Citas por Whats</strong>.</li>
      <li>Indica qué datos quieres eliminar. Para una cuenta, incluye el correo con que ingresas. Para una conversación, indica el nombre del negocio
        y el número desde el cual le escribiste. Mantén tus contraseñas y códigos de WhatsApp en privado.</li>
      <li>Revisaremos la solicitud. Si necesitamos confirmar tu identidad o autorización, te indicaremos cómo hacerlo por un canal seguro.
        Después te informaremos el resultado y, si aplica, los datos que debamos conservar y el motivo.</li>
    </ol>

    <h2>Alcance de la solicitud</h2>
    <p>Estas instrucciones cubren los datos guardados por Citas por Whats. Los mensajes que se conserven en WhatsApp o en los dispositivos de los participantes
      se gestionan en esos servicios. Consulta el <Link className="text-link" href={privacyNoticePath}>aviso de privacidad</Link> para conocer los demás derechos que puedes ejercer.</p>
  </PrivacyPage>;
}

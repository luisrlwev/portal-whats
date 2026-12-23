import Head from 'next/head';
import Link from 'next/link';
import { SiteLogo } from '../components/SiteLogo.tsx';
import { agencyName, appointmentGuidePath, siteName, siteOrigin } from '../site.ts';

const title = 'Cómo organizar las citas de tu negocio por WhatsApp';
const description = 'Aprende qué datos pedir, cómo confirmar un horario y qué probar antes de automatizar las citas de tu negocio por WhatsApp.';

export default function AppointmentGuide() {
  return <div className="landing">
    <Head>
      <title>{`${title} | ${siteName}`}</title>
      <meta name="description" content={description} />
      <link rel="canonical" href={`${siteOrigin}${appointmentGuidePath}`} />
    </Head>
    <a href="#contenido" className="landing-skip">Ir al contenido</a>
    <header className="landing-header">
      <div className="landing-container landing-guide-header">
        <SiteLogo className="landing-brand" />
        <Link className="landing-text-link" href="/#como-funciona">Ver cómo funciona</Link>
      </div>
    </header>

    <main id="contenido" className="landing-container landing-guide" tabIndex={-1}>
      <article>
        <header>
          <h1>{title}</h1>
          <p className="landing-guide-byline">Por {agencyName}</p>
          <p>Si tu negocio recibe reservas por WhatsApp, puedes ahorrar mensajes si dejas claras tres cosas desde el inicio: qué necesita el cliente, qué horarios están libres y cuándo queda confirmada la cita.</p>
        </header>

        <section>
          <h2>Define qué se puede reservar</h2>
          <p>Anota tus días de atención, cuánto dura cada cita y cuándo tienes que bloquear horarios. Una prueba de maquillaje y un servicio completo pueden necesitar tiempos distintos. Si el cliente pide «una cita» sin dar más detalles, pregunta primero qué servicio busca.</p>
          <p>Revisa la misma agenda antes de ofrecer horarios, incluso si alguien de tu equipo recibió la reserva por teléfono o en el local.</p>
        </section>

        <section>
          <h2>Ofrece horarios concretos</h2>
          <p>Da una o dos opciones con día y hora. Así el cliente puede elegir en un mensaje y tú sabes exactamente qué espacio apartar.</p>
          <blockquote>Para la prueba de maquillaje tengo espacio el jueves 18 a las 12:00 p. m. o el viernes 19 a las 10:30 a. m. ¿Cuál te queda mejor?</blockquote>
          <p>Cuando el cliente elija, vuelve a comprobar el espacio antes de guardarlo y enviar la confirmación.</p>
        </section>

        <section>
          <h2>Confirma la cita en el mismo chat</h2>
          <p>Incluye el servicio, la fecha, la hora y la dirección si la cita es presencial. Aclara si la reserva ya quedó hecha y deja un modo de avisar si necesita cambiarla.</p>
          <blockquote>Tu prueba de maquillaje quedó confirmada para el jueves 18 a las 12:00 p. m. Te esperamos en el estudio. Si necesitas mover la cita, avísanos por este chat.</blockquote>
          <p>Si hay un cambio, actualiza también la agenda para que el horario que se liberó vuelva a estar disponible.</p>
        </section>

        <section>
          <h2>Haz tres pruebas antes de automatizar</h2>
          <ol>
            <li>Pide una cita desde otro número y comprueba que la confirmación coincide con lo que aparece en tu agenda.</li>
            <li>Solicita de nuevo ese mismo horario y comprueba que se ofrece una alternativa.</li>
            <li>Pide hablar con alguien del equipo y verifica que una persona puede continuar la conversación.</li>
          </ol>
          <p>Con Citas por Whats, tu equipo puede definir la disponibilidad, revisar las reservas en el portal e intervenir desde la bandeja. Si quieres ver el flujo con tu negocio, podemos revisar también si tu número de WhatsApp Business es compatible con la conexión.</p>
        </section>

        <div className="landing-hero-actions">
          <Link className="landing-button" href="/#solicitar-demo">Solicitar una demo</Link>
          <Link className="landing-text-link" href="/demo">Probar la bandeja y el asistente</Link>
        </div>
      </article>
    </main>
  </div>;
}

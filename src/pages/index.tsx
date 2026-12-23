import Head from 'next/head';
import Image from 'next/image';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import type { GetStaticProps } from 'next';
import { DemoRequestForm } from '../components/DemoRequestForm.tsx';
import { demoWhatsAppNumber } from '../demo-request.ts';
import { PrivacyLinks } from '../components/PrivacyPage.tsx';
import { SiteLogo } from '../components/SiteLogo.tsx';
import { getPrivacyAvailability } from '../server/privacy.ts';
import { agencyDemoWhatsApp, agencyEmail, agencyName, appointmentGuidePath, portalDashboardPath, portalLoginPath, siteName, siteOrigin } from '../site.ts';

interface LandingProps { privacyAvailable: boolean; demoNumber: string | null }

export const getStaticProps: GetStaticProps<LandingProps> = async context => {
  const result = await getPrivacyAvailability(context);
  const privacyAvailable = 'props' in result && (await result.props).privacyAvailable;
  return { props: { privacyAvailable, demoNumber: demoWhatsAppNumber(process.env.DEMO_WHATSAPP_NUMBER ?? agencyDemoWhatsApp) } };
};

const cover = '/citas-por-whats-portada.webp';
const pageTitle = `Citas por WhatsApp para negocios | ${siteName}`;
const description = 'Agenda y confirma citas por WhatsApp con IA. Ofrece horarios disponibles, registra reservas y atiende en equipo. Prueba la demo sin registro.';
const homeUrl = `${siteOrigin}/`;
const websiteData = { '@context': 'https://schema.org', '@type': 'WebSite', name: siteName, url: homeUrl, inLanguage: 'es-MX' };
const times = ['10:30 a. m.', '12:00 p. m.'];

const features = [
  { icon: '▦', title: 'Tú decides qué se puede reservar', body: 'Define los días de atención, la duración de las citas y las fechas bloqueadas. El asistente ofrece los espacios libres de tu agenda.' },
  { icon: '≋', title: 'Responde las preguntas de siempre', body: 'Agrega tus servicios, precios y preguntas frecuentes a la guía del negocio. El asistente la usa para responder mensajes y notas de voz.' },
  { icon: '↔', title: 'Tu equipo puede tomar la conversación', body: 'Lee, responde y asigna chats desde una bandeja compartida. Cuando hace falta atención personal, tu equipo puede continuar desde ahí.' },
];

const questions = [
  { title: '¿Tengo que cambiar mi número?', answer: 'Si Meta permite conectar tu número actual, tus clientes pueden seguir escribiéndote ahí y tú puedes seguir usando WhatsApp Business en el celular. Revisamos la compatibilidad contigo antes de conectarlo.' },
  { title: '¿Qué pasa con mis chats anteriores?', answer: 'Puedes conservar tus conversaciones previas en WhatsApp Business. Durante la conexión puedes omitir compartir el historial y empezar a atender mensajes nuevos desde el portal.' },
  { title: '¿Cómo se cuentan las conversaciones con IA?', answer: 'El primer intento de respuesta automática en cada conversación cuenta una vez al mes. Los siguientes mensajes de esa misma conversación usan el mismo lugar. Al agotar el cupo, tu equipo puede atender los chats nuevos desde la bandeja.' },
  { title: '¿Qué voy a ver en la demo?', answer: 'Te mostramos cómo se configura la disponibilidad, cómo se confirma una cita y cómo puede intervenir tu equipo si una conversación necesita atención personal.' },
];

function useLandingReveals() {
  const landing = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = landing.current;
    if (!root || !('IntersectionObserver' in window) || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.remove('landing-reveal-pending');
        observer.unobserve(entry.target);
      }
    }, { rootMargin: '0px 0px -6% 0px' });

    const elements = Array.from(root.querySelectorAll<HTMLElement>('[data-reveal]'))
      .filter(element => element.getBoundingClientRect().top >= window.innerHeight);
    for (const element of elements) {
      element.classList.add('landing-reveal-ready', 'landing-reveal-pending');
      observer.observe(element);
    }

    return () => {
      observer.disconnect();
      for (const element of elements) element.classList.remove('landing-reveal-ready', 'landing-reveal-pending');
    };
  }, []);
  return landing;
}

function DemoButton() {
  return <a className="landing-button" href="#solicitar-demo">
    Solicitar una demo <span aria-hidden="true">↗</span>
  </a>;
}

function BookingExample() {
  const [selected, setSelected] = useState<string | null>(null);

  return <div className="landing-chat" data-reveal="after" role="group" aria-label="Ejemplo interactivo de una reserva">
    <div className="landing-chat-header">
      <span className="landing-chat-avatar" aria-hidden="true">✳</span>
      <div><strong>Ejemplo de conversación</strong><span>Tu negocio por WhatsApp</span></div>
    </div>
    <div className="landing-chat-body">
      <p className="landing-message landing-message-customer">Hola, ¿tienes espacio mañana?</p>
      <p className="landing-message landing-message-business">¡Hola! Puedo ofrecerte estos dos horarios. ¿Cuál te queda mejor?</p>
      <div className="landing-chat-options" role="group" aria-label="Horarios del ejemplo">
        {times.map(time => <button key={time} type="button" aria-pressed={selected === time} onClick={() => setSelected(time)}>{time}</button>)}
      </div>
      <div className="landing-chat-result" aria-live="polite">
        {selected ? <p key={selected} className="landing-message landing-message-business"><strong>¡Cita confirmada!</strong> Te esperamos mañana a las {selected}</p> :
          <p className="landing-chat-hint">Elige una hora para ver la confirmación.</p>}
      </div>
    </div>
  </div>;
}

export default function Landing({ privacyAvailable, demoNumber }: LandingProps) {
  const landing = useLandingReveals();
  return <div className="landing" ref={landing}>
    <Head>
      <title>{pageTitle}</title>
      <meta name="description" content={description} />
      <meta name="theme-color" content="#f8f7ef" />
      <link rel="canonical" href={homeUrl} />
      <meta property="og:type" content="website" />
      <meta property="og:locale" content="es_MX" />
      <meta property="og:url" content={homeUrl} />
      <meta property="og:site_name" content={siteName} />
      <meta property="og:title" content={pageTitle} />
      <meta property="og:description" content={description} />
      <meta property="og:image" content={`${siteOrigin}${cover}`} />
      <meta property="og:image:width" content="1000" />
      <meta property="og:image:height" content="1250" />
      <meta property="og:image:alt" content="Dueña de un negocio revisando su celular en el mostrador" />
      <meta name="twitter:card" content="summary_large_image" />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(websiteData).replace(/</g, '\\u003c') }} />
    </Head>

    <a href="#inicio" className="landing-skip">Ir al contenido</a>
    <header className="landing-header">
      <div className="landing-container landing-header-inner">
        <SiteLogo className="landing-brand" />
        <nav className="landing-nav" aria-label="Sitio comercial">
          <a href="#como-funciona">Cómo funciona</a>
          <a href="#funciones">Funciones</a>
          <a href="#precios">Precios</a>
        </nav>
        <a className="landing-login" href={portalLoginPath}>Iniciar sesión <span aria-hidden="true">↗</span></a>
      </div>
    </header>

    <main id="inicio" tabIndex={-1}>
      <section className="landing-container landing-hero" aria-labelledby="landing-title">
        <div className="landing-hero-copy">
          <h1 id="landing-title">Agenda citas <em>por WhatsApp.</em></h1>
          <p className="landing-lead">Cuando estás con un cliente y llega un mensaje, tu asistente responde, ofrece los horarios que tienes libres y confirma la cita en el mismo chat.</p>
          <div className="landing-hero-actions">
            <DemoButton />
            <Link className="landing-text-link" href="/demo">Probar demo sin registro <span aria-hidden="true">↗</span></Link>
          </div>
          <p className="landing-hero-note">API oficial de WhatsApp Business · Configuración inicial incluida</p>
        </div>

        <figure className="landing-hero-visual">
          <div className="landing-photo">
            <Image src={cover} alt="Dueña de un estudio revisando su celular en el mostrador" width={1000} height={1250}
              sizes="(max-width: 800px) 92vw, (max-width: 1250px) 48vw, 575px" priority />
          </div>
          <figcaption className="landing-appointment-card">
            <span className="landing-confirm-icon" aria-hidden="true">✓</span>
            <span><strong>Cita confirmada</strong><small>Mañana · 10:30 a. m.</small></span>
          </figcaption>
        </figure>
      </section>

      <div className="landing-audience">
        <div className="landing-container landing-audience-inner" data-reveal="rise">
          <p>Para negocios que reciben citas por WhatsApp</p>
          <ul aria-label="Tipos de negocios">
            <li>Salones y barberías</li><li>Estudios de belleza</li><li>Consultorios</li><li>Servicios profesionales</li>
          </ul>
        </div>
      </div>

      <section className="landing-container landing-flow" id="como-funciona" aria-labelledby="landing-flow-title">
        <div data-reveal="rise">
          <h2 id="landing-flow-title">Cómo se agenda una cita por WhatsApp</h2>
          <ol className="landing-steps">
            <li><div><h3>Tu cliente escribe</h3><p>Pide una cita por mensaje o con una nota de voz.</p></div></li>
            <li><div><h3>El asistente revisa tu agenda</h3><p>Consulta los espacios libres y los ofrece en la conversación.</p></div></li>
            <li><div><h3>La reserva queda registrada</h3><p>Cuando tu cliente elige, el portal guarda la cita y confirma por WhatsApp.</p></div></li>
          </ol>
          <Link className="landing-text-link landing-guide-link" href={appointmentGuidePath}>Guía para organizar las citas de tu negocio <span aria-hidden="true">↗</span></Link>
        </div>
        <BookingExample />
      </section>

      <section className="landing-features" id="funciones" aria-labelledby="landing-features-title">
        <div className="landing-container">
          <h2 id="landing-features-title" data-reveal="rise">Automatiza las citas y conserva el control.</h2>
          <div className="landing-feature-grid">
            {features.map(feature => <article key={feature.title} data-reveal="rise">
              <span className="landing-feature-icon" aria-hidden="true">{feature.icon}</span>
              <h3>{feature.title}</h3><p>{feature.body}</p>
            </article>)}
          </div>
        </div>
      </section>

      <section className="landing-container landing-setup" aria-labelledby="landing-setup-title">
        <div data-reveal="rise">
          <h2 id="landing-setup-title">Te acompañamos desde la conexión.</h2>
          <p>El equipo de {agencyName} te ayuda a cargar tus servicios y dejar lista tu disponibilidad para recibir reservas.</p>
        </div>
        <div className="landing-setup-details" data-reveal="after">
          <div><h3>Tú autorizas el acceso</h3><p>Durante la conexión, eliges en Meta la cuenta y el número de WhatsApp Business que quieres vincular al portal.</p></div>
          <div><h3>Probamos con tu equipo</h3><p>Revisamos una reserva de principio a fin para comprobar qué recibe tu cliente y dónde queda registrada la cita.</p></div>
        </div>
      </section>

      <section className="landing-container landing-pricing" id="precios" aria-labelledby="landing-pricing-title">
        <h2 id="landing-pricing-title" data-reveal="rise">Cuánto cuesta</h2>
        <div className="landing-pricing-grid" data-reveal="scale">
          <div className="landing-plan">
            <h3>Plan mensual</h3>
            <p className="landing-price"><strong>$1,299</strong> <span>MXN al mes</span></p>
            <p>Para un negocio con un número de WhatsApp.</p>
            <ul>
              <li>Conexión y configuración inicial incluidas</li>
              <li>Agenda y confirmación de citas por WhatsApp</li>
              <li>Hasta 1,000 conversaciones con IA al mes</li>
              <li>Bandeja compartida y atención manual para tu equipo</li>
            </ul>
          </div>

          <div className="landing-launch">
            <h3>Oferta de lanzamiento</h3>
            <p className="landing-price"><strong>$999</strong> <span>MXN al mes</span></p>
            <p>Este precio aplica los primeros dos meses para los primeros tres negocios que contraten.</p>
            <p className="landing-launch-terms">A partir del tercer mes, la mensualidad es de $1,299 MXN.</p>
            <DemoButton />
          </div>
        </div>
        <p className="landing-pricing-note">Los cargos de Meta por mensajes de plantilla se cobran por separado cuando apliquen.</p>
      </section>

      <section className="landing-container landing-faq" aria-labelledby="landing-faq-title">
        <h2 id="landing-faq-title" data-reveal="rise">Preguntas frecuentes</h2>
        <div className="landing-questions" data-reveal="after">
          {questions.map(question => <details key={question.title}>
            <summary>{question.title}</summary><p>{question.answer}</p>
          </details>)}
        </div>
      </section>

      <DemoRequestForm number={demoNumber} privacyAvailable={privacyAvailable} />
    </main>

    <footer className="landing-footer">
      <div className="landing-container landing-footer-inner">
        <div><SiteLogo className="landing-brand" /><p>Un servicio de {agencyName}.</p><a className="landing-contact" href={`mailto:${agencyEmail}`}>{agencyEmail}</a></div>
        <div className="landing-footer-links">
          <a href="#precios">Precios</a>
          <a href={portalDashboardPath}>Acceso a clientes</a>
          <PrivacyLinks privacyAvailable={privacyAvailable} />
        </div>
      </div>
    </footer>
  </div>;
}

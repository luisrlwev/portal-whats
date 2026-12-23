import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import Link from 'next/link';
import { demoWhatsAppLink } from '../demo-request.ts';
import { privacyNoticePath } from '../privacy.ts';
import { agencyEmail } from '../site.ts';

export function DemoRequestForm({ number, privacyAvailable }: { number: string | null; privacyAvailable: boolean }) {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { setReady(true); }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!number) return;
    const fields = new FormData(event.currentTarget);
    const link = demoWhatsAppLink(number, {
      name: String(fields.get('name') ?? ''),
      business: String(fields.get('business') ?? ''),
      email: String(fields.get('email') ?? ''),
      availability: String(fields.get('availability') ?? ''),
    });
    if (!link) {
      setError('Revisa tu nombre, el nombre de tu negocio y el correo electrónico.');
      return;
    }
    window.location.assign(link);
  }

  return <section id="solicitar-demo" className="landing-container landing-final" aria-labelledby="landing-final-title">
    <div className="landing-final-copy" data-reveal="rise">
      <h2 id="landing-final-title">Solicita una demo</h2>
      <p>Cuéntanos cómo recibes tus citas. Te mostramos un ejemplo para tu negocio y revisamos si puedes conectar el número que ya usas.</p>
    </div>
    {number ? <form className="landing-demo-form" data-reveal="after" aria-labelledby="landing-final-title" aria-describedby="landing-demo-help"
      method="post" onSubmit={submit} onInput={() => setError('')}>
      <label>Tu nombre
        <input name="name" autoComplete="name" maxLength={100} placeholder="Ej. Ana López" required />
      </label>
      <label>Nombre de tu negocio
        <input name="business" autoComplete="organization" maxLength={160} placeholder="Ej. Estudio Magnolia" required />
      </label>
      <label>Correo electrónico
        <input name="email" type="email" autoComplete="email" maxLength={254} placeholder="Ej. ana@ejemplo.com" required />
      </label>
      <label>Horario que te conviene (opcional)
        <input name="availability" maxLength={120} placeholder="Ej. Por la mañana" />
      </label>
      <p id="landing-demo-help">Al continuar, se abrirá WhatsApp con tu solicitud lista para enviar. Usamos tus datos para responderte y coordinar la demo.
        {privacyAvailable && <> <Link href={privacyNoticePath}>Aviso de privacidad</Link>.</>}
      </p>
      <button className="landing-button" type="submit" disabled={!ready}>Continuar en WhatsApp <span aria-hidden="true">↗</span></button>
      {error && <p className="error" role="alert">{error}</p>}
      <noscript><a className="landing-text-link" href={`https://wa.me/${number}`}>Abrir el chat de WhatsApp</a></noscript>
    </form> : <div className="landing-demo-form" data-reveal="after">
      <p>Por el momento puedes solicitar tu demo por correo.</p>
      <a className="landing-button" href={`mailto:${agencyEmail}?subject=Solicitud%20de%20demo%20de%20Citas%20por%20Whats`}>Solicitar por correo</a>
    </div>}
  </section>;
}

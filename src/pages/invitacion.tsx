import Head from 'next/head';
import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { errorMessage, request } from '../client/api.ts';
import { PrivacyLinks } from '../components/PrivacyPage.tsx';
import { getPrivacyAvailability } from '../server/privacy.ts';
import { portalLoginPath, siteName } from '../site.ts';

export const getStaticProps = getPrivacyAvailability;

export default function InvitationPage({ privacyAvailable }: { privacyAvailable: boolean }) {
  const [token, setToken] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    // The fragment keeps the invitation credential out of request URLs and server logs.
    setToken(window.location.hash.slice(1));
  }, []);

  async function activate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !token) return;
    const fields = new FormData(event.currentTarget);
    const password = fields.get('password');
    if (password !== fields.get('confirmation')) { setError('Las contraseñas deben coincidir.'); return; }
    setBusy(true);
    setError('');
    try {
      await request('/invitations/accept', 'POST', { token, password });
      window.history.replaceState(null, '', window.location.pathname);
      setDone(true);
    } catch (failure) { setError(errorMessage(failure)); }
    finally { setBusy(false); }
  }

  return <><Head><title>{`Activar acceso | ${siteName}`}</title><meta name="robots" content="noindex" /></Head>
    <main className="invitation-shell"><section className="login-card">
      <h1>Activa tu acceso</h1>
      {done ? <div className="invitation-result"><p role="status">Tu contraseña quedó guardada. Entra con el correo de la invitación.</p><a href={portalLoginPath}>Ir a iniciar sesión</a></div> :
        token === null ? <p role="status">Cargando invitación…</p> :
        /^[a-f0-9]{64}$/.test(token) ? <form method="post" action="/api/invitations/accept" onSubmit={activate}>
          <label>Nueva contraseña<input name="password" type="password" minLength={16} maxLength={256} autoComplete="new-password" required /></label>
          <label>Confirma tu contraseña<input name="confirmation" type="password" minLength={16} maxLength={256} autoComplete="new-password" required /></label>
          <p>Usa al menos 16 caracteres.</p>
          <button className="primary" disabled={busy}>Activar acceso</button>
          {error && <p className="error" role="alert">{error}</p>}
        </form> : <p className="error" role="alert">El enlace de invitación está incompleto. Pide uno nuevo.</p>}
      {privacyAvailable && <footer className="login-privacy"><PrivacyLinks /></footer>}
    </section></main>
  </>;
}

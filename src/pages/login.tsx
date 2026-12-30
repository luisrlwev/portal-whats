import Head from 'next/head';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ApiError, errorMessage, request, wasAborted } from '../client/api.ts';
import { PrivacyLinks } from '../components/PrivacyPage.tsx';
import { SiteLogo } from '../components/SiteLogo.tsx';
import { getPrivacyAvailability } from '../server/privacy.ts';
import { demoClinic } from '../agenda.ts';
import { portalAttentionHash, portalDashboardPath, portalOnboardingHash, siteName } from '../site.ts';

export const getStaticProps = getPrivacyAvailability;

const demoAccounts = [
  { name: 'Flor de Marea', email: 'flores@piloto.example', password: 'Flores-Piloto-2026!' },
  { name: 'Taller Horizonte', email: 'taller@piloto.example', password: 'Taller-Piloto-2026!' },
  demoClinic,
];

type LoginNotice = { message: string; success?: boolean };

function Login({ demo, notice, privacyAvailable, onAttempt, onLogin }: {
  demo: boolean; notice?: LoginNotice; privacyAvailable: boolean; onAttempt: () => void; onLogin: () => void;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [interactive, setInteractive] = useState(false);
  const [requiresSecondFactor, setRequiresSecondFactor] = useState(false);
  const [allowsRecovery, setAllowsRecovery] = useState(false);
  const [useRecovery, setUseRecovery] = useState(false);
  const codeInput = useRef<HTMLInputElement>(null);
  useEffect(() => { setInteractive(true); }, []);
  useEffect(() => { if (requiresSecondFactor && !busy) codeInput.current?.focus(); }, [requiresSecondFactor, busy, useRecovery]);

  async function login(email: string, password: string, code?: string) {
    onAttempt();
    setError('');
    setBusy(true);
    try {
      const result = await request<{ requiresSecondFactor?: true; allowsRecovery?: true }>('/login', 'POST', { email, password, code });
      if (result.requiresSecondFactor) {
        setAllowsRecovery(result.allowsRecovery === true);
        setRequiresSecondFactor(true);
        return;
      }
      onLogin();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const code = fields.get('code');
    void login(String(fields.get('email') ?? ''), String(fields.get('password') ?? ''), typeof code === 'string' ? code : undefined);
  }

  return <main className="login-shell">
    <section className="login-intro">
      <SiteLogo className="login-logo" />
      <h1>Atiende a tus clientes desde una sola bandeja.</h1>
      <p>Consulta tus conversaciones y ten a la mano la información de tu negocio.</p>
    </section>
    <section className="login-card">
      <h2>Iniciar sesión</h2>
      <form method="post" action="/api/login" onSubmit={submit}>
        <label>Correo electrónico<input name="email" type="email" autoComplete="username" maxLength={254} readOnly={requiresSecondFactor || busy} required /></label>
        <label>Contraseña<input name="password" type="password" autoComplete="current-password" maxLength={256} readOnly={requiresSecondFactor || busy} required /></label>
        {requiresSecondFactor && <>
          <label>{useRecovery ? 'Código de recuperación' : 'Código de la app autenticadora'}
            <input key={useRecovery ? 'recovery' : 'authenticator'} ref={codeInput} name="code" type="text" spellCheck={false}
              inputMode={useRecovery ? 'text' : 'numeric'} autoComplete="one-time-code" pattern={useRecovery ? undefined : '[0-9]{6}'}
              maxLength={useRecovery ? 64 : 6} readOnly={busy} required />
          </label>
          <p>{useRecovery ? 'Introduce uno de los códigos que guardaste. Solo se puede usar una vez.' : 'Introduce el código de seis dígitos de tu app autenticadora.'}</p>
          {allowsRecovery && <button type="button" className="secondary" disabled={busy} onClick={() => {
            setUseRecovery(value => !value);
            setError('');
          }}>{useRecovery ? 'Usar la app autenticadora' : 'Usar un código de recuperación'}</button>}
        </>}
        <button className="primary" disabled={!interactive || busy}>{requiresSecondFactor ? 'Verificar e iniciar sesión' : 'Entrar'}</button>
        {requiresSecondFactor && <button type="reset" className="secondary" disabled={busy} onClick={() => {
          setRequiresSecondFactor(false);
          setAllowsRecovery(false);
          setUseRecovery(false);
          setError('');
        }}>Volver al inicio de sesión</button>}
        {(error || (notice && !notice.success)) && <p className="error" role="alert">{error || notice?.message}</p>}
        {notice?.success && <p role="status">{notice.message}</p>}
      </form>
      <div className="login-demo-link">
        <a href="/demo" className="secondary">Probar demo guiada</a>
      </div>
      {demo && <div className="demo-accounts"><p>Probar con una cuenta demo</p><div className="accounts">
        {demoAccounts.map(account => <button key={account.email} className="secondary" type="button" disabled={busy}
          onClick={() => void login(account.email, account.password)}>{account.name}</button>)}
      </div></div>}
      <footer className="login-privacy"><PrivacyLinks privacyAvailable={privacyAvailable} /></footer>
    </section>
  </main>;
}

function openDashboard() {
  const hash = [portalOnboardingHash, portalAttentionHash].includes(window.location.hash) ? window.location.hash : '';
  window.location.replace(portalDashboardPath + hash);
}

export default function PortalLogin({ privacyAvailable }: { privacyAvailable: boolean }) {
  const [demo, setDemo] = useState(false);
  const [notice, setNotice] = useState<LoginNotice>();
  const initialSession = useRef<AbortController | null>(null);

  useEffect(() => {
    const reason = new URLSearchParams(window.location.search).get('estado');
    if (reason === 'sesion-vencida') setNotice({ message: 'Tu sesión terminó. Vuelve a ingresar.' });
    if (reason === 'contrasena-actualizada') {
      setNotice({ message: 'Contraseña actualizada. Inicia sesión con la nueva.', success: true });
    }

    const mode = new AbortController();
    const sessionCheck = new AbortController();
    initialSession.current = sessionCheck;
    const signal = (controller: AbortController) => AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]);
    request<{ demo: boolean }>('/mode', 'GET', undefined, signal(mode)).then(value => {
      if (!mode.signal.aborted) setDemo(value.demo);
    }).catch(() => { /* Demo entry is optional, even if the API is offline. */ });
    request('/session', 'GET', undefined, signal(sessionCheck)).then(() => {
      if (!sessionCheck.signal.aborted) openDashboard();
    }).catch(error => {
      if (!sessionCheck.signal.aborted && !wasAborted(error) && !(error instanceof ApiError && error.status === 401)) {
        setNotice({ message: errorMessage(error) });
      }
    });
    return () => { mode.abort(); sessionCheck.abort(); };
  }, []);

  return <><Head><title>{`Iniciar sesión | ${siteName}`}</title><meta name="robots" content="noindex" />
    <link rel="manifest" href="/app.webmanifest" /><link rel="apple-touch-icon" href="/app-icon-192.png" />
  </Head>
    <Login demo={demo} notice={notice} privacyAvailable={privacyAvailable}
      onAttempt={() => { initialSession.current?.abort(); setNotice(undefined); }} onLogin={openDashboard} />
  </>;
}

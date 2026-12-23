import Head from 'next/head';
import { useEffect, useRef, useState } from 'react';
import { errorMessage, request, wasAborted } from '../client/api.ts';
import { loadFacebook } from '../client/facebook-sdk.ts';
import type { FacebookConfig } from '../client/facebook-sdk.ts';
import { WhatsAppConnectionStatus } from '../components/WhatsAppConnectionStatus.tsx';
import type { WhatsAppStatus } from '../types.ts';
import { portalDashboardPath, portalOnboardingHash, siteName } from '../site.ts';

interface Connection extends WhatsAppStatus {
  sdk: FacebookConfig | null;
}
type Phase = 'authorizing' | 'finishing';
const path = '/whatsapp/connection';
const metaOrigins = new Set(['https://www.facebook.com', 'https://web.facebook.com', 'https://business.facebook.com', 'https://m.facebook.com']);
const phaseLabels: Record<Phase, string> = { authorizing: 'Esperando autorización de Meta…', finishing: 'Guardando conexión…' };

export default function ConnectWhatsApp() {
  const [connection, setConnection] = useState<Connection | null>(null);
  const [checking, setChecking] = useState(true);
  const [statusError, setStatusError] = useState('');
  const [statusRetry, setStatusRetry] = useState(0);
  const [fromOnboarding, setFromOnboarding] = useState(false);
  const [phase, setPhase] = useState<Phase | null>(null);
  const [error, setError] = useState('');
  const [facebook, setFacebook] = useState<Awaited<ReturnType<typeof loadFacebook>> | null>();
  const [sdkError, setSdkError] = useState('');
  const [sdkRetry, setSdkRetry] = useState(0);
  const cleanup = useRef<(() => void) | null>(null);
  const finishing = phase === 'finishing';
  const { appId, configurationId, graphVersion } = connection?.sdk ?? {};

  useEffect(() => {
    setFromOnboarding(window.location.hash === portalOnboardingHash);
    return () => cleanup.current?.();
  }, []);

  useEffect(() => {
    if (finishing) return;
    const controller = new AbortController();
    let pending = false;

    async function refresh() {
      if (pending || document.visibilityState !== 'visible') return;
      pending = true;
      setChecking(true);
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]);
      try {
        const current = await request<Connection>(path, 'GET', undefined, signal);
        if (controller.signal.aborted) return;
        setConnection(current);
        setStatusError('');
      } catch (failure) {
        if (!controller.signal.aborted) setStatusError(errorMessage(failure));
      } finally {
        pending = false;
        if (!controller.signal.aborted) setChecking(false);
      }
    }

    void refresh();
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    window.addEventListener('pageshow', refresh);
    return () => {
      controller.abort();
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('pageshow', refresh);
    };
  }, [finishing, statusRetry]);

  useEffect(() => {
    if (!appId || !configurationId || !graphVersion) return;
    const controller = new AbortController();
    setFacebook(undefined);
    setSdkError('');
    void loadFacebook({ appId, configurationId, graphVersion }).then(sdk => {
      if (!controller.signal.aborted) setFacebook(sdk);
    }).catch(failure => {
      if (controller.signal.aborted) return;
      setFacebook(null);
      setSdkError(errorMessage(failure));
    });
    return () => controller.abort();
  }, [appId, configurationId, graphVersion, sdkRetry]);

  async function complete(step: 'finish' | 'retry', input?: Record<string, string>) {
    setPhase('finishing');
    setError('');
    try {
      const result = await request<WhatsAppStatus>(`${path}/${step}`, 'POST', input, AbortSignal.timeout(65_000));
      setConnection(current => current && { ...current, ...result });
    } catch (failure) {
      setError(errorMessage(failure));
    } finally { setPhase(null); }
  }

  function cancel() {
    cleanup.current?.();
    setPhase(null);
    setError('');
  }

  function launch() {
    if (!facebook || !configurationId || !connection || phase || cleanup.current) return;
    const reconnect = connection.status !== 'disconnected';
    setPhase('authorizing');
    setError('');
    const start = new AbortController();
    let attempt: string | undefined;
    let code: string | undefined;
    let asset: { wabaId: string; phoneId: string } | undefined;
    let timer = window.setTimeout(() => end('La ventana de conexión venció. Inicia de nuevo.'), 30 * 60 * 1000);
    const stop = () => {
      start.abort();
      window.clearTimeout(timer);
      window.removeEventListener('message', receive);
      cleanup.current = null;
    };
    function end(message: string) {
      cancel();
      setError(message);
    }
    function finish() {
      if (!code || !asset || !attempt) return;
      stop();
      void complete('finish', { attempt, code, ...asset });
    }
    function receive(event: MessageEvent) {
      if (!metaOrigins.has(event.origin)) return;
      let message;
      try { message = typeof event.data === 'string' ? JSON.parse(event.data) : event.data; }
      catch { return; }
      if (message?.type !== 'WA_EMBEDDED_SIGNUP') return;
      if (message.event === 'FINISH' && !reconnect) return end('Selecciona en Meta la opción para conectar el número que ya usas en WhatsApp Business.');
      if (message.event === 'CANCEL' || message.event === 'ERROR') return end('La conexión no se completó en Meta.');
      if (message.event !== 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING' && message.event !== 'FINISH') return;
      const data = message.data;
      const wabaId = Array.isArray(data?.messaging_account_ids)
        ? (data.messaging_account_ids.length === 1 ? data.messaging_account_ids[0] : undefined)
        : data?.waba_id;
      if (typeof wabaId !== 'string' || typeof data?.phone_number_id !== 'string') return end('Selecciona un solo número de WhatsApp Business.');
      asset = { wabaId, phoneId: data.phone_number_id };
      finish();
    }
    cleanup.current = stop;
    window.addEventListener('message', receive);
    // Launch Meta from the tap. The server attempt can be created while the popup is open.
    const signal = AbortSignal.any([start.signal, AbortSignal.timeout(20_000)]);
    void request<{ attempt: string }>(`${path}/start`, 'POST', { reconnect }, signal).then(result => {
      if (cleanup.current !== stop) return;
      attempt = result.attempt;
      finish();
    }).catch(failure => {
      if (cleanup.current !== stop || wasAborted(failure)) return;
      end(errorMessage(failure));
      setStatusRetry(value => value + 1);
    });
    try {
      facebook.login(result => {
        if (cleanup.current !== stop) return;
        code = result?.authResponse?.code;
        if (!code) return end('Si Meta no se abrió, permite las ventanas emergentes de este sitio. Si se abrió, vuelve a intentarlo y pulsa Finalizar en Meta.');
        window.clearTimeout(timer);
        timer = window.setTimeout(() => end('Meta no devolvió los datos del número. Vuelve a abrir Meta y elige el número que ya usas en WhatsApp Business.'), 60_000);
        finish();
      }, { config_id: configurationId, response_type: 'code', override_default_response_type: true, extras: { version: 'v5' } });
    } catch { end('No se pudo abrir la ventana de Meta.'); }
  }

  const canRetry = connection && !connection.subscribed && (connection.status === 'pending' || connection.status === 'expiring');
  return <><Head><title>{`Conexión de WhatsApp | ${siteName}`}</title><meta name="robots" content="noindex" /></Head>
    <main className="invitation-shell"><section className="login-card">
      <h1>Conexión de WhatsApp</h1>
      <div className="invitation-result">
        {checking && !finishing && <p role="status">Comprobando el estado de WhatsApp…</p>}
        {connection && <WhatsAppConnectionStatus connection={connection} />}
        {statusError && <p className="error" role="alert">{statusError}</p>}
        {!checking && !connection && statusError && <button type="button" className="secondary" onClick={() => setStatusRetry(value => value + 1)}>
          Consultar de nuevo
        </button>}
        {canRetry && connection.sdk && <>
          <p>Completa la suscripción para recibir mensajes en la bandeja.</p>
          <button type="button" className="secondary" disabled={Boolean(phase)} onClick={() => void complete('retry')}>
            Completar conexión
          </button>
        </>}
        {connection && (connection.sdk ? <>
          {connection.status === 'disconnected' ? <>
            <p>Abre esta página en Safari o Chrome en el mismo celular donde usas WhatsApp Business.</p>
            <ol>
              <li>Toca <strong>Conectar mi WhatsApp</strong> y elige en Meta el número que ya usas para tu negocio.</li>
              <li>Cuando Meta te lo indique, abre WhatsApp Business y sigue las instrucciones del mensaje de Facebook Business.</li>
              <li>Vuelve al navegador, termina en Meta y regresa a esta pantalla. Revisaremos la conexión automáticamente.</li>
            </ol>
            <p>Si Meta te ofrece compartir el historial, puedes omitirlo. La bandeja mostrará los mensajes nuevos.</p>
          </> : <p>Para renovar la autorización, selecciona en Meta la misma cuenta y el mismo número. Las conversaciones de tu bandeja se conservan.</p>}
          <button type="button" className="primary" disabled={Boolean(phase) || facebook === undefined}
            onClick={facebook === null ? () => setSdkRetry(value => value + 1) : launch}>
            {phase ? phaseLabels[phase] : facebook === undefined ? 'Cargando Meta…' : facebook === null ? 'Volver a cargar Meta' :
              connection.status === 'disconnected' ? 'Conectar mi WhatsApp' : 'Reconectar este número'}
          </button>
          {phase === 'authorizing' && <>
            <p role="status">Mantén abierta esta pestaña. Después de confirmar en WhatsApp Business, vuelve a Meta en el navegador y pulsa Finalizar. Si Meta no se abrió, revisa si el navegador bloqueó la ventana emergente.</p>
            <button type="button" className="secondary" onClick={cancel}>Cancelar intento</button>
          </>}
          {sdkError && <p className="error" role="alert">{sdkError}</p>}
        </> : <p>La agencia aún tiene que habilitar la conexión con Meta.</p>)}
        {error && <p className="error" role="alert">{error}</p>}
        <a href={fromOnboarding ? portalDashboardPath + portalOnboardingHash : portalDashboardPath}>
          {fromOnboarding ? 'Volver al recorrido' : 'Volver al portal'}
        </a>
      </div>
    </section></main>
  </>;
}

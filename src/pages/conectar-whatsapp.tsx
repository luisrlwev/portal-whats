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
type Phase = 'preparing' | 'authorizing' | 'finishing';
const path = '/whatsapp/connection';
const metaOrigins = new Set(['https://www.facebook.com', 'https://web.facebook.com', 'https://business.facebook.com', 'https://m.facebook.com']);
const phaseLabels: Record<Phase, string> = { preparing: 'Preparando Meta…', authorizing: 'Esperando a Meta…', finishing: 'Guardando conexión…' };

export default function ConnectWhatsApp() {
  const [connection, setConnection] = useState<Connection | null>(null);
  const [loading, setLoading] = useState(true);
  const [fromOnboarding, setFromOnboarding] = useState(false);
  const [phase, setPhase] = useState<Phase | null>(null);
  const [error, setError] = useState('');
  const [prepared, setPrepared] = useState<{ sdk: Awaited<ReturnType<typeof loadFacebook>>; attempt: string; reconnect: boolean } | null>(null);
  const cleanup = useRef<(() => void) | null>(null);

  useEffect(() => {
    setFromOnboarding(window.location.hash === portalOnboardingHash);
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]);
    request<Connection>(path, 'GET', undefined, signal).then(setConnection).catch(failure => {
      if (!wasAborted(failure)) setError(errorMessage(failure));
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => { controller.abort(); cleanup.current?.(); };
  }, []);

  async function prepare() {
    if (!connection?.sdk || phase) return;
    setPhase('preparing');
    setError('');
    try {
      const sdk = await loadFacebook(connection.sdk);
      const reconnect = connection.status !== 'disconnected';
      const { attempt } = await request<{ attempt: string }>(`${path}/start`, 'POST', { reconnect }, AbortSignal.timeout(20_000));
      setPrepared({ sdk, attempt, reconnect });
    } catch (failure) { setError(errorMessage(failure)); }
    finally { setPhase(null); }
  }

  async function complete(step: 'finish' | 'retry', input?: Record<string, string>) {
    setPhase('finishing');
    setError('');
    try {
      const result = await request<WhatsAppStatus>(`${path}/${step}`, 'POST', input, AbortSignal.timeout(65_000));
      setConnection(current => current && { ...current, ...result });
    } catch (failure) {
      setError(errorMessage(failure));
      // The encrypted authorization can already be saved if only webhook subscription failed.
      const current = await request<Connection>(path, 'GET', undefined, AbortSignal.timeout(12_000)).catch(() => null);
      if (current) setConnection(current);
    } finally { setPhase(null); }
  }

  function cancel() {
    cleanup.current?.();
    setPrepared(null);
    setPhase(null);
    setError('');
  }

  function launch() {
    if (!prepared || !connection?.sdk || phase) return;
    setPhase('authorizing');
    setError('');
    let code: string | undefined;
    let asset: { wabaId: string; phoneId: string } | undefined;
    let timer = window.setTimeout(() => end('La ventana de conexión venció. Inicia de nuevo.'), 30 * 60 * 1000);
    const stop = () => { window.clearTimeout(timer); window.removeEventListener('message', receive); cleanup.current = null; };
    function end(message: string) {
      cancel();
      setError(message);
    }
    function finish() {
      if (!code || !asset || !prepared) return;
      stop();
      setPrepared(null);
      void complete('finish', { attempt: prepared.attempt, code, ...asset });
    }
    function receive(event: MessageEvent) {
      if (!metaOrigins.has(event.origin)) return;
      let message;
      try { message = typeof event.data === 'string' ? JSON.parse(event.data) : event.data; }
      catch { return; }
      if (message?.type !== 'WA_EMBEDDED_SIGNUP') return;
      if (message.event === 'FINISH' && !prepared?.reconnect) return end('Selecciona en Meta la opción para conectar el número que ya usas en WhatsApp Business.');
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
    try {
      prepared.sdk.login(result => {
        if (cleanup.current !== stop) return;
        code = result?.authResponse?.code;
        if (!code) return end('Meta no devolvió la autorización. Si se abrió la ventana, vuelve a intentarlo y pulsa Finalizar.');
        window.clearTimeout(timer);
        timer = window.setTimeout(() => end('Meta autorizó el intento, pero faltan los datos del número. Vuelve a abrir Meta y elige el número que ya usas en WhatsApp Business.'), 18_000);
        finish();
      }, { config_id: connection.sdk.configurationId, response_type: 'code', override_default_response_type: true, extras: { version: 'v5' } });
    } catch { end('No se pudo abrir la ventana de Meta.'); }
  }

  const canRetry = connection && !connection.subscribed && (connection.status === 'pending' || connection.status === 'expiring');
  return <><Head><title>{`Conexión de WhatsApp | ${siteName}`}</title><meta name="robots" content="noindex" /></Head>
    <main className="invitation-shell"><section className="login-card">
      <h1>Conexión de WhatsApp</h1>
      <div className="invitation-result">
        {loading && <p role="status">Consultando conexión…</p>}
        {connection && <WhatsAppConnectionStatus connection={connection} />}
        {canRetry && connection.sdk && <>
          <p>Completa la suscripción para recibir mensajes en la bandeja.</p>
          <button type="button" className="secondary" disabled={Boolean(phase) || Boolean(prepared)} onClick={() => void complete('retry')}>
            Completar conexión
          </button>
        </>}
        {connection && (connection.sdk ? <>
          {connection.status === 'disconnected' ? <>
            <p>Vincula el número que ya usas en WhatsApp Business. Podrás seguir atendiendo desde el celular.</p>
            <p>Si Meta te ofrece compartir el historial, puedes omitirlo. La bandeja mostrará los mensajes nuevos.</p>
          </> : <p>Para renovar la autorización, selecciona en Meta la misma cuenta y el mismo número. Las conversaciones de tu bandeja se conservan.</p>}
          <button type="button" className="primary" disabled={Boolean(phase)} onClick={prepared ? launch : () => void prepare()}>
            {phase ? phaseLabels[phase] : prepared ? 'Continuar con Meta' : connection.status === 'disconnected' ? 'Preparar conexión con Meta' : 'Reconectar este número'}
          </button>
          {phase === 'authorizing' && <p role="status">Completa los pasos en la ventana de Meta. Si no apareció, revisa si tu navegador bloqueó las ventanas emergentes para este sitio.</p>}
          {prepared && <button type="button" className="secondary" onClick={cancel}>Cancelar intento</button>}
        </> : <p>La agencia aún tiene que habilitar la conexión con Meta.</p>)}
        {error && <p className="error" role="alert">{error}</p>}
        <a href={fromOnboarding ? portalDashboardPath + portalOnboardingHash : portalDashboardPath}>
          {fromOnboarding ? 'Volver al recorrido' : 'Volver al portal'}
        </a>
      </div>
    </section></main>
  </>;
}

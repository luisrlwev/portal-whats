import Head from 'next/head';
import { useEffect, useRef, useState } from 'react';
import { errorMessage, request, wasAborted } from '../client/api.ts';

interface SdkConfig { appId: string; configurationId: string; graphVersion: string }
interface Connection {
  status: 'connected' | 'pending' | 'disconnected';
  displayPhone: string;
  sdk: SdkConfig | null;
}
type ConnectionResult = Pick<Connection, 'status' | 'displayPhone'>;
interface FacebookSdk {
  init(options: { appId: string; version: string; autoLogAppEvents: boolean; xfbml: boolean }): void;
  login(callback: (result: { authResponse?: { code?: string } } | null) => void, options: {
    config_id: string; response_type: 'code'; override_default_response_type: true; extras: { version: 'v5' };
  }): void;
}
const path = '/whatsapp/connection';
const metaOrigins = new Set(['https://www.facebook.com', 'https://web.facebook.com', 'https://business.facebook.com', 'https://m.facebook.com']);

function loadFacebook(config: SdkConfig): Promise<FacebookSdk> {
  const page = window as Window & { FB?: FacebookSdk };
  if (page.FB) return Promise.resolve(page.FB);
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    const fail = () => { script.remove(); reject(new Error('No se pudo abrir Meta. Inténtalo de nuevo.')); };
    const timer = window.setTimeout(fail, 10_000);
    script.src = 'https://connect.facebook.net/es_LA/sdk.js';
    script.async = true;
    script.onload = () => {
      window.clearTimeout(timer);
      if (!page.FB) return fail();
      try {
        page.FB.init({ appId: config.appId, version: config.graphVersion, autoLogAppEvents: false, xfbml: false });
        resolve(page.FB);
      } catch { fail(); }
    };
    script.onerror = () => { window.clearTimeout(timer); fail(); };
    document.head.append(script);
  });
}

export default function ConnectWhatsApp() {
  const [connection, setConnection] = useState<Connection | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [prepared, setPrepared] = useState<{ sdk: FacebookSdk; attempt: string } | null>(null);
  const cleanup = useRef<(() => void) | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    request<Connection>(path, 'GET', undefined, controller.signal).then(setConnection).catch(failure => {
      if (!wasAborted(failure)) setError(errorMessage(failure));
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => { controller.abort(); cleanup.current?.(); };
  }, []);

  async function prepare() {
    if (!connection?.sdk || busy) return;
    setBusy(true);
    setError('');
    try {
      const sdk = await loadFacebook(connection.sdk);
      const { attempt } = await request<{ attempt: string }>(`${path}/start`, 'POST');
      setPrepared({ sdk, attempt });
    } catch (failure) { setError(errorMessage(failure)); }
    finally { setBusy(false); }
  }

  async function complete(step: 'finish' | 'retry', input?: Record<string, string>) {
    setBusy(true);
    setError('');
    try {
      const result = await request<ConnectionResult>(`${path}/${step}`, 'POST', input);
      setConnection(current => current && { ...current, ...result });
    } catch (failure) {
      setError(errorMessage(failure));
      // The encrypted authorization can already be saved if only webhook subscription failed.
      const current = await request<Connection>(path).catch(() => null);
      if (current) setConnection(current);
    } finally { setBusy(false); }
  }

  function launch() {
    if (!prepared || !connection?.sdk || busy) return;
    setBusy(true);
    setError('');
    let code: string | undefined;
    let asset: { wabaId: string; phoneId: string } | undefined;
    let timer = window.setTimeout(() => end('La ventana de conexión venció. Inicia de nuevo.'), 30 * 60 * 1000);
    const stop = () => { window.clearTimeout(timer); window.removeEventListener('message', receive); cleanup.current = null; };
    function end(message: string) {
      stop(); setPrepared(null); setBusy(false); setError(message);
    }
    function finish() {
      if (!code || !asset || !prepared) return;
      stop();
      setPrepared(null);
      void complete('finish', { attempt: prepared.attempt, code, ...asset });
    }
    function waitForMeta() {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => end('Meta no devolvió todos los datos. Completa el proceso con el botón Finalizar.'), 18_000);
    }
    function receive(event: MessageEvent) {
      if (!metaOrigins.has(event.origin)) return;
      let message;
      try { message = typeof event.data === 'string' ? JSON.parse(event.data) : event.data; }
      catch { return; }
      if (message?.type !== 'WA_EMBEDDED_SIGNUP') return;
      if (message.event === 'FINISH') return end('Selecciona en Meta la opción para conectar el número que ya usas en WhatsApp Business.');
      if (message.event === 'CANCEL' || message.event === 'ERROR') return end('La conexión no se completó en Meta.');
      if (message.event !== 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING') return;
      const data = message.data;
      const wabaId = Array.isArray(data?.messaging_account_ids) && data.messaging_account_ids.length === 1 ? data.messaging_account_ids[0] : undefined;
      if (typeof wabaId !== 'string' || typeof data?.phone_number_id !== 'string') return end('Selecciona un solo número de WhatsApp Business.');
      asset = { wabaId, phoneId: data.phone_number_id };
      waitForMeta();
      finish();
    }
    cleanup.current = stop;
    window.addEventListener('message', receive);
    try {
      prepared.sdk.login(result => {
        if (cleanup.current !== stop) return;
        code = result?.authResponse?.code;
        if (!code) return end('Vuelve a abrir Meta y pulsa Finalizar para autorizar la conexión.');
        waitForMeta();
        finish();
      }, { config_id: connection.sdk.configurationId, response_type: 'code', override_default_response_type: true, extras: { version: 'v5' } });
    } catch { end('No se pudo abrir la ventana de Meta.'); }
  }

  return <><Head><title>Conectar WhatsApp | Portal WhatsApp</title></Head>
    <main className="invitation-shell"><section className="login-card">
      <h1>Conectar WhatsApp</h1>
      <div className="invitation-result">
        {loading && <p role="status">Consultando conexión…</p>}
        {connection?.status === 'connected' && <>
          <p role="status">{connection.displayPhone} está vinculado al portal.</p>
          <p>Envía un mensaje de prueba desde otro número. Podrás responder en la bandeja o desde WhatsApp Business.</p>
        </>}
        {connection?.status === 'pending' && <>
          <p>Meta autorizó {connection.displayPhone}. Completa la conexión para recibir mensajes.</p>
          <button type="button" className="primary" disabled={busy} onClick={() => void complete('retry')}>Completar conexión</button>
        </>}
        {connection?.status === 'disconnected' && (connection.sdk ? <>
          <p>Vincula el número que ya usas en WhatsApp Business. Podrás seguir atendiendo desde el celular.</p>
          <p>Para el piloto, elige omitir el historial si Meta te ofrece compartirlo. La bandeja mostrará los mensajes nuevos.</p>
          <button type="button" className="primary" disabled={busy} onClick={prepared ? launch : () => void prepare()}>
            {busy ? 'Conectando…' : prepared ? 'Continuar con Meta' : 'Preparar conexión con Meta'}
          </button>
        </> : <p>La agencia aún tiene que habilitar la conexión con Meta.</p>)}
        {error && <p className="error" role="alert">{error}</p>}
        <a href="/">Volver al portal</a>
      </div>
    </section></main>
  </>;
}

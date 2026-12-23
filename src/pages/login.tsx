import Head from 'next/head';
import Image from 'next/image';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { AssistantQuotaStatus, Branding, PortalSession, Session, SupportAccess, WhatsAppStatus } from '../types.ts';
import { ApiError, errorMessage, request, wasAborted } from '../client/api.ts';
import { Inbox } from '../components/Inbox.tsx';
import { KnowledgeEditor } from '../components/KnowledgeEditor.tsx';
import { Administration, TeamManagement } from '../components/Administration.tsx';
import { BrandingSettings } from '../components/BrandingSettings.tsx';
import { AssistantPanel } from '../components/AssistantPanel.tsx';
import { PrivacyLinks } from '../components/PrivacyPage.tsx';
import { SiteLogo } from '../components/SiteLogo.tsx';
import { Onboarding } from '../components/Onboarding.tsx';
import { OwnerAccount } from '../components/OwnerAccount.tsx';
import type { OnboardingTarget } from '../components/Onboarding.tsx';
import { whatsAppWarnings } from '../components/WhatsAppConnectionStatus.tsx';
import { getPrivacyAvailability } from '../server/privacy.ts';
import { Agenda } from '../components/Agenda.tsx';
import { demoClinic } from '../agenda.ts';
import { siteName } from '../site.ts';

export const getStaticProps = getPrivacyAvailability;

const quotaNotices: Partial<Record<AssistantQuotaStatus, string>> = {
  near: 'Tu negocio está cerca del límite mensual de conversaciones con IA.',
  reached: 'Tu negocio alcanzó el límite mensual de conversaciones con IA. Las conversaciones nuevas quedan para atención manual.',
  paused: 'La agencia pausó el cupo de IA de tu negocio. Las conversaciones quedan para atención manual.',
};

function accentText(color: string) {
  const parts = [1, 3, 5].map(index => Number.parseInt(color.slice(index, index + 2), 16) / 255);
  const [r, g, b] = parts.map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  return r * 0.2126 + g * 0.7152 + b * 0.0722 >= 0.179 ? '#000000' : '#ffffff';
}

const demoAccounts = [
  { name: 'Flor de Marea', email: 'flores@piloto.example', password: 'Flores-Piloto-2026!' },
  { name: 'Taller Horizonte', email: 'taller@piloto.example', password: 'Taller-Piloto-2026!' },
  demoClinic,
];

type LoginNotice = { message: string; success?: boolean };

function Login({ demo, notice, privacyAvailable, onAttempt, onLogin }: {
  demo: boolean; notice?: LoginNotice; privacyAvailable: boolean; onAttempt: () => void; onLogin: (session: PortalSession) => void;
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
      onLogin(await request<PortalSession>('/session'));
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

type WorkspacePage = 'inbox' | 'knowledge' | 'team' | 'branding' | 'agenda' | 'setup' | 'account';
const workspaceTitles: Record<WorkspacePage, string> = {
  inbox: 'Conversaciones', knowledge: 'Base de conocimiento', team: 'Equipo', branding: 'Personalización', agenda: 'Agenda', setup: 'Configuración inicial', account: 'Mi cuenta',
};

function Workspace({ session, onEnd, onSupportEnd }: { session: Session | SupportAccess; onEnd: (message: string, success?: boolean) => void; onSupportEnd: () => void }) {
  const owner = 'businessRole' in session && session.businessRole === 'owner';
  const canSetUp = owner && !session.demo;
  const [page, setPage] = useState<WorkspacePage>(() => canSetUp &&
    (session.openOnboarding || (typeof window !== 'undefined' && window.location.hash === '#configuracion')) ? 'setup' : 'inbox');
  const [setupTarget, setSetupTarget] = useState<OnboardingTarget | null>(null);
  const [showKnowledge, setShowKnowledge] = useState(false);
  const [error, setError] = useState('');
  const [loggingOut, setLoggingOut] = useState(false);
  const [assistantEnabled, setAssistantEnabled] = useState(session.assistantEnabled ?? false);
  const [assistantQuota, setAssistantQuota] = useState(session.assistantQuota);
  const [branding, setBranding] = useState<Branding | null>(null);
  const [loadingBranding, setLoadingBranding] = useState(true);
  const [brandingReload, setBrandingReload] = useState(0);
  const [whatsappStatus, setWhatsAppStatus] = useState(session.whatsappStatus);
  const portal = useRef<HTMLDivElement>(null);
  const workspaceHeading = useRef<HTMLHeadingElement>(null);
  const focusWorkspace = useRef(false);
  const inbox = page === 'inbox';
  const demoAgenda = session.demo && session.email === demoClinic.email;
  const support = 'id' in session ? session : null;
  const scope = support ? `/admin/support/${support.id}` : '';
  const expiresAt = support?.expiresAt;
  const whatsAppWarning = owner && whatsappStatus ? whatsAppWarnings[whatsappStatus] : undefined;
  const quotaNotice = owner && assistantQuota ? quotaNotices[assistantQuota] : undefined;
  const watchQuota = owner && session.assistantQuota !== undefined;

  useEffect(() => {
    if (!watchQuota) return;
    const controller = new AbortController();
    const refresh = () => {
      if (document.visibilityState !== 'visible') return;
      void request<{ status: AssistantQuotaStatus }>('/knowledge/assistant/quota', 'GET', undefined, controller.signal)
        .then(result => { if (!controller.signal.aborted) setAssistantQuota(result.status); }).catch(() => undefined);
    };
    const timer = window.setInterval(refresh, 45_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [watchQuota]);

  useEffect(() => {
    if (!owner || session.demo) return;
    const controller = new AbortController();
    request<WhatsAppStatus>('/whatsapp/connection', 'GET', undefined, controller.signal)
      .then(connection => setWhatsAppStatus(connection.status)).catch(() => undefined);
    return () => controller.abort();
  }, [owner, session.demo]);

  useEffect(() => {
    if (!expiresAt) return;
    const timer = window.setTimeout(onSupportEnd, Math.max(0, expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [expiresAt, onSupportEnd]);

  const report = useCallback((failure: unknown) => {
    if (wasAborted(failure)) return;
    if (failure instanceof ApiError && failure.status === 401) onEnd('Tu sesión terminó. Vuelve a ingresar.');
    else if (scope && failure instanceof ApiError && failure.status === 410) onSupportEnd();
    else setError(errorMessage(failure));
  }, [onEnd, onSupportEnd, scope]);
  const clearError = useCallback(() => setError(''), []);

  useEffect(() => {
    if (!focusWorkspace.current) return;
    focusWorkspace.current = false;
    workspaceHeading.current?.focus();
  }, [page, setupTarget]);

  function navigate(next: WorkspacePage, target: OnboardingTarget | null = null) {
    if (next !== page || target !== setupTarget) focusWorkspace.current = true;
    if (next === 'knowledge') setShowKnowledge(true);
    if (window.location.hash === '#configuracion') {
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
    }
    setSetupTarget(target);
    setPage(next);
    clearError();
  }

  useEffect(() => {
    const controller = new AbortController();
    setLoadingBranding(true);
    request<Branding>(`${scope}/branding`, 'GET', undefined, controller.signal).then(setBranding).catch(report).finally(() => {
      if (!controller.signal.aborted) setLoadingBranding(false);
    });
    return () => controller.abort();
  }, [brandingReload, report, scope]);

  useEffect(() => {
    const node = portal.current;
    const color = branding?.color;
    if (!node || !color) return;
    node.style.setProperty('--portal-accent', color);
    node.style.setProperty('--portal-accent-text', accentText(color));
    return () => {
      node.style.removeProperty('--portal-accent');
      node.style.removeProperty('--portal-accent-text');
    };
  }, [branding?.color]);

  async function logout() {
    setLoggingOut(true);
    setError('');
    try {
      if (scope) { await request(`${scope}/close`, 'POST'); onSupportEnd(); }
      else { await request('/logout', 'POST'); onEnd(''); }
    }
    catch (failure) { report(failure); }
    finally { setLoggingOut(false); }
  }

  return <div className={`portal${branding?.color ? ' portal-custom' : ''}`} ref={portal}>
    <aside className="sidebar">
      <SiteLogo className="sidebar-logo" />
      <div className="business">
        {branding?.hasLogo && <Image className="business-logo" src={`/api${scope}/branding/logo?v=${branding.version}`} alt="" width={144} height={64} unoptimized />}
        <strong>{session.name}</strong><span>{session.displayPhone || 'Número por configurar'}</span>
      </div>
      <nav aria-label="Portal">
        {canSetUp && <button type="button" aria-current={page === 'setup' ? 'page' : undefined} onClick={() => navigate('setup')}>Configuración inicial</button>}
        <button type="button" aria-current={inbox ? 'page' : undefined} onClick={() => navigate('inbox')}>Conversaciones</button>
        {!support && <button type="button" aria-current={page === 'agenda' ? 'page' : undefined} onClick={() => navigate('agenda')}>Agenda</button>}
        <button type="button" aria-current={page === 'knowledge' ? 'page' : undefined} onClick={() => navigate('knowledge')}>Base de conocimiento</button>
        {owner && <button type="button" aria-current={page === 'team' ? 'page' : undefined} onClick={() => navigate('team')}>Equipo</button>}
        {owner && <button type="button" aria-current={page === 'branding' ? 'page' : undefined} onClick={() => navigate('branding')}>Personalización</button>}
        {owner && !session.demo && <a className="sidebar-link" href="/conectar-whatsapp">Conexión de WhatsApp</a>}
        {owner && !session.demo && <button type="button" aria-current={page === 'account' ? 'page' : undefined} onClick={() => navigate('account')}>Mi cuenta</button>}
      </nav>
      <div className="sidebar-footer"><span>{session.email}</span><button type="button" disabled={loggingOut} onClick={() => void logout()}>{support ? 'Volver a administración' : 'Cerrar sesión'}</button></div>
    </aside>
    <main className="workspace">
      <div className="workspace-header">
        <div><h1 ref={workspaceHeading} tabIndex={-1}>{workspaceTitles[page]}</h1>
          {support ? <p>Estás consultando {session.name}. El acceso dura hasta 15 minutos.</p> :
            page === 'knowledge' && <p>{owner ? 'Consulta y actualiza la guía que usa tu equipo.' : 'Consulta la guía y agrega preguntas frecuentes.'}</p>}</div>
        <div className="header-pills">{support ? <span className="pill demo">Soporte · Solo lectura</span> : <span className="pill manual">{demoAgenda ? 'Agenda de prueba' : assistantEnabled && assistantQuota !== 'paused' ? 'Atención con IA' : 'Atención manual'}</span>}{session.demo && <span className="pill demo">Demo local</span>}</div>
      </div>
      {error && <p className="error notice" role="alert">{error}</p>}
      {whatsAppWarning && <p className="warning notice" role="status">{whatsAppWarning} <a href="/conectar-whatsapp">Revisar conexión</a></p>}
      {quotaNotice && <p className="warning notice" role="status">{quotaNotice}</p>}
      {inbox && !session.connected && !whatsAppWarning && <p className="notice" role="status">WhatsApp está pendiente de conexión.</p>}
      {page === 'setup' && canSetUp && <Onboarding
        onOpen={target => navigate(target === 'agenda' ? 'agenda' : 'knowledge', target)}
        onExit={() => navigate('inbox')} report={report} clearError={clearError} />}
      {setupTarget && <button className="secondary onboarding-return" type="button" onClick={() => navigate('setup')}>Volver al recorrido</button>}
      <Inbox visible={inbox} demo={session.demo && !support} scope={scope} report={report} clearError={clearError} />
      {showKnowledge && owner && <AssistantPanel visible={page === 'knowledge' && setupTarget !== 'knowledge'} quota={assistantQuota} onEnabled={setAssistantEnabled} report={report} clearError={clearError} />}
      {showKnowledge && <KnowledgeEditor visible={page === 'knowledge' && setupTarget !== 'preview'} scope={scope} mode={support ? 'read' : owner ? 'edit' : 'append'} report={report} clearError={clearError} />}
      {page === 'team' && owner && <TeamManagement onExpired={onEnd} />}
      {page === 'account' && owner && !session.demo && <OwnerAccount report={report} clearError={clearError}
        onPasswordChanged={() => onEnd('Contraseña actualizada. Inicia sesión con la nueva.', true)} />}
      {page === 'agenda' && !support && <Agenda owner={owner} initialView={setupTarget === 'agenda' ? 'settings' : 'calendar'} report={report} clearError={clearError} />}
      {page === 'branding' && owner && (branding ? <BrandingSettings branding={branding} onSave={setBranding} report={report} clearError={clearError} /> :
        loadingBranding ? <p role="status">Cargando personalización…</p> :
          <button type="button" className="secondary" onClick={() => { clearError(); setBrandingReload(value => value + 1); }}>Volver a cargar</button>)}
    </main>
  </div>;
}

export default function PortalLogin({ privacyAvailable }: { privacyAvailable: boolean }) {
  const [demo, setDemo] = useState(false);
  const [session, setSession] = useState<PortalSession | null>(null);
  const [support, setSupport] = useState<SupportAccess | null>(null);
  const [notice, setNotice] = useState<LoginNotice>();
  const initialSession = useRef<AbortController | null>(null);

  const endSupport = useCallback(() => setSupport(null), []);
  const endSession = useCallback((message: string, success = false) => {
    setSupport(null);
    setSession(null);
    setNotice(message ? { message, success } : undefined);
  }, []);
  useEffect(() => {
    const mode = new AbortController();
    const sessionCheck = new AbortController();
    initialSession.current = sessionCheck;
    const signal = (controller: AbortController) => AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]);
    request<{ demo: boolean }>('/mode', 'GET', undefined, signal(mode)).then(value => {
      if (!mode.signal.aborted) setDemo(value.demo);
    }).catch(() => { /* Demo entry is optional, even if the API is offline. */ });
    request<PortalSession>('/session', 'GET', undefined, signal(sessionCheck)).then(value => {
      if (!sessionCheck.signal.aborted) setSession(value);
    }).catch(error => {
      if (!sessionCheck.signal.aborted && !wasAborted(error) && !(error instanceof ApiError && error.status === 401)) {
        setNotice({ message: errorMessage(error) });
      }
    });
    return () => { mode.abort(); sessionCheck.abort(); };
  }, []);

  const workspace = support ?? (session && !('role' in session) ? session : null);
  return <><Head><title>{`Acceso a clientes | ${siteName}`}</title><meta name="robots" content="noindex" /></Head>
    {workspace ? <Workspace key={support?.id ?? workspace.email} session={workspace} onEnd={endSession} onSupportEnd={endSupport} /> :
      session && 'role' in session ? <Administration key={session.email} session={session} onEnd={endSession} onSupport={setSupport} /> :
      <Login demo={demo} notice={notice} privacyAvailable={privacyAvailable}
        onAttempt={() => { initialSession.current?.abort(); setNotice(undefined); }} onLogin={setSession} />}
  </>;
}

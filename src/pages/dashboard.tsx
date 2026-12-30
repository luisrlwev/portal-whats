import Head from 'next/head';
import Image from 'next/image';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AssistantQuotaStatus, Branding, PortalSession, Session, SupportAccess, WhatsAppStatus } from '../types.ts';
import { ApiError, errorMessage, request, wasAborted } from '../client/api.ts';
import { Inbox } from '../components/Inbox.tsx';
import { KnowledgeEditor } from '../components/KnowledgeEditor.tsx';
import { Administration, TeamManagement } from '../components/Administration.tsx';
import { BrandingSettings } from '../components/BrandingSettings.tsx';
import { AssistantPanel } from '../components/AssistantPanel.tsx';
import { SiteLogo } from '../components/SiteLogo.tsx';
import { Onboarding } from '../components/Onboarding.tsx';
import type { OnboardingTarget } from '../components/Onboarding.tsx';
import { OwnerAccount } from '../components/OwnerAccount.tsx';
import { whatsAppWarnings } from '../components/WhatsAppConnectionStatus.tsx';
import { Agenda } from '../components/Agenda.tsx';
import { demoClinic } from '../agenda.ts';
import { portalAttentionHash, portalLoginPath, portalOnboardingHash, siteName } from '../site.ts';

type SessionEnd = 'sesion-vencida' | 'contrasena-actualizada';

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

type WorkspacePage = 'inbox' | 'knowledge' | 'team' | 'branding' | 'agenda' | 'setup' | 'account';
const workspaceTitles: Record<WorkspacePage, string> = {
  inbox: 'Conversaciones', knowledge: 'Base de conocimiento', team: 'Equipo', branding: 'Personalización', agenda: 'Agenda', setup: 'Configuración inicial', account: 'Mi cuenta',
};

function Workspace({ session, onEnd, onSupportEnd }: { session: Session | SupportAccess; onEnd: (reason?: SessionEnd) => void; onSupportEnd: () => void }) {
  const owner = 'businessRole' in session && session.businessRole === 'owner';
  const canSetUp = owner && !session.demo;
  const [page, setPage] = useState<WorkspacePage>(() => canSetUp &&
    (typeof window === 'undefined' || window.location.hash !== portalAttentionHash) &&
    (session.openOnboarding || (typeof window !== 'undefined' && window.location.hash === portalOnboardingHash)) ? 'setup' : 'inbox');
  const [attentionRequest, setAttentionRequest] = useState(0);
  const [setupTarget, setSetupTarget] = useState<OnboardingTarget | null>(null);
  const [agendaVisible, setAgendaVisible] = useState(session.agendaVisible ?? false);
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
    if (failure instanceof ApiError && failure.status === 401) onEnd('sesion-vencida');
    else if (scope && failure instanceof ApiError && failure.status === 410) onSupportEnd();
    else setError(errorMessage(failure));
  }, [onEnd, onSupportEnd, scope]);
  const clearError = useCallback(() => setError(''), []);

  useEffect(() => {
    if (!owner) return;
    function showAttention() {
      if (window.location.hash !== portalAttentionHash) return;
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
      focusWorkspace.current = true;
      setSetupTarget(null);
      setPage('inbox');
      setAttentionRequest(count => count + 1);
    }
    showAttention();
    window.addEventListener('hashchange', showAttention);
    return () => window.removeEventListener('hashchange', showAttention);
  }, [owner]);

  useEffect(() => {
    if (!focusWorkspace.current) return;
    focusWorkspace.current = false;
    workspaceHeading.current?.focus();
  }, [page, setupTarget]);

  useEffect(() => {
    if (page !== 'agenda' || agendaVisible || setupTarget === 'agenda') return;
    focusWorkspace.current = true;
    setPage(canSetUp ? 'setup' : 'inbox');
  }, [agendaVisible, canSetUp, page, setupTarget]);

  function navigate(next: WorkspacePage, target: OnboardingTarget | null = null) {
    if (next !== page || target !== setupTarget) focusWorkspace.current = true;
    if (next === 'knowledge') setShowKnowledge(true);
    if (window.location.hash === portalOnboardingHash) {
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
      else { await request('/logout', 'POST'); onEnd(); }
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
        {!support && agendaVisible && <button type="button" aria-current={page === 'agenda' ? 'page' : undefined} onClick={() => navigate('agenda')}>Agenda</button>}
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
        onAgendaVisibility={setAgendaVisible}
        onExit={() => navigate('inbox')} report={report} clearError={clearError} />}
      {setupTarget && <button className="secondary onboarding-return" type="button" onClick={() => navigate('setup')}>Volver al recorrido</button>}
      <Inbox visible={inbox} demo={session.demo && !support} scope={scope} report={report} clearError={clearError} attentionRequest={attentionRequest} />
      {showKnowledge && owner && <AssistantPanel visible={page === 'knowledge' && setupTarget !== 'knowledge'} quota={assistantQuota} onEnabled={setAssistantEnabled} report={report} clearError={clearError} />}
      {showKnowledge && <KnowledgeEditor visible={page === 'knowledge' && setupTarget !== 'preview'} scope={scope} mode={support ? 'read' : owner ? 'edit' : 'append'} report={report} clearError={clearError} />}
      {page === 'team' && owner && <TeamManagement onExpired={onEnd} />}
      {page === 'account' && owner && !session.demo && <OwnerAccount report={report} clearError={clearError}
        onPasswordChanged={() => onEnd('contrasena-actualizada')} />}
      {page === 'agenda' && !support && (agendaVisible || setupTarget === 'agenda') &&
        <Agenda owner={owner} initialView={setupTarget === 'agenda' ? 'settings' : 'calendar'} onAgendaVisibility={setAgendaVisible}
          report={report} clearError={clearError} />}
      {page === 'branding' && owner && (branding ? <BrandingSettings branding={branding} onSave={setBranding} report={report} clearError={clearError} /> :
        loadingBranding ? <p role="status">Cargando personalización…</p> :
          <button type="button" className="secondary" onClick={() => { clearError(); setBrandingReload(value => value + 1); }}>Volver a cargar</button>)}
    </main>
  </div>;
}

export default function Dashboard() {
  const [session, setSession] = useState<PortalSession | null>(null);
  const [support, setSupport] = useState<SupportAccess | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);

  const endSupport = useCallback(() => setSupport(null), []);
  const endSession = useCallback((reason?: SessionEnd) => {
    setSupport(null);
    setSession(null);
    const search = reason ? `?estado=${reason}` : '';
    const hash = [portalOnboardingHash, portalAttentionHash].includes(window.location.hash) ? window.location.hash : '';
    window.location.replace(`${portalLoginPath}${search}${hash}`);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]);
    request<PortalSession>('/session', 'GET', undefined, signal).then(value => {
      if (!controller.signal.aborted) setSession(value);
    }).catch(failure => {
      if (controller.signal.aborted) return;
      if (failure instanceof ApiError && failure.status === 401) endSession();
      else setError(errorMessage(failure));
    });
    return () => controller.abort();
  }, [retry, endSession]);

  useEffect(() => {
    function refreshRestoredSession(event: PageTransitionEvent) {
      if (!event.persisted) return;
      setSession(null);
      setSupport(null);
      setError('');
      setRetry(value => value + 1);
    }
    window.addEventListener('pageshow', refreshRestoredSession);
    return () => window.removeEventListener('pageshow', refreshRestoredSession);
  }, []);

  const workspace = support ?? (session && !('role' in session) ? session : null);
  return <><Head><title>{`Panel | ${siteName}`}</title><meta name="robots" content="noindex" />
    <link rel="manifest" href="/app.webmanifest" /><link rel="apple-touch-icon" href="/app-icon-192.png" />
  </Head>
    {workspace ? <Workspace key={support?.id ?? workspace.email} session={workspace} onEnd={endSession} onSupportEnd={endSupport} /> :
      session && 'role' in session ? <Administration key={session.email} session={session} onEnd={endSession} onSupport={setSupport} /> :
      <main className="invitation-shell"><section className="login-card">
        <h1>Panel</h1>
        {error ? <div className="invitation-result">
          <p className="error" role="alert">{error}</p>
          <button type="button" className="secondary" onClick={() => {
            setError('');
            setRetry(value => value + 1);
          }}>Volver a intentar</button>
        </div> : <p role="status">Cargando tu sesión…</p>}
      </section></main>}
  </>;
}

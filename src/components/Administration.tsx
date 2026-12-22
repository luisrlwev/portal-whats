import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ApiError, errorMessage, request, wasAborted } from '../client/api.ts';
import { knowledgeBusinessNameLimit } from '../types.ts';
import type { AdminBusiness, AdminMember, AdminSession, Invitation, SupportAccess } from '../types.ts';
import { AssistantUsage } from './AssistantUsage.tsx';
import { SiteLogo } from './SiteLogo.tsx';
import { WhatsAppConnectionStatus, whatsAppWarnings } from './WhatsAppConnectionStatus.tsx';

interface Props { session: AdminSession; onEnd: (message: string) => void; onSupport: (access: SupportAccess) => void }

export function Administration({ session, onEnd, onSupport }: Props) {
  const [loggingOut, setLoggingOut] = useState(false);
  const [error, setError] = useState('');
  const [page, setPage] = useState<'businesses' | 'usage'>('businesses');
  const report = useCallback((failure: unknown) => {
    if (failure instanceof ApiError && failure.status === 401) onEnd('Tu sesión terminó. Vuelve a ingresar.');
    else setError(errorMessage(failure));
  }, [onEnd]);
  const clearError = useCallback(() => setError(''), []);

  async function logout() {
    setLoggingOut(true);
    try { await request('/logout', 'POST'); onEnd(''); }
    catch (failure) { report(failure); }
    finally { setLoggingOut(false); }
  }

  return <div className="portal">
    <aside className="sidebar">
      <SiteLogo className="sidebar-logo" />
      <div className="business"><strong>Superadministrador</strong></div>
      <nav aria-label="Administración">
        <button type="button" aria-current={page === 'businesses' ? 'page' : undefined} onClick={() => { clearError(); setPage('businesses'); }}>Negocios y usuarios</button>
        <button type="button" aria-current={page === 'usage' ? 'page' : undefined} onClick={() => { clearError(); setPage('usage'); }}>Uso de IA</button>
      </nav>
      <div className="sidebar-footer"><span>{session.email}</span>
        <button type="button" disabled={loggingOut} onClick={() => void logout()}>Cerrar sesión</button></div>
    </aside>
    <main className="workspace">
      <header className="workspace-header"><h1>{page === 'usage' ? 'Uso de IA' : 'Negocios y usuarios'}</h1></header>
      {error && <p className="error notice" role="alert">{error}</p>}
      {page === 'usage' ? <AssistantUsage report={report} clearError={clearError} /> : <TeamManagement onExpired={onEnd} onSupport={onSupport} />}
    </main>
  </div>;
}

export function TeamManagement({ onExpired, onSupport }: { onExpired: (message: string) => void; onSupport?: Props['onSupport'] }) {
  const scope = onSupport ? '/admin' : '/team';
  const [businesses, setBusinesses] = useState<AdminBusiness[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refreshingWhatsApp, setRefreshingWhatsApp] = useState(false);
  const [error, setError] = useState('');
  const [invitation, setInvitation] = useState<Invitation | null>(null);
  const [copyStatus, setCopyStatus] = useState('');
  const [accessStatus, setAccessStatus] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const invitationResult = useRef<HTMLElement>(null);

  const report = useCallback((failure: unknown) => {
    if (wasAborted(failure)) return;
    if (failure instanceof ApiError && failure.status === 401) onExpired('Tu sesión terminó. Vuelve a ingresar.');
    else setError(errorMessage(failure));
  }, [onExpired]);

  useEffect(() => {
    const controller = new AbortController();
    request<AdminBusiness[]>(`${scope}/businesses`, 'GET', undefined, controller.signal).then(data => {
      setBusinesses(data);
      setLoaded(true);
    }).catch(failure => {
      if (!controller.signal.aborted) report(failure);
    });
    return () => controller.abort();
  }, [report, scope]);

  useEffect(() => {
    if (invitation) invitationResult.current?.focus();
  }, [invitation]);

  async function submit(event: FormEvent<HTMLFormElement>, path: string) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    setBusy(true);
    setError('');
    setInvitation(null);
    setCopyStatus('');
    try {
      const created = await request<Invitation>(`${scope}${path}`, 'POST', Object.fromEntries(new FormData(form)));
      setInvitation(created);
      form.reset();
      setBusinesses(await request<AdminBusiness[]>(`${scope}/businesses`));
      setLoaded(true);
    } catch (failure) { report(failure); }
    finally { setBusy(false); }
  }

  async function copy() {
    if (!invitation) return;
    try {
      await navigator.clipboard.writeText(invitation.url);
      setCopyStatus('Enlace copiado.');
    } catch {
      setCopyStatus('Selecciona el enlace para copiarlo.');
    }
  }

  async function changeAccess(member: AdminMember, action: 'suspend' | 'reactivate' | 'delete') {
    if (busy || (action === 'delete' && !window.confirm(`¿Borrar la cuenta de ${member.email}? Se eliminará su acceso. Las conversaciones y la guía seguirán en el negocio.`))) return;
    await saveChange('/member-access', { accountId: member.id, action }, {
      suspend: 'Cuenta suspendida.', reactivate: 'Cuenta reactivada. Si estaba pendiente de activación, genera otra invitación.', delete: 'Cuenta borrada.',
    }[action]);
  }

  async function changeBusinessAccess(business: AdminBusiness) {
    const suspended = !business.suspended;
    if (busy || (suspended && !window.confirm(`¿Suspender ${business.name}? Se cerrarán las sesiones de todo su equipo y se pausará la recepción y el envío de mensajes.`))) return;
    await saveChange('/business-access', { businessId: business.id, suspended }, suspended ? 'Negocio suspendido.' : 'Negocio reactivado.');
  }

  async function deleteBusiness(business: AdminBusiness) {
    if (busy || !business.suspended || !window.confirm(
      `¿Eliminar definitivamente el negocio ${business.name}? Se borrarán sus accesos, conversaciones, citas y configuración en Citas por Whats. Esta acción es irreversible.`
    )) return;
    await saveChange('/business-delete', { businessId: business.id }, 'Negocio eliminado.');
  }

  async function saveChange(path: string, input: Record<string, string | boolean>, message: string) {
    if (busy) return;
    setBusy(true);
    setError('');
    setAccessStatus('');
    setInvitation(null);
    setCopyStatus('');
    try {
      const result = await request<{ invitation?: Invitation | null }>(`${scope}${path}`, 'POST', input);
      setInvitation(result.invitation ?? null);
      setEditing(null);
      setAccessStatus(message);
      setBusinesses(await request<AdminBusiness[]>(`${scope}/businesses`));
    } catch (failure) { report(failure); }
    finally { setBusy(false); }
  }

  async function openSupport(businessId: string) {
    if (busy || !onSupport) return;
    setBusy(true);
    setError('');
    try { onSupport(await request<SupportAccess>('/admin/support', 'POST', { businessId })); }
    catch (failure) { report(failure); }
    finally { setBusy(false); }
  }

  async function refreshWhatsApp() {
    if (busy) return;
    setBusy(true);
    setRefreshingWhatsApp(true);
    setError('');
    try { setBusinesses(await request<AdminBusiness[]>('/admin/businesses')); }
    catch (failure) { report(failure); }
    finally { setRefreshingWhatsApp(false); setBusy(false); }
  }

  const whatsAppAlerts = businesses.filter(business => business.whatsapp && whatsAppWarnings[business.whatsapp.status]).length;

  return <>
      {error && <p className="error notice" role="alert">{error}</p>}
      <div className="admin-forms">
        {onSupport && <form className="admin-card" onSubmit={event => void submit(event, '/businesses')}>
          <h2>Nuevo negocio</h2>
          <label>Nombre del negocio<input name="name" maxLength={knowledgeBusinessNameLimit} required /></label>
          <label>Correo del dueño<input name="email" type="email" maxLength={254} required /></label>
          <div><button className="primary" disabled={busy}>Crear negocio e invitar</button></div>
        </form>}
        <form className="admin-card" onSubmit={event => void submit(event, '/invitations')}>
          <h2>Invitar a un colaborador</h2>
          {onSupport && <label>Negocio<select name="businessId" required defaultValue="">
            <option value="" disabled>Selecciona un negocio</option>
            {businesses.map(business => <option key={business.id} value={business.id}>{business.name}</option>)}
          </select></label>}
          <label>Correo del usuario<input name="email" type="email" maxLength={254} required /></label>
          <div><button className="primary" disabled={busy || !businesses.length}>Generar invitación</button></div>
        </form>
      </div>
      {invitation && <section className="admin-card admin-invitation" aria-label="Invitación creada" ref={invitationResult} tabIndex={-1}>
        <h2>Invitación creada</h2>
        <label>Enlace de un solo uso<input readOnly value={invitation.url} onFocus={event => event.target.select()} /></label>
        <p>Vence el {new Date(invitation.expiresAt).toLocaleString('es-MX', { dateStyle: 'medium', timeStyle: 'short' })}. Compártelo con la persona invitada.</p>
        <div><button type="button" className="secondary" onClick={() => void copy()}>Copiar enlace</button> <span role="status">{copyStatus}</span></div>
      </section>}
      <section className="admin-card admin-invitation" aria-label={onSupport ? 'Negocios registrados' : 'Usuarios del negocio'}>
        <div className="admin-business-header">
          <h2>{onSupport ? 'Negocios registrados' : 'Usuarios del negocio'}</h2>
          {onSupport && loaded && businesses.length > 0 && <button className="secondary" type="button" disabled={busy || refreshingWhatsApp}
            onClick={() => void refreshWhatsApp()}>{refreshingWhatsApp ? 'Consultando WhatsApp…' : 'Actualizar estado de WhatsApp'}</button>}
        </div>
        {onSupport && whatsAppAlerts > 0 && <p className="warning notice" role="status">
          {whatsAppAlerts === 1 ? 'Un negocio tiene' : `${whatsAppAlerts} negocios tienen`} una autorización de WhatsApp que requiere atención.
        </p>}
        {accessStatus && <p role="status">{accessStatus}</p>}
        {!loaded ? <p>{error ? 'No se pudo cargar la lista.' : 'Cargando lista…'}</p> : !businesses.length ? <p>Aún no hay negocios registrados.</p> :
          <ul className="admin-directory">{businesses.map(business => <li key={business.id}>
            <div className="admin-business-header">
              <div className="admin-member-email"><h3>{business.name}</h3>
                {onSupport && <span className={`pill ${business.suspended ? 'demo' : 'manual'}`}>{business.suspended ? 'Negocio suspendido' : 'Negocio activo'}</span>}</div>
              {onSupport && <div className="admin-member-actions">
                <button className={`secondary${business.suspended ? '' : ' danger'}`} type="button" disabled={busy}
                  aria-label={`${business.suspended ? 'Reactivar' : 'Suspender'} negocio ${business.name}`}
                  onClick={() => void changeBusinessAccess(business)}>{business.suspended ? 'Reactivar negocio' : 'Suspender negocio'}</button>
                {business.suspended && <button className="secondary danger" type="button" disabled={busy}
                  aria-label={`Eliminar negocio ${business.name}`} onClick={() => void deleteBusiness(business)}>Eliminar negocio</button>}
                <button className="secondary" type="button" disabled={busy} onClick={() => void openSupport(business.id)} aria-label={`Abrir soporte para ${business.name}`}>Abrir soporte</button>
              </div>}
            </div>
            {onSupport && business.whatsapp && <WhatsAppConnectionStatus connection={business.whatsapp} />}
            {business.members.length ? <ul>{business.members.map(member => <li key={member.id}>
              <div className="admin-member-email"><span>{member.email}</span><span>{member.businessRole === 'owner' ? 'Dueño' : 'Colaborador'}</span>
                <span className={`pill ${member.active ? 'manual' : 'demo'}`}>{member.suspended ? 'Suspendido' : member.active ? 'Activo' : 'Invitado'}</span></div>
              {(onSupport || member.businessRole === 'collaborator') && <div className="admin-member-actions">
                {member.businessRole === 'collaborator' && <button className="secondary" type="button" disabled={busy} aria-label={`Editar a ${member.email}`}
                  onClick={() => setEditing(member.id)}>Editar</button>}
                {onSupport && !business.members.some(candidate => candidate.businessRole === 'owner') && <button className="secondary" type="button" disabled={busy}
                  onClick={() => void saveChange('/member-owner', { accountId: member.id }, 'Dueño asignado.')}>Asignar como dueño</button>}
                <button className="secondary" type="button" disabled={busy} aria-label={`${member.suspended ? 'Reactivar' : 'Suspender'} a ${member.email}`}
                  onClick={() => void changeAccess(member, member.suspended ? 'reactivate' : 'suspend')}>{member.suspended ? 'Reactivar' : 'Suspender'}</button>
                <button className="secondary danger" type="button" disabled={busy} aria-label={`Borrar a ${member.email}`}
                  onClick={() => void changeAccess(member, 'delete')}>Borrar</button>
              </div>}
              {editing === member.id && <form className="admin-member-edit" onSubmit={event => {
                event.preventDefault();
                const email = String(new FormData(event.currentTarget).get('email') ?? '');
                void saveChange('/member-edit', { accountId: member.id, email }, 'Correo guardado.');
              }}>
                <label>Correo de acceso<input name="email" type="email" defaultValue={member.email} maxLength={254} required /></label>
                <p>Al cambiar el correo, la persona deberá activar la cuenta con una invitación nueva.</p>
                <div className="admin-member-actions"><button type="submit" className="primary" disabled={busy}>Guardar correo</button>
                  <button type="button" className="secondary" disabled={busy} onClick={() => setEditing(null)}>Cancelar</button></div>
              </form>}
            </li>)}</ul> : <p>Sin usuarios.</p>}
          </li>)}</ul>}
      </section>
  </>;
}

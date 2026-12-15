import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { ApiError, errorMessage, request, wasAborted } from '../client/api.ts';
import { knowledgeBusinessNameLimit } from '../types.ts';
import type { AdminBusiness, AdminSession, Invitation } from '../types.ts';

interface Props { session: AdminSession; onEnd: (message: string) => void }

export function Administration({ session, onEnd }: Props) {
  const [businesses, setBusinesses] = useState<AdminBusiness[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [invitation, setInvitation] = useState<Invitation | null>(null);
  const [copyStatus, setCopyStatus] = useState('');

  const report = useCallback((failure: unknown) => {
    if (wasAborted(failure)) return;
    if (failure instanceof ApiError && failure.status === 401) onEnd('Tu sesión terminó. Vuelve a ingresar.');
    else setError(errorMessage(failure));
  }, [onEnd]);

  useEffect(() => {
    const controller = new AbortController();
    request<AdminBusiness[]>('/admin/businesses', 'GET', undefined, controller.signal).then(data => {
      setBusinesses(data);
      setLoaded(true);
    }).catch(failure => {
      if (!controller.signal.aborted) report(failure);
    });
    return () => controller.abort();
  }, [report]);

  async function submit(event: FormEvent<HTMLFormElement>, path: string) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    setBusy(true);
    setError('');
    setInvitation(null);
    setCopyStatus('');
    try {
      const created = await request<Invitation>(path, 'POST', Object.fromEntries(new FormData(form)));
      setInvitation(created);
      form.reset();
      setBusinesses(await request<AdminBusiness[]>('/admin/businesses'));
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

  async function logout() {
    setBusy(true);
    try { await request('/logout', 'POST'); onEnd(''); }
    catch (failure) { report(failure); }
    finally { setBusy(false); }
  }

  return <div className="portal">
    <aside className="sidebar">
      <div className="brand"><span className="brand-mark" aria-hidden="true">…</span> Portal WhatsApp</div>
      <div className="business"><strong>Superadministrador</strong></div>
      <div className="sidebar-footer"><span>{session.email}</span>
        <button type="button" disabled={busy} onClick={() => void logout()}>Cerrar sesión</button></div>
    </aside>
    <main className="workspace">
      <header className="workspace-header"><div><h1>Negocios y usuarios</h1><p>Crea un espacio de trabajo e invita a su equipo.</p></div></header>
      {error && <p className="error notice" role="alert">{error}</p>}
      <div className="admin-forms">
        <form className="admin-card" onSubmit={event => void submit(event, '/admin/businesses')}>
          <h2>Nuevo negocio</h2>
          <label>Nombre del negocio<input name="name" maxLength={knowledgeBusinessNameLimit} required /></label>
          <label>Correo del primer usuario<input name="email" type="email" maxLength={254} required /></label>
          <div><button className="primary" disabled={busy}>Crear negocio e invitar</button></div>
        </form>
        <form className="admin-card" onSubmit={event => void submit(event, '/admin/invitations')}>
          <h2>Invitar a un negocio existente</h2>
          <label>Negocio<select name="businessId" required defaultValue="">
            <option value="" disabled>Selecciona un negocio</option>
            {businesses.map(business => <option key={business.id} value={business.id}>{business.name}</option>)}
          </select></label>
          <label>Correo del usuario<input name="email" type="email" maxLength={254} required /></label>
          <div><button className="primary" disabled={busy || !businesses.length}>Generar invitación</button></div>
        </form>
      </div>
      {invitation && <section className="admin-card admin-invitation" aria-label="Invitación creada">
        <h2>Invitación creada</h2>
        <label>Enlace de un solo uso<input readOnly value={invitation.url} onFocus={event => event.target.select()} /></label>
        <p>Vence el {new Date(invitation.expiresAt).toLocaleString('es-MX', { dateStyle: 'medium', timeStyle: 'short' })}. Compártelo con la persona invitada.</p>
        <div><button type="button" className="secondary" onClick={() => void copy()}>Copiar enlace</button> <span role="status">{copyStatus}</span></div>
      </section>}
      <section className="admin-card admin-invitation" aria-label="Negocios registrados">
        <h2>Negocios registrados</h2>
        {!loaded ? <p>{error ? 'No se pudo cargar la lista.' : 'Cargando lista…'}</p> : !businesses.length ? <p>Aún no hay negocios registrados.</p> :
          <ul className="admin-directory">{businesses.map(business => <li key={business.id}>
            <h3>{business.name}</h3>
            <ul>{business.members.map(member => <li key={member.id}><span>{member.email}</span>
              <span className={`pill ${member.active ? 'manual' : 'demo'}`}>{member.active ? 'Activo' : 'Invitado'}</span></li>)}</ul>
          </li>)}</ul>}
      </section>
    </main>
  </div>;
}

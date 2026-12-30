import { useEffect, useState } from 'react';
import { OwnerPushNotifications } from './OwnerPushNotifications.tsx';
import type { FormEvent } from 'react';
import { request } from '../client/api.ts';
import { accountNameLimit, passwordMaxLength, passwordMinLength } from '../types.ts';
import type { OwnerProfile, OwnerTwoStep as TwoStepState } from '../types.ts';
import { OwnerTwoStep } from './OwnerTwoStep.tsx';

interface Props {
  report: (error: unknown) => void;
  clearError: () => void;
  onPasswordChanged: () => void;
}

export function OwnerAccount({ report, clearError, onPasswordChanged }: Props) {
  const [profile, setProfile] = useState<OwnerProfile | null>(null);
  const [twoStep, setTwoStep] = useState<TwoStepState | null>(null);
  const [name, setName] = useState('');
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      request<OwnerProfile>('/account/profile', 'GET', undefined, controller.signal),
      request<TwoStepState>('/account/two-step', 'GET', undefined, controller.signal),
    ]).then(([value, security]) => {
      if (controller.signal.aborted) return;
      setProfile(value);
      setName(value.name);
      setTwoStep(security);
    }).catch(report).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [reload, report]);

  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    clearError();
    setStatus('');
    setSaving(true);
    try {
      const updated = await request<OwnerProfile>('/account/profile', 'PUT', { name });
      setProfile(updated);
      setName(updated.name);
      setStatus('Nombre guardado.');
    } catch (error) { report(error); }
    finally { setSaving(false); }
  }

  async function changePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    clearError();
    const fields = new FormData(event.currentTarget);
    const currentPassword = fields.get('currentPassword');
    const newPassword = fields.get('newPassword');
    if (newPassword !== fields.get('confirmation')) {
      report(new Error('Las contraseñas nuevas no coinciden.'));
      return;
    }
    setSaving(true);
    try {
      await request('/account/password', 'POST', { currentPassword, newPassword, code: fields.get('code') });
      onPasswordChanged();
    } catch (error) { report(error); }
    finally { setSaving(false); }
  }

  if (loading) return <p role="status">Cargando tu cuenta…</p>;
  if (!profile || !twoStep) return <button type="button" className="secondary" onClick={() => {
    clearError();
    setLoading(true);
    setReload(value => value + 1);
  }}>Volver a cargar</button>;

  return <div className="owner-account">
    <OwnerPushNotifications />
    <form className="admin-card" method="post" onSubmit={saveProfile}>
      <fieldset disabled={saving}>
        <h2>Datos de la cuenta</h2>
        <label>Nombre<input name="name" autoComplete="name" value={name} maxLength={accountNameLimit} required onChange={event => {
          setName(event.target.value);
          setStatus('');
        }} /></label>
        <label>Correo electrónico<input type="email" value={profile.email} readOnly /></label>
        <div><button className="primary" disabled={!name.trim() || name.trim() === profile.name}>Guardar nombre</button></div>
        <p role="status">{status}</p>
      </fieldset>
    </form>
    <form className="admin-card" method="post" onSubmit={changePassword}>
      <fieldset disabled={saving}>
        <h2>Cambiar contraseña</h2>
        <input type="hidden" name="email" autoComplete="username" value={profile.email} />
        <label>Contraseña actual<input name="currentPassword" type="password" autoComplete="current-password" maxLength={passwordMaxLength} required /></label>
        <label>Contraseña nueva<input name="newPassword" type="password" autoComplete="new-password" minLength={passwordMinLength}
          maxLength={passwordMaxLength} aria-describedby="owner-password-length" required /></label>
        <p id="owner-password-length">Usa entre {passwordMinLength} y {passwordMaxLength} caracteres.</p>
        <label>Confirmar contraseña nueva<input name="confirmation" type="password" autoComplete="new-password" minLength={passwordMinLength}
          maxLength={passwordMaxLength} required /></label>
        {twoStep.enabled && <label>Código de la app o de recuperación
          <input name="code" type="text" autoComplete="one-time-code" spellCheck={false} maxLength={64} required />
        </label>}
        <p>Al cambiarla, se cerrarán todas las sesiones de tu cuenta.</p>
        <div><button className="primary">Cambiar contraseña</button></div>
      </fieldset>
    </form>
    <OwnerTwoStep state={twoStep} onChange={setTwoStep} report={report} clearError={clearError} />
  </div>;
}

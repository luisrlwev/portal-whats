import qrcode from 'qrcode-generator';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { request } from '../client/api.ts';
import { passwordMaxLength } from '../types.ts';
import type { OwnerTwoStep as TwoStepState } from '../types.ts';

type Action = 'prepare' | 'enable' | 'disable' | 'replace-codes';
type Setup = { secret: string; uri: string };

function AuthenticatorQr({ uri }: { uri: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const node = canvas.current;
    const context = node?.getContext('2d');
    if (!node || !context) return;
    const qr = qrcode(0, 'M');
    qr.addData(uri);
    qr.make();
    const cellSize = 5;
    const margin = 4 * cellSize;
    const size = qr.getModuleCount() * cellSize + 2 * margin;
    node.width = size;
    node.height = size;
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, size, size);
    context.translate(margin, margin);
    qr.renderTo2dContext(context, cellSize);
  }, [uri]);

  return <canvas ref={canvas} role="img" aria-label="Código QR para configurar tu app autenticadora" />;
}

interface Props {
  state: TwoStepState;
  onChange: (state: TwoStepState) => void;
  report: (error: unknown) => void;
  clearError: () => void;
}

export function OwnerTwoStep({ state, onChange, report, clearError }: Props) {
  const [action, setAction] = useState<Action | null>(null);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const canDisableWithRecentRecovery = action === 'disable' && state.recentRecovery;

  function selectAction(next: Action | null) {
    clearError();
    setStatus('');
    setSetup(null);
    setAction(next);
  }

  async function cancel() {
    if (action !== 'enable') { selectAction(null); return; }
    setBusy(true);
    try {
      await request('/account/two-step', 'POST', { action: 'cancel' });
      selectAction(null);
    } catch (error) { report(error); }
    finally { setBusy(false); }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!action || busy) return;
    clearError();
    setBusy(true);
    const fields = new FormData(event.currentTarget);
    const password = fields.get('password') ?? undefined;
    const code = fields.get('code') ?? undefined;
    try {
      if (action === 'prepare') {
        setSetup(await request<Setup>('/account/two-step', 'POST', { action, password }));
        setAction('enable');
        return;
      }
      const result = await request<{ recoveryCodes?: string[] }>('/account/two-step', 'POST', { action, password, code });
      const codes = result.recoveryCodes ?? [];
      onChange({ ...state, enabled: action !== 'disable', remainingCodes: codes.length, recentRecovery: false });
      setRecoveryCodes(codes);
      setSetup(null);
      setAction(null);
      setStatus(action === 'disable' ? 'Verificación en dos pasos desactivada.' : action === 'enable' ?
        'Verificación en dos pasos activada.' : 'Códigos de recuperación actualizados.');
    } catch (error) { report(error); }
    finally { setBusy(false); }
  }

  return <section className="admin-card owner-two-step" aria-labelledby="owner-two-step-title">
    <h2 id="owner-two-step-title">Verificación en dos pasos</h2>
    <p>{state.enabled ? `Activada · Códigos de recuperación disponibles: ${state.remainingCodes}` : 'Desactivada'}</p>
    {!state.available && <p>La configuración de la verificación en dos pasos no está disponible por el momento.</p>}
    <div role="status">{status}</div>
    {recoveryCodes.length > 0 && <div className="owner-recovery-codes">
      <h3>Códigos de recuperación</h3>
      <p>Guárdalos en un lugar seguro. Cada código funciona una vez y se muestra solo ahora.</p>
      <ul>{recoveryCodes.map(code => <li key={code}><code>{code}</code></li>)}</ul>
      <div><button type="button" className="primary" onClick={() => setRecoveryCodes([])}>Ya guardé los códigos</button></div>
    </div>}
    {state.available && !action && recoveryCodes.length === 0 && <div className="owner-mfa-actions">
      {state.enabled ? <>
        <button type="button" className="secondary" onClick={() => selectAction('replace-codes')}>Generar nuevos códigos</button>
        <button type="button" className="secondary" onClick={() => selectAction('disable')}>Desactivar verificación</button>
      </> : <button type="button" className="primary" onClick={() => selectAction('prepare')}>Configurar app autenticadora</button>}
    </div>}
    {action && <form key={action} method="post" onSubmit={submit}>
      <fieldset disabled={busy}>
        {action === 'enable' && setup ? <>
          <p>Escanea el QR con tu app autenticadora. También puedes introducir la clave manualmente.</p>
          <AuthenticatorQr uri={setup.uri} />
          <details><summary>Mostrar clave de configuración</summary><code className="owner-setup-key">{setup.secret}</code></details>
          <label>Código de la app autenticadora<input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required /></label>
        </> : <>
          {action === 'replace-codes' && <p>Los códigos anteriores quedarán invalidados.</p>}
          {canDisableWithRecentRecovery && <p>Puedes confirmar con tu contraseña porque acabas de iniciar sesión con un código de recuperación.</p>}
          <label>Contraseña actual<input name="password" type="password" autoComplete="current-password" maxLength={passwordMaxLength} required /></label>
          {action !== 'prepare' && <label>Código de la app o de recuperación
            <input name="code" type="text" autoComplete="one-time-code" spellCheck={false} maxLength={64} required={!canDisableWithRecentRecovery} />
          </label>}
        </>}
        <div className="owner-mfa-actions">
          <button className="primary">{action === 'prepare' ? 'Continuar' : action === 'enable' ? 'Activar verificación' :
            action === 'disable' ? 'Confirmar desactivación' : 'Generar códigos'}</button>
          <button type="button" className="secondary" onClick={() => void cancel()}>Cancelar</button>
        </div>
      </fieldset>
    </form>}
  </section>;
}

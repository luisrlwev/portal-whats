import { useEffect, useState } from 'react';
import { errorMessage, request } from '../client/api.ts';

const path = '/account/attention-push';
type Device = {
  registration: ServiceWorkerRegistration;
  key: Uint8Array<ArrayBuffer>;
  subscription: PushSubscription | null;
  active: boolean;
};

function decodeKey(key: string) {
  return Uint8Array.from(atob(key.replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0));
}

export function OwnerPushNotifications() {
  const [device, setDevice] = useState<Device | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
    async function load() {
      const appleMobile = /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
        (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
      if (appleMobile && !matchMedia('(display-mode: standalone)').matches &&
        !(navigator as Navigator & { standalone?: boolean }).standalone) {
        setNotice('En Safari, elige Compartir → Agregar a pantalla de inicio. Abre Citas por Whats desde su icono para activar los avisos.');
        return;
      }
      if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
        setNotice('Este navegador no admite notificaciones push para el portal.');
        return;
      }
      const { publicKey } = await request<{ publicKey: string | null }>(path, 'GET', undefined, signal);
      if (!publicKey) {
        if (!controller.signal.aborted) setNotice('Los avisos push aún no están habilitados para el portal.');
        return;
      }
      const key = decodeKey(publicKey);
      const registration = await navigator.serviceWorker.register('/attention-worker.js', { scope: '/dashboard' });
      const ready = registration.active ? registration : await navigator.serviceWorker.ready;
      let subscription = await ready.pushManager.getSubscription();
      const existingKey = subscription?.options.applicationServerKey;
      if (subscription && existingKey && (existingKey.byteLength !== key.length ||
        new Uint8Array(existingKey).some((byte, index) => byte !== key[index]))) {
        await subscription.unsubscribe();
        subscription = null;
      }
      const active = subscription &&
        (await request<{ active: boolean }>(path, 'POST', { action: 'status', endpoint: subscription.endpoint }, signal)).active;
      if (!controller.signal.aborted) setDevice({ registration: ready, key, subscription, active: Boolean(active) });
    }
    void load().catch(failure => {
      if (!controller.signal.aborted) setError(errorMessage(failure));
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [retry]);

  async function toggle() {
    if (!device || busy) return;
    setBusy(true);
    setError('');
    try {
      if (device.active && device.subscription) {
        await request(path, 'POST', { action: 'disable', endpoint: device.subscription.endpoint }, AbortSignal.timeout(12_000));
        await device.subscription.unsubscribe().catch(() => false);
        setDevice({ ...device, subscription: null, active: false });
      } else {
        // On WebKit the subscription call must run directly from the button tap.
        const subscription = device.subscription ?? await device.registration.pushManager.subscribe({
          userVisibleOnly: true, applicationServerKey: device.key,
        });
        setDevice({ ...device, subscription });
        await request(path, 'PUT', subscription.toJSON(), AbortSignal.timeout(12_000));
        setDevice({ ...device, subscription, active: true });
      }
    } catch (failure) {
      setError(Notification.permission === 'denied'
        ? 'Permite las notificaciones de Citas por Whats en los ajustes de este dispositivo.'
        : errorMessage(failure));
    } finally { setBusy(false); }
  }

  const blocked = device && Notification.permission === 'denied';
  return <section className="admin-card" aria-labelledby="owner-push-title">
    <h2 id="owner-push-title">Notificaciones de atención</h2>
    <p>Recibe un aviso en este dispositivo cuando una conversación pida atención del equipo.</p>
    {loading && <p role="status">Revisando notificaciones…</p>}
    {notice && <p role="status">{notice}</p>}
    {device && <p role="status">{blocked ? 'El navegador bloqueó las notificaciones. Puedes permitirlas en los ajustes del dispositivo.' :
      device.active ? 'Avisos activados en este dispositivo.' : 'Avisos desactivados en este dispositivo.'}</p>}
    {device && (!blocked || device.active) && <button type="button" className={device.active ? 'secondary' : 'primary'} disabled={busy}
      onClick={() => void toggle()}>{busy ? 'Guardando…' : device.active ? 'Desactivar avisos' : 'Activar avisos'}</button>}
    {error && <p className="error" role="alert">{error}</p>}
    {!loading && !device && error && <button type="button" className="secondary" onClick={() => {
      setLoading(true);
      setError('');
      setRetry(value => value + 1);
    }}>Volver a intentar</button>}
  </section>;
}

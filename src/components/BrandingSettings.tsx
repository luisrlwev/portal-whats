import Image from 'next/image';
import { useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { request } from '../client/api.ts';
import { brandingLogoMaxBytes } from '../types.ts';
import type { Branding } from '../types.ts';

interface Props {
  branding: Branding;
  onSave: (branding: Branding) => void;
  report: (error: unknown) => void;
  clearError: () => void;
}

export function BrandingSettings({ branding, onSave, report, clearError }: Props) {
  const [color, setColor] = useState(branding.color);
  const [logo, setLogo] = useState<File | null>();
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState('');
  const logoInput = useRef<HTMLInputElement>(null);
  const changed = color !== branding.color || logo !== undefined;

  function chooseLogo(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    clearError();
    setStatus('');
    if (!file) return;
    if (!file.size || file.size > brandingLogoMaxBytes) {
      event.currentTarget.value = '';
      setLogo(undefined);
      report(new Error('Elige una imagen PNG, JPG o WebP válida de hasta 2 MB.'));
      return;
    }
    setLogo(file);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !changed) return;
    setSaving(true);
    clearError();
    setStatus('');
    try {
      const input = { version: branding.version, color, logo: logo ? await encodeLogo(logo) : logo };
      const updated = await request<Branding>('/branding', 'PUT', input);
      onSave(updated);
      setColor(updated.color);
      setLogo(undefined);
      if (logoInput.current) logoInput.current.value = '';
      setStatus('Personalización guardada.');
    } catch (failure) { report(failure); }
    finally { setSaving(false); }
  }

  return <form className="admin-card branding-settings" onSubmit={save}>
    <fieldset disabled={saving}>
      <div className="branding-color">
        <label>Color del portal<input name="color" type="color" value={color ?? '#176348'} onChange={event => {
          clearError(); setStatus(''); setColor(event.target.value);
        }} /></label>
        <button type="button" className="secondary" disabled={color === null} onClick={() => {
          clearError(); setStatus(''); setColor(null);
        }}>Usar color predeterminado</button>
      </div>
      <div className="branding-upload">
        {branding.hasLogo && logo !== null && <Image className="business-logo" src={`/api/branding/logo?v=${branding.version}`}
          alt="Logotipo actual" width={144} height={64} unoptimized />}
        <label>Logotipo<input type="file" name="logo" ref={logoInput} accept="image/png,image/jpeg,image/webp"
          aria-describedby="logo-formats" onChange={chooseLogo} /></label>
        <p id="logo-formats">PNG, JPG o WebP de hasta 2 MB.</p>
        {(branding.hasLogo || logo !== undefined) && <div><button type="button" className="secondary" onClick={() => {
          clearError();
          setStatus('');
          setLogo(logo === undefined ? null : undefined);
          if (logoInput.current) logoInput.current.value = '';
        }}>{logo === undefined ? 'Quitar logotipo' : 'Deshacer cambio de logotipo'}</button></div>}
      </div>
      <div className="branding-actions"><button className="primary" disabled={!changed}>Guardar cambios</button><span role="status">{status}</span></div>
    </fieldset>
  </form>;
}

function encodeLogo(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => {
      if (typeof reader.result === 'string') resolve(reader.result.slice(reader.result.indexOf(',') + 1));
      else reject(new Error('No se pudo leer el logotipo.'));
    }, { once: true });
    reader.addEventListener('error', () => reject(new Error('No se pudo leer el logotipo.')), { once: true });
    reader.readAsDataURL(file);
  });
}

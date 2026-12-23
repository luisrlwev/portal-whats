import Head from 'next/head';
import type { ReactNode } from 'react';
import { dataDeletionPath, privacyNoticePath } from '../privacy.ts';
import { siteName, termsOfServicePath } from '../site.ts';

export function PrivacyLinks({ privacyAvailable = true }: { privacyAvailable?: boolean }) {
  return <nav className="privacy-links" aria-label={`Información legal de ${siteName}`}>
    {privacyAvailable && <>
      <a href={privacyNoticePath} className="text-link">Aviso de privacidad</a>
      <a href={dataDeletionPath} className="text-link">Eliminación de datos</a>
    </>}
    <a href={termsOfServicePath} className="text-link">Condiciones del servicio</a>
  </nav>;
}

export function PrivacyPage({ title, children, privacyAvailable = true }: { title: string; children: ReactNode; privacyAvailable?: boolean }) {
  return <>
    <Head><title>{`${title} | ${siteName}`}</title></Head>
    <main className="privacy-page">
      <a href="/" className="text-link">Volver a {siteName}</a>
      <article className="privacy-card">
        <h1>{title}</h1>
        {children}
      </article>
      <PrivacyLinks privacyAvailable={privacyAvailable} />
    </main>
  </>;
}

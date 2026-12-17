import Head from 'next/head';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { dataDeletionPath, privacyNoticePath } from '../privacy.ts';
import { siteName } from '../site.ts';

export function PrivacyLinks() {
  return <nav className="privacy-links" aria-label={`Privacidad de ${siteName}`}>
    <Link href={privacyNoticePath} className="text-link">Aviso de privacidad</Link>
    <Link href={dataDeletionPath} className="text-link">Eliminación de datos</Link>
  </nav>;
}

export function PrivacyPage({ title, children }: { title: string; children: ReactNode }) {
  return <>
    <Head><title>{`${title} | ${siteName}`}</title></Head>
    <main className="privacy-page">
      <Link href="/" className="text-link">Volver a {siteName}</Link>
      <article className="privacy-card">
        <h1>{title}</h1>
        {children}
      </article>
      <PrivacyLinks />
    </main>
  </>;
}

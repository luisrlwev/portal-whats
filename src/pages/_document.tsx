import { Head, Html, Main, NextScript } from 'next/document';
import type { DocumentProps } from 'next/document';
import Script from 'next/script';
import { marketingPages } from '../public-site.mjs';

export default function Document({ __NEXT_DATA__ }: DocumentProps) {
  return <Html lang="es-MX">
    <Head>
      <link rel="icon" href="/favicon.ico" type="image/x-icon" />
      {marketingPages.includes(__NEXT_DATA__.page) && <Script src="/site-analytics.js" strategy="beforeInteractive" />}
    </Head>
    <body><Main /><NextScript /></body>
  </Html>;
}

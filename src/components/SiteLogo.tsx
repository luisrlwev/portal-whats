import Image from 'next/image';
import { siteName } from '../site.ts';

export function SiteLogo({ className }: { className: string }) {
  return <a href="/" className={className}>
    <Image src="/citas-por-whats-logo.webp" alt={siteName} width={600} height={199} unoptimized />
  </a>;
}

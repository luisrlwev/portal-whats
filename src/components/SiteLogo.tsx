import Image from 'next/image';
import Link from 'next/link';
import { siteName } from '../site.ts';

export function SiteLogo({ className }: { className: string }) {
  return <Link href="/" className={className}>
    <Image src="/citas-por-whats-logo.webp" alt={siteName} width={600} height={199} unoptimized />
  </Link>;
}

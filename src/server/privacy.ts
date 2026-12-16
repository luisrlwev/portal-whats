import type { GetStaticProps } from 'next';
import type { PrivacyDetails } from '../privacy.ts';

function loadPrivacyDetails(): PrivacyDetails | null {
  const responsibleName = process.env.PORTAL_PRIVACY_RESPONSIBLE_NAME?.trim();
  const publicAddress = process.env.PORTAL_PRIVACY_ADDRESS?.trim();
  if (!responsibleName || !publicAddress) return null;
  return { responsibleName, publicAddress, contactEmail: 'hola@hagopaginasweb.com', publishedOn: '16 de diciembre de 2026' };
}

export const getPrivacyDetails: GetStaticProps<{ details: PrivacyDetails }> = async () => {
  const details = loadPrivacyDetails();
  return details ? { props: { details } } : { notFound: true };
};

export const getPrivacyAvailability: GetStaticProps<{ privacyAvailable: boolean }> = async () => ({
  props: { privacyAvailable: Boolean(loadPrivacyDetails()) },
});

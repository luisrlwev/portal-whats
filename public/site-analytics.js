(() => {
  if (window.location.origin !== 'https://citasporwhats.com' || document.getElementById('google-tag-manager')) return;

  window.dataLayer = window.dataLayer || [];
  window.gtag = window.gtag || function gtag() {
    window.dataLayer.push(arguments);
  };
  window.gtag('js', new Date());

  const script = document.createElement('script');
  script.id = 'google-tag-manager';
  script.async = true;
  script.src = 'https://www.googletagmanager.com/gtm.js?id=GTM-ND9MTSNC';
  document.head.appendChild(script);
})();

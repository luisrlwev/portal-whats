export interface FacebookConfig { appId: string; configurationId: string; graphVersion: string }

interface FacebookSdk {
  init(options: { appId: string; version: string; autoLogAppEvents: boolean; xfbml: boolean }): void;
  login(callback: (result: { authResponse?: { code?: string } } | null) => void, options: {
    config_id: string; response_type: 'code'; override_default_response_type: true; extras: { version: 'v5' };
  }): void;
}

let sdk: Promise<FacebookSdk> | undefined;

export function loadFacebook(config: FacebookConfig) {
  if (sdk) return sdk;
  const page = window as Window & { FB?: FacebookSdk; fbAsyncInit?: () => void };
  const script = document.createElement('script');
  const previous = page.fbAsyncInit;
  sdk = new Promise<FacebookSdk>((resolve, reject) => {
    function cleanUp() {
      page.clearTimeout(timer);
      if (page.fbAsyncInit === ready) page.fbAsyncInit = previous;
      script.onerror = null;
    }
    function failed() {
      cleanUp();
      script.remove();
      reject(new Error('Meta no terminó de cargar. Vuelve a intentar la conexión.'));
    }
    function ready() {
      const facebook = page.FB;
      if (!facebook || typeof facebook.init !== 'function' || typeof facebook.login !== 'function') return failed();
      try {
        facebook.init({ appId: config.appId, version: config.graphVersion, autoLogAppEvents: false, xfbml: false });
      } catch { return failed(); }
      cleanUp();
      resolve(facebook);
    }
    const timer = page.setTimeout(failed, 15_000);
    // The outer sdk.js script can finish loading before Meta installs the real SDK.
    page.fbAsyncInit = ready;
    script.src = 'https://connect.facebook.net/es_LA/sdk.js';
    script.async = true;
    script.crossOrigin = 'anonymous';
    script.onerror = failed;
    document.head.append(script);
  }).catch(error => {
    sdk = undefined;
    throw error;
  });
  return sdk;
}

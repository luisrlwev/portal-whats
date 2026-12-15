import { brandingLogoDimensions, brandingLogoMaxBytes, brandingLogoUploadMaxBytes, hasLogoImageHeader } from '../branding-logo.ts';

async function resizeLogo(file: File): Promise<Blob> {
  if (!hasLogoImageHeader(new Uint8Array(await file.slice(0, 12).arrayBuffer()))) {
    throw new Error('Elige un logotipo en formato PNG, JPG o WebP.');
  }
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error('No se pudo abrir el logotipo.'); });
  try {
    const scale = Math.min(1, brandingLogoDimensions.width / bitmap.width, brandingLogoDimensions.height / bitmap.height);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('El navegador no pudo preparar el logotipo.');
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return await new Promise((resolve, reject) => {
      canvas.toBlob(blob => {
        if (blob && blob.size <= brandingLogoUploadMaxBytes) resolve(blob);
        else reject(new Error('No se pudo reducir el tamaño del logotipo.'));
      }, 'image/png');
    });
  } finally {
    bitmap.close();
  }
}

export async function encodeLogo(file: File): Promise<string> {
  if (!file.size || file.size > brandingLogoMaxBytes) throw new Error('El logotipo debe pesar hasta 5 MB.');
  const image = file.size > brandingLogoUploadMaxBytes ? await resizeLogo(file) : file;
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => {
      if (typeof reader.result === 'string') resolve(reader.result.slice(reader.result.indexOf(',') + 1));
      else reject(new Error('No se pudo leer el logotipo.'));
    }, { once: true });
    reader.addEventListener('error', () => reject(new Error('No se pudo leer el logotipo.')), { once: true });
    reader.readAsDataURL(image);
  });
}

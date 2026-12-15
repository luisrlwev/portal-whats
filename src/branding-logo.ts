export const brandingLogoMaxBytes = 5 * 1024 * 1024;
// The browser resizes larger files before sending them in a Base64 JSON request.
export const brandingLogoUploadMaxBytes = 2 * 1024 * 1024;
export const brandingLogoDimensions = { width: 320, height: 192 };

const pngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export function hasLogoImageHeader(header: Uint8Array) {
  const png = pngSignature.every((byte, index) => header[index] === byte);
  const jpeg = header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff;
  const webp = String.fromCharCode(...header.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...header.subarray(8, 12)) === 'WEBP';
  return png || jpeg || webp;
}

// Shrink a picked photo before upload. iPhone Safari and desktop browsers decode
// camera-roll images through createImageBitmap, then emit a JPEG.
export async function compressPhoto(file, { maxEdge = 1600, maxBytes = 900000 } = {}) {
  if (!file || !String(file.type || '').startsWith('image/')) throw new Error('Choose a JPEG, PNG, or WebP photo.');
  let bitmap;
  try { bitmap = await createImageBitmap(file); }
  catch { throw new Error('Choose a JPEG, PNG, or WebP photo.'); }
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height, 1));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext('2d');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  let quality = 0.82;
  let blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
  while (blob && blob.size > maxBytes && quality > 0.45) {
    quality = Math.round((quality - 0.1) * 100) / 100;
    blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
  }
  if (!blob || blob.size > 1000000) throw new Error('That photo is too large or could not be read.');
  return blob;
}

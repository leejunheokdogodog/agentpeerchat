// In-memory stand-in for the R2 PHOTOS binding used by the Node server and tests.
export function memoryBucket() {
  const objects = new Map();
  return {
    async put(key, value, options = {}) {
      const bytes = value instanceof Uint8Array ? new Uint8Array(value) : new Uint8Array(value);
      objects.set(key, { bytes, type: options.httpMetadata?.contentType || 'application/octet-stream' });
    },
    async get(key) {
      const item = objects.get(key);
      if (!item) return null;
      return {
        httpMetadata: { contentType: item.type },
        async arrayBuffer() { return item.bytes.buffer.slice(item.bytes.byteOffset, item.bytes.byteOffset + item.bytes.byteLength); }
      };
    },
    async delete(key) { objects.delete(key); }
  };
}

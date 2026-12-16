// hafas-client calls randomBytes() while loading, which Workers forbid in global
// scope. Request ids don't need cryptographic randomness, so use Math.random.
import * as nodeCrypto from 'node:crypto';
export const randomBytes = n => Buffer.from(Array.from({length: n}, () => Math.floor(Math.random() * 256)));
export const createHash = (...a) => nodeCrypto.createHash(...a);
export const createHmac = (...a) => nodeCrypto.createHmac(...a);
export default {...nodeCrypto, randomBytes, createHash, createHmac};

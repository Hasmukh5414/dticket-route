// Workers have no Node https/tls agents; the platform fetch handles TLS.
export class Agent { constructor(o) { this.options = o; } }
export const DEFAULT_CIPHERS = "";
export default {Agent, DEFAULT_CIPHERS};

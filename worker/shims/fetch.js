// Use the platform fetch instead of node-fetch inside Cloudflare Workers.
const f = (...a) => globalThis.fetch(...a);
export const fetch = f;
export const Request = globalThis.Request;
export const Response = globalThis.Response;
export const Headers = globalThis.Headers;
export default f;

// Keep these checks synchronous. Importing the editor module in a worker
// before installing its message handler can lose the first request.
export const protocol = 1;
export const counters = ['generation', 'epoch', 'job', 'base', 'target', 'input'];
export const isCounter = n => Number.isInteger(n) && n >= 0 && n <= 0xffffffff;
const sameSession = (a,b) => a.session === b.session && a.notebook === b.notebook &&
  a.generation === b.generation && a.build === b.build;

export function checkPatch({ticket, compilerDigest, module, request}, previous) {
  if (ticket?.protocol !== protocol || !counters.every(k => isCounter(ticket[k])) ||
      !ticket.epoch || !ticket.job || !ticket.input || typeof ticket.session !== 'string' ||
      typeof ticket.notebook !== 'string' || !request || typeof request !== 'object') {
    throw new Error('Invalid compiler request');
  }
  // The same document revision can be evaluated with different file sets.
  // Require the last acknowledged job as well as the last text revision.
  if (ticket.base !== (previous?.target ?? 0) || ticket.parent !== (previous?.job ?? 0))
    throw new Error('Compiler workspace base mismatch');
  if (!previous) {
    if (!(module instanceof WebAssembly.Module) || !/^[a-f0-9]{64}$/.test(compilerDigest) || ticket.build !== compilerDigest)
      throw new Error('Compiler build mismatch');
  } else if (module || compilerDigest || !sameSession(ticket,previous) ||
      ticket.epoch !== previous.epoch || ticket.job <= previous.job) {
    throw new Error('Stale compiler operation');
  }
}

export function matchesBundle(ticket, bundle, pending) {
  const from = bundle?.from;
  if (ticket?.protocol !== protocol || from?.protocol !== protocol ||
      !counters.every(k=>isCounter(from[k])) || !sameSession(ticket,from) ||
      ticket.job !== from.job || ticket.target !== from.target || ticket.input !== from.input ||
      typeof bundle.token !== 'string' || !bundle.token || typeof bundle.url !== 'string' ||
      !(bundle.bytes instanceof Uint8Array) || bundle.bytes.length > 32*1024*1024)
    return false;

  if (pending) return from.epoch === ticket.epoch && from.base === ticket.base &&
    from.parent === ticket.parent && bundle.token === pending.token && bundle.url === pending.url;
  // After eviction the replacement starts from an empty base. Its ticket
  // must explicitly name the package and token from the preceding epoch.
  return from.epoch + 1 === ticket.epoch && ticket.resume === bundle.token && ticket.packageURL === bundle.url;
}

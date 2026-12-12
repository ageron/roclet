import {cells} from './roc.mjs';
import {protocol, counters} from './compiler-wire.mjs';

// A receipt identifies the operation and its private structured-cloned input.
// A fresh operation always gets a new snapshot ID, even at an unchanged text
// revision. Its source, selection, modules and file set travel together.

export function disposition(want, got) {
  if (!got || !counters.every(name => Number.isInteger(got[name]) && got[name] >= 0 && got[name] <= 0xffffffff)) return 'invalid';
  const bound = got.protocol === protocol && got.build === want.build &&
    got.parent === want.parent && got.session === want.session && got.notebook === want.notebook &&
    got.resume === want.resume && got.packageURL === want.packageURL;
  const [index] = cells([107, 0, +bound, ...counters.map(k => want[k]), ...counters.map(k => got[k])]);
  return ['stale', 'current', 'invalid'][index];
}

// One live compiler per slot. Retire before admitting the new resident, even
// if construction fails. Never let a worker own the next notebook's files.
export class CompilerSlot {
  #resident;
  #running;
  #waiting = [];
  #bypassed = false;
  switches = 0;

  get handles() { return {resident:+!!this.#resident, running:+!!this.#running, waiting:this.#waiting.length}; }

  admit(session, owner, run, retire) {
    this.#waiting.push({session, owner, run, retire});
    this.#advance();
  }
  release(owner) {
    if (this.#running === owner) this.#running = null;
    else {
      const index = this.#waiting.findIndex(item => item.owner === owner);
      if (index >= 0) this.#waiting.splice(index, 1);
      if (index === 0) this.#bypassed = false;
    }
    this.#advance();
  }
  close(session) {
    if (this.#resident?.session !== session) return;
    this.#resident.retire();
    this.#resident = null;
  }
  #advance() {
    if (this.#running || !this.#waiting.length) return;
    const [index] = cells([107, 1, +this.#bypassed, ...this.#waiting.map(item => +!item.owner.options.queue)]);
    this.#bypassed = index !== 0;
    const [{session, owner, run, retire}] = this.#waiting.splice(index, 1);
    const switched = !!this.#resident && this.#resident.session !== session;
    if (switched) {
      this.#resident.retire();
      this.switches++;
    }
    this.#resident = {session, retire};
    this.#running = owner;
    run(switched);
  }
}

// The released controller allows two simultaneous panel jobs. The comparison
// mode shares one slot across notebook, playground and highlighting sessions.
const shared = new URLSearchParams(globalThis.location?.search).get('compiler') === 'single' ? new CompilerSlot() : null;
export const compilerSlot = () => shared ?? new CompilerSlot();

import {assert} from './harness.mjs';
// This exact v1 reader/writer is frozen at ageron/roclet 8476cc5 web/edit-store.mjs.
import {DraftStore as Legacy} from './draft-store-v1.mjs';
import {DraftStore} from '../web/storage/edit-store.mjs';
import {newDraft} from '../web/notebook/edit-model.mjs';
import {sha256} from '../web/storage/offline-cache.mjs';

export async function draftRecovery(report) {
  const name = crypto.randomUUID();
  const old = new Legacy(name), candidate = new DraftStore(name), reopened = new DraftStore(name);
  const lost = () => Object.assign(new Error('Lost acknowledgement'), {name:'OutcomeUnknown'});
  const conflict = {name:'DraftConflictError'};
  try {
    const record = newDraft('Revision 1', true);
    record.autoRun = false;
    record.files = [{path:'Geometry.roc', source:'module [area]\narea = 15'}];
    record.inputValues = {width:5};
    record.cells[0].editorSelection = {ranges:[{anchor:4,head:2}],main:0};
    const blob = new Blob(['abc'], {type:'text/plain'});
    record.attachments = [{path:'data/notes.txt', blob, sha256:await sha256(await blob.arrayBuffer())}];
    const id = record.id;
    await old.save(record);
    await old.removeFromRecents(id);
    old.close();
    const edit = await candidate.get(id);
    assert.equal((await candidate.open()).version, 1);
    assert.equal(edit._hiddenFromRecents, true);
    edit.title = 'Revision 2';
    edit.inputValues.width = 6;
    const commit = candidate.commitSave.bind(candidate), calls = [];
    candidate.commitSave = async ticket => {
      const receipt = await commit(ticket);
      calls.push({ticket,receipt});
      if (calls.length === 1) throw lost();
      return receipt;
    };
    const pending = candidate.save(edit);
    edit.inputValues.width = 7;
    const saved = await pending;
    assert.deepEqual(calls.map(c => c.receipt.duplicate), [false,true]);
    const ticket = calls[0].ticket;
    assert.equal(ticket, calls[1].ticket);
    assert.equal(ticket.next, saved.version);
    assert.equal(ticket.record.inputValues.width, 6);
    assert.throws(() => {ticket.record.inputValues.width = 0;});
    candidate.close();
    const replay = await reopened.commitSave(structuredClone(ticket));
    assert.deepEqual(replay, saved);
    const changed = structuredClone(ticket);
    changed.record.cells[0].editorSelection.main = 1;
    await assert.rejects(reopened.commitSave(changed), conflict);
    const forged = structuredClone(ticket);
    forged.record.attachments[0].blob = new Blob(['xyz'], {type:blob.type});
    await assert.rejects(reopened.commitSave(forged), conflict);
    // A forged digest cannot be committed as a fresh write either.
    await assert.rejects(reopened.save(forged.record), conflict);
    const restored = await old.get(id);
    assert.equal((await old.open()).version, 1);
    assert.equal(await restored.attachments[0].blob.text(), 'abc');
    assert.deepEqual(restored, {...ticket.record, _hiddenFromRecents:true, _storageVersion:ticket.next});
    assert.deepEqual(await old.list(), []);
    report('the original v1 writer can reopen a candidate save, including attachments, hidden flags and selections');
    restored.title = 'Old client edit';
    await old.save(restored);
    await assert.rejects(reopened.commitSave(ticket), conflict);
    await assert.rejects(reopened.save(edit), conflict);
    const latest = await reopened.get(id);
    assert.equal(latest.title, 'Old client edit');
    await reopened.transact('readwrite', store => store.delete(id));
    await assert.rejects(reopened.save(latest), conflict);
    assert.equal(await old.get(id), undefined);
    report('lost receipts replay the same immutable save across reopen and refuse mismatches, competing writers and deletion');

    const recent = newDraft('Visible');
    await old.save(recent);
    const version = (await old.get(recent.id))._storageVersion;
    await reopened.removeFromRecents(recent.id);
    assert.equal((await old.get(recent.id))._storageVersion, version);
    recent.title = 'Updated by v1';
    await old.save(recent);
    assert.equal((await reopened.get(recent.id)).title, recent.title);
    assert.deepEqual(await old.list(), []);
    report('removal from recents retains the v1 storage token and survives another tab saving');

    const quota = newDraft('Before quota');
    await reopened.save(quota);
    const original = await old.get(quota.id);
    quota.title = 'Still in memory';
    const pendingQuota = reopened.prepareSave(quota);
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function(record,...args) {
      if (this.transaction.db.name === name) throw new DOMException('Full','QuotaExceededError');
      return put.call(this,record,...args);
    };
    try {
      await assert.rejects(reopened.commitSave(pendingQuota), {name:'QuotaExceededError'});
    } finally { IDBObjectStore.prototype.put = put; }
    assert.deepEqual(await old.get(quota.id), original);
    assert.equal(quota.title,'Still in memory');
    await reopened.commitSave(pendingQuota);
    assert.equal((await old.get(quota.id)).title,quota.title);
    report('an injected quota failure aborts a real IndexedDB transaction and leaves the same save retryable');

    const copy = newDraft('Still exportable');
    candidate.commitSave = async ticket => { await commit(ticket); throw lost(); };
    await assert.rejects(candidate.save(copy), {name:'OutcomeUnknown'});
    candidate.commitSave = commit;
    copy.title = 'Latest unsaved edit';
    await assert.rejects(candidate.save(copy), {name:'OutcomeUnknown'});
    assert.equal((await old.get(copy.id)).title, 'Still exportable');
    copy.id = crypto.randomUUID();
    await candidate.save(copy);
    assert.equal((await old.get(copy.id)).title, 'Latest unsaved edit');
    report('two lost acknowledgements freeze this writer while allowing a separate recovery copy');
  } finally {
    old.close(); candidate.close(); reopened.close();
    indexedDB.deleteDatabase(name);
  }
}

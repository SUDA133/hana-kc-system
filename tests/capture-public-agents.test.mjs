import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {configureDataRoot} from '../app/lib/io-root.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kc-public-identity-'));
configureDataRoot(root);
test.after(() => fs.rmSync(root, {recursive: true, force: true}));
const {parseProposals} = await import('../app/lib/proposal-parser.js');

for (const [author, separator, id] of [
  ['ops-team', '-note--', 'field-note-data'],
  ['ops-note-lab', '-note--', 'field-note-data'],
  ['ops-note-lab', '--note--', 'field-note-data'],
  ['ops-team', '-note-', 'legacy-id'],
]) {
  test('capture identity stays intact: ' + author + separator + id, () => {
    const text = '[KNOWLEDGE_STORE]\nExample\n索引：kc--' + author + separator + id +
      ' | example | Sample\n[/KNOWLEDGE_STORE]';
    const proposals = parseProposals(text).proposals;
    assert.deepEqual(proposals.map(p => [p.agent, p.id]), [[author, id]]);
  });
}

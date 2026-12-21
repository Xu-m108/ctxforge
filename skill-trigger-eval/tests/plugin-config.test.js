import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { loadCatalogFromSkillsDir } from '../plugin/catalog.js';
import { resolvePluginConfig } from '../plugin/config.js';

function makeProject() {
  const dir = mkdtempSync(join(tmpdir(), 'ctxforge-plugin-'));
  const skillDir = join(dir, 'skills', 'release-check');
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(join(skillDir, 'SKILL.md'), '---\nname: Release Check\ndescription: 发布前检查\n---\n\n正文步骤。\n');
  writeFileSync(join(skillDir, 'meta.json'), JSON.stringify({ name: '发布检查', description: '发布前检查清单' }));
  writeFileSync(join(skillDir, 'examples.txt'), '发布前要检查什么？\n');
  return dir;
}

test('plugin config resolves production defaults and options', () => {
  const dir = makeProject();
  try {
    const config = resolvePluginConfig(dir, { indexDir: '.custom/index', minScore: 0.7 });
    assert.equal(config.legacy, false);
    assert.equal(config.indexDir, join(dir, '.custom/index'));
    assert.equal(config.retrieval.kinds[0], 'example');
    assert.equal(config.retrieval.topK, 5);
    assert.equal(config.retrieval.minScore, 0.7);
    assert.equal(config.skillsDir, join(dir, 'skills'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('catalog loader only reads display metadata and body', () => {
  const dir = makeProject();
  try {
    const catalog = loadCatalogFromSkillsDir(join(dir, 'skills'));
    assert.equal(catalog.length, 1);
    assert.equal(catalog[0].id, 'release-check');
    assert.equal(catalog[0].name, '发布检查');
    assert.equal(catalog[0].description, '发布前检查清单');
    assert.match(catalog[0].body, /正文步骤/);
    assert.ok(!JSON.stringify(catalog[0]).includes('RELEASE_CHECK_SHOULD_NOT_MATCH'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { subjects } from '../shared/subjects.js';
import {
  UI_LOCALE_KEY,
  englishCopy,
  getUiLocale,
  subjectNameLocalized,
  t,
  translate,
} from '../src/core/i18n.js';

function withMockLocalStorage(initial, fn) {
  const store = new Map(Object.entries(initial));
  const prev = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
    clear: () => { store.clear(); },
  };
  try {
    return fn(store);
  } finally {
    if (prev === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prev;
  }
}

test('getUiLocale reads education-ui-locale and defaults safely to zh', () => {
  assert.equal(UI_LOCALE_KEY, 'education-ui-locale');
  assert.equal(getUiLocale(), 'zh');
  withMockLocalStorage({ 'education-ui-locale': 'en' }, () => {
    assert.equal(getUiLocale(), 'en');
    assert.equal(t('小逗号'), 'Comma');
    assert.equal(t('家庭错题本'), 'Mistake Book');
  });
  withMockLocalStorage({ 'education-ui-locale': 'zh' }, () => {
    assert.equal(getUiLocale(), 'zh');
    assert.equal(t('小逗号'), '小逗号');
  });
  withMockLocalStorage({ 'education-ui-locale': 'fr' }, () => {
    assert.equal(getUiLocale(), 'zh');
  });
});

test('translate interpolates once and never rewrites student problem text', () => {
  assert.equal(
    translate('en', '免费体验剩余 {rem}/{total} 题（与辅导作业共享）', { rem: 3, total: 5 }),
    '3/5 free trials left (shared with Tutor)',
  );
  assert.equal(
    translate('zh', '免费体验剩余 {rem}/{total} 题（与辅导作业共享）', { rem: 3, total: 5 }),
    '免费体验剩余 3/5 题（与辅导作业共享）',
  );
  // Single-pass interpolation: a value containing {total} is not re-expanded
  assert.equal(
    translate('en', '当前 · {name}', { name: 'Model {name}' }),
    'Current · Model {name}',
  );
  // Actual student problem text is returned untouched
  assert.equal(translate('en', '已知长方形的周长是 24 厘米，求面积。'), '已知长方形的周长是 24 厘米，求面积。');
  assert.equal(translate('en', 'constructor'), 'constructor');
});

test('subjectNameLocalized maps every built-in subject, unknown, and custom labels', () => {
  const expectedEn = {
    chinese: 'Chinese',
    math: 'Math',
    english: 'English',
    physics: 'Physics',
    chemistry: 'Chemistry',
    biology: 'Biology',
    history: 'History',
    geography: 'Geography',
    politics: 'Civics',
    science: 'Science',
  };
  for (const key of Object.keys(subjects)) {
    assert.equal(subjectNameLocalized(key, 'en'), expectedEn[key]);
    assert.equal(subjectNameLocalized(key, 'zh'), subjects[key]);
  }
  assert.equal(subjectNameLocalized('unknown', 'en'), 'Uncategorized');
  assert.equal(subjectNameLocalized('', 'en'), 'Uncategorized');
  assert.equal(subjectNameLocalized('unknown', 'zh'), '未分类');
  assert.equal(subjectNameLocalized('label:信息技术', 'en'), '信息技术');
  assert.equal(subjectNameLocalized('label:Robotics', 'en'), 'Robotics');
});

test('every statically translated UI string in src/ has an English entry', () => {
  const missing = [];
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(jsx?|tsx?)$/.test(entry.name) && entry.name !== 'i18n.js') {
        const src = readFileSync(full, 'utf8');
        for (const match of src.matchAll(/\b(?:t|ui)\(\s*'([^']+)'/g)) {
          if (!Object.hasOwn(englishCopy, match[1])) missing.push(`${full}: ${match[1]}`);
        }
        for (const match of src.matchAll(/\b(?:t|ui)\(\s*"([^"]+)"/g)) {
          if (!Object.hasOwn(englishCopy, match[1])) missing.push(`${full}: ${match[1]}`);
        }
      }
    }
  }
  walk('src');
  assert.deepEqual(missing, []);
});

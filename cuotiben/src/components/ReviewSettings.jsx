import React, { useRef } from 'react';
import { subjects, subjectKey } from '../../shared/subjects.js';
import { subjectNameLocalized, useUiText } from '../core/i18n.js';
import { Icon } from './UI.jsx';

export default function ReviewSettings({ subject, busy, setSubject, remove }) {
  const t = useUiText();
  const locale = t.locale;
  const sheet = useRef(null);
  const selected = subjectKey(subject);
  function choose(key) {
    sheet.current.close();
    if (key !== selected) setSubject(key);
  }
  const keys = Array.from(new Set([...Object.keys(subjects), selected, 'unknown']));
  return <>
    <button className="settings-trigger" aria-label={t('题目设置')} title={t('题目设置')} aria-haspopup="dialog"
      disabled={busy} onClick={() => sheet.current.showModal()}><Icon name="more" /></button>
    <dialog className="subject-sheet" ref={sheet} aria-labelledby="subject-settings-title">
      <header>
        <h2 id="subject-settings-title">{t('题目设置')}</h2>
        <button aria-label={t('关闭')} className="sheet-close" onClick={() => sheet.current.close()}><Icon name="close" /></button>
      </header>
      <fieldset>
        <legend>{t('本题学科')}</legend>
        <div className="subject-options">
          {keys.map((key) => (
            <button key={key} value={key} aria-pressed={key === selected} onClick={() => choose(key)}>
              {subjectNameLocalized(key, locale)}{key === selected && <Icon name="ok" />}
            </button>
          ))}
        </div>
      </fieldset>
      <button className="settings-remove" onClick={() => { sheet.current.close(); remove(); }}>
        <Icon name="archive" />{t('移除这道题')}
      </button>
    </dialog>
  </>;
}

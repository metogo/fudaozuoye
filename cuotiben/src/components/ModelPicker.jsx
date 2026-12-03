import { assetBase, notebookApi } from '../core/host.js';
import React, { useEffect, useState } from 'react';
import { models } from '../../shared/models.js';
import { useUiText } from '../core/i18n.js';

// Brand artwork from @lobehub/icons-static-svg 1.104.0, licensed in public/brand/models.
const brands = {
  doubao: ['豆包', 'doubao-color'],
  openai: ['GPT', 'openai'],
  anthropic: ['Claude', 'claude-color'],
  google: ['Gemini', 'gemini-color'],
  deepseek: ['DeepSeek', 'deepseek-color'],
};
const options = [{ id: 'doubao', name: '豆包' }, ...models].map(model => {
  const [label, file] = brands[model.id.split('/')[0]];
  return { ...model, label, icon: assetBase + 'brand/models/' + file + '.svg' };
});

export default function ModelPicker({ selected, change, ask, hasChild }) {
  const t = useUiText();
  const [available, setAvailable] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch(notebookApi, { signal: controller.signal, cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw Error();
        const body = await response.json();
        if (!Array.isArray(body.models)) throw Error();
        setAvailable(body.models.map((model) => model.id));
      })
      .catch(() => {
        if (!controller.signal.aborted) setAvailable([]);
      });
    return () => controller.abort();
  }, []);
  const current = options.find(option => option.id === selected);
  const currentName = t(current.name);
  function choose(option, trigger) {
    if (option.id === selected) return;
    const nextName = t(option.name);
    ask({
      title: t('用 {name} 重新解析？', { name: nextName }),
      symbolImage: option.icon,
      text: t(
        hasChild
          ? '当前使用「{current}」。确认后，会把这道题的题干和孩子的原作答发给「{next}」，生成新的讲解。'
          : '当前使用「{current}」。确认后，会把这道题的题干发给「{next}」，生成新的讲解。',
        { current: currentName, next: nextName },
      ),
      cancel: t('暂不切换'),
      yes: t('重新解析'),
      resume: () => requestAnimationFrame(() => trigger.focus({ preventScroll: true })),
      go: () => change(option.id),
    });
  }
  return (
    <section className="reader-model" aria-labelledby="model-heading">
      <header className="model-heading">
        <h2 id="model-heading">{t('讲解模型')}</h2>
        <span>{t('当前 · {name}', { name: currentName })}</span>
      </header>
      <div className="model-options" role="group" aria-labelledby="model-heading">
        {options.map(option => {
          const active = option.id === selected;
          const unavailable = option.id !== 'doubao' && !available?.includes(option.id);
          const displayName = t(option.name);
          const displayLabel = t(option.label);
          return (
            <button key={option.id} type="button" className="model-option" value={option.id}
              aria-label={displayName} aria-pressed={active} aria-haspopup={active ? undefined : 'dialog'}
              disabled={!active && unavailable} title={displayName}
              onClick={event => choose(option, event.currentTarget)}>
              <span className="model-mark"><img src={option.icon} width="26" height="26" alt="" /></span>
              <span>{displayLabel}</span>
            </button>
          );
        })}
      </div>
      {available?.length === 0 && <small role="status">{t('其他模型暂不可用')}</small>}
    </section>
  );
}

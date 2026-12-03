import React from 'react';
import InkSheet from './InkSheet.jsx';
import LearningText from './LearningText.jsx';
import { useUiText } from '../core/i18n.js';

export default function AttemptAnswer({ attempt }) {
  const t = useUiText();
  const hasInk = Boolean(attempt.ink?.strokes.length);
  return <>
    {attempt.answer?.trim() && <p className="preserve">{attempt.answer}</p>}
    {(hasInk || attempt.ink?.transcript) && <div className="saved-ink">
      {attempt.ink.transcript && <><small>{attempt.ink.transcriptNeedsReview ? t('先前的排版稿 · 待核对') : t('已核对的手写文字')}</small>
        <p className="preserve"><LearningText text={attempt.ink.transcript} /></p></>}
      {attempt.ink.proposedText && <><small>{t('自动排版 · 待核对')}</small>
        <p className="preserve"><LearningText text={attempt.ink.proposedText} /></p></>}
      {hasInk && <InkSheet strokes={attempt.ink.strokes} />}
    </div>}
    {!attempt.answer?.trim() && !hasInk && !attempt.ink?.transcript && <p className="preserve">{t('已在纸上完成')}</p>}
  </>;
}

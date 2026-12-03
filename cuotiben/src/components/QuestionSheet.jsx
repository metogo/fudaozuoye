import React, { useEffect, useState } from 'react';
import LearningText from './LearningText.jsx';
import { useUiText } from '../core/i18n.js';

export function OriginalPhoto({ image, children }) {
  const t = useUiText();
  const [open, setOpen] = useState(false);
  return (
    <details className="original-photo" onToggle={e => setOpen(e.currentTarget.open)}>
      <summary>{t('查看原图')}</summary>
      {open && <PhotoContent image={image} />}
      {children}
    </details>
  );
}

function PhotoContent({ image }) {
  const t = useUiText();
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
    if (typeof image === 'string') return;
    const objectUrl = URL.createObjectURL(image);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [image]);
  if (failed) return <p role="status">{t('这张原图暂时无法显示，仍可查看题干和解析、继续订正。')}</p>;
  const src = typeof image === 'string' ? image : url;
  return src ? <img className="proof" src={src} alt={t('保存的本题选区')} onError={() => setFailed(true)} /> : null;
}

export default function QuestionSheet({ question, label = '原题', metadata, children }) {
  const t = useUiText();
  return (
    <article className="paper question-sheet">
      {metadata ?? <div className="sheet-heading">
        <span>
          {label === '原题' ? t('原题') : label}
        </span>
      </div>}
      {children ?? <p className="stem">
        <LearningText text={question.q} />
      </p>}
      {question.img && <OriginalPhoto image={question.img} />}
    </article>
  );
}

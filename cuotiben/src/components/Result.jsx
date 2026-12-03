import React from 'react';
import { Companion } from './UI.jsx';
import Feedback from './Feedback.jsx';
import { useUiText } from '../core/i18n.js';
export function Scored({ row, next, review, home }) {
  const t = useUiText();
  const attempts = row.attempts,
    ok = attempts.at(-1).correct;
  return (
    <article className={'paper success score-slip ' + (ok ? 'resolved' : 'revisit')}>
      <div className="receipt-head">
        <div className={ok ? 'response-pair is-corrected' : 'response-pair'}>
          <Companion pose={ok ? 'ready' : 'idle'} />
          <Feedback kind={ok ? 'corrected' : 'again'} />
        </div>
        <h2>{ok ? t('已订正') : t('已保留在待订正')}</h2>
      </div>
      <div className="receipt-body">
        <p className="prose">
          {ok
            ? attempts.at(-2)?.correct === false
              ? t('上次留下的这道题，这次你自己检查做对了。')
              : t('这次重做已记下，下次可以从“已订正”找到它。')
            : t('这次作答已记下，下次还能接着练。')}
        </p>
        <p className="softline">
          {t('本题订正 {total} 次，自评做对 {passed} 次。', {
            total: attempts.length,
            passed: attempts.filter((a) => a.correct).length,
          })}
        </p>
      </div>
      <div className="footer-act">
        <button className="secondary" onClick={() => review(!ok)}>
          {ok ? t('回到本题') : t('回本题看提示')}
        </button>
        {next && (
          <button className="primary" onClick={next}>
            {t('再做一道待订正')}
          </button>
        )}
        <button className={next ? 'link' : 'primary'} onClick={() => home(ok ? '已订正' : '待订正')}>
          {ok ? t('查看已订正题目') : t('查看待订正题目')}
        </button>
      </div>
    </article>
  );
}

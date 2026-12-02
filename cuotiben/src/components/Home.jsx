import React, { useEffect, useRef, useState } from 'react';
import { Icon, MistakeCount } from './UI.jsx';
import { tutorHomeUrl, tutorPaywallUrl, wechatLoginUrl } from '../core/payAb.js';
import BookHeading from './BookHeading.jsx';
import SubjectFilter from './SubjectFilter.jsx';
import NotebookEmpty from './NotebookEmpty.jsx';
import StorageInfo from './StorageInfo.jsx';
import LearningText from './LearningText.jsx';
import { corrected } from '../core/book.ts';
import { subjectKey, subjectName } from '../../shared/subjects.js';

const shortDate = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' });

function NotebookHeader({ record, active, abVariant }) {
  return (
    <header className="notebook-title">
      <BookHeading active={active} />
      <a className="tutor-return" href={tutorHomeUrl(abVariant)} aria-label="返回辅导作业首页">
        <Icon name="home" />
      </a>
      <button type="button" className="record-trigger" onClick={record}>
        <Icon name="pencil" />录题
      </button>
    </header>
  );
}

function PayStatusStrip({ payState, onGuideWechat }) {
  if (!payState || payState.abVariant !== 'pay') return null;
  const { isWechat, authenticated, entitlement } = payState;
  const style = {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '8px',
    margin: '0 0 12px',
    padding: '8px 12px',
    borderRadius: '12px',
    border: '1px solid rgba(6, 95, 70, 0.16)',
    background: 'rgba(236, 253, 245, 0.72)',
    fontSize: '12px',
    color: '#064e3b',
  };
  const btnStyle = {
    border: 'none',
    borderRadius: '8px',
    padding: '5px 10px',
    fontSize: '11px',
    fontWeight: 600,
    background: '#047857',
    color: '#ffffff',
    cursor: 'pointer',
    flexShrink: 0,
    textDecoration: 'none',
  };
  if (!isWechat && !authenticated) {
    return (
      <div style={style}>
        <span>请在微信内打开错题本，共享 5 题免费体验与会员权益</span>
        <button type="button" style={btnStyle} onClick={onGuideWechat}>去微信打开</button>
      </div>
    );
  }
  if (!authenticated) {
    return (
      <div style={style}>
        <span>微信快捷登录 · 辅导作业与错题本共享 5 题体验</span>
        <a style={btnStyle} href={wechatLoginUrl('none')}>微信登录</a>
      </div>
    );
  }
  if (entitlement?.isMember) {
    const rawName = (payState.user?.displayName || '').trim();
    const vipName = rawName && !rawName.startsWith('小逗号同学') ? rawName : '';
    const vipStyle = {
      ...style,
      border: '1px solid #e2be6b',
      background: 'linear-gradient(135deg, #fffdf4 0%, #fef3c7 100%)',
      color: '#7c4a03',
    };
    const vipBtnStyle = {
      ...btnStyle,
      background: '#92400e',
    };
    return (
      <div style={vipStyle}>
        <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 600 }}>
          {vipName ? `✦ ${vipName} · VIP 无限会员` : '✦ VIP 无限会员已生效 · 辅导作业与错题本通用'}
        </span>
        <a style={vipBtnStyle} href={tutorPaywallUrl()}>查看权益</a>
      </div>
    );
  }
  const rem = entitlement?.freeQuotaRemaining ?? 5;
  const total = entitlement?.freeQuotaTotal ?? 5;
  return (
    <div style={style}>
      <span>{rem > 0 ? `免费体验剩余 ${rem}/${total} 题（与辅导作业共享）` : '5 次免费体验已用完，开通会员解锁无限使用'}</span>
      <a style={btnStyle} href={tutorPaywallUrl()}>开通无限用</a>
    </div>
  );
}

function ListEndFade() {
  const end = useRef(null);
  const [moreBelow, setMoreBelow] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => {
      setMoreBelow(entry.boundingClientRect.bottom > entry.rootBounds.bottom);
    }, { threshold: 1 });
    observer.observe(end.current);
    return () => observer.disconnect();
  }, []);
  return <>
    <span ref={end} className="list-end-marker" aria-hidden="true" />
    {moreBelow && <span className="list-end-fade" aria-hidden="true" />}
  </>;
}

function QuestionList({ visible, open }) {
  return <div className="list">{visible.map(row => {
    const done = corrected(row);
    return <article className="notebook-row" key={row.id}>
      <button type="button" className="sheet-row" onClick={() => open(row)}>
        <LearningText text={row.q} preview />
      </button>
      <div className="question-footer">
        <span className="question-meta">
          <small>{subjectName(row.subject)} · {shortDate.format(row.date)}</small>
          <span className={'state ' + (done ? 'finished' : '')}>{done ? '已订正' : '待订正'}</span>
          <MistakeCount count={row.mistakeCount} />
        </span>
        {!done && <button type="button" className="quick-correct" onClick={() => open(row, 'correct')}>
          去订正<Icon name="right" />
        </button>}
      </div>
    </article>;
  })}<ListEndFade /></div>;
}

export default function Home({ active = true, rows, loading, open, record, error, filter, selectFilter, subject, selectSubject, payState, onGuideWechat }) {
  const present = new Set(rows.map(row => subjectKey(row.subject)));
  if (subject !== 'all') present.add(subject);
  const grouped = subject === 'all' ? rows : rows.filter(row => subjectKey(row.subject) === subject);
  const finished = grouped.filter(corrected).length;
  const counts = { 全部: grouped.length, 待订正: grouped.length - finished, 已订正: finished };
  const visible = grouped.filter(row => filter === '全部' || corrected(row) === (filter === '已订正'));
  return (
    <>
      <section className="notebook-home" aria-labelledby="book-title">
        <NotebookHeader record={record} active={active} abVariant={payState?.abVariant ?? 'pay'} />
        <PayStatusStrip payState={payState} onGuideWechat={onGuideWechat} />
        <div className="notebook-library">
          <div className="notebook-toolbar">
            <div className="filters" role="group" aria-label="订正状态">
              {Object.entries(counts).map(([name, count]) => <button key={name} aria-pressed={filter === name}
                onClick={() => selectFilter(name)}>{name} <b>{loading || error ? '—' : count}</b></button>)}
            </div>
            {rows.length > 0 && <div className="library-order">
            <SubjectFilter subjects={present} value={subject} onChange={selectSubject} />
            {visible.length > 0 && <small>最近收录在前</small>}
            </div>}
          </div>
          {error ? <p className="alert" role="alert">{error}</p> : loading ?
            <p role="status">正在读取错题本…</p> :
            visible.length ? <QuestionList visible={visible} open={open} /> :
            <NotebookEmpty filter={filter} subject={subject} grouped={grouped} hasOtherSubjects={rows.length > grouped.length}
              record={record} selectFilter={selectFilter} open={open}
              reset={() => { selectSubject('all'); selectFilter('全部'); }} />}
        </div>
      </section>
      <StorageInfo />
    </>
  );
}

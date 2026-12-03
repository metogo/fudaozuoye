import React, { useEffect, useRef, useState } from 'react';
import { Icon, MistakeCount } from './UI.jsx';
import { tutorHomeUrl, tutorPaywallUrl, wechatLoginUrl } from '../core/payAb.js';
import BookHeading from './BookHeading.jsx';
import SubjectFilter from './SubjectFilter.jsx';
import NotebookEmpty from './NotebookEmpty.jsx';
import StorageInfo from './StorageInfo.jsx';
import LearningText from './LearningText.jsx';
import { corrected } from '../core/book.ts';
import { subjectKey } from '../../shared/subjects.js';
import { subjectNameLocalized, useUiText } from '../core/i18n.js';

const shortDateZh = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' });
const shortDateEn = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });

function NotebookHeader({ record, active, abVariant }) {
  const t = useUiText();
  return (
    <header className="notebook-title">
      <BookHeading active={active} />
      <a className="tutor-return" href={tutorHomeUrl(abVariant)} aria-label={t('返回辅导作业首页')}>
        <Icon name="home" />
      </a>
      <button type="button" className="record-trigger" onClick={record}>
        <Icon name="pencil" />{t('录题')}
      </button>
    </header>
  );
}

function PayStatusStrip({ payState, onGuideWechat }) {
  const t = useUiText();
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
        <span>{t('请在微信内打开错题本，享 7 天会员免费试用与共享权益')}</span>
        <button type="button" style={btnStyle} onClick={onGuideWechat}>{t('去微信打开')}</button>
      </div>
    );
  }
  if (!authenticated) {
    return (
      <div style={style}>
        <span>{t('微信快捷登录 · 辅导作业与错题本共享 7 天会员免费试用')}</span>
        <a style={btnStyle} href={wechatLoginUrl('none')}>{t('微信登录')}</a>
      </div>
    );
  }
  if (entitlement?.isMember) {
    return null;
  }
  const rem = entitlement?.freeQuotaRemaining ?? 5;
  const total = entitlement?.freeQuotaTotal ?? 5;
  return (
    <div style={style}>
      <span>{rem > 0 ? t('免费体验剩余 {rem}/{total} 题（与辅导作业共享）', { rem, total }) : t('5 次免费体验已用完，开通会员解锁无限使用')}</span>
      <a style={btnStyle} href={tutorPaywallUrl()}>{t('开通无限用')}</a>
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

function QuestionList({ visible, open, selecting, selectedIds, onToggleSelect }) {
  const t = useUiText();
  const locale = t.locale;
  const shortDate = locale === 'en' ? shortDateEn : shortDateZh;
  return <div className="list">{visible.map(row => {
    const done = corrected(row);
    const checked = selecting && selectedIds.includes(row.id);
    if (selecting) {
      return <article className={`notebook-row is-selecting ${checked ? 'is-selected' : ''}`} key={row.id}>
        <button
          type="button"
          className="sheet-row-selectable"
          aria-pressed={checked}
          onClick={() => onToggleSelect(row.id)}
        >
          <span className={`select-check ${checked ? 'is-checked' : ''}`} aria-hidden="true">
            {checked ? '✓' : ''}
          </span>
          <div className="sheet-row-selectable__body">
            <div className="sheet-row">
              <LearningText text={row.q} preview />
            </div>
            <div className="question-footer">
              <span className="question-meta">
                <small>{subjectNameLocalized(row.subject, locale)} · {shortDate.format(row.date)}</small>
                <span className={'state ' + (done ? 'finished' : '')}>{done ? t('已订正') : t('待订正')}</span>
                <MistakeCount count={row.mistakeCount} />
              </span>
            </div>
          </div>
        </button>
      </article>;
    }
    return <article className="notebook-row" key={row.id}>
      <button type="button" className="sheet-row" onClick={() => open(row)}>
        <LearningText text={row.q} preview />
      </button>
      <div className="question-footer">
        <span className="question-meta">
          <small>{subjectNameLocalized(row.subject, locale)} · {shortDate.format(row.date)}</small>
          <span className={'state ' + (done ? 'finished' : '')}>{done ? t('已订正') : t('待订正')}</span>
          <MistakeCount count={row.mistakeCount} />
        </span>
        {!done && <button type="button" className="quick-correct" onClick={() => open(row, 'correct')}>
          {t('去订正')}<Icon name="right" />
        </button>}
      </div>
    </article>;
  })}<ListEndFade /></div>;
}

function NotebookLoadingState() {
  const t = useUiText();
  const skeletonWidths = [
    ['86%', '58%'],
    ['78%', '64%'],
    ['88%', '46%'],
  ];
  return (
    <div className="notebook-loading" aria-busy="true">
      <div className="notebook-loading__banner" role="status" aria-live="polite">
        <span className="notebook-loading__emblem" aria-hidden="true">
          <span className="notebook-loading__ring" />
          <Icon name="book" />
        </span>
        <div className="notebook-loading__copy">
          <strong>{t('正在读取错题本…')}</strong>
          <span>{t('正在同步云端与本地错题记录')}</span>
        </div>
        <span className="notebook-loading__dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
      </div>
      <div className="notebook-loading__toolbar" aria-hidden="true">
        <span className="notebook-skel-pill notebook-skel-pill--filter" />
        <div className="notebook-loading__toolbar-right">
          <span className="notebook-skel-pill notebook-skel-pill--btn" />
          <span className="notebook-skel-pill notebook-skel-pill--btn" />
        </div>
      </div>
      <div className="notebook-skeleton-list" aria-hidden="true">
        {skeletonWidths.map(([w1, w2], idx) => (
          <div className="notebook-skeleton-row" key={idx} style={{ '--skel-delay': `${idx * 120}ms` }}>
            <span className="notebook-skel-line notebook-skel-line--title" style={{ width: w1 }} />
            <span className="notebook-skel-line notebook-skel-line--sub" style={{ width: w2 }} />
            <div className="notebook-skeleton-row__foot">
              <div className="notebook-skeleton-row__meta">
                <span className="notebook-skel-pill notebook-skel-pill--meta" />
                <span className="notebook-skel-pill notebook-skel-pill--tag" />
                <span className="notebook-skel-pill notebook-skel-pill--count" />
              </div>
              <span className="notebook-skel-pill notebook-skel-pill--cta" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

const MAX_PRACTICE_PICK = 8;

export default function Home({ active = true, rows, loading, open, record, error, filter, selectFilter, subject, selectSubject, payState, onGuideWechat }) {
  const t = useUiText();
  const locale = t.locale;
  const present = new Set(rows.map(row => subjectKey(row.subject)));
  if (subject !== 'all') present.add(subject);
  const grouped = subject === 'all' ? rows : rows.filter(row => subjectKey(row.subject) === subject);
  const finished = grouped.filter(corrected).length;
  const counts = { 全部: grouped.length, 待订正: grouped.length - finished, 已订正: finished };
  const visible = grouped.filter(row => filter === '全部' || corrected(row) === (filter === '已订正'));

  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState([]);
  const [difficulty, setDifficulty] = useState('same');
  const [pickWarn, setPickWarn] = useState(false);
  const [launchingSheet, setLaunchingSheet] = useState(false);

  const practiceBeta = (() => {
    try {
      const p = new URLSearchParams(window.location.search).get('practice_beta');
      if (p === '1') { sessionStorage.setItem('fdzy-practice-beta-v1', '1'); return true; }
      if (p === '0') { sessionStorage.setItem('fdzy-practice-beta-v1', '0'); return false; }
      return sessionStorage.getItem('fdzy-practice-beta-v1') !== '0';
    } catch { return true; }
  })();

  const toggleSelectMode = () => {
    setPickWarn(false);
    setSelecting((prev) => {
      if (prev) setSelectedIds([]);
      return !prev;
    });
  };

  const toggleRow = (id) => {
    setPickWarn(false);
    setSelectedIds((prev) => {
      if (prev.includes(id)) return prev.filter((item) => item !== id);
      if (prev.length >= MAX_PRACTICE_PICK) {
        setPickWarn(true);
        return prev;
      }
      return [...prev, id];
    });
  };

  const selectVisibleUpToLimit = () => {
    setPickWarn(false);
    const next = [...selectedIds];
    for (const row of visible) {
      if (next.length >= MAX_PRACTICE_PICK) break;
      if (!next.includes(row.id)) next.push(row.id);
    }
    setSelectedIds(next);
  };

  const launchCustomPracticeSheet = () => {
    if (selectedIds.length === 0 || launchingSheet) return;
    setLaunchingSheet(true);
    try {
      sessionStorage.setItem('fdzy-practice-beta-v1', '1');
      sessionStorage.setItem(
        'fdzy-practice-picked-v1',
        JSON.stringify({ ids: selectedIds, difficulty }),
      );
    } catch {
      // Ignore restricted storage; fallback query params still pass IDs.
    }
    const base = tutorHomeUrl(payState?.abVariant ?? 'pay');
    const sep = base.includes('?') ? '&' : '?';
    window.location.href = `${base}${sep}practice_notebook=1&auto_start=1`;
  };

  const openWeakKnowledgeMap = () => {
    const base = tutorHomeUrl(payState?.abVariant ?? 'pay');
    const sep = base.includes('?') ? '&' : '?';
    window.location.href = `${base}${sep}weak_map=1`;
  };

  return (
    <>
      <section className="notebook-home" aria-labelledby="book-title">
        <NotebookHeader record={record} active={active} abVariant={payState?.abVariant ?? 'pay'} />
        <PayStatusStrip payState={payState} onGuideWechat={onGuideWechat} />
        <div className={`notebook-library ${selecting ? 'is-selecting' : ''}`}>
          <div className="notebook-toolbar">
            <div className="filters" role="group" aria-label={t('订正状态')}>
              {Object.entries(counts).map(([name, count]) => <button key={name} aria-pressed={filter === name}
                onClick={() => selectFilter(name)}>{t(name)} <b className={loading ? 'is-loading' : undefined}>{loading || error ? '—' : count}</b></button>)}
            </div>
            {rows.length > 0 && <div className="library-order">
            <SubjectFilter subjects={present} value={subject} onChange={selectSubject} />
            <div className="library-order-actions">
            {!selecting && (
              <button
                type="button"
                className="weak-map-trigger"
                onClick={openWeakKnowledgeMap}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="12" cy="5.5" r="2.5"/>
                  <circle cx="5.5" cy="17.5" r="2.5"/>
                  <circle cx="18.5" cy="17.5" r="2.5"/>
                  <path d="M10.6 7.7 6.9 15.2M13.4 7.7l3.7 7.5M8 17.5h8"/>
                </svg>
                <span>{t('薄弱图谱')}</span>
              </button>
            )}
            {practiceBeta ? (
              <button
                type="button"
                className={`practice-pick-trigger ${selecting ? 'is-active' : ''}`}
                onClick={toggleSelectMode}
              >
                {!selecting && (
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M14 2.5H7.2A2.2 2.2 0 0 0 5 4.7v14.6a2.2 2.2 0 0 0 2.2 2.2h9.6a2.2 2.2 0 0 0 2.2-2.2V7.5L14 2.5Z"/>
                    <path d="M14 2.5v5h5"/>
                    <path d="m9.2 14.4 2 2 4-4.2"/>
                  </svg>
                )}
                <span>{selecting ? t('退出选题') : t('选题出卷')}</span>
              </button>
            ) : (
              visible.length > 0 && <small>{t('最近收录在前')}</small>
            )}
            </div>
            </div>}
            {selecting && (
              <>
                <div className="practice-select-hint">
                  <span>{t('勾选 1–{max} 道错题自定义出卷，支持切换学科跨科选', { max: MAX_PRACTICE_PICK })}</span>
                  {visible.length > 0 && (
                    <button type="button" onClick={selectVisibleUpToLimit}>
                      {t('选当前页')}
                    </button>
                  )}
                </div>
                {pickWarn && <p className="practice-select-warn" role="status">{t('单张 A4 巩固卷最多选 {max} 题，留足手写空白更适合孩子作答。', { max: MAX_PRACTICE_PICK })}</p>}
              </>
            )}
          </div>
          {error ? <p className="alert" role="alert">{t(error)}</p> : loading ?
            <NotebookLoadingState /> :
            visible.length ? (
              <QuestionList
                visible={visible}
                open={open}
                selecting={selecting}
                selectedIds={selectedIds}
                onToggleSelect={toggleRow}
              />
            ) : (
            <NotebookEmpty filter={filter} subject={subject} grouped={grouped} hasOtherSubjects={rows.length > grouped.length}
              record={record} selectFilter={selectFilter} open={open}
              reset={() => { selectSubject('all'); selectFilter('全部'); }} />
            )}
        </div>
      </section>
      {selecting && (
        <div className="practice-dock" role="region" aria-label={t('自定义巩固卷操作栏')}>
          <div className="practice-dock__inner">
            <div className="practice-dock__top">
              <div className="practice-dock__count">
                {locale === 'en' ? (
                  <span>Selected <strong>{selectedIds.length}</strong> / {MAX_PRACTICE_PICK}</span>
                ) : (
                  <span>已选 <strong>{selectedIds.length}</strong> / {MAX_PRACTICE_PICK} 题</span>
                )}
                {selectedIds.length > 0 && (
                  <button
                    type="button"
                    className="practice-dock__clear"
                    onClick={() => { setSelectedIds([]); setPickWarn(false); }}
                  >
                    {t('清空')}
                  </button>
                )}
              </div>
              <div className="practice-dock__diff" role="radiogroup" aria-label={t('巩固卷难度')}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={difficulty === 'same'}
                  className={difficulty === 'same' ? 'is-active' : ''}
                  onClick={() => setDifficulty('same')}
                >
                  {t('同难度')}
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={difficulty === 'step_up'}
                  className={difficulty === 'step_up' ? 'is-active' : ''}
                  onClick={() => setDifficulty('step_up')}
                >
                  {t('进阶提优')}
                </button>
              </div>
            </div>
            <button
              type="button"
              className="practice-dock__cta"
              disabled={selectedIds.length === 0 || launchingSheet}
              onClick={launchCustomPracticeSheet}
            >
              {launchingSheet
                ? t('正在进入全屏出卷台…')
                : selectedIds.length > 0
                  ? t('✦ 生成专属巩固卷（{count} 题） →', { count: selectedIds.length })
                  : t('请先在上方勾选要出卷的错题')}
            </button>
          </div>
        </div>
      )}
      {!selecting && <StorageInfo />}
    </>
  );
}

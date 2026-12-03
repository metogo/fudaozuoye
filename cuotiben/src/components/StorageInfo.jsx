import React, { useEffect, useState } from 'react';
import { Icon } from './UI.jsx';
import { getCloudSyncState } from '../core/book.ts';
import { useUiText } from '../core/i18n.js';

function space(bytes) {
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KiB';
  if (bytes < 1024 ** 3) return (bytes / 1024 ** 2).toFixed(1) + ' MiB';
  return (bytes / 1024 ** 3).toFixed(1) + ' GiB';
}

export default function StorageInfo() {
  const t = useUiText();
  const [cloudState, setCloudState] = useState(() => getCloudSyncState());
  const [estimate, setEstimate] = useState(null);

  useEffect(() => {
    const sync = () => setCloudState(getCloudSyncState());
    window.addEventListener('bookcloudstate', sync);
    window.addEventListener('bookchange', sync);
    return () => {
      window.removeEventListener('bookcloudstate', sync);
      window.removeEventListener('bookchange', sync);
    };
  }, []);

  async function opened(event) {
    if (!event.currentTarget.open || cloudState === 'cloud') return;
    if (!navigator.storage?.estimate) {
      setEstimate({ kind: 'unsupported' });
      return;
    }
    try {
      const { usage, quota } = await navigator.storage.estimate();
      setEstimate(
        Number.isFinite(usage) && Number.isFinite(quota)
          ? { kind: 'ok', usage: space(usage), quota: space(quota) }
          : { kind: 'unsupported' },
      );
    } catch {
      setEstimate({ kind: 'error' });
    }
  }

  if (cloudState === 'cloud') {
    return (
      <details className="storage-info">
        <summary>
          <Icon name="ok" />
          {t('云端错题本已同步')}
        </summary>
        <p>{t('错题内容已存入云端数据库，原图托管至对象存储（COS），同一微信账号跨设备登录自动同步。')}</p>
        {import.meta.env.VITE_TUTOR_HOME && (
          <p>
            {t('用过独立版？之前收录的题仍保存在原网址。')}{' '}
            <a href="https://cuotiben-orpin.vercel.app/">{t('打开旧版题本')}</a>
          </p>
        )}
      </details>
    );
  }

  const info = !estimate
    ? ''
    : estimate.kind === 'ok'
      ? t('本站已用约 {usage}，浏览器估算总额度 {quota}。', { usage: estimate.usage, quota: estimate.quota })
      : estimate.kind === 'error'
        ? t('暂时无法读取浏览器的空间估算。')
        : t('这个浏览器没有提供空间估算。');
  return (
    <details className="storage-info" onToggle={opened}>
      <summary>
        <Icon name="lock" />
        {t('本机存储与可用空间')}
      </summary>
      <p>{info}</p>
      {import.meta.env.VITE_TUTOR_HOME && <p>{t('用过独立版？之前收录的题仍保存在原网址。')}{' '}<a href="https://cuotiben-orpin.vercel.app/">{t('打开旧版题本')}</a></p>}
      <p>
        {t('登录微信后错题与图片将自动同步到云端数据库。未登录时暂存于当前浏览器本地。')}
      </p>
    </details>
  );
}

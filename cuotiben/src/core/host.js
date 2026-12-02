export const assetBase = import.meta.env.BASE_URL;
export const tutorHome = import.meta.env.VITE_TUTOR_HOME || 'https://fudaozuoye.com/';

const sameOriginApi = ['fudaozuoye.com', 'www.fudaozuoye.com'].includes(location.hostname);
let resolvedBase = (sameOriginApi ? '/api' : (import.meta.env.VITE_TUTOR_API_BASE || '/api')).replace(/\/$/, '');
if (
  !sameOriginApi &&
  /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(resolvedBase) &&
  location.hostname &&
  location.hostname !== 'localhost' &&
  location.hostname !== '127.0.0.1'
) {
  resolvedBase = resolvedBase.replace(/^http:\/\/(localhost|127\.0\.0\.1)/, `http://${location.hostname}`);
}
export const apiBase = resolvedBase;
export const notebookApi = apiBase + '/notebook';

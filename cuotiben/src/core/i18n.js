import { useCallback, useEffect, useState } from 'react';
import { subjectKey, subjectName } from '../../shared/subjects.js';

export const UI_LOCALE_KEY = 'education-ui-locale';

const englishSubjects = {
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
  unknown: 'Uncategorized',
};

export const englishCopy = {
  // Brand & app titles
  '小逗号': 'Comma',
  '家庭错题本': 'Mistake Book',
  '错题本': 'Mistake Book',
  '返回': 'Back',
  '第 {step} 步，共 3 步': 'Step {step} of 3',

  // Page titles
  '圈出一道错题': 'Crop a problem',
  '核对题目': 'Check problem',
  '修改题目': 'Edit problem',
  '粘贴题目': 'Paste problem',
  '题目解析': 'Explanation',
  '错题详情': 'Problem details',
  '独立重做': 'Try again',
  '对照这次作答': 'Compare answer',
  '订正记录': 'Review summary',

  // Confirmations, modals, receipts, notices
  '放弃本次未保存的内容？': 'Discard unsaved changes?',
  '继续编辑': 'Keep editing',
  '放弃并返回': 'Discard & leave',
  '之前的订正记录会保留。': 'Your previous review history will be kept.',
  '之前收好的题仍在错题本里。': 'Saved problems remain in your Mistake Book.',
  '操作已取消，原稿已保留。': 'Canceled. Your draft has been kept.',
  '选区已保存在本机。请对照图片核对题干，补上必要的图中条件。':
    'Crop saved locally. Check the text against the photo and add any needed details from the image.',
  '选区里有多道题，请选择要收录的一道。':
    'Multiple problems detected in the selection. Choose one to save.',
  '请在微信中打开错题本': 'Open Mistake Book in WeChat',
  '点击下方按钮复制当前链接，发送给微信「文件传输助手」并打开，即可一键快捷登录并共享 5 题体验与会员权益。':
    'Tap below to copy this link, send it to WeChat File Transfer and open it there for one-tap sign-in and shared 5-problem trial & membership access.',
  '先逛逛': 'Browse first',
  '复制链接': 'Copy link',
  '已复制当前链接，请粘贴到微信中打开。': 'Link copied. Paste and open it in WeChat.',
  '5 次免费体验已用完': '5 free trials used',
  '开通会员即可无限次使用辅导作业与小逗号错题本，已收录的错题与原稿均已保留。':
    'Upgrade for unlimited Homework Tutor and Mistake Book use. Your saved problems and drafts are kept.',
  '稍后再说': 'Later',
  '去开通会员': 'Upgrade',
  '已收录 {count} 道': 'Saved {count}',
  '已加入错题本 · 待订正': 'Added to Mistake Book · To fix',
  '移除这道题？': 'Remove this problem?',
  '本题的原作答和订正记录也将移除。': 'Its original answer and review history will also be removed.',
  '保留': 'Keep',
  '确认移除': 'Remove',
  '查看火山方舟数据条款': 'View Volcengine Ark data terms',

  // Job statuses
  '正在保存…': 'Saving…',
  '正在读取…': 'Loading…',
  '正在移除…': 'Removing…',
  '正在解析选区…': 'Analyzing selection…',
  '正在连接模型…': 'Connecting to model…',
  '正在解析题目…': 'Analyzing problem…',

  // Home header, pay strip, filters, practice dock
  '返回辅导作业首页': 'Back to Homework Tutor',
  '录题': 'Record',
  '请在微信内打开错题本，享 7 天会员免费试用与共享权益':
    'Open in WeChat for a 7-day free trial and shared membership',
  '去微信打开': 'Open in WeChat',
  '微信快捷登录 · 辅导作业与错题本共享 7 天会员免费试用':
    'Sign in with WeChat · Shared 7-day free trial across Tutor & Mistake Book',
  '微信登录': 'WeChat sign-in',
  '免费体验剩余 {rem}/{total} 题（与辅导作业共享）':
    '{rem}/{total} free trials left (shared with Tutor)',
  '5 次免费体验已用完，开通会员解锁无限使用':
    '5 free trials used · Upgrade for unlimited access',
  '开通无限用': 'Upgrade',
  '全部': 'All',
  '待订正': 'To fix',
  '已订正': 'Fixed',
  '订正状态': 'Review status',
  '去订正': 'Fix it',
  '再次订正': 'Fix again',
  '退出选题': 'Cancel',
  '选题出卷': 'Build sheet',
  '薄弱图谱': 'Weak map',
  '正在进入全屏出卷台…': 'Opening practice sheet…',
  '最近收录在前': 'Newest first',
  '勾选 1–{max} 道错题自定义出卷，支持切换学科跨科选':
    'Select 1–{max} problems to build a practice sheet (you can mix subjects)',
  '选当前页': 'Select visible',
  '单张 A4 巩固卷最多选 {max} 题，留足手写空白更适合孩子作答。':
    'Up to {max} problems per A4 sheet so there is plenty of writing space.',
  '正在读取错题本…': 'Loading Mistake Book…',
  '正在同步云端与本地错题记录': 'Syncing cloud and local mistake records',
  '自定义巩固卷操作栏': 'Custom practice sheet bar',
  '清空': 'Clear',
  '巩固卷难度': 'Sheet difficulty',
  '同难度': 'Same level',
  '进阶提优': 'Step up',
  '✦ 生成专属巩固卷（{count} 题） →': '✦ Build practice sheet ({count}) →',
  '请先在上方勾选要出卷的错题': 'Select problems above to build a sheet',

  // SubjectFilter
  '全部学科': 'All subjects',
  '按学科筛选': 'Filter by subject',
  '按学科筛选，当前{current}': 'Filter by subject, current: {current}',

  // NotebookEmpty
  '{subject}还没有收录错题': 'No {subject} mistakes saved yet',
  '可以先看看其他学科已经收录的题。': 'You can review saved problems in other subjects.',
  '查看全部错题': 'View all mistakes',
  '{subject}错题都订正好了': 'All {subject} mistakes are fixed',
  '错题都订正好了': 'All mistakes are fixed',
  '之前做过的题，还可以回头再练。': 'You can still revisit solved problems for extra practice.',
  '回看已订正的题': 'View fixed problems',
  '{subject}还没有已订正的题': 'No fixed {subject} problems yet',
  '还没有已订正的题': 'No fixed problems yet',
  '从最近的一道开始，独立再做一遍。': 'Start with the latest one and try solving it on your own.',
  '开始订正': 'Start fixing',
  '从第一道错题开始': 'Start with your first mistake',
  '还没有待订正的题': 'No problems to fix yet',
  '拍下作业，或粘贴老师发来的题目。': 'Snap a photo of homework or paste a problem from your teacher.',
  '录入错题后，就能在这里重新做一遍。': 'Once you record a mistake, you can practice it again here.',
  '录入的错题订正做对后，会收在这里。': 'Problems you solve correctly during review will appear here.',
  '录入第一题': 'Record first problem',

  // StorageInfo
  '本机存储与可用空间': 'Local storage & space',
  '这个浏览器没有提供空间估算。': 'Storage estimate is not available in this browser.',
  '本站已用约 {usage}，浏览器估算总额度 {quota}。':
    'Using about {usage} of {quota} estimated browser quota.',
  '暂时无法读取浏览器的空间估算。': 'Unable to read browser storage estimate right now.',
  '用过独立版？之前收录的题仍保存在原网址。':
    'Used the standalone version? Previously saved problems remain at the old URL.',
  '打开旧版题本': 'Open legacy notebook',
  '清除本站数据会清空本子。照片题只存圈出的部分。可存题数随图片大小和设备剩余空间变化。请用同一浏览器和网址回看。':
    'Clearing site data erases your Mistake Book. Only cropped regions of photos are saved. Capacity depends on image sizes and device storage. Use the same browser and URL to revisit.',

  // RecordSheet
  '取消': 'Cancel',
  '拍照圈题': 'Take photo & crop',
  '拍一张，可连续圈多道题': 'Take one photo and crop multiple problems in a row',
  '从相册选': 'Choose from album',

  // ReviewDetail & ReviewSettings
  '我的作答': 'My answers',
  '订正 {total} 次 · 自评做对 {passed} 次': '{total} reviews · {passed} correct',
  '查看原作答': 'View original answer',
  '最近一次订正': 'Latest attempt',
  '暂未记录作答': 'No answers recorded yet',
  '原题': 'Problem',
  '豆包': 'Doubao',
  '题目设置': 'Problem settings',
  '关闭': 'Close',
  '本题学科': 'Subject',
  '移除这道题': 'Remove this problem',

  // Guidance & StepRuler
  '逐步讲解': 'Step-by-step explanation',
  '完整解析': 'Full explanation',
  '看完整解析': 'Full explanation',
  '小逗号 · 试着接一步': 'Comma · Try the next step',
  '小逗号 · 解题思路': 'Comma · Approach',
  '第 {n} 步': 'Step {n}',
  '模型解答': 'Model answer',
  '自己检查': 'Self-check',
  '老师的参考答案／解析': 'Teacher’s answer / notes',
  '看提示': 'Show hint',
  '查看自检': 'Show self-check',
  '看下一步': 'Next step',
  '讲解来源 · {source}': 'Explanation by {source}',
  '解题思路': 'Approach',
  '解析步骤定位': 'Jump to step',

  // Correction & Result
  '原题与作答': 'Problem and answer',
  '这次的作答': 'This attempt',
  '参考解法': 'Reference solution',
  '查看解题步骤和自检': 'Show steps & self-check',
  '对照后，这次做对了吗？': 'Did you get it right this time?',
  '按你的自评更新订正状态。': 'Your status will update based on your self-check.',
  '还要再练': 'Needs more practice',
  '这次做对了': 'Got it right',
  '作答方式': 'Answer mode',
  '文字': 'Text',
  '文字输入': 'Type answer',
  '白板': 'Whiteboard',
  '白板手写': 'Handwrite on board',
  '写下答案或关键一步': 'Write your answer or a key step',
  '对照答案': 'Compare answer',
  '已在纸上做完，对照答案': 'Done on paper — compare answer',
  '已保留在待订正': 'Kept in To fix',
  '上次留下的这道题，这次你自己检查做对了。':
    'You solved a problem you missed before—great self-check!',
  '这次重做已记下，下次可以从“已订正”找到它。':
    'This attempt is saved. You can find it under Fixed.',
  '这次作答已记下，下次还能接着练。':
    'This attempt is saved so you can practice it again next time.',
  '本题订正 {total} 次，自评做对 {passed} 次。':
    '{total} total reviews, {passed} marked correct.',
  '回到本题': 'Back to problem',
  '回本题看提示': 'Back to hints',
  '再做一道待订正': 'Next problem to fix',
  '查看已订正题目': 'View fixed problems',
  '查看待订正题目': 'View problems to fix',

  // UI (MistakeCount & StageTrack)
  '累计答错 {count} 次': 'Missed {count} times',
  '看解析': 'Explain',
  '收录': 'Save',
  '对照': 'Compare',
  '记下结果': 'Record',
  '当前进度': 'Progress',

  // Editor
  '对照原图': 'Compare photo',
  '本题选区': 'Cropped problem image',
  '重新圈题': 'Re-crop',
  '改用截图圈题': 'Crop from photo instead',
  '这次收哪一道？': 'Which problem would you like to save?',
  '“{tail}”属于哪一部分？': 'Where does “{tail}” belong?',
  '题目': 'Problem',
  '老师答案': 'Teacher’s answer',
  '孩子作答': 'Child’s answer',
  '移除': 'Remove',
  '生成解析': 'Generate explanation',
  'Requesty 的 {name}': '{name} via Requesty',
  '粘贴整题即发送题目给{model}。': 'Pasting a full problem sends the problem to {model}.',
  '粘贴整题即发送题目和孩子作答给{model}。':
    'Pasting a full problem sends the problem and child’s answer to {model}.',
  '点击解析即发送题目给{model}。': 'Generating sends the problem to {model}.',
  '点击解析即发送题目和孩子作答给{model}。':
    'Generating sends the problem and child’s answer to {model}.',
  '题目内容': 'Problem text',
  '粘贴或输入题目': 'Paste or type a problem',
  '作答与参考答案': 'Answers & reference',
  '补充作答或参考答案': 'Add child’s answer or reference',
  '孩子的原作答': 'Child’s original answer',
  '答案，或卡住的那一步': 'Their answer, or the step where they got stuck',
  '图中这段是孩子的作答吗？': 'Is this the child’s answer from the photo?',
  '这是孩子的作答': 'Yes, child’s answer',
  '忽略': 'Ignore',
  '老师的参考答案': 'Teacher’s reference answer',

  // Crop
  '图片无法打开，请返回选择另一张图片。': 'Could not open this image. Go back and choose another.',
  '选取题目': 'Select problem',
  '选整张': 'Full photo',
  '适应整页': 'Fit page',
  '作业照片圈题区域': 'Homework photo crop area',
  '已选整张。照片里有多题时，拖一下圈出要收的那道。':
    'Full photo selected. Drag to crop a single problem if there are multiple.',
  '沿用上一题的框大小。点下一题移框，或直接拖出新框。':
    'Using the previous box size. Tap the next problem to move it, or drag a new box.',
  '拖角调大小，点题目可移框，双指可放大。':
    'Drag corners to resize, tap to move, pinch to zoom.',
  '对照选区手动填写': 'Type manually from crop',
  '点击解析即将整张照片发给豆包识别并解析，请避开姓名。':
    'Analyzing sends the full photo to Doubao for OCR and explanation. Keep names out of frame.',
  '点击解析即将框内图片发给豆包识别并解析，请避开姓名。':
    'Analyzing sends the cropped image to Doubao for OCR and explanation. Keep names out of frame.',
  '错题本仅在本次解析请求中转发选区。若服务账户启用调用日志，图片可能按日志设置留存，合规审查记录按适用要求保留。':
    'Mistake Book only forwards the crop for this analysis request. If request logging is enabled on the service account, images may be retained per log settings and compliance requirements.',
  '查看数据条款': 'View data terms',
  '解析整张图': 'Analyze full photo',
  '解析框内题目': 'Analyze selection',
  '已收录 {n}': 'Saved {n}',

  // Reader, LiveLesson, ModelPicker
  '重新解析': 'Retry explanation',
  '孩子写到这里': 'Child’s work so far',
  '补充孩子的原作答': 'Add child’s original answer',
  '收录后保存在当前浏览器': 'Saved locally in this browser',
  '收录并圈下一题': 'Save & crop next',
  '加入错题本': 'Save to Mistake Book',
  '正在生成的讲解': 'Generating explanation',
  '解题过程': 'Solution steps',
  '跟随最新内容 ↓': 'Follow latest ↓',
  '用 {name} 重新解析？': 'Re-explain with {name}?',
  '当前使用「{current}」。确认后，会把这道题的题干和孩子的原作答发给「{next}」，生成新的讲解。':
    'Currently using {current}. Confirm to send this problem and the child’s answer to {next} for a new explanation.',
  '当前使用「{current}」。确认后，会把这道题的题干发给「{next}」，生成新的讲解。':
    'Currently using {current}. Confirm to send this problem to {next} for a new explanation.',
  '暂不切换': 'Keep current',
  '讲解模型': 'Explanation model',
  '当前 · {name}': 'Current · {name}',
  '其他模型暂不可用': 'Other models are temporarily unavailable',

  // InkEditor, InkWorkspace, InkSheet
  '对照原稿，核对排版文字': 'Check typeset text against handwriting',
  '确认排版稿': 'Confirm text',
  '取消校对': 'Cancel',
  '笔迹已更新，请退出校对后重新查看。': 'Handwriting changed. Exit review to view updated strokes.',
  '算式预览 · 正在核对': 'Formula preview · verifying',
  '正在整理手写内容…': 'Formatting handwriting…',
  '校对文字': 'Proofread text',
  '核对排版': 'Review text',
  '核对旧稿': 'Review previous',
  '已核对': 'Reviewed',
  '查看已保存的排版稿': 'View saved typeset text',
  '重新排版': 'Retry formatting',
  '全屏书写': 'Fullscreen board',
  '在这里写字、列式或画图': 'Write, show steps, or sketch here',
  '书写工具': 'Writing tools',
  '停笔美化': 'Auto-typeset',
  '停笔美化 · 豆包识别本页笔迹，保留原稿':
    'Auto-typeset · Doubao formats handwriting while keeping original strokes',
  '豆包美化': 'Auto-typeset',
  '撤销': 'Undo',
  '重做': 'Redo',
  '完成': 'Done',
  '手写作答白板': 'Handwriting board',
  '手写作答原稿': 'Handwritten answer',

  // QuestionSheet, QuestionParts, AttemptAnswer, PhotoPicker, LearningText
  '查看原图': 'View original photo',
  '这张原图暂时无法显示，仍可查看题干和解析、继续订正。':
    'This photo couldn’t be displayed, but you can still read the problem, view the explanation, and review.',
  '保存的本题选区': 'Saved problem crop',
  '阅读材料': 'Reading passage',
  '收起材料': 'Hide passage',
  '展开阅读材料': 'Show reading passage',
  '题目选项': 'Answer choices',
  '先前的排版稿 · 待核对': 'Previous typeset · needs review',
  '已核对的手写文字': 'Verified handwritten text',
  '自动排版 · 待核对': 'Auto-typeset · needs review',
  '已在纸上完成': 'Completed on paper',
  '拍作业': 'Take homework photo',
  '选择作业照片': 'Choose homework photo',
  '公式排版未加载，显示原式': 'Formula renderer unavailable, showing raw expression',
  '正在排版公式': 'Rendering formula',

  // Core runtime errors & preview labels
  '排版超时，已保留手写。': 'Formatting timed out. Your handwriting has been kept.',
  '模型响应超时，原稿已保留。': 'Model response timed out. Your draft has been kept.',
  '本次请求超时，请重试。': 'Request timed out. Please try again.',
  '网络连接失败，请检查网络后重试。': 'Network error. Check your connection and try again.',
  '无法读取本地错题本。请允许网站使用本地存储后刷新。':
    'Could not read your local Mistake Book. Allow site storage and reload.',
  '此版本缺少错题本解析服务地址。': 'Missing explanation service URL in this build.',
  '模型暂时无法响应，原稿已保留。': 'Model is temporarily unavailable. Your draft has been kept.',
  '解析未完成。': 'Explanation did not complete.',
  '返回模型与所选模型不符。': 'Response model did not match the selected model.',
  '解析流未完整结束，原稿已保留。': 'Explanation stream ended early. Your draft has been kept.',
  '未读出完整作答，可继续使用原稿。': 'Could not read the full answer. Your original handwriting is kept.',
  '请先粘贴或输入一道题。': 'Paste or enter a problem first.',
  '一道题最多可提交 8000 个字符，请保留该题和必要材料。':
    'A problem can be at most 8,000 characters. Keep only this problem and its required context.',
  '答案 · ': 'Answer · ',
  '云端错题本已同步': 'Cloud Mistake Book synced',
  '错题内容已存入云端数据库，原图托管至对象存储（COS），同一微信账号跨设备登录自动同步。':
    'Your mistakes are saved in the cloud database and photos are hosted on COS, synced across devices under your WeChat account.',
  '登录微信后错题与图片将自动同步到云端数据库。未登录时暂存于当前浏览器本地。':
    'Sign in with WeChat to sync mistakes and photos to the cloud. While signed out, items are stored locally in this browser.',
  '云端保存失败，请稍后重试，原稿已保留。': 'Could not save to cloud. Your draft is kept — please retry.',
  '网络连接失败，暂未保存到云端错题本，请稍后重试。': 'Network error — not saved to cloud yet. Please retry.',
  '云端保存订正记录失败，请重试。': 'Could not save review attempt to cloud. Please retry.',
  '网络连接失败，订正记录暂未同步，请重试。': 'Network error — review not synced yet. Please retry.',
  '云端移除失败，请重试。': 'Could not remove from cloud. Please retry.',
  '网络连接失败，暂未从云端移除，请重试。': 'Network error — not removed from cloud yet. Please retry.',
  '云端更新学科失败，请重试。': 'Could not update subject in cloud. Please retry.',
  '网络连接失败，学科更新暂未同步，请重试。': 'Network error — subject change not synced yet. Please retry.',
  '自检 · ': 'Self-check · ',
  '无法读取白板图像，请重试。': 'Could not read the whiteboard image. Please try again.',
  '这道题已移除，请返回错题本。': 'This problem was removed. Return to Mistake Book.',
  '本地写入中断，请重试。': 'Local save was interrupted. Please try again.',
  '浏览器存储空间不足。请先释放设备空间，再回来重试，之前收好的题仍在。':
    'Browser storage is full. Free up device space and retry — previously saved problems are safe.',
  '请先取得真实模型的完整解析。': 'Generate a complete explanation first.',
  '本题选区格式无效，请重新圈题。': 'Invalid crop format. Please crop the problem again.',
};

export function getUiLocale() {
  try {
    if (typeof localStorage === 'undefined') return 'zh';
    return localStorage.getItem(UI_LOCALE_KEY) === 'en' ? 'en' : 'zh';
  } catch {
    return 'zh';
  }
}

function interpolate(template, values) {
  if (!values) return template;
  return template.replace(/\{(\w+)\}/g, (match, key) =>
    Object.hasOwn(values, key) && values[key] !== undefined ? String(values[key]) : match,
  );
}

export function translate(locale, zhText, values) {
  if (typeof zhText !== 'string') return '';
  const template = locale === 'en' && Object.hasOwn(englishCopy, zhText) ? englishCopy[zhText] : zhText;
  return interpolate(template, values);
}

export function t(zhText, values) {
  return translate(getUiLocale(), zhText, values);
}

export function subjectNameLocalized(key, locale = getUiLocale()) {
  if (locale !== 'en') return subjectName(key);
  const resolved = subjectKey(key);
  if (Object.hasOwn(englishSubjects, resolved)) return englishSubjects[resolved];
  return subjectName(resolved);
}

const listeners = new Set();
let listening = false;

function notifyLocaleChange() {
  for (const listener of listeners) listener();
}

function onStorageEvent(event) {
  if (event.key === null || event.key === UI_LOCALE_KEY) notifyLocaleChange();
}

function attachWindowListeners() {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  window.addEventListener('storage', onStorageEvent);
  window.addEventListener('focus', notifyLocaleChange);
  window.addEventListener('pageshow', notifyLocaleChange);
}

function detachWindowListenersIfUnused() {
  if (!listening || listeners.size > 0 || typeof window === 'undefined') return;
  listening = false;
  window.removeEventListener('storage', onStorageEvent);
  window.removeEventListener('focus', notifyLocaleChange);
  window.removeEventListener('pageshow', notifyLocaleChange);
}

export function useUiLocale() {
  const [locale, setLocale] = useState(getUiLocale);

  useEffect(() => {
    const sync = () => setLocale(getUiLocale());
    listeners.add(sync);
    attachWindowListeners();
    sync();
    return () => {
      listeners.delete(sync);
      detachWindowListenersIfUnused();
    };
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.lang = locale === 'en' ? 'en' : 'zh-CN';
    document.title = locale === 'en' ? 'Mistake Book — Comma' : '小逗号错题本';
  }, [locale]);

  return locale;
}

export function useUiText() {
  const locale = useUiLocale();
  const translateText = useCallback(
    (zhText, values) => translate(locale, zhText, values),
    [locale],
  );
  translateText.locale = locale;
  return translateText;
}

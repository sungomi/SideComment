// SideComment — 유튜브 영상을 보면서 댓글을 계속 볼 수 있게 한다.
//
// 일반 영상(/watch), 창 너비에 따라:
//   - side : 유튜브가 두 열일 때. 오른쪽 열을 [댓글 | 영상] 탭 패널로 바꾸고
//            댓글과 추천 영상을 그 안에 넣는다.
//   - push : 유튜브가 한 열로 바뀌어도 PUSH_MIN 이상이면, 페이지를 왼쪽으로 밀고
//            오른쪽에 고정 댓글 패널을 붙인다. 영상은 남은 너비에 맞춰 줄어든다.
//   - tabs : 그보다 좁거나, 한 열에서 영화관 모드를 켜면 영상을 크게 두고
//            바로 밑에 [영상정보 | 댓글 | 영상] 탭을 둔다.
// 쇼츠(/shorts): 댓글 패널을 자동으로 열고, 좁은 화면에서도 가운데 팝업 대신
//   오른쪽에 붙여 쇼츠를 옆으로 민다.
// 끄면 옮겼던 것을 모두 원래 자리로 돌려놓는다.

const PUSH_MIN = 640;   // 이보다 좁으면 옆에 둘 자리가 없다고 보고 탭으로 바꾼다.
const SHORTS_MIN = 640; // 쇼츠도 이보다 좁으면 유튜브 기본(가운데 팝업)으로 둔다.

const SIDE_ID = 'sc-side';
const PUSH_ID = 'sc-push';
const TABS_ID = 'sc-tabs';

const root = document.documentElement;
const $ = (sel) => document.querySelector(sel);
const isWatchPage = () => location.pathname === '/watch';
const isShortsPage = () => location.pathname.startsWith('/shorts/');
const getFlexy = () => $('ytd-watch-flexy');
const getSecondary = () => $('ytd-watch-flexy #secondary-inner') || $('ytd-watch-flexy #secondary');

// 화면에 보이는 글자는 _locales/<언어>/messages.json에서 가져온다 (브라우저 언어에 맞춰짐).
const t = (key) => chrome.i18n.getMessage(key);

// 옮길 수 있는 부분들. 순서가 곧 탭 순서다.
const PARTS = [
  { key: 'info', label: t('tabInfo'), find: () => $('ytd-watch-flexy ytd-watch-metadata') },
  { key: 'comments', label: t('tabComments'), find: () => $('ytd-watch-flexy ytd-comments#comments') },
  { key: 'videos', label: t('tabVideos'), find: () => $('ytd-watch-flexy #related:not(#related-skeleton *, .related-skeleton *)') },
];
const COMMENTS = PARTS[1];
const SIDE_PARTS = [PARTS[1], PARTS[2]]; // 넓은 화면 탭: 댓글, 영상

let enabled = true;
let activeTab = 'comments'; // 좁은 화면 탭
let sideTab = 'comments';   // 넓은 화면 탭
let mode = 'none'; // 'none' | 'side' | 'push' | 'tabs'
let retryTimer = null;
let flexyObserver = null;
let sideObserver = null; // side 모드: 재생목록·스크립트 등이 열리고 닫히면 패널 높이를 다시 맞춘다

const isFullscreen = () => !!getFlexy()?.hasAttribute('fullscreen');
const isTwoColumns = () => !!getFlexy()?.hasAttribute('is-two-columns_');
const isTheater = () => !!getFlexy()?.hasAttribute('theater');

// 오른쪽 패널 너비: 창의 38%, 300~420px.
const panelWidth = () => Math.round(Math.min(420, Math.max(300, window.innerWidth * 0.38)));

function wantedWatchMode() {
  if (isTwoColumns()) return 'side';
  // 좁은 창에서 영화관 모드를 켜면 영상을 옆으로 밀지 않고 크게 보여 주고,
  // 댓글은 영상 바로 밑 탭으로 내린다.
  if (isTheater()) return 'tabs';
  return window.innerWidth >= PUSH_MIN ? 'push' : 'tabs';
}

// ---- 옮기기 / 되돌리기 ---------------------------------------------------

function ourRoots() {
  return [SIDE_ID, PUSH_ID, TABS_ID].map((id) => document.getElementById(id)).filter(Boolean);
}

// 유튜브가 지금 레이아웃에서 그 부분을 두는 곳.
// 추천 영상은 두 열이면 오른쪽 열, 한 열이면 영상 밑. 나머지는 늘 영상 밑.
function homeFor(part) {
  if (part.key === 'videos' && isTwoColumns()) return getSecondary();
  return $('ytd-watch-flexy #below');
}

// 원래 자리에 표시를 남겨 두고 container로 옮긴다.
function capture(part, container) {
  const el = part.find();
  if (!el) return false;
  if (el.parentElement !== container) {
    const phId = `sc-ph-${part.key}`;
    if (!document.getElementById(phId)) {
      const ph = document.createElement('span');
      ph.id = phId;
      ph.hidden = true;
      el.before(ph);
    }
    container.appendChild(el);
  }
  return true;
}

// 우리 패널 안에 있으면 원래 자리로 돌려놓는다. 표시해 둔 자리가 지금 레이아웃과
// 맞지 않으면(예: 창을 줄이는 사이 두 열 → 한 열) 지금 레이아웃의 자리로 보낸다.
// (유튜브가 이미 다른 곳으로 옮겼다면 그대로 둔다.)
function release(part) {
  const el = part.find();
  const ph = document.getElementById(`sc-ph-${part.key}`);
  const ours = el && ourRoots().some((r) => r.contains(el));
  if (ours) {
    const home = homeFor(part);
    if (ph && home?.contains(ph)) ph.replaceWith(el);
    else home?.appendChild(el);
  }
  ph?.remove();
}

function releaseAll() {
  PARTS.forEach(release);
  ourRoots().forEach((r) => r.remove());
  root.classList.remove('sc-side');
  sideObserver?.disconnect();
  sideObserver = null;
  if (root.classList.contains('sc-push')) {
    root.classList.remove('sc-push');
    window.dispatchEvent(new Event('resize')); // 유튜브가 영상 크기를 다시 계산하게 한다.
  }
  mode = 'none';
}

// ---- 댓글 패널 (side, push 공용) -------------------------------------------

function buildCommentPanel(id) {
  const panel = document.createElement('div');
  panel.id = id;
  panel.className = 'sc-panel';

  const header = document.createElement('div');
  header.className = 'sc-header';

  const title = document.createElement('span');
  title.textContent = t('tabComments');

  header.append(title);

  const body = document.createElement('div');
  body.className = 'sc-body';

  panel.append(header, body);
  return panel;
}

// ---- side: 유튜브 두 열일 때 오른쪽 열을 [댓글 | 영상] 탭 패널로 -------------

function buildSidePanel() {
  const panel = document.createElement('div');
  panel.id = SIDE_ID;
  panel.className = 'sc-panel';

  const header = document.createElement('div');
  header.className = 'sc-header';

  const bar = document.createElement('div');
  bar.className = 'sc-tabbar';
  bar.setAttribute('role', 'tablist');

  const body = document.createElement('div');
  body.className = 'sc-body';

  for (const part of SIDE_PARTS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sc-tab';
    btn.dataset.key = part.key;
    btn.setAttribute('role', 'tab');
    btn.textContent = part.label;
    btn.addEventListener('click', () => selectSideTab(part.key, true));
    bar.appendChild(btn);

    const pane = document.createElement('div');
    pane.className = 'sc-pane';
    pane.dataset.key = part.key;
    pane.setAttribute('role', 'tabpanel');
    body.appendChild(pane);
  }

  header.append(bar);
  panel.append(header, body);
  return panel;
}

// 탭마다 스크롤 위치를 따로 기억해서, 오갈 때 보던 자리로 돌아온다.
function selectSideTab(key, save) {
  sideTab = key;
  const panel = document.getElementById(SIDE_ID);
  if (panel) {
    panel.querySelectorAll('.sc-tab').forEach((b) => {
      const on = b.dataset.key === key;
      b.classList.toggle('sc-active', on);
      b.setAttribute('aria-selected', on);
    });
    panel.querySelectorAll('.sc-pane').forEach((p) => {
      const show = p.dataset.key === key;
      if (show === !p.hidden) return; // 바뀌는 게 없으면 스크롤도 건드리지 않는다.
      if (!show) p.dataset.scroll = p.scrollTop;
      p.hidden = !show;
      if (show) p.scrollTop = Number(p.dataset.scroll) || 0;
    });
  }
  if (save) chrome.storage.local.set({ sideTab: key });
}

function sideMode() {
  const secondary = getSecondary();
  if (!secondary || !COMMENTS.find()) return false;

  let panel = document.getElementById(SIDE_ID);
  if (!panel) panel = buildSidePanel();
  // 추천 영상이 있던 자리에 둔다. 재생목록·실시간 채팅·스크립트는 유튜브가 그 위에 띄우므로
  // 패널이 가리지 않는다.
  if (panel.parentElement !== secondary) {
    const related = PARTS[2].find();
    if (related?.parentElement === secondary) related.before(panel);
    else secondary.appendChild(panel);
  }
  root.classList.add('sc-side'); // 왼쪽·오른쪽 따로 스크롤 (styles.css)

  let all = true;
  for (const part of SIDE_PARTS) {
    const pane = panel.querySelector(`.sc-pane[data-key="${part.key}"]`);
    if (!capture(part, pane)) all = false;
  }
  selectSideTab(sideTab, false);

  // 다른 영상으로 넘어가면 두 탭 모두 맨 위에서 시작한다.
  const video = new URLSearchParams(location.search).get('v') || '';
  if (panel.dataset.video !== video) {
    panel.dataset.video = video;
    panel.querySelectorAll('.sc-pane').forEach((p) => {
      p.dataset.scroll = 0;
      p.scrollTop = 0;
    });
  }

  if (!sideObserver) {
    sideObserver = new ResizeObserver(sizeSide);
    for (const el of secondary.children) {
      if (el !== panel && el.id !== 'related') sideObserver.observe(el);
    }
  }
  sizeSide();
  return all;
}

// 지금 보이는 탭의 스크롤 영역.
const sidePane = () => document.querySelector(`#${SIDE_ID} .sc-pane:not([hidden])`);

// 두 열 바깥 여백에서 휠을 굴려도 가까운 열이 스크롤되게 한다.
// (#columns 밖 빈 곳은 스크롤할 대상이 없어서 휠이 그냥 버려진다)
function sideWheel(e) {
  if (!root.classList.contains('sc-side') || e.ctrlKey || isTheater() || !isTwoColumns()) return;
  const el = e.target instanceof Element ? e.target : null;
  if (!el) return;
  // 오른쪽 열 안이라도 패널 옆 빈 틈이면 여백으로 본다.
  const gap = el.matches('#secondary, #secondary-inner');
  if (!gap && el.closest('#primary, #secondary, #masthead-container, ytd-popup-container, tp-yt-iron-dropdown, tp-yt-paper-dialog')) return;
  const primary = $('ytd-watch-flexy #primary');
  const col = $('ytd-watch-flexy #secondary');
  if (!primary || !col) return;
  let target = primary;
  if (e.clientX >= col.getBoundingClientRect().left) {
    // 재생목록 등이 함께 떠서 열이 넘치면 열을, 아니면 지금 보이는 탭을 스크롤한다.
    target = col.scrollHeight > col.clientHeight + 4 ? col : sidePane() || col;
  }
  const dy = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaMode === 2 ? e.deltaY * target.clientHeight : e.deltaY;
  target.scrollBy({ top: dy, behavior: 'instant' });
  e.preventDefault();
}
document.addEventListener('wheel', sideWheel, { passive: false });

// 패널이 오른쪽 열 위에서 화면 아래 끝까지 딱 차도록 높이를 맞춘다.
function sizeSide() {
  const panel = document.getElementById(SIDE_ID);
  if (!panel) return;
  // 영화관 모드에서는 열이 영상 밑에서 시작해 페이지와 함께 스크롤되므로 CSS 기본 높이를 쓴다.
  if (isTheater()) return void (panel.style.height = '');
  const col = $('ytd-watch-flexy #secondary');
  const top = panel.getBoundingClientRect().top + window.scrollY + (col?.scrollTop || 0);
  panel.style.height = `${Math.max(360, Math.round(window.innerHeight - top - 20))}px`;
}

// ---- push: 페이지를 밀고 오른쪽에 고정 패널 -------------------------------

function pushMode() {
  const flexy = getFlexy();
  if (!flexy || !COMMENTS.find()) return false;

  // 고정 패널이지만 반드시 ytd-watch-flexy 안에 둔다. 밖(body)에 두면 댓글이 보내는
  // 불러오기 요청 이벤트가 유튜브 앱까지 올라가지 못해 댓글이 끝없이 로딩만 한다.
  let panel = document.getElementById(PUSH_ID);
  if (!panel) panel = buildCommentPanel(PUSH_ID);
  if (panel.parentElement !== flexy) flexy.appendChild(panel);
  root.classList.add('sc-push');
  sizePush(true);
  return capture(COMMENTS, panel.querySelector('.sc-body'));
}

// 패널 너비만큼 페이지를 밀고, 영상 높이를 남은 너비의 16:9로 맞춘다.
function sizePush(force) {
  if (mode !== 'push') return;
  const w = panelWidth();
  const changed = root.style.getPropertyValue('--sc-w') !== `${w}px`;
  root.style.setProperty('--sc-w', `${w}px`);
  root.style.setProperty('--sc-top', `${$('#masthead-container')?.offsetHeight || 56}px`);

  const fb = $('ytd-watch-flexy #full-bleed-container');
  if (fb) {
    const h = Math.min(fb.getBoundingClientRect().width * 9 / 16, window.innerHeight * 0.75);
    root.style.setProperty('--sc-player-h', `${Math.round(h)}px`);
  }
  if (changed || force) window.dispatchEvent(new Event('resize'));
}

// ---- tabs: 아주 좁을 때 영상 밑 탭 ----------------------------------------

function buildTabs() {
  const panel = document.createElement('div');
  panel.id = TABS_ID;

  const bar = document.createElement('div');
  bar.className = 'sc-tabbar';
  bar.setAttribute('role', 'tablist');

  const body = document.createElement('div');
  body.className = 'sc-tabbody';

  for (const part of PARTS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sc-tab';
    btn.dataset.key = part.key;
    btn.setAttribute('role', 'tab');
    btn.textContent = part.label;
    btn.addEventListener('click', () => selectTab(part.key, true));
    bar.appendChild(btn);

    const pane = document.createElement('div');
    pane.className = 'sc-pane';
    pane.dataset.key = part.key;
    pane.setAttribute('role', 'tabpanel');
    body.appendChild(pane);
  }

  panel.append(bar, body);
  return panel;
}

function selectTab(key, save) {
  activeTab = key;
  const panel = document.getElementById(TABS_ID);
  if (panel) {
    panel.querySelectorAll('.sc-tab').forEach((b) => {
      const on = b.dataset.key === key;
      b.classList.toggle('sc-active', on);
      b.setAttribute('aria-selected', on);
    });
    panel.querySelectorAll('.sc-pane').forEach((p) => {
      p.hidden = p.dataset.key !== key;
    });
    panel.querySelector('.sc-tabbody').scrollTop = 0;
  }
  if (save) chrome.storage.local.set({ activeTab: key });
}

// 탭 패널이 영상 밑에서 화면 아래 끝까지 딱 차도록 높이를 맞춘다.
function sizeTabs() {
  const panel = document.getElementById(TABS_ID);
  if (!panel) return;
  const top = panel.getBoundingClientRect().top + window.scrollY;
  panel.style.height = `${Math.max(240, window.innerHeight - top - 8)}px`;
}

function tabsMode() {
  const below = $('ytd-watch-flexy #below');
  if (!below) return false;

  let panel = document.getElementById(TABS_ID);
  if (!panel) panel = buildTabs();
  if (panel.parentElement !== below) below.prepend(panel);

  let all = true;
  for (const part of PARTS) {
    const pane = panel.querySelector(`.sc-pane[data-key="${part.key}"]`);
    if (!capture(part, pane)) all = false;
  }
  selectTab(activeTab, false);
  sizeTabs();
  return all;
}

// ---- 쇼츠 ----------------------------------------------------------------

let shortsOpenedFor = '';
let shortsClickedAt = 0;

function shortsPanel() {
  return $('ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-comments-section"]');
}

function isOnScreen(el) {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.top >= 0 && r.bottom <= window.innerHeight;
}

// 지금 보이는 쇼츠의 댓글 버튼.
function shortsCommentButton() {
  const candidates = [
    ...document.querySelectorAll('ytd-shorts #comments-button button, ytd-shorts reel-action-bar-view-model button'),
  ];
  return candidates.find((b) =>
    (b.closest('#comments-button') || /댓글|comment/i.test(b.getAttribute('aria-label') || '')) && isOnScreen(b),
  );
}

// 댓글 패널이 열려 있으면 true. 닫혀 있으면 한 번 눌러서 연다.
function openShortsComments() {
  if (shortsPanel()?.getAttribute('visibility') === 'ENGAGEMENT_PANEL_VISIBILITY_EXPANDED') return true;
  if (Date.now() - shortsClickedAt < 1500) return false; // 방금 눌렀으면 열릴 때까지 기다린다.
  const btn = shortsCommentButton();
  if (btn) {
    btn.click();
    shortsClickedAt = Date.now();
  }
  return false;
}

function sizeShorts() {
  const on = isShortsPage() && enabled && window.innerWidth >= SHORTS_MIN;
  root.classList.toggle('sc-shorts', on);
  if (on) {
    root.style.setProperty('--sc-w', `${panelWidth()}px`);
    root.style.setProperty('--sc-top', `${$('#masthead-container')?.offsetHeight || 56}px`);
  }
}

function shortsMode() {
  sizeShorts();
  // 쇼츠마다 한 번씩만 자동으로 연다. (사용자가 닫으면 그 쇼츠에서는 다시 열지 않는다.)
  if (shortsOpenedFor === location.pathname) return true;
  if (openShortsComments()) {
    shortsOpenedFor = location.pathname;
    return true;
  }
  return false;
}

// ---- 적용 ----------------------------------------------------------------

// 유튜브는 페이지를 늦게 그리므로, 요소가 다 생길 때까지 잠깐 다시 시도한다.
function retry(run) {
  if (run()) return;
  let tries = 0;
  retryTimer = setInterval(() => {
    if (run() || ++tries > 40) clearInterval(retryTimer);
  }, 250);
}

function apply() {
  clearInterval(retryTimer);
  sizeShorts();

  if (!enabled) return releaseAll();

  if (isShortsPage()) {
    releaseAll();
    return retry(shortsMode);
  }

  if (!isWatchPage()) return releaseAll();

  watchLayout();
  if (isFullscreen()) return; // 전체 화면에서는 그대로 둔다.

  const want = wantedWatchMode();
  if (mode !== want) {
    releaseAll();
    // 영화관 모드 때문에 탭으로 바뀐 거면 댓글 탭을 먼저 보여 준다.
    if (want === 'tabs' && isTheater()) activeTab = 'comments';
  }
  mode = want;
  retry({ side: sideMode, push: pushMode, tabs: tabsMode }[want]);
}

// 창 크기·전체 화면이 바뀌어 유튜브 레이아웃이 달라지면 다시 판단한다.
function watchLayout() {
  const flexy = getFlexy();
  if (!flexy || flexyObserver) return;
  flexyObserver = new MutationObserver(() => {
    if (enabled && isWatchPage()) apply();
  });
  flexyObserver.observe(flexy, { attributes: true, attributeFilter: ['is-two-columns_', 'fullscreen', 'theater'] });
}

let resizeFrame = 0;
window.addEventListener('resize', () => {
  cancelAnimationFrame(resizeFrame);
  resizeFrame = requestAnimationFrame(() => {
    if (!enabled) return;
    if (isShortsPage()) return sizeShorts();
    if (!isWatchPage() || isFullscreen()) return;
    if (mode !== wantedWatchMode()) return apply();
    if (mode === 'side') sizeSide();
    if (mode === 'push') sizePush(false);
    if (mode === 'tabs') sizeTabs();
  });
});

chrome.storage.local.get(['enabled', 'activeTab', 'sideTab']).then((saved) => {
  enabled = saved.enabled ?? true;
  if (PARTS.some((p) => p.key === saved.activeTab)) activeTab = saved.activeTab;
  if (SIDE_PARTS.some((p) => p.key === saved.sideTab)) sideTab = saved.sideTab;
  apply();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && 'enabled' in changes) {
    enabled = changes.enabled.newValue;
    apply();
  }
});

// 유튜브는 페이지를 새로 불러오지 않고 이동(SPA)하므로 이동이 끝날 때마다 다시 적용한다.
document.addEventListener('yt-navigate-finish', apply);

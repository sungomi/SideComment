// SideComment — 유튜브 영상을 보면서 댓글을 계속 볼 수 있게 한다.
//
// 일반 영상(/watch), 창 너비에 따라:
//   - side : 유튜브가 두 열일 때. 오른쪽 열을 [댓글 | 영상] 탭 패널로 바꾸고
//            댓글과 추천 영상(재생목록 포함)을 그 안에 넣는다.
//   - push : 유튜브가 한 열로 바뀌어도 PUSH_MIN 이상이면, 페이지를 왼쪽으로 밀고
//            오른쪽에 고정 댓글 패널을 붙인다. 영상은 남은 너비에 맞춰 줄어든다.
//   - tabs : 그보다 좁거나, 한 열에서 영화관 모드를 켜면 영상을 크게 두고
//            바로 밑에 [영상정보 | 댓글 | 영상] 탭을 둔다.
//   채팅이 열려 있는 라이브에서는 세 모드 모두 [채팅] 탭이 하나 더 생긴다.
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

// 화면에 보이는 글자. chrome.i18n.getMessage는 빈 글자를 돌려줄 때가 있어서(탭 글자가 사라짐)
// 여기에 직접 둔다. 이름과 설명처럼 크롬이 읽는 글자는 _locales에 있다.
const TEXT = {
  en: {
    tabInfo: 'Info',
    tabChat: 'Chat',
    tabComments: 'Comments',
    tabVideos: 'Videos',
    liveNoComments: 'There may be no comments during a live stream. They usually open after it ends.',
    playlist: 'Playlist',
  },
  ko: {
    tabInfo: '영상정보',
    tabChat: '채팅',
    tabComments: '댓글',
    tabVideos: '영상',
    liveNoComments: '라이브 중에는 댓글이 없을 수 있어요. 보통 방송이 끝나면 열려요.',
    playlist: '재생목록',
  },
};
const t = (key) => TEXT[navigator.language.startsWith('ko') ? 'ko' : 'en'][key];

// 옮길 수 있는 부분들.
const PARTS = {
  info: { key: 'info', label: t('tabInfo'), find: () => $('ytd-watch-flexy ytd-watch-metadata') },
  chat: { key: 'chat', label: t('tabChat'), find: () => $('ytd-watch-flexy #chat-container') },
  comments: { key: 'comments', label: t('tabComments'), find: () => $('ytd-watch-flexy ytd-comments#comments') },
  playlist: { key: 'playlist', find: () => $('ytd-watch-flexy ytd-playlist-panel-renderer#playlist') },
  videos: { key: 'videos', label: t('tabVideos'), find: () => $('ytd-watch-flexy #related:not(#related-skeleton *, .related-skeleton *)') },
};

// 모드별 탭과 그 순서. 채팅 탭은 채팅이 열려 있을 때만 보이고,
// 재생목록은 따로 탭이 없이 영상 탭 맨 위에 들어간다.
const SIDE_TABS = ['chat', 'comments', 'videos'];
const PUSH_TABS = ['chat', 'comments'];
const NARROW_TABS = ['info', 'chat', 'comments', 'videos'];

let enabled = true;
let activeTab = 'comments'; // 좁은 화면에서 마지막으로 고른 탭
let sideTab = 'comments';   // 넓은 화면에서 마지막으로 고른 탭
let picked = null;          // 지금 영상에서 직접 고른 탭 { video, key }
let mode = 'none'; // 'none' | 'side' | 'push' | 'tabs'
let retryTimer = null;
let flexyObserver = null;
let partsObserver = null; // 유튜브가 옮겨 둔 부분을 도로 가져가거나 채팅이 열리고 닫히는 것을 본다
let sideObserver = null;  // side 모드: 스크립트 등이 열리고 닫히면 패널 높이를 다시 맞춘다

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

const isOurs = (el) => ourRoots().some((r) => r.contains(el));

// 유튜브가 지금 레이아웃에서 그 부분을 두는 곳.
// 추천 영상·재생목록은 두 열이면 오른쪽 열, 한 열이면 영상 밑. 나머지는 늘 영상 밑.
function homeFor(part) {
  if (['videos', 'playlist'].includes(part.key) && isTwoColumns()) return getSecondary();
  return $('ytd-watch-flexy #below');
}

// 원래 자리에 표시를 남겨 두고 container로 옮긴다.
function capture(part, container) {
  const el = part.find();
  if (!el) return false;
  if (el.parentElement !== container) {
    if (!isOurs(el)) {
      let ph = document.getElementById(`sc-ph-${part.key}`);
      if (!ph) {
        ph = document.createElement('span');
        ph.id = `sc-ph-${part.key}`;
        ph.hidden = true;
      }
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
  if (el && isOurs(el)) {
    const home = homeFor(part);
    if (ph && home?.contains(ph)) ph.replaceWith(el);
    else home?.appendChild(el);
  }
  ph?.remove();
}

function releaseAll() {
  Object.values(PARTS).forEach(release);
  ourRoots().forEach((r) => r.remove());
  root.classList.remove('sc-side', 'sc-chat', 'sc-chat-off');
  sideObserver?.disconnect();
  sideObserver = null;
  partsObserver?.disconnect();
  partsObserver = null;
  if (root.classList.contains('sc-push')) {
    root.classList.remove('sc-push');
    window.dispatchEvent(new Event('resize')); // 유튜브가 영상 크기를 다시 계산하게 한다.
  }
  mode = 'none';
}

// ---- 실시간 채팅 -----------------------------------------------------------

const chatFrame = () => $('ytd-watch-flexy ytd-live-chat-frame');

// 채팅이 열려 있는지. 채팅이 없거나 막힌 영상, 채팅을 닫은 상태는 모두 false.
// 영화관 모드처럼 유튜브가 채팅을 영상 옆에 직접 붙일 때(fixed-panels)는 건드리지 않는다.
function chatOpen() {
  const chat = chatFrame();
  return !!chat && !chat.hasAttribute('collapsed') && !getFlexy().hasAttribute('fixed-panels');
}

// 채팅 iframe이 불러온 주소. 아직 불러오지 않았으면(about:blank) ''.
function chatPath() {
  try {
    const path = chatFrame()?.querySelector('iframe')?.contentWindow?.location.pathname || '';
    return path.startsWith('/live_chat') ? path : '';
  } catch {
    return '';
  }
}

// 방송 중이면 true, 끝난 방송의 채팅 다시보기면 false.
function isLiveChat() {
  const path = chatPath();
  if (path.startsWith('/live_chat_replay')) return false;
  return !!path || !!$('#movie_player .ytp-live');
}

// 채팅은 늦게 불러와지므로, 불러온 뒤 방송 중인지 다시 판단한다.
const seenChats = new WeakSet();
function watchChatLoad() {
  const iframe = chatFrame()?.querySelector('iframe');
  if (!iframe || seenChats.has(iframe)) return;
  seenChats.add(iframe);
  iframe.addEventListener('load', refreshSoon);
}

// 채팅은 옮기지 않는다. 채팅 iframe은 옮기면 처음부터 다시 불러오고, 불러오는 도중이면
// 빈 화면으로 멈춘다. 그래서 유튜브가 둔 곳에 그대로 두고 채팅 탭 자리에 겹쳐 보이게만 한다.
// (styles.css의 html.sc-chat)
function placeChat() {
  if (!root.classList.contains('sc-chat')) return;
  const body = currentPanel()?.querySelector('.sc-body');
  const el = PARTS.chat.find();
  if (!body || !el) return;
  const to = body.getBoundingClientRect();
  let { top, left } = to;
  // push는 화면에 고정(fixed), 나머지는 유튜브가 둔 열을 기준으로 놓는다(absolute).
  const base = mode === 'push' ? null : el.offsetParent;
  if (base) {
    const from = base.getBoundingClientRect();
    top += base.scrollTop - from.top;
    left += base.scrollLeft - from.left;
  }
  root.style.setProperty('--sc-chat-top', `${top}px`);
  root.style.setProperty('--sc-chat-left', `${left}px`);
  root.style.setProperty('--sc-chat-w', `${to.width}px`);
  root.style.setProperty('--sc-chat-h', `${to.height}px`);
}

// ---- 탭 패널 (side, push, tabs 공용) ----------------------------------------

const currentVideo = () => new URLSearchParams(location.search).get('v') || '';

function buildPanel(id, keys) {
  const panel = document.createElement('div');
  panel.id = id;
  panel.className = 'sc-panel';

  const bar = document.createElement('div');
  bar.className = 'sc-tabbar';
  bar.setAttribute('role', 'tablist');

  const body = document.createElement('div');
  body.className = 'sc-body';

  for (const key of keys) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sc-tab';
    btn.dataset.key = key;
    btn.setAttribute('role', 'tab');
    btn.textContent = PARTS[key].label;
    btn.addEventListener('click', () => pickTab(key));
    bar.appendChild(btn);

    const pane = document.createElement('div');
    pane.className = 'sc-pane';
    pane.dataset.key = key;
    pane.setAttribute('role', 'tabpanel');
    pane.hidden = true;
    body.appendChild(pane);

    if (key === 'comments') {
      // 방송 중에는 댓글이 비어 있을 때가 많아서 이유를 알려 준다.
      const note = document.createElement('p');
      note.className = 'sc-note';
      note.textContent = t('liveNoComments');
      note.hidden = true;
      pane.appendChild(note);
    }
    if (key === 'videos') {
      // 재생목록이 있으면 여기 들어온다. 제목을 누르면 접힌다. (없으면 styles.css가 숨긴다)
      const list = document.createElement('details');
      list.className = 'sc-list';
      list.open = true;
      const title = document.createElement('summary');
      title.textContent = t('playlist');
      list.appendChild(title);
      pane.appendChild(list);
    }
  }

  panel.append(bar, body);
  return panel;
}

const currentPanel = () => document.getElementById({ side: SIDE_ID, push: PUSH_ID, tabs: TABS_ID }[mode]);

// 사용자가 탭을 눌렀을 때.
function pickTab(key) {
  picked = { video: currentVideo(), key };
  if (key !== 'chat') { // 채팅은 있는 영상에서만 보이므로 기억하지 않는다.
    if (mode === 'side') {
      sideTab = key;
      chrome.storage.local.set({ sideTab });
    } else if (mode === 'tabs') {
      activeTab = key;
      chrome.storage.local.set({ activeTab });
    }
  }
  const panel = currentPanel();
  if (panel) showTab(panel, key);
}

// 지금 보여 줄 탭: 이 영상에서 직접 고른 탭 > 방송 중이면 채팅, 끝난 방송이면 댓글 > 마지막에 고른 탭.
function tabFor(panel, hasChat) {
  const has = (key) => !!panel.querySelector(`.sc-tab[data-key="${key}"]`) && (key !== 'chat' || hasChat);
  if (picked?.video === currentVideo() && has(picked.key)) return picked.key;
  if (hasChat) return isLiveChat() ? 'chat' : 'comments';
  const saved = mode === 'side' ? sideTab : activeTab;
  return has(saved) ? saved : 'comments';
}

// 탭마다 스크롤 위치를 따로 기억해서, 오갈 때 보던 자리로 돌아온다.
function showTab(panel, key) {
  root.classList.toggle('sc-chat-off', key !== 'chat'); // 다른 탭이면 겹쳐 둔 채팅을 숨긴다.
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
    if (show) {
      p.scrollTop = Number(p.dataset.scroll) || 0;
      if (key === 'videos') showPlayingItem(p);
    }
  });
}

// 재생목록이 가려진 동안에는 유튜브가 지금 영상 위치로 스크롤하지 못하므로 대신 해 준다.
function showPlayingItem(pane) {
  const item = pane.querySelector('ytd-playlist-panel-video-renderer[selected]');
  const box = item?.parentElement;
  if (!box || box.scrollHeight <= box.clientHeight) return;
  box.scrollTop += item.getBoundingClientRect().top - box.getBoundingClientRect().top;
}

// 패널에 각 부분을 채우고 알맞은 탭을 보여 준다. 여러 번 불러도 바뀐 것만 손댄다.
function fillPanel(panel) {
  const hasChat = chatOpen();
  let all = true;
  for (const pane of panel.querySelectorAll('.sc-pane')) {
    const { key } = pane.dataset;
    if (key === 'chat') {
      panel.querySelector('.sc-tab[data-key="chat"]').hidden = !hasChat;
      continue;
    }
    if (key === 'videos') capture(PARTS.playlist, pane.querySelector('.sc-list'));
    if (!capture(PARTS[key], pane)) all = false;
  }
  root.classList.toggle('sc-chat', hasChat);
  panel.classList.toggle('sc-single', panel.querySelectorAll('.sc-tab:not([hidden])').length === 1);
  panel.querySelector('.sc-note').hidden = !(hasChat && isLiveChat());
  showTab(panel, tabFor(panel, hasChat));

  // 다른 영상으로 넘어가면 모든 탭이 맨 위에서 시작한다.
  if (panel.dataset.video !== currentVideo()) {
    panel.dataset.video = currentVideo();
    panel.querySelectorAll('.sc-pane').forEach((p) => {
      p.dataset.scroll = 0;
      p.scrollTop = 0;
    });
  }
  placeChat();
  watchChatLoad();
  watchParts();
  return all;
}

// 유튜브는 페이지를 다 그린 뒤에도 추천 영상 등을 원래 자리로 도로 옮길 때가 있다(라이브 등).
// 그때 다시 가져오고, 채팅이 열리거나 닫히면 채팅 탭을 넣고 뺀다.
function watchParts() {
  if (partsObserver) return;
  partsObserver = new MutationObserver(refreshSoon);
  for (const el of [getSecondary(), $('ytd-watch-flexy #below')]) {
    if (el) partsObserver.observe(el, { childList: true });
  }
  const chat = PARTS.chat.find();
  if (chat) partsObserver.observe(chat, { childList: true, subtree: true, attributes: true, attributeFilter: ['collapsed'] });
}

let refreshTimer = 0;
let refreshCount = 0;
let refreshSince = 0;
function refreshSoon() {
  if (refreshTimer) return;
  // 유튜브와 끝없이 주고받는 일이 없도록, 너무 잦으면 천천히 한다.
  if (Date.now() - refreshSince > 10000) {
    refreshSince = Date.now();
    refreshCount = 0;
  }
  refreshTimer = setTimeout(() => {
    refreshTimer = 0;
    if (!enabled || !isWatchPage() || isFullscreen() || mode !== wantedWatchMode()) return;
    MODES[mode]();
  }, ++refreshCount > 30 ? 3000 : 30);
}

// 영상 밑의 '실시간 채팅 → 패널 열기'를 눌러 채팅을 열면 채팅 탭을 보여 준다.
document.addEventListener('click', (e) => {
  if (!enabled || mode === 'none' || chatOpen()) return;
  if (!(e.target instanceof Element) || !e.target.closest('#teaser-carousel, #show-hide-button')) return;
  const video = currentVideo();
  setTimeout(() => {
    if (!chatOpen() || currentVideo() !== video) return;
    picked = { video, key: 'chat' };
    refreshSoon();
  }, 500);
}, true);

// ---- side: 유튜브 두 열일 때 오른쪽 열을 탭 패널로 ---------------------------

function sideMode() {
  const secondary = getSecondary();
  if (!secondary || !PARTS.comments.find()) return false;

  const panel = document.getElementById(SIDE_ID) || buildPanel(SIDE_ID, SIDE_TABS);
  // 추천 영상이 있던 자리에 둔다. 스크립트 등은 유튜브가 그 위에 띄우므로 패널이 가리지 않는다.
  if (panel.parentElement !== secondary) {
    const related = PARTS.videos.find();
    if (related?.parentElement === secondary) related.before(panel);
    else secondary.appendChild(panel);
  }
  root.classList.add('sc-side'); // 왼쪽·오른쪽 따로 스크롤 (styles.css)

  const all = fillPanel(panel);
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
  if (isTheater()) {
    panel.style.height = '';
    return placeChat();
  }
  const col = $('ytd-watch-flexy #secondary');
  const top = panel.getBoundingClientRect().top + window.scrollY + (col?.scrollTop || 0);
  panel.style.height = `${Math.max(360, Math.round(window.innerHeight - top - 20))}px`;
  placeChat();
}

// ---- push: 페이지를 밀고 오른쪽에 고정 패널 -------------------------------

function pushMode() {
  const flexy = getFlexy();
  if (!flexy || !PARTS.comments.find()) return false;

  // 고정 패널이지만 반드시 ytd-watch-flexy 안에 둔다. 밖(body)에 두면 댓글이 보내는
  // 불러오기 요청 이벤트가 유튜브 앱까지 올라가지 못해 댓글이 끝없이 로딩만 한다.
  const panel = document.getElementById(PUSH_ID) || buildPanel(PUSH_ID, PUSH_TABS);
  const isNew = panel.parentElement !== flexy;
  if (isNew) flexy.appendChild(panel);
  root.classList.add('sc-push');
  sizePush(isNew);
  return fillPanel(panel);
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
  placeChat();
}

// ---- tabs: 아주 좁을 때 영상 밑 탭 ----------------------------------------

// 탭 패널이 영상 밑에서 화면 아래 끝까지 딱 차도록 높이를 맞춘다.
function sizeTabs() {
  const panel = document.getElementById(TABS_ID);
  if (!panel) return;
  const top = panel.getBoundingClientRect().top + window.scrollY;
  panel.style.height = `${Math.max(240, window.innerHeight - top - 8)}px`;
  placeChat();
}

function tabsMode() {
  const below = $('ytd-watch-flexy #below');
  if (!below) return false;

  const panel = document.getElementById(TABS_ID) || buildPanel(TABS_ID, NARROW_TABS);
  if (panel.parentElement !== below) below.prepend(panel);
  const all = fillPanel(panel);
  sizeTabs();
  return all;
}

const MODES = { side: sideMode, push: pushMode, tabs: tabsMode };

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
    // 영화관 모드 때문에 탭으로 바뀐 거면 댓글(방송 중이면 채팅)을 먼저 보여 준다.
    if (want === 'tabs' && isTheater()) {
      activeTab = 'comments';
      picked = null;
    }
  }
  mode = want;
  retry(MODES[want]);
}

// 창 크기·전체 화면이 바뀌어 유튜브 레이아웃이 달라지면 다시 판단한다.
function watchLayout() {
  const flexy = getFlexy();
  if (!flexy || flexyObserver) return;
  flexyObserver = new MutationObserver(() => {
    if (enabled && isWatchPage()) apply();
  });
  flexyObserver.observe(flexy, { attributes: true, attributeFilter: ['is-two-columns_', 'fullscreen', 'theater', 'fixed-panels'] });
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
  if (NARROW_TABS.includes(saved.activeTab)) activeTab = saved.activeTab;
  if (SIDE_TABS.includes(saved.sideTab)) sideTab = saved.sideTab;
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

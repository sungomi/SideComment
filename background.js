// 확장 아이콘을 누르면 켜기/끄기를 바꾸고, 꺼져 있으면 아이콘에 OFF 배지를 표시한다.

async function getEnabled() {
  const { enabled = true } = await chrome.storage.local.get('enabled');
  return enabled;
}

function showBadge(enabled) {
  chrome.action.setBadgeText({ text: enabled ? '' : 'OFF' });
  chrome.action.setBadgeBackgroundColor({ color: '#777' });
}

chrome.action.onClicked.addListener(async () => {
  const enabled = !(await getEnabled());
  await chrome.storage.local.set({ enabled });
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && 'enabled' in changes) showBadge(changes.enabled.newValue);
});

chrome.runtime.onStartup.addListener(async () => showBadge(await getEnabled()));
chrome.runtime.onInstalled.addListener(async () => showBadge(await getEnabled()));

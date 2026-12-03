'use strict';
(() => {
  const telegram = () => window.Telegram?.WebApp;
  const launchHash = location.hash.slice(1);
  const launchParams = new URLSearchParams(launchHash.includes('?') ?
    launchHash.slice(launchHash.indexOf('?') + 1) : launchHash);
  // Telegram puts signed data in the launch fragment. The server still verifies
  // its signature and the user's channel membership on every protected request.
  const initData = () => telegram()?.initData || launchParams.get('tgWebAppData') || '';
  function signalReady() {
    try {
      const tg = telegram();
      if (tg) { tg.ready(); tg.expand(); return; }
      // Telegram Desktop can show the page even if the SDK CDN is unavailable.
      if (window.TelegramWebviewProxy?.postEvent) {
        window.TelegramWebviewProxy.postEvent('web_app_ready', JSON.stringify(''));
      } else if (typeof window.external?.notify === 'function') {
        window.external.notify(JSON.stringify({ eventType: 'web_app_ready', eventData: '' }));
      }
    } catch { /* The subscription screen remains usable if the host bridge fails. */ }
  }
  const main = document.querySelector('main');
  const gate = document.getElementById('access-gate');
  const status = document.getElementById('access-status');
  const checkButton = document.getElementById('check-subscription');
  const originalFetch = window.fetch.bind(window);
  let loaded = false;
  let checking = false;
  const hide = text => {
    main.hidden = true;
    main.inert = true;
    gate.hidden = false;
    status.textContent = text;
  };
  async function authFetch(url, options = {}) {
    const headers = new Headers(options.headers);
    headers.set('X-Telegram-Init-Data', initData());
    return originalFetch(url, { ...options, headers, cache: 'no-store' });
  }
  // The app may fetch only protected schedule data on this server.
  window.fetch = async (input, options) => {
    const url = new URL(input, location.href);
    if (url.origin !== location.origin) throw new Error('External data disabled');
    const response = await authFetch(url, options);
    if ([401, 403, 503].includes(response.status)) {
      hide(response.status === 403 ? 'Подпишись на канал и нажми «Проверить подписку».' :
        response.status === 401 ? 'Открой расписание заново из бота в Telegram.' : 'Не удалось проверить подписку. Попробуй ещё раз.');
    }
    return response;
  };
  async function check(manual = false) {
    if (checking) return;
    if (!initData()) { hide('Открой расписание через кнопку мини-приложения в боте Telegram.'); return; }
    checking = true;
    checkButton.disabled = true;
    checkButton.textContent = 'Проверяем…';
    if (manual) status.textContent = 'Проверяем подписку в Telegram…';
    try {
      const response = await authFetch('/api/access');
      if (!response.ok) {
        hide(response.status === 403 ? (manual ? 'Telegram пока не подтвердил подписку на @hermespunk. Открой канал, нажми «Подписаться», затем вернись сюда.' : 'Для просмотра расписания подпишись на @hermespunk.') :
          response.status === 401 ? 'Сессия истекла. Закрой и заново открой мини-приложение.' : 'Проверка временно недоступна. Попробуй ещё раз.');
        return;
      }
      gate.hidden = true;
      main.hidden = false;
      main.inert = false;
      if (!loaded) {
        loaded = true;
        const script = document.createElement('script');
        script.src = '/app.js';
        document.body.append(script);
      }
    } catch { hide('Нет связи с сервером. Проверь интернет и повтори.'); }
    finally { checking = false; checkButton.disabled = false; checkButton.textContent = 'Проверить подписку'; }
  }
  checkButton.onclick = () => check(true);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) hide('Проверяем подписку…');
    else check();
  });
  document.getElementById('telegram-sdk')?.addEventListener('load', () => {
    signalReady();
    if (!loaded) check();
  });
  signalReady();
  setInterval(check, 60000);
  check();
})();

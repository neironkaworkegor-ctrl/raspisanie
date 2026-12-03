'use strict';
const DAY_MS = 86400000;
const DEFAULT_GROUP = '3a651b16-3ac2-11f0-954a-00155d639805';
const DEFAULT_YEAR = '55df8c55-eac7-11ef-9549-00155d3a4704';
const SELECTION_KEY = 'ruc-selected-group-v2';
const CATALOG_KEY = 'ruc-group-catalog-v2';
const get = id => document.getElementById(id);
const iso = value => new Date(value).toISOString().slice(0, 10);
const format = (value, options) => new Date(value).toLocaleDateString('ru-RU', { ...options, timeZone: 'UTC' });
let selected = Date.parse(new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Moscow' }));
let fullWeek = false;
let schedule = null;
let catalog = null;
let groupId = DEFAULT_GROUP;
let yearId = DEFAULT_YEAR;
let loading = false;
let loadFailed = false;
let controller = null;
let requestVersion = 0;
let storageAvailable = true;

function readStored(key) {
    try { if (key.startsWith('ruc-schedule-') || key === CATALOG_KEY) return null; return JSON.parse(localStorage.getItem(key)); }
    catch { return null; }
}
function storeValue(key, value) {
    try { if (key.startsWith('ruc-schedule-') || key === CATALOG_KEY) return true; localStorage.setItem(key, JSON.stringify(value)); return true; }
    catch { return false; }
}
function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
}
function isCatalog(data) {
    return data?.schemaVersion === 1 && Array.isArray(data.years) && Array.isArray(data.groups) &&
        data.years.every(year => typeof year.id === 'string' && typeof year.name === 'string') &&
        data.groups.every(group => /^[a-f0-9-]{36}$/.test(group.id) &&
            typeof group.name === 'string' && data.years.some(year => year.id === group.yearId));
}
function isSchedule(data, id) {
    return data?.schemaVersion === 1 && data.groupId === id &&
        data.days && Object.keys(data.days).length > 0 &&
        Object.entries(data.days).every(([key, day]) =>
            /^\d{4}-\d{2}-\d{2}$/.test(key) && Number.isFinite(Date.parse(key)) &&
            day && Number.isFinite(Date.parse(day.checkedAt)) && Array.isArray(day.lessons) &&
            day.lessons.every(row => Number.isInteger(row.number) &&
                ['subject', 'teacher', 'room', 'type'].every(field => typeof row[field] === 'string')));
}
function scheduleKey(id) { return 'ruc-schedule-' + id; }
function currentGroup() { return catalog?.groups.find(group => group.id === groupId); }
function saveSelection() {
    if (!groupId) return;
    storageAvailable = storeValue(SELECTION_KEY, { groupId, yearId });
    get('preference-status').textContent = storageAvailable ? 'Группа сохранена на этом устройстве.' :
        'Браузер запретил сохранение. Группа будет выбрана только до закрытия страницы.';
}
function populateGroups() {
    const search = get('group-search').value.trim().toLocaleLowerCase('ru-RU');
    const groups = catalog.groups.filter(group => group.yearId === yearId).sort((a, b) => a.name.localeCompare(b.name, 'ru-RU'));
    // Keep the selected option visible when a search is active.
    const visible = groups.filter(group => group.id === groupId || group.name.toLocaleLowerCase('ru-RU').includes(search));
    const select = get('group');
    select.replaceChildren();
    const prompt = element('option', groups.length ? 'Выбери группу' : 'В этом наборе групп нет');
    prompt.value = '';
    select.append(prompt);
    for (const group of visible) {
        const option = element('option', group.name);
        option.value = group.id;
        select.append(option);
    }
    select.disabled = groups.length === 0;
    select.value = groupId || '';
    if (groups.length && !visible.length) {
        prompt.textContent = 'По этому запросу групп нет';
    }
}
function populateCatalog() {
    const years = get('year');
    years.replaceChildren();
    for (const year of [...catalog.years].reverse()) {
        const option = element('option', year.name.match(/\d{4}/)?.[0] || year.name);
        option.value = year.id;
        years.append(option);
    }
    if (!catalog.years.some(year => year.id === yearId)) yearId = catalog.years.at(-1)?.id || '';
    years.value = yearId;
    const group = catalog.groups.find(item => item.id === groupId && item.yearId === yearId);
    if (!group) groupId = '';
    populateGroups();
}
function lesson(row) {
    const article = element('article');
    const number = element('div', row.number || '—', 'number');
    number.append(element('small', row.unit || 'пара'));
    const content = element('div', undefined, 'lesson-content');
    content.append(element('h3', row.subject), element('div', row.teacher));
    const info = element('div', undefined, 'info');
    if (row.type) info.append(element('span', row.type, 'tag'));
    info.append(element('span', row.room));
    if (row.subgroup) info.append(element('span', 'Подгруппа ' + row.subgroup));
    content.append(info);
    const time = element('div', undefined, 'lesson-time');
    if (row.start && row.end) {
        time.setAttribute('aria-label', 'С ' + row.start + ' до ' + row.end + ' по московскому времени');
        time.append(element('time', row.start), element('span', undefined, 'time-divider'), element('time', row.end), element('span', 'МСК'));
    } else {
        time.append(element('span', 'ВРЕМЯ'), element('span', 'НЕ УКАЗАНО'));
    }
    article.append(number, content, time);
    return article;
}
function render() {
    const monday = selected - ((new Date(selected).getUTCDay() + 6) % 7) * DAY_MS;
    const nav = document.querySelector('nav');
    const body = get('schedule');
    nav.replaceChildren();
    body.replaceChildren();
    get('group-title').textContent = currentGroup()?.name || (groupId === DEFAULT_GROUP ? 'ЮР(ЮР)2-О/Бп/СР25' : 'Выбери свой год набора и группу');
    const dates = schedule ? Object.keys(schedule.days).sort() : [];
    for (let index = 0; index < 7; index++) {
        const day = monday + index * DAY_MS;
        const button = element('button', format(day, { weekday: 'short' }));
        button.append(element('b', new Date(day).getUTCDate()));
        button.setAttribute('aria-pressed', String(!fullWeek && day === selected));
        button.onclick = () => { selected = day; fullWeek = false; render(); };
        nav.append(button);
        if (!fullWeek && day !== selected) continue;
        body.append(element('h2', format(day, { weekday: 'long', day: 'numeric', month: 'long' })));
        const record = schedule?.days[iso(day)];
        if (record?.lessons.length) body.append(...record.lessons.map(lesson));
        else {
            const message = !groupId ? 'Выбери группу выше.' : record ? 'На сайте РУК занятия на этот день не указаны.' :
                loading ? 'Загружаем расписание…' : 'Данные на эту дату ещё не загружены. Проверь расписание РУК по ссылке ниже.';
            body.append(element('p', message));
        }
    }
    get('date').value = iso(selected);
    get('date-display').textContent = iso(selected).split('-').reverse().join('.');
    get('prev').disabled = !groupId || (dates.length > 0 && monday <= Date.parse(dates[0]));
    get('next').disabled = !groupId || (dates.length > 0 && monday + 7 * DAY_MS > Date.parse(dates.at(-1)));
    get('date').min = dates[0] || '';
    get('date').max = dates.at(-1) || '';
    get('all').setAttribute('aria-pressed', String(fullWeek));
    get('refresh').disabled = loading;
    const displayed = Object.entries(schedule?.days || {}).filter(([key]) =>
        fullWeek ? Date.parse(key) >= monday && Date.parse(key) < monday + 7 * DAY_MS : key === iso(selected));
    const oldest = displayed.length ? Math.min(...displayed.map(([, record]) => Date.parse(record.checkedAt))) : null;
    let status = oldest ? 'Проверено в РУК ' + new Date(oldest).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) + ' МСК' : 'Источник — расписание РУК';
    // Distant weeks are refreshed daily; near dates every 30 minutes.
    const near = Math.abs(selected - Date.parse(new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Moscow' }))) < 14 * DAY_MS;
    if (oldest && Date.now() - oldest > (near ? 2 : 26) * 60 * 60 * 1000) status += ' · данные могли устареть';
    if (loadFailed) status += ' · обновление недоступно';
    get('source').textContent = status;
}
async function loadSchedule() {
    const version = ++requestVersion;
    controller?.abort();
    if (!groupId) { loading = false; render(); return; }
    const requestedGroup = groupId;
    const requestController = new AbortController();
    controller = requestController;
    loading = true;
    render();
    const timer = setTimeout(() => requestController.abort(), 20000);
    try {
        const response = await fetch('/api/data/years/' + yearId + '.json', { cache: 'no-store', signal: requestController.signal });
        if (!response.ok) throw new Error('Schedule download failed');
        const bundle = await response.json();
        const data = bundle.groups?.[requestedGroup];
        if (!isSchedule(data, requestedGroup)) throw new Error('Invalid schedule');
        if (version !== requestVersion) return;
        schedule = data;
        loadFailed = false;
        storeValue(scheduleKey(requestedGroup), data);
    } catch {
        if (version === requestVersion) loadFailed = true;
    } finally {
        clearTimeout(timer);
        if (version === requestVersion) { loading = false; render(); }
    }
}
function selectGroup() {
    controller?.abort();
    ++requestVersion;
    const cached = readStored(scheduleKey(groupId));
    schedule = isSchedule(cached, groupId) ? cached : null;
    // Migrate the previous single-group browser cache without showing it for other groups.
    if (!schedule && groupId === DEFAULT_GROUP) {
        const legacy = readStored('ruc-schedule-v1');
        if (isSchedule(legacy, groupId)) schedule = legacy;
    }
    loadFailed = false;
    saveSelection();
    loadSchedule();
}
async function loadCatalog() {
    const catalogController = new AbortController();
    const timer = setTimeout(() => catalogController.abort(), 20000);
    try {
        const response = await fetch('/api/data/groups.json', { cache: 'no-store', signal: catalogController.signal });
        if (!response.ok) throw new Error('Catalog unavailable');
        const data = await response.json();
        if (!isCatalog(data)) throw new Error('Invalid catalog');
        catalog = data;
        storeValue(CATALOG_KEY, data);
    } catch {
        const cached = readStored(CATALOG_KEY);
        if (isCatalog(cached)) catalog = cached;
        else {
            get('preference-status').textContent = 'Не удалось загрузить список групп. Нажми «Обновить».';
            get('year').replaceChildren(element('option', 'Список недоступен'));
            get('group').replaceChildren(element('option', 'Список недоступен'));
            loadFailed = true;
            render();
            return;
        }
    }
    finally { clearTimeout(timer); }
    populateCatalog();
    selectGroup();
}
get('year').onchange = event => {
    yearId = event.target.value;
    groupId = '';
    schedule = null;
    loadFailed = false;
    get('group-search').value = '';
    populateGroups();
    get('preference-status').textContent = 'Выбери группу — она сохранится на этом устройстве.';
    loadSchedule();
};
get('group-search').oninput = () => { if (catalog) populateGroups(); };
get('group').onchange = event => { groupId = event.target.value; selectGroup(); };
get('date').onchange = event => {
    const value = Date.parse(event.target.value);
    if (Number.isFinite(value)) { selected = value; fullWeek = false; }
    render();
};
get('prev').onclick = () => { selected -= 7 * DAY_MS; render(); };
get('next').onclick = () => { selected += 7 * DAY_MS; render(); };
get('all').onclick = () => { fullWeek = !fullWeek; render(); };
get('refresh').onclick = () => catalog ? loadSchedule() : loadCatalog();
const saved = readStored(SELECTION_KEY);
if (saved && typeof saved.groupId === 'string' && typeof saved.yearId === 'string') {
    groupId = saved.groupId;
    yearId = saved.yearId;
}
render();
loadCatalog();
setInterval(() => { if (!document.hidden && catalog && !loading) loadSchedule(); }, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && catalog) loadSchedule(); });

// Presentation controls; the schedule and group caches remain compatible.
get('today').onclick = () => {
    selected = Date.parse(new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Moscow' }));
    fullWeek = false;
    render();
};
function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    get('theme').setAttribute('aria-label', theme === 'dark' ? 'Включить светлую тему' : 'Включить тёмную тему');
    document.querySelector('meta[name="theme-color"]').content = theme === 'dark' ? '#24242b' : '#f1f1f5';
}
const savedTheme = readStored('ruc-glass-theme');
applyTheme(savedTheme === 'dark' ? 'dark' : 'light');
get('theme').onclick = () => {
    const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    applyTheme(theme);
    storeValue('ruc-glass-theme', theme);
};

// Separate teacher view. Group selection and day navigation remain independent.
(() => {
    const key = 'ruc-selected-teacher-v1';
    const find = value => value.toLocaleLowerCase('ru-RU').replaceAll('ё', 'е').trim();
    const moscowToday = () => Date.parse(new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Moscow' }));
    const monday = day => day - ((new Date(day).getUTCDay() + 6) % 7) * DAY_MS;
    const minWeek = Date.UTC(2000, 0, 3);
    const maxWeek = Date.UTC(2099, 11, 28);
    let week = monday(moscowToday());
    let people = null;
    const savedTeacher = readStored(key);
    let active = typeof savedTeacher === 'string' ? savedTeacher : '';
    let catalogRequest = null, weekRequest = null;
    let open = false, renderedWeek = null, lastUpdated = 0;
    const choice = get('teacher-choice'), search = get('teacher-search'), status = get('teacher-picker-status');
    const body = get('teacher-schedule'), update = get('teacher-updated');
    const from = get('teacher-back'), to = get('teacher-next'), reload = get('teacher-refresh');
    function dates() {
        get('teacher-week').textContent = [week, week + 6 * DAY_MS].map(day =>
            format(day, { day: '2-digit', month: '2-digit', year: 'numeric' })).join(' – ');
        from.disabled = !active || week <= minWeek;
        to.disabled = !active || week >= maxWeek;
    }
    function options() {
        const query = find(search.value);
        const shown = people.filter(person => find(person.name).includes(query));
        const activePerson = people.find(person => person.id === active);
        const visible = activePerson && !shown.includes(activePerson) ? [activePerson, ...shown] : shown;
        const prompt = element('option', shown.length ? 'Выбери преподавателя' : 'Ничего не найдено');
        prompt.value = '';
        choice.replaceChildren(prompt, ...visible.map(person => {
            const option = element('option', person.name);
            option.value = person.id;
            return option;
        }));
        choice.value = active;
        choice.disabled = visible.length === 0;
        status.textContent = query && !shown.length ? 'Нет совпадений по этой фамилии.' : '';
    }
    async function getJSON(path, signal) {
        const response = await fetch('/api/data/' + path, { signal });
        if (!response.ok) throw new Error('РУК недоступен');
        return response.json();
    }
    function message(text) {
        body.replaceChildren(element('p', text));
    }
    function draw(data) {
        body.replaceChildren();
        const tz = { timeZone: 'Europe/Moscow', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' };
        update.textContent = 'Проверено ' + new Date(data.checkedAt).toLocaleString('ru-RU', tz) + ' МСК';
        let hasLessons = false;
        for (const [day, lessons] of Object.entries(data.days)) {
            if (!lessons.length) continue;
            hasLessons = true;
            body.append(element('h2', format(Date.parse(day), { weekday: 'long', day: 'numeric', month: 'long' })));
            const merged = new Map();
            for (const row of lessons) {
                const session = JSON.stringify([row.number, row.unit, row.start, row.end, row.subject, row.room, row.type]);
                const existing = merged.get(session);
                const label = [row.group, row.subgroup ? 'подгруппа ' + row.subgroup : ''].filter(Boolean).join(', ');
                if (!existing) merged.set(session, { ...row, labels: new Set(label ? [label] : []) });
                else if (label) existing.labels.add(label);
            }
            for (const row of merged.values()) body.append(lesson({ ...row, subgroup: '',
                room: row.room || 'Аудитория не указана', teacher: [...row.labels].join(' · ') || 'Группа не указана' }));
        }
        if (!hasLessons) message('На эту неделю на сайте РУК занятий нет.');
    }
    async function loadWeek(force = false) {
        weekRequest?.abort();
        weekRequest = null;
        const person = people?.find(item => item.id === active);
        get('teacher-title').textContent = person?.name || 'Выбери преподавателя';
        dates();
        if (!person) {
            reload.disabled = !people || !!catalogRequest;
            update.textContent = '';
            message('Выбери преподавателя, чтобы открыть его расписание.');
            return;
        }
        const target = iso(week);
        const previous = renderedWeek?.teacherId === person.id && renderedWeek?.week === target ? renderedWeek : null;
        if (!previous) { message('Загружаем расписание…'); update.textContent = ''; }
        const request = new AbortController();
        weekRequest = request;
        reload.disabled = true;
        const timeout = setTimeout(() => request.abort(), 15000);
        try {
            const data = await getJSON('teachers/' + person.id + '/' + target + (force ? '?refresh=1' : ''), request.signal);
            if (weekRequest !== request) return;
            if (data.teacherId !== person.id || data.week !== target || !data.days ||
                !Number.isFinite(Date.parse(data.checkedAt))) throw new Error('Неверные данные РУК');
            draw(data);
            renderedWeek = data;
            lastUpdated = Date.now();
        } catch {
            if (weekRequest !== request) return;
            if (previous) update.textContent = 'Не удалось обновить. Показаны предыдущие данные.';
            else message('Не удалось загрузить расписание. Нажми «Обновить».');
        } finally {
            clearTimeout(timeout);
            if (weekRequest === request) { weekRequest = null; reload.disabled = false; }
        }
    }
    async function loadPeople() {
        if (catalogRequest) return;
        const request = new AbortController();
        catalogRequest = request;
        reload.disabled = true;
        status.textContent = 'Загружаем список…';
        const timeout = setTimeout(() => request.abort(), 15000);
        try {
            const data = await getJSON('teachers', request.signal);
            if (!Array.isArray(data.teachers) || !data.teachers.length) throw new Error('Список пуст');
            people = data.teachers;
            if (!people.some(person => person.id === active)) active = '';
            options();
            catalogRequest = null;
            if (open) loadWeek();
        } catch {
            status.textContent = 'Не удалось загрузить список. Нажми «Обновить».';
            reload.disabled = false;
        } finally { clearTimeout(timeout); catalogRequest = null; }
    }
    function switchView(show) {
        if (open === show) return;
        open = show;
        get('students-view').hidden = show;
        get('students-footer').hidden = show;
        get('teachers-view').hidden = !show;
        get('show-students').setAttribute('aria-pressed', String(!show));
        get('show-teachers').setAttribute('aria-pressed', String(show));
        if (show) {
            if (!people) loadPeople();
            else loadWeek();
        } else {
            weekRequest?.abort();
            weekRequest = null;
        }
    }
    get('show-students').onclick = () => switchView(false);
    get('show-teachers').onclick = () => switchView(true);
    search.oninput = () => people && options();
    choice.onchange = () => {
        active = choice.value;
        storeValue(key, active);
        loadWeek();
    };
    from.onclick = () => { week -= 7 * DAY_MS; loadWeek(); };
    to.onclick = () => { week += 7 * DAY_MS; loadWeek(); };
    get('teacher-now').onclick = () => { week = monday(moscowToday()); loadWeek(); };
    reload.onclick = () => people ? loadWeek(true) : loadPeople();
    setInterval(() => {
        if (open && active && !document.hidden && !weekRequest && Date.now() - lastUpdated >= 120000) loadWeek();
    }, 120000);
    dates();
})();

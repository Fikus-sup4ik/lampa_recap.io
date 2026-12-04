/*!
 * LAMPA RECAP 1.0.0 — анімовані підсумки року перегляду для Lampa
 * Встановлення: Налаштування → Розширення → Додати плагін → URL цього файлу
 */
(function () {
    'use strict';
    if (window.lampa_recap_plugin) return;
    window.lampa_recap_plugin = true;

/* ---- 01_core.js ---- */
/* ========================================================================
 * 01_core — константи, утиліти, сховище, мережа, кеш TMDB
 * Усі виклики Lampa звірені з yumata/lampa-source (src/app.js експортує
 * Storage, Utils, Favorite, Timeline, Player, PlayerVideo, TMDB, Api,
 * Reguest, Controller, Activity, SettingsApi, Noty, Platform, Listener).
 * ===================================================================== */

var VERSION = '1.1.0';

/* Файл вважається переглянутим, якщо позиція >= 85% тривалості
 * (титри часто пропускають, а автоперехід на наступну серію відбувається до 100%). */
var DONE = 85;
/* Довгі титри: фільм від 50 хв, до кінця лишилося не більше 10 хв і переглянуто >= 75% —
 * це перегляд до титрів, він теж зараховується як повний. */
var CREDITS_SEC = 600;
var CREDITS_MIN_DUR = 3000;
var CREDITS_MIN_PCT = 75;

/* Чи переглянуто файл до кінця за записом прогресу {percent, time, duration} */
function isDone(r) {
    if (!r) return false;
    var p = +r.percent || 0;
    if (p >= DONE) return true;
    var dur = +r.duration || 0, pos = +r.time || 0;
    if (!pos && dur && p) pos = dur * p / 100;
    return dur >= CREDITS_MIN_DUR && p >= CREDITS_MIN_PCT && dur - pos <= CREDITS_SEC;
}
/* Відео коротші за 4 хв (трейлери, тизери) не рахуються ні в час, ні в перегляди. */
var MIN_DUR = 240;
/* Скільки тайтлів максимум догружати з TMDB (актори/жанри/сезони). */
var MAX_ENRICH = 90;
var CONC = 4;

var CACHE_KEY = 'lampa_recap_tmdb';
var CACHE_MAX = 400;
var CACHE_TTL = 1000 * 60 * 60 * 24 * 30;
var JOURNAL_BASE = 'lampa_recap_journal';
var SETTING_TRACK = 'lampa_recap_track';
var SETTING_QUALITY = 'lampa_recap_quality';

var WEEKDAYS = ['неділя', 'понеділок', 'вівторок', 'середа', 'четвер', 'пʼятниця', 'субота'];
var WEEKDAYS_ACC = ['неділю', 'понеділок', 'вівторок', 'середу', 'четвер', 'пʼятницю', 'суботу'];
var WEEKDAYS_SHORT = ['Нд', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
var MONTHS_GEN = ['січня', 'лютого', 'березня', 'квітня', 'травня', 'червня', 'липня', 'серпня', 'вересня', 'жовтня', 'листопада', 'грудня'];

function noop() {}

function extend(a, b) {
    for (var k in b) if (Object.prototype.hasOwnProperty.call(b, k)) a[k] = b[k];
    return a;
}

function plural(n, one, few, many) {
    n = Math.abs(Math.floor(n));
    var n10 = n % 10, n100 = n % 100;
    if (n10 === 1 && n100 !== 11) return one;
    if (n10 >= 2 && n10 <= 4 && (n100 < 10 || n100 >= 20)) return few;
    return many;
}

function fmtNum(n) {
    n = Math.round(n);
    var s = String(Math.abs(n)), out = '';
    while (s.length > 3) {
        out = ' ' + s.slice(-3) + out;
        s = s.slice(0, -3);
    }
    return (n < 0 ? '-' : '') + s + out;
}

function esc(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function pad2(n) { return (n < 10 ? '0' : '') + n; }

function dayKey(d) {
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

function parseDay(k) {
    var p = String(k).split('-');
    return new Date(+p[0], +p[1] - 1, +p[2]);
}

function hm(sec) {
    sec = Math.max(0, Math.round(sec || 0));
    return { h: Math.floor(sec / 3600), m: Math.floor((sec % 3600) / 60) };
}

function hmText(sec) {
    var t = hm(sec);
    if (!t.h) return t.m + ' хв';
    return fmtNum(t.h) + ' год' + (t.m ? ' ' + t.m + ' хв' : '');
}

function now() { return new Date().getTime(); }

function shuffle(arr, seed) {
    var a = arr.slice(), s = seed || 7;
    for (var i = a.length - 1; i > 0; i--) {
        s = (s * 9301 + 49297) % 233280;
        var j = Math.floor((s / 233280) * (i + 1));
        var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
}

function uniq(arr) {
    var seen = {}, out = [];
    for (var i = 0; i < arr.length; i++) {
        var v = arr[i];
        if (v && !seen[v]) { seen[v] = 1; out.push(v); }
    }
    return out;
}

/* ---------- Lampa wrappers (кожен виклик захищений) ---------- */

function lampa() { return window.Lampa || {}; }

function sget(name, def) {
    try {
        var v = lampa().Storage.get(name, def);
        if (v === null || v === undefined || v === '') return def;
        if (typeof def === 'object' && typeof v !== 'object') return def;
        return v;
    } catch (e) {
        return def;
    }
}

function sset(name, val) {
    try {
        lampa().Storage.set(name, val);
        return true;
    } catch (e) {
        try { console.log('LampaRecap', 'storage error', e); } catch (e2) {}
        return false;
    }
}

function sfield(name) {
    try { return lampa().Storage.field(name); } catch (e) { return undefined; }
}

function noty(text) {
    try { lampa().Noty.show(text); } catch (e) {}
}

/* Той самий алгоритм, що Lampa.Utils.hash (src/utils/utils.js) — фолбек лише для тестів. */
function hashStr(input) {
    try {
        if (lampa().Utils && lampa().Utils.hash) return String(lampa().Utils.hash(input));
    } catch (e) {}
    var str = (input || '') + '', h = 0;
    if (!str.length) return '0';
    for (var i = 0; i < str.length; i++) {
        h = ((h << 5) - h) + str.charCodeAt(i);
        h = h & h;
    }
    return String(Math.abs(h));
}

/* Ім'я файлу прогресу: 'file_view' або 'file_view_<profile>' (Timeline.filename). */
function timelineFile() {
    try {
        if (lampa().Timeline && lampa().Timeline.filename) return lampa().Timeline.filename();
    } catch (e) {}
    return 'file_view';
}

function profileSuffix() {
    var f = timelineFile();
    return f.indexOf('file_view') === 0 ? f.slice('file_view'.length) : '';
}

function journalName() { return JOURNAL_BASE + profileSuffix(); }

/* ---------- Картки ---------- */

function cardType(c) {
    if (!c) return 'movie';
    if (c.media_type === 'tv') return 'tv';
    if (c.media_type === 'movie') return 'movie';
    return (c.original_name || c.first_air_date || c.number_of_seasons) ? 'tv' : 'movie';
}

/* Ключ у форматі Timeline.link(): movie_123 / tv_456 / <source>_movie_789 */
function cardKey(c) {
    if (!c || !c.id) return '';
    var src = String(c.source || 'tmdb');
    var k = cardType(c) + '_' + c.id;
    if (src !== 'tmdb' && src !== 'cub') k = src + '_' + k;
    return k.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 64);
}

function parseKey(k) {
    var m = /^(?:([a-z0-9]+)_)?(movie|tv)_(\d+)$/.exec(String(k || ''));
    if (!m) return null;
    return { source: m[1] || 'tmdb', type: m[2], id: +m[3], tmdb: !m[1] };
}

var SNAP_FIELDS = ['id', 'title', 'name', 'original_title', 'original_name', 'poster_path', 'backdrop_path',
    'genre_ids', 'vote_average', 'release_date', 'first_air_date', 'number_of_seasons', 'source', 'media_type'];

function snap(c) {
    var o = {};
    if (!c) return o;
    for (var i = 0; i < SNAP_FIELDS.length; i++) {
        var f = SNAP_FIELDS[i];
        if (c[f] !== undefined && c[f] !== null && c[f] !== '') o[f] = c[f];
    }
    if (!o.poster_path && c.img && typeof c.img === 'string') o.img = c.img;
    return o;
}

function cardTitle(c) {
    if (!c) return '';
    return c.title || c.name || c.original_title || c.original_name || '';
}

function cardYear(c) {
    var d = (c && (c.release_date || c.first_air_date)) || '';
    return d ? String(d).slice(0, 4) : '';
}

function img(path, size) {
    if (!path) return '';
    if (/^https?:\/\//.test(path)) return path;
    try {
        if (lampa().Api && lampa().Api.img) {
            var u = lampa().Api.img(path, size);
            if (u) return u;
        }
    } catch (e) {}
    return 'https://image.tmdb.org/t/p/' + size + path;
}

function posterOf(c, size) {
    if (!c) return '';
    if (c.poster_path) return img(c.poster_path, size || 'w342');
    return c.img || '';
}

/* ---------- Мережа ---------- */

function Net() {
    this.r = null;
    this.alive = true;
    this.xhrs = [];
    try {
        if (lampa().Reguest) {
            this.r = new (lampa().Reguest)();
            if (this.r.timeout) this.r.timeout(12000);
        }
    } catch (e) { this.r = null; }
}

Net.prototype.get = function (url, ok, fail) {
    var self = this, done = false;
    function fin(cb, a) {
        if (done || !self.alive) return;
        done = true;
        cb(a);
    }
    if (this.r && this.r.silent) {
        this.r.silent(url, function (j) { fin(ok, j); }, function (a) { fin(fail, a); });
        return;
    }
    try {
        var x = new XMLHttpRequest();
        this.xhrs.push(x);
        x.open('GET', url, true);
        x.timeout = 12000;
        x.onload = function () {
            if (x.status >= 200 && x.status < 300) {
                try { fin(ok, JSON.parse(x.responseText)); } catch (e) { fin(fail, e); }
            } else fin(fail, x.status);
        };
        x.onerror = x.ontimeout = function () { fin(fail, 'net'); };
        x.send();
    } catch (e) {
        fin(fail, e);
    }
};

Net.prototype.clear = function () {
    this.alive = false;
    try { if (this.r && this.r.clear) this.r.clear(); } catch (e) {}
    for (var i = 0; i < this.xhrs.length; i++) {
        try { this.xhrs[i].abort(); } catch (e) {}
    }
    this.xhrs = [];
};

function tmdbLang() {
    /* інтерфейс плагіна український; назви жанрів просимо українською */
    return 'uk';
}

function tmdbUrl(path, query) {
    var q = 'api_key=' + tmdbKey() + '&language=' + tmdbLang() + (query ? '&' + query : '');
    var u = path + (path.indexOf('?') >= 0 ? '&' : '?') + q;
    try {
        if (lampa().TMDB && lampa().TMDB.api) return lampa().TMDB.api(u);
    } catch (e) {}
    return 'https://api.themoviedb.org/3/' + u;
}

function tmdbKey() {
    try {
        if (lampa().TMDB && lampa().TMDB.key) return lampa().TMDB.key();
    } catch (e) {}
    return '4ef0d7355d9ffb5151e987764708ce96';
}

/* ---------- Кеш TMDB (компактний, з TTL та обмеженням розміру) ---------- */

var Cache = {
    data: null,
    dirty: false,
    load: function () {
        if (this.data) return this.data;
        var d = sget(CACHE_KEY, {});
        if (!d || typeof d !== 'object' || d.v !== 1 || !d.items) d = { v: 1, items: {} };
        this.data = d;
        return d;
    },
    get: function (key) {
        var d = this.load(), it = d.items[key];
        if (!it) return null;
        if (now() - (it.ts || 0) > CACHE_TTL) return null;
        return it.d;
    },
    put: function (key, val) {
        var d = this.load();
        d.items[key] = { ts: now(), d: val };
        this.dirty = true;
    },
    save: function () {
        if (!this.dirty || !this.data) return;
        var items = this.data.items, keys = [];
        for (var k in items) keys.push(k);
        if (keys.length > CACHE_MAX) {
            keys.sort(function (a, b) { return items[a].ts - items[b].ts; });
            for (var i = 0; i < keys.length - CACHE_MAX; i++) delete items[keys[i]];
        }
        if (!sset(CACHE_KEY, this.data)) {
            /* переповнення localStorage — скидаємо кеш, він не критичний */
            this.data = { v: 1, items: {} };
            sset(CACHE_KEY, this.data);
        }
        this.dirty = false;
    },
    clear: function () {
        this.data = { v: 1, items: {} };
        sset(CACHE_KEY, this.data);
    }
};

/* Стискаємо відповідь TMDB до потрібного мінімуму */
function compactDetails(type, j) {
    var d = {
        t: j.title || j.name || '',
        ot: j.original_title || j.original_name || '',
        p: j.poster_path || '',
        b: j.backdrop_path || '',
        v: j.vote_average || 0,
        y: (j.release_date || j.first_air_date || '').slice(0, 4),
        g: [],
        c: [],
        s: []
    };
    var i;
    if (j.genres) for (i = 0; i < j.genres.length; i++) d.g.push([j.genres[i].id, j.genres[i].name]);
    var cast = [];
    if (type === 'tv' && j.aggregate_credits && j.aggregate_credits.cast) cast = j.aggregate_credits.cast;
    else if (j.credits && j.credits.cast) cast = j.credits.cast;
    cast = cast.slice().sort(function (a, b) { return (a.order || 0) - (b.order || 0); }).slice(0, 12);
    for (i = 0; i < cast.length; i++) {
        if (cast[i].known_for_department && cast[i].known_for_department !== 'Acting') continue;
        d.c.push([cast[i].id, cast[i].name, cast[i].profile_path || '']);
    }
    if (type === 'tv' && j.seasons) {
        for (i = 0; i < j.seasons.length; i++) {
            var s = j.seasons[i];
            if (s.season_number > 0) d.s.push([s.season_number, s.episode_count || 0]);
        }
    }
    return d;
}

function fetchDetails(net, key, cb) {
    var cached = Cache.get(key);
    if (cached) return cb(cached);
    var pk = parseKey(key);
    if (!pk || !pk.tmdb) return cb(null);
    var path = pk.type + '/' + pk.id;
    var url = tmdbUrl(path, 'append_to_response=' + (pk.type === 'tv' ? 'aggregate_credits' : 'credits'));
    net.get(url, function (j) {
        if (!j || !j.id) return cb(null);
        var d = compactDetails(pk.type, j);
        Cache.put(key, d);
        cb(d);
    }, function () { cb(null); });
}

/* Паралельна черга з обмеженням одночасних запитів */
function runQueue(list, worker, conc, onProgress, onDone) {
    var i = 0, active = 0, finished = 0, total = list.length, stopped = false;
    if (!total) return onDone(), { stop: noop };
    function next() {
        if (stopped) return;
        while (active < conc && i < total) {
            (function (item) {
                active++;
                worker(item, function () {
                    active--;
                    finished++;
                    if (stopped) return;
                    if (onProgress) onProgress(finished, total);
                    if (finished === total) onDone();
                    else next();
                });
            })(list[i++]);
        }
    }
    next();
    return { stop: function () { stopped = true; } };
}

/* ---- 02_tracker.js ---- */
/* ========================================================================
 * 02_tracker — власний журнал переглядів.
 *
 * Lampa зберігає лише прогрес файлу (Timeline: percent/time/duration/updated),
 * але не фактичний час відтворення, не години доби і не повторні перегляди.
 * Тому плагін рахує їх сам, з моменту встановлення:
 *   - Player.listener 'start'   → початок сесії (дані з Player.play(data))
 *   - PlayerVideo.listener 'timeupdate' {current,duration} → реальний приріст часу
 *     (той самий фільтр 0 < Δ < 3 с, що використовує сама Lampa у player.js,
 *      тож перемотування і пауза не збільшують час)
 *   - PlayerVideo 'ended' / позиція >= DONE% → завершений перегляд
 *   - Player 'destroy' / 'external' → кінець сесії
 * Зовнішні плеєри (Player 'external') не дають подій часу — їх не враховуємо.
 * ===================================================================== */

var Journal = {
    data: null,
    name: '',
    timer: null,
    dirty: false,

    load: function () {
        var name = journalName();
        if (this.data && this.name === name) return this.data;
        this.name = name;
        var d = sget(name, {});
        if (!d || typeof d !== 'object' || d.v !== 1 || !d.years) d = { v: 1, since: 0, years: {} };
        this.data = d;
        return d;
    },

    year: function (y) {
        var d = this.load();
        var Y = d.years[y];
        if (!Y) {
            Y = d.years[y] = { days: {}, hours: [], items: {} };
            for (var i = 0; i < 24; i++) Y.hours.push(0);
        }
        return Y;
    },

    touch: function () {
        var self = this;
        this.dirty = true;
        if (this.timer) return;
        this.timer = setTimeout(function () {
            self.timer = null;
            self.flush();
        }, 20000);
    },

    flush: function () {
        if (this.timer) { clearTimeout(this.timer); this.timer = null; }
        if (!this.dirty || !this.data) return;
        this.dirty = false;
        sset(this.name, this.data);
    },

    clear: function () {
        this.data = { v: 1, since: 0, years: {} };
        this.name = journalName();
        sset(this.name, this.data);
    }
};

var Tracker = {
    ses: null,
    installed: false,

    enabled: function () {
        var v = sfield(SETTING_TRACK);
        if (v === undefined || v === null) v = sget(SETTING_TRACK, true);
        return v !== false && v !== 'false';
    },

    findCard: function (data) {
        var c = null;
        try {
            c = data && (data.card || data.movie);
            if (!c && lampa().Activity && lampa().Activity.active) {
                var a = lampa().Activity.active() || {};
                c = a.card || a.movie || (a.object && (a.object.card || a.object.movie)) || null;
            }
        } catch (e) {}
        return c && c.id ? c : null;
    },

    isTrailer: function (data) {
        var u = data && typeof data.url === 'string' ? data.url : '';
        return !!(data && (data.trailer || data.youtube || /youtube\.com|youtu\.be/i.test(u)));
    },

    start: function (data) {
        this.end();
        if (!this.enabled() || !data || data.iptv || this.isTrailer(data)) return;

        var tl = data.timeline && typeof data.timeline === 'object' ? data.timeline : null;
        var card = this.findCard(data);
        var key = card ? cardKey(card) : '';

        /* Якщо таймлайн уже прив'язаний до картки (Timeline.link) — це надійніше джерело */
        if (tl && tl.card) {
            if (key && key !== String(tl.card)) card = null;
            key = String(tl.card);
        }
        if (!key) return; /* невідомо, що саме дивляться (IPTV, прямі посилання) — не рахуємо */

        var hash = tl && tl.hash ? String(tl.hash) : 'u' + hashStr(String(data.url || data.title || ''));
        this.ses = {
            key: key,
            hash: hash,
            card: card ? snap(card) : null,
            title: data.title || '',
            s: tl && tl.season !== undefined ? tl.season : undefined,
            e: tl && tl.episode !== undefined ? tl.episode : undefined,
            was: isDone(tl),
            last: -1,
            dur: 0,
            done: false,
            item: null,
            file: null
        };
    },

    ensure: function () {
        var s = this.ses, t = new Date(), Y = Journal.year(t.getFullYear());
        var J = Journal.load();
        if (!J.since) J.since = t.getTime();
        var it = Y.items[s.key];
        if (!it) {
            it = Y.items[s.key] = { sec: 0, done: 0, first: t.getTime(), last: t.getTime(), files: {} };
        }
        if (s.card && (!it.card || !it.card.poster_path)) it.card = s.card;
        if (!it.card && s.title) it.title = s.title;
        var f = it.files[s.hash];
        if (!f) f = it.files[s.hash] = { sec: 0, done: 0 };
        if (s.s !== undefined) f.s = s.s;
        if (s.e !== undefined) f.e = s.e;
        if (s.was) f.was = 1;
        return { Y: Y, it: it, f: f, t: t };
    },

    time: function (e) {
        var s = this.ses;
        if (!s || !e) return;
        var cur = +e.current, dur = +e.duration;
        if (isNaN(cur)) return;
        if (dur > 0 && isFinite(dur)) s.dur = dur;
        if (s.last >= 0) {
            var d = cur - s.last;
            var shortVideo = s.dur > 0 && s.dur < MIN_DUR;
            if (d > 0 && d < 3 && !shortVideo) {
                var r = this.ensure();
                r.Y.days[dayKey(r.t)] = (r.Y.days[dayKey(r.t)] || 0) + d;
                r.Y.hours[r.t.getHours()] = (r.Y.hours[r.t.getHours()] || 0) + d;
                r.it.sec += d;
                r.it.last = r.t.getTime();
                r.f.sec += d;
                Journal.touch();
            }
        }
        s.last = cur;
        if (!s.done && s.dur >= MIN_DUR && isDone({ percent: (cur / s.dur) * 100, time: cur, duration: s.dur })) this.complete();
    },

    complete: function () {
        var s = this.ses;
        if (!s || s.done || !(s.dur >= MIN_DUR)) return;
        s.done = true;
        var r = this.ensure();
        r.f.done = (r.f.done || 0) + 1;
        r.f.lastDone = r.t.getTime();
        r.it.done = (r.it.done || 0) + 1;
        r.it.last = r.t.getTime();
        Journal.touch();
        Journal.flush();
    },

    end: function () {
        if (this.ses) Journal.flush();
        this.ses = null;
    },

    install: function () {
        if (this.installed) return;
        var L = lampa(), self = this;
        try {
            if (L.Player && L.Player.listener) {
                L.Player.listener.follow('start', function (data) { self.start(data); });
                L.Player.listener.follow('destroy', function () { self.end(); });
                L.Player.listener.follow('external', function () { self.end(); });
            }
            if (L.PlayerVideo && L.PlayerVideo.listener) {
                L.PlayerVideo.listener.follow('timeupdate', function (e) { self.time(e); });
                L.PlayerVideo.listener.follow('ended', function () { self.complete(); });
                L.PlayerVideo.listener.follow('pause', function () { Journal.flush(); });
            }
            this.installed = true;
        } catch (e) {
            try { console.log('LampaRecap', 'tracker install failed', e); } catch (e2) {}
        }
        /* збереження при закритті вкладки / застосунку */
        try {
            window.addEventListener('beforeunload', function () { Journal.flush(); });
            document.addEventListener('visibilitychange', function () { if (document.hidden) Journal.flush(); });
        } catch (e) {}
    }
};

/* ---- 03_stats.js ---- */
/* ========================================================================
 * 03_stats — збір і обчислення статистики.
 *
 * Джерела (усі реальні, нічого не вигадується):
 *  1. Timeline (localStorage 'file_view[_profile]'): для кожного файлу
 *     {percent, time, duration, updated, [card, season, episode]}.
 *     updated — мітка часу останньої зміни прогресу (є в Lampa 3.x),
 *     card — ключ картки з Timeline.link() (новіші версії Lampa).
 *  2. Favorite.get({type:'history'|...}) — картки з метаданими
 *     (назви, постер, genre_ids). Потрібні, щоб зіставити старі записи
 *     Timeline без прив'язки: хеш рахується так само, як у Lampa
 *     (Utils.hash(original_title) для фільмів,
 *      Utils.hash([s, s>10?':':'', e, original_name].join('')) для серій).
 *  3. Журнал плагіна (02_tracker) — точний час, години, дні, повтори.
 *  4. TMDB — жанри, акторський склад, сезони.
 * ===================================================================== */

var FAV_TYPES = ['history', 'viewed', 'continued', 'thrown', 'look', 'like', 'book', 'wath', 'scheduled'];

/* Картки з усіх доступних джерел. При синхронізації CUB Favorite.get() віддає
 * закладки акаунта, а локальний Storage 'favorite' може містити історію, накопичену
 * на цьому пристрої до входу в акаунт, — беремо обидва. history — ключі тайтлів,
 * які Lampa додала в «Історію» (це відбувається при ЗАПУСКУ відтворення). */
function gatherCards() {
    var cards = {}, history = [], seenH = {};
    function add(c, isHistory) {
        if (!c || !c.id) return;
        var k = cardKey(c);
        if (!k) return;
        if (!cards[k]) cards[k] = snap(c);
        else if (!cards[k].poster_path && c.poster_path) cards[k] = snap(c);
        if (isHistory && !seenH[k]) { seenH[k] = 1; history.push(k); }
    }
    var i, j, list;
    var F = lampa().Favorite;
    if (F && F.get) {
        for (i = 0; i < FAV_TYPES.length; i++) {
            list = [];
            try { list = F.get({ type: FAV_TYPES[i] }) || []; } catch (e) { list = []; }
            for (j = 0; j < list.length; j++) add(list[j], FAV_TYPES[i] === 'history');
        }
    }
    /* локальна історія (працює і коли увімкнено акаунт CUB) */
    var local = sget('favorite', {});
    if (local && typeof local === 'object' && local.card && local.card.length) {
        var byId = {};
        for (j = 0; j < local.card.length; j++) if (local.card[j] && local.card[j].id) byId[local.card[j].id] = local.card[j];
        var hist = local.history || [];
        for (j = 0; j < hist.length; j++) if (byId[hist[j]]) add(byId[hist[j]], true);
        for (j = 0; j < local.card.length; j++) add(local.card[j], false);
    }
    /* усі закладки акаунта (метадані для зіставлення) */
    try {
        var A = lampa().Account;
        if (A && A.Bookmarks && A.Bookmarks.all) {
            list = A.Bookmarks.all() || [];
            for (j = 0; j < list.length; j++) add(list[j], false);
        }
    } catch (e) {}
    return { cards: cards, history: history };
}

/* ---------- Історія переглядів CUB ----------
 * Коли увімкнено синхронізацію CUB, екран «Історія» в Lampa показує серверну історію
 * переглядів: Account.Api.watchHistory({page, group}) → {results:[card + card.watch_history],
 * total_pages}. З group:'day' кожен запис — це картка за один день: watched_at (час),
 * views (переглядів за день), episodes ([{season, episode}] за день).
 * Саме ці дані бачить користувач в «Історії», тож Recap бере їх як основне джерело. */
var CUB_MAX_PAGES = 150;
var CUB_TTL = 1000 * 60 * 3;

function toMs(v) {
    if (v === undefined || v === null || v === '') return 0;
    var n = +v;
    if (!isNaN(n)) return n > 0 && n < 100000000000 ? n * 1000 : (n > 0 ? n : 0);
    var t = Date.parse(String(v));
    return isNaN(t) ? 0 : t;
}

function cubRecord(card) {
    var w = card && card.watch_history;
    if (!w) return null;
    var key = parseKey(w.card_id) ? String(w.card_id) : cardKey(card);
    var pk = parseKey(key);
    if (!pk) return null;
    var c = snap(card);
    if (!c.media_type) c.media_type = pk.type;
    var t = toMs(w.watched_at);
    var eps = [], seen = {}, list = w.episodes || [], i;
    for (i = 0; i < list.length; i++) {
        var s = +(list[i] && list[i].season), e = +(list[i] && list[i].episode);
        if (s > 0 && e > 0 && !seen[s + ':' + e]) { seen[s + ':' + e] = 1; eps.push(s + ':' + e); }
    }
    if (!eps.length && +w.season > 0 && +w.episode > 0) eps.push(+w.season + ':' + +w.episode);
    return { k: key, c: c, t: t, f: toMs(w.first_at) || t, v: Math.max(1, +w.views || 1), eps: eps };
}

var Cub = {
    data: null,
    time: 0,
    api: function () {
        try {
            var A = lampa().Account;
            if (A && A.Api && A.Api.watchHistory && A.Permit && A.Permit.sync) return A.Api;
        } catch (e) {}
        return null;
    },
    /* progress(n, total); cb(records|null). Повертає {stop} */
    load: function (progress, cb) {
        var self = this, api = this.api();
        if (!api) { this.data = null; cb(null); return { stop: noop }; }
        if (this.data && now() - this.time < CUB_TTL) { cb(this.data); return { stop: noop }; }
        var out = [], done = false, queue = null, timer;
        function finish(ok) {
            if (done) return;
            done = true;
            clearTimeout(timer);
            if (ok || out.length) { self.data = out; self.time = now(); }
            cb(self.data);
        }
        function take(d) {
            var r = (d && d.results) || [];
            for (var i = 0; i < r.length; i++) {
                var rec = null;
                try { rec = cubRecord(r[i]); } catch (e) {}
                if (rec) out.push(rec);
            }
        }
        function page(n, ok, fail) {
            try { api.watchHistory({ page: n, group: 'day' }, function (d) { if (!done) ok(d || {}); }, function () { if (!done) fail(); }); }
            catch (e) { fail(); }
        }
        timer = setTimeout(function () { finish(true); }, 30000);
        page(1, function (d) {
            take(d);
            var total = Math.min(+d.total_pages || 1, CUB_MAX_PAGES), pages = [];
            for (var p = 2; p <= total; p++) pages.push(p);
            if (!pages.length) return finish(true);
            if (progress) progress(1, total);
            queue = runQueue(pages, function (p, next) {
                page(p, function (dd) { take(dd); next(); }, next);
            }, CONC, function (n) {
                if (progress && !done) progress(n + 1, total);
            }, function () { finish(true); });
        }, function () { finish(false); });
        return {
            stop: function () {
                done = true;
                clearTimeout(timer);
                if (queue) queue.stop();
            }
        };
    }
};

function gather() {
    Journal.flush();
    var raw = sget(timelineFile(), {});
    if (!raw || typeof raw !== 'object') raw = {};
    var g = gatherCards();
    var cub = Cub.api() ? Cub.data : null;
    if (cub) {
        for (var i = 0; i < cub.length; i++) {
            var c = g.cards[cub[i].k];
            if (!c || (!c.poster_path && cub[i].c.poster_path)) g.cards[cub[i].k] = cub[i].c;
        }
    }
    return {
        cards: g.cards,
        history: g.history,
        cub: cub,
        raw: raw,
        journal: Journal.load(),
        details: {}
    };
}

function roadOf(v) {
    if (typeof v === 'number') return { percent: v, time: 0, duration: 0, updated: 0 };
    if (!v || typeof v !== 'object') return null;
    return v;
}

/* Зіставлення записів Timeline без прив'язки до картки */
function buildMap(ctx) {
    var unlinked = {}, count = 0, h;
    for (h in ctx.raw) {
        var r = roadOf(ctx.raw[h]);
        if (r && !r.card && r.percent > 0) { unlinked[h] = 1; count++; }
    }
    var map = {};
    if (!count) return map;
    for (var key in ctx.cards) {
        var c = ctx.cards[key];
        if (cardType(c) === 'movie') {
            var name = c.original_title || c.original_name || '';
            if (!name) continue;
            h = hashStr(name);
            if (unlinked[h] && !map[h]) map[h] = { k: key };
            continue;
        }
        var names = uniq([c.original_name, c.original_title]);
        if (!names.length) continue;
        var plan = [], d = ctx.details[key], s, e, n;
        if (d && d.s && d.s.length) {
            for (s = 0; s < d.s.length; s++) plan.push([d.s[s][0], Math.max(d.s[s][1] || 0, 1)]);
        } else {
            n = Math.min(+c.number_of_seasons || 8, 30);
            for (s = 1; s <= n; s++) plan.push([s, 50]);
        }
        for (var ni = 0; ni < names.length; ni++) {
            for (var p = 0; p < plan.length; p++) {
                s = plan[p][0];
                for (e = 1; e <= plan[p][1]; e++) {
                    h = hashStr([s, s > 10 ? ':' : '', e, names[ni]].join(''));
                    if (unlinked[h] && !map[h]) map[h] = { k: key, s: s, e: e };
                }
            }
        }
    }
    return map;
}

function journalYears(ctx, period) {
    var out = [];
    for (var y in ctx.journal.years) {
        if (period.all || +y === period.year) out.push(ctx.journal.years[y]);
    }
    return out;
}

function compute(ctx, period) {
    var map = buildMap(ctx);
    var items = {}, unmatched = 0, undated = 0, h, k;

    function item(key) {
        var it = items[key];
        if (!it) {
            var pk = parseKey(key);
            it = items[key] = {
                key: key,
                type: pk ? pk.type : 'movie',
                card: ctx.cards[key] || null,
                files: {}
            };
        }
        return it;
    }
    function file(it, hash) {
        return it.files[hash] || (it.files[hash] = { tl: null, jr: null });
    }
    /* 0. Історія переглядів CUB (з датами) */
    var hist = {}, histOrder = [], cubWd = [0, 0, 0, 0, 0, 0, 0], cubHr = [], cubDays = {}, cubDated = 0, q;
    for (q = 0; q < 24; q++) cubHr.push(0);
    var cub = ctx.cub;
    if (cub) {
        for (q = 0; q < cub.length; q++) {
            var rec = cub[q];
            if (!period.all && !(rec.t && new Date(rec.t).getFullYear() === period.year)) continue;
            var he = hist[rec.k];
            if (!he) {
                var hpk = parseKey(rec.k);
                he = hist[rec.k] = { key: rec.k, type: hpk ? hpk.type : cardType(rec.c), card: ctx.cards[rec.k] || rec.c, views: 0, days: 0, last: 0, first: 0, epset: {}, eps: 0, sec: 0, status: '' };
                histOrder.push(rec.k);
            }
            he.views += rec.v;
            he.days++;
            if (rec.t > he.last) he.last = rec.t;
            if (rec.f && (!he.first || rec.f < he.first)) he.first = rec.f;
            for (var qe = 0; qe < rec.eps.length; qe++) {
                if (!he.epset[rec.eps[qe]]) { he.epset[rec.eps[qe]] = 1; he.eps++; }
            }
            if (rec.t) {
                var cdt = new Date(rec.t);
                cubWd[cdt.getDay()]++;
                cubHr[cdt.getHours()]++;
                cubDays[dayKey(cdt)] = 1;
                cubDated++;
            }
        }
    }

    /* Запис прогресу без дати зараховується в рік, якщо історія CUB має перегляд цього тайтлу в цьому році */
    function inPeriod(r, key) {
        if (period.all) return true;
        if (r.updated > 0) return new Date(r.updated).getFullYear() === period.year;
        return !!(key && hist[key]);
    }

    /* 1. Timeline */
    var unEst = 0, unWd = [0, 0, 0, 0, 0, 0, 0], unHr = [], unDated = 0, rawTotal = 0, rawDone = 0, tlAll = {};
    for (q = 0; q < 24; q++) unHr.push(0);
    for (h in ctx.raw) {
        var r = roadOf(ctx.raw[h]);
        if (!r || !(r.percent > 0)) continue;
        rawTotal++;
        var rDone = isDone(r);
        if (rDone) rawDone++;
        var key = r.card ? String(r.card) : (map[h] ? map[h].k : '');
        if (key) {
            var st = tlAll[key] || (tlAll[key] = { done: 0, pct: 0 });
            if (rDone) st.done++;
            if (+r.percent > st.pct) st.pct = +r.percent;
        }
        if (!period.all && !r.updated && !(key && hist[key])) {
            if (rDone) undated++;
            continue;
        }
        if (!key) {
            /* перегляд реальний, але невідомо чого саме: рахуємо лише в час і звички */
            if (inPeriod(r)) {
                var ud = +r.duration || 0, up = +r.time || 0;
                if (!(ud > 0 && ud < MIN_DUR)) unEst += ud > 0 ? Math.min(up, ud) : up;
                if (rDone) {
                    unmatched++;
                    if (r.updated) {
                        var udt = new Date(r.updated);
                        unWd[udt.getDay()]++;
                        unHr[udt.getHours()]++;
                        unDated++;
                    }
                }
            }
            continue;
        }
        file(item(key), h).tl = r;
    }

    /* 2. Журнал плагіна */
    var years = journalYears(ctx, period);
    var days = {}, hours = [], i;
    for (i = 0; i < 24; i++) hours.push(0);
    for (var yi = 0; yi < years.length; yi++) {
        var Y = years[yi];
        for (k in Y.days) days[k] = (days[k] || 0) + Y.days[k];
        for (i = 0; i < 24; i++) hours[i] += Y.hours[i] || 0;
        for (k in Y.items) {
            var ji = Y.items[k], it = item(k);
            if (!it.card && ji.card) it.card = ji.card;
            if (!it.title && ji.title) it.title = ji.title;
            for (h in ji.files) {
                var jf = ji.files[h], f = file(it, h);
                if (!f.jr) f.jr = { sec: 0, done: 0, was: 0, last: 0 };
                f.jr.sec += jf.sec || 0;
                f.jr.done += jf.done || 0;
                if (jf.was) f.jr.was = 1;
                f.jr.last = Math.max(f.jr.last, jf.lastDone || ji.last || 0);
            }
        }
    }

    /* 3. Деталі TMDB → метадані картки */
    for (k in items) {
        var d = ctx.details[k];
        if (!d) continue;
        var c = items[k].card ? extend({}, items[k].card) : { id: parseKey(k) ? parseKey(k).id : 0 };
        if (!c.poster_path && d.p) c.poster_path = d.p;
        if (!c.backdrop_path && d.b) c.backdrop_path = d.b;
        if (!c.title && !c.name && d.t) { if (items[k].type === 'tv') c.name = d.t; else c.title = d.t; }
        if (!c.vote_average && d.v) c.vote_average = d.v;
        if (!c.release_date && !c.first_air_date && d.y) c.release_date = d.y;
        items[k].card = c;
    }

    /* 4. Агрегація */
    var res = {
        period: period,
        movies: [], moviesStarted: 0,
        series: [], episodes: 0,
        exact: 0, est: 0,
        rewatches: 0,
        unmatched: unmatched,
        undated: undated,
        weekdayCount: [0, 0, 0, 0, 0, 0, 0],
        hourCount: [], countDated: 0,
        days: days, hours: hours,
        watched: [],
        launched: [],
        since: ctx.journal.since || 0,
        diag: { timeline: rawTotal, done: rawDone, cards: 0, history: (ctx.history || []).length, file: timelineFile() }
    };
    for (i = 0; i < 24; i++) res.hourCount.push(unHr[i]);
    for (i = 0; i < 7; i++) res.weekdayCount[i] = unWd[i];
    res.countDated = unDated;
    res.est += unEst;
    res.unmatchedEst = unEst;
    for (k in ctx.cards) res.diag.cards++;
    var doneKeys = {};
    res.cub = !!cub;
    res.cubWd = cubWd;
    res.cubHr = cubHr;
    res.cubDated = cubDated;
    res.cubDays = 0;
    for (k in cubDays) res.cubDays++;
    res.diag.cub = cub ? cub.length : -1;

    for (k in items) {
        var I = items[k];
        var agg = { done: 0, views: 0, sec: 0, est: 0, last: 0, started: false };
        for (h in I.files) {
            var F = I.files[h], tl = F.tl, jr = F.jr;
            var tlIn = !!(tl && inPeriod(tl, k));
            var tlDone = tlIn && isDone(tl);
            var jrDone = jr ? jr.done : 0;
            var completed = jrDone > 0 || tlDone;
            if ((jr && jr.sec > 30) || (tlIn && tl.percent > 0)) agg.started = true;
            if (jr) agg.sec += jr.sec;
            if (tlIn && !(jr && jr.sec > 0)) {
                var dur = +tl.duration || 0, pos = +tl.time || 0;
                if (!(dur > 0 && dur < MIN_DUR)) agg.est += dur > 0 ? Math.min(pos, dur) : pos;
            }
            if (completed) {
                agg.done++;
                var v = jrDone + (jr && jr.was && jrDone ? 1 : 0);
                if (!v) v = 1;
                agg.views += v;
                if (jrDone) res.rewatches += jrDone - 1 + (jr.was ? 1 : 0);
                var when = Math.max(tlIn ? tl.updated || 0 : 0, jr ? jr.last : 0);
                agg.last = Math.max(agg.last, when);
                if (tlDone && tl.updated) {
                    var dt = new Date(tl.updated);
                    res.weekdayCount[dt.getDay()]++;
                    res.hourCount[dt.getHours()]++;
                    res.countDated++;
                }
            }
        }
        res.exact += agg.sec;
        res.est += agg.est;
        if (hist[k]) hist[k].sec += agg.sec + agg.est;
        if (agg.done) doneKeys[k] = 1;
        if (!agg.done) {
            if (agg.started && I.type === 'movie') res.moviesStarted++;
            continue;
        }
        var entry = {
            key: k, type: I.type, card: I.card, title: cardTitle(I.card) || I.title || '',
            views: agg.views, sec: agg.sec + agg.est, last: agg.last, eps: agg.done
        };
        res.watched.push(entry);
        if (I.type === 'movie') res.movies.push(entry);
        else {
            res.series.push(entry);
            res.episodes += agg.done;
        }
    }
    /* 5. Історія переглядів.
     * З CUB: кожен тайтл з датами; для фільму статус за тайм-кодом: full — переглянуто до кінця
     * (>= DONE% або до фінальних титрів), part — розпочато, але не додивлено, none — тайм-коду немає.
     * Без CUB: «Історія» Lampa (запуски), дат немає, тож лише в режимі «весь час». */
    if (cub) {
        for (i = 0; i < histOrder.length; i++) {
            var HE = hist[histOrder[i]];
            var hdd = ctx.details[HE.key];
            if (hdd) {
                HE.card = extend({}, HE.card || {});
                if (!HE.card.poster_path && hdd.p) HE.card.poster_path = hdd.p;
                if (!HE.card.title && !HE.card.name && hdd.t) { if (HE.type === 'tv') HE.card.name = hdd.t; else HE.card.title = hdd.t; }
            }
            HE.title = cardTitle(HE.card);
            var ts = tlAll[HE.key];
            HE.status = doneKeys[HE.key] || (ts && ts.done) ? 'full' : (ts && ts.pct > 0 ? 'part' : 'none');
            delete HE.epset;
            res.launched.push(HE);
        }
    } else if (period.all) {
        var hk = ctx.history || [];
        for (i = 0; i < hk.length; i++) {
            var pk2 = parseKey(hk[i]);
            var hc = ctx.cards[hk[i]];
            if (!pk2 || !hc) continue;
            var hd = ctx.details[hk[i]];
            if (hd) {
                hc = extend({}, hc);
                if (!hc.poster_path && hd.p) hc.poster_path = hd.p;
            }
            res.launched.push({ key: hk[i], type: pk2.type, card: hc, title: cardTitle(hc), views: 0, sec: 0, last: 0, eps: 0 });
        }
    }
    return res;
}

/* ---------- Похідні показники для сцен ---------- */

function argmax(arr) {
    var best = -1, bi = -1;
    for (var i = 0; i < arr.length; i++) if (arr[i] > best) { best = arr[i]; bi = i; }
    return best > 0 ? bi : -1;
}

function sum(arr) {
    var s = 0;
    for (var i = 0; i < arr.length; i++) s += arr[i] || 0;
    return s;
}

function finalize(ctx, res, genreNames) {
    var p = res.period, S = {};
    S.year = p.year;
    S.all = !!p.all;
    S.when = p.all ? 'за весь час' : 'цього року';
    S.whenIn = p.all ? 'за весь час' : 'у ' + p.year + ' році';

    var byLast = function (a, b) { return (b.last || 0) - (a.last || 0); };

    /* Фільми */
    res.movies.sort(byLast);
    S.movies = { count: res.movies.length, started: res.moviesStarted, list: res.movies };

    /* Серіали */
    res.series.sort(function (a, b) { return b.eps - a.eps || (b.last || 0) - (a.last || 0); });
    S.series = { count: res.series.length, episodes: res.episodes, list: res.series };

    /* Запущені тайтли (з «Історії» Lampa) */
    var lm = [], ls = [], i, w;
    for (i = 0; i < res.launched.length; i++) (res.launched[i].type === 'tv' ? ls : lm).push(res.launched[i]);
    lm.sort(byLast);
    ls.sort(function (a, b) { return (b.eps || 0) - (a.eps || 0) || (b.last || 0) - (a.last || 0); });
    S.launched = { movies: lm, series: ls, total: res.launched.length, cub: !!res.cub };

    /* Фільми разом: історія переглядів + повні перегляди з тайм-кодів, яких немає в історії */
    var mv = { total: 0, full: 0, part: 0, none: 0, list: [] }, inH = {};
    for (i = 0; i < lm.length; i++) {
        inH[lm[i].key] = 1;
        mv.list.push(lm[i]);
        if (lm[i].status === 'full') mv.full++;
        else if (lm[i].status === 'part') mv.part++;
        else mv.none++;
    }
    for (i = 0; i < res.movies.length; i++) {
        if (inH[res.movies[i].key]) continue;
        mv.list.push(res.movies[i]);
        mv.full++;
    }
    mv.total = mv.list.length;
    S.mv = mv;

    /* Серіали разом */
    var sv = { total: 0, histEps: 0, list: [] }, inS = {};
    for (i = 0; i < ls.length; i++) { inS[ls[i].key] = 1; sv.list.push(ls[i]); sv.histEps += ls[i].eps || 0; }
    for (i = 0; i < res.series.length; i++) if (!inS[res.series[i].key]) sv.list.push(res.series[i]);
    sv.total = sv.list.length;
    S.sv = sv;

    /* Постери для заставки/тунелю */
    var posters = [];
    var watched = res.watched.slice().sort(byLast);
    /* смак (жанр, актор) — за переглянутими; якщо їх замало, додаємо запущені й чесно це підписуємо */
    var taste = watched.slice();
    S.tasteLaunched = false;
    if ((res.cub || watched.length < 3) && res.launched.length) {
        var inW = {};
        for (i = 0; i < watched.length; i++) inW[watched[i].key] = 1;
        for (i = 0; i < res.launched.length && taste.length < MAX_ENRICH; i++) {
            if (!inW[res.launched[i].key]) taste.push(res.launched[i]);
        }
        S.tasteLaunched = taste.length > watched.length;
    }
    for (i = 0; i < taste.length; i++) posters.push(posterOf(taste[i].card, 'w342'));
    if (posters.length < 12) for (var ck in ctx.cards) posters.push(posterOf(ctx.cards[ck], 'w342'));
    S.posters = uniq(posters).slice(0, 60);

    /* Жанри */
    var gCount = {}, gPosters = {}, withGenre = 0, idName = {};
    for (var gk in genreNames) idName[gk] = genreNames[gk];
    for (i = 0; i < taste.length; i++) {
        w = taste[i];
        var d = ctx.details[w.key], ids = [];
        if (d && d.g && d.g.length) {
            for (var gi = 0; gi < d.g.length; gi++) { ids.push(d.g[gi][0]); idName[d.g[gi][0]] = d.g[gi][1]; }
        } else if (w.card && w.card.genre_ids) ids = w.card.genre_ids.slice();
        ids = uniq(ids);
        if (!ids.length) continue;
        withGenre++;
        for (var x = 0; x < ids.length; x++) {
            gCount[ids[x]] = (gCount[ids[x]] || 0) + 1;
            (gPosters[ids[x]] = gPosters[ids[x]] || []).push(posterOf(w.card, 'w342'));
        }
    }
    var glist = [];
    for (var gid in gCount) if (idName[gid]) glist.push({ id: gid, name: idName[gid], count: gCount[gid] });
    glist.sort(function (a, b) { return b.count - a.count; });
    if (glist.length && withGenre >= 2) {
        S.genre = {
            name: glist[0].name,
            count: glist[0].count,
            total: withGenre,
            pct: Math.round((glist[0].count / withGenre) * 100),
            posters: uniq(gPosters[glist[0].id]).slice(0, 24),
            others: []
        };
        for (i = 1; i < Math.min(glist.length, 4); i++) {
            S.genre.others.push({ name: glist[i].name, pct: Math.round((glist[i].count / withGenre) * 100) });
        }
    }

    /* Актор року: у скількох переглянутих тайтлах (топ-12 акторського складу) */
    var actors = {};
    for (i = 0; i < taste.length; i++) {
        w = taste[i];
        var dd = ctx.details[w.key];
        if (!dd || !dd.c) continue;
        for (var ai = 0; ai < dd.c.length; ai++) {
            var a = dd.c[ai], A = actors[a[0]];
            if (!A) A = actors[a[0]] = { id: a[0], name: a[1], profile: a[2], count: 0, rank: 0, titles: [] };
            if (!A.profile && a[2]) A.profile = a[2];
            A.count++;
            A.rank += ai;
            A.titles.push(w);
        }
    }
    var best = null;
    for (var aid in actors) {
        var B = actors[aid];
        if (!best || B.count > best.count || (B.count === best.count && B.rank / B.count < best.rank / best.count)) best = B;
    }
    if (best && best.count >= 2) {
        var ap = [], at = [];
        for (i = 0; i < best.titles.length; i++) {
            ap.push(posterOf(best.titles[i].card, 'w342'));
            at.push(best.titles[i].title);
        }
        S.actor = { name: best.name, count: best.count, photo: img(best.profile, 'h632'), posters: uniq(ap).slice(0, 6), titles: at };
    }

    /* Топ-3 фільми: кількість завершених переглядів, далі оцінка TMDB */
    var top = res.movies.slice().sort(function (a, b) {
        return b.views - a.views || ((b.card && b.card.vote_average) || 0) - ((a.card && a.card.vote_average) || 0) || b.sec - a.sec;
    }).slice(0, 3);
    S.top = top;
    S.topBasis = top.length && top[0].views > 1
        ? 'Рейтинг за кількістю завершених переглядів, далі — за оцінкою TMDB'
        : 'Серед переглянутих — за оцінкою TMDB (повторних переглядів не зафіксовано)';

    /* Час */
    S.time = { exact: Math.round(res.exact), est: Math.round(res.est), total: Math.round(res.exact + res.est) };

    /* Звички */
    var H = {};
    var jDays = 0, longest = null;
    for (var dk in res.days) {
        jDays++;
        if (!longest || res.days[dk] > longest.sec) longest = { day: dk, sec: res.days[dk] };
    }
    var wdSec = [0, 0, 0, 0, 0, 0, 0];
    for (dk in res.days) wdSec[parseDay(dk).getDay()] += res.days[dk];

    if (jDays >= 7 || (jDays > 0 && res.countDated < 5 && res.cubDated < 5)) {
        H.weekday = { idx: argmax(wdSec), bars: wdSec, src: 'time' };
        H.hour = { idx: argmax(res.hours), bars: res.hours, src: 'time' };
    } else if (res.cubDated >= 3) {
        H.weekday = { idx: argmax(res.cubWd), bars: res.cubWd, src: 'hist' };
        H.hour = { idx: argmax(res.cubHr), bars: res.cubHr, src: 'hist' };
    } else if (res.countDated >= 1) {
        H.weekday = { idx: argmax(res.weekdayCount), bars: res.weekdayCount, src: 'count' };
        H.hour = { idx: argmax(res.hourCount), bars: res.hourCount, src: 'count' };
    }
    if (H.weekday && H.weekday.idx < 0) H.weekday = null;
    if (H.hour && H.hour.idx < 0) H.hour = null;
    if (longest && longest.sec >= 600) H.longest = longest;
    if (res.series.length) H.topSeries = res.series[0];
    if (ls.length && ls[0].eps > (H.topSeries ? H.topSeries.eps : 0)) H.topSeries = ls[0];
    H.episodes = res.episodes;
    H.histEpisodes = sv.histEps;
    H.activeDays = res.cubDays || 0;
    H.rewatches = res.exact > 0 ? res.rewatches : null;
    H.journalDays = jDays;
    S.habits = H;

    S.unmatched = res.unmatched;
    S.undated = res.undated;
    S.since = res.since;
    S.titles = watched.length;
    S.diag = res.diag;
    S.diag.matched = watched.length;
    S.empty = !watched.length && !res.launched.length;
    return S;
}

/* ---------- Основна процедура ---------- */

function loadGenres(net, cb) {
    var cached = Cache.get('genres_' + tmdbLang());
    if (cached) return cb(cached);
    var out = {}, left = 2;
    function done() {
        if (--left) return;
        var n = 0;
        for (var k in out) n++;
        if (n) Cache.put('genres_' + tmdbLang(), out);
        cb(out);
    }
    function take(j) {
        if (j && j.genres) for (var i = 0; i < j.genres.length; i++) out[j.genres[i].id] = j.genres[i].name;
        done();
    }
    net.get(tmdbUrl('genre/movie/list'), take, done);
    net.get(tmdbUrl('genre/tv/list'), take, done);
}

var Stats = {
    /* opts: {all:boolean, year:number}; progress(text, frac); cb(S) */
    build: function (opts, progress, cb) {
        var period = { all: !!opts.all, year: opts.year || new Date().getFullYear() };
        var ctx = null;
        var net = new Net();
        var stopped = false, queue = null, cubLoad = null;

        progress('Читаю історію переглядів…', 0.03);
        cubLoad = Cub.load(function (n, total) {
            if (!stopped) progress('Читаю історію переглядів… ' + n + '/' + total, 0.03 + 0.12 * (n / total));
        }, function () {
            cubLoad = null;
            if (stopped) return;
            ctx = gather();
            if (opts.auto) period = Stats.choosePeriod(ctx);
            enrich();
        });

        function enrich() {
            var first = compute(ctx, period);
            var byLastFn = function (a, b) { return (b.last || 0) - (a.last || 0); };
            var list = first.watched.slice().sort(byLastFn);
            if (list.length < 3 || first.cub) list = list.concat(first.launched.slice().sort(byLastFn));
            var need = [], seenNeed = {};
            for (var i = 0; i < list.length && need.length < MAX_ENRICH; i++) {
                var pk = parseKey(list[i].key);
                if (pk && pk.tmdb && !seenNeed[list[i].key]) { seenNeed[list[i].key] = 1; need.push(list[i].key); }
            }
            setTimeout(function () {
                if (stopped) return;
                progress('Шукаю акторів і жанри…', 0.15);
                queue = runQueue(need, function (key, next) {
                    fetchDetails(net, key, function (d) {
                        if (d) ctx.details[key] = d;
                        next();
                    });
                }, CONC, function (n, total) {
                    progress('Шукаю акторів і жанри… ' + n + '/' + total, 0.15 + 0.75 * (n / total));
                }, function () {
                    if (stopped) return;
                    progress('Монтую твій фільм…', 0.95);
                    loadGenres(net, finish);
                });
            }, 30);
        }

        function finish(genres) {
            if (stopped) return;
            Cache.save();
            var res = compute(ctx, period);
            var S;
            try { S = finalize(ctx, res, genres || {}); }
            catch (e) {
                try { console.log('LampaRecap', 'finalize error', e); } catch (e2) {}
                S = finalize(ctx, res, {});
            }
            S.period = { all: period.all, year: period.year };
            cb(S);
        }

        return {
            stop: function () {
                stopped = true;
                if (cubLoad) cubLoad.stop();
                if (queue) queue.stop();
                net.clear();
                Cache.save();
            }
        };
    },

    /* Скільки тайтлів є за рік: повні перегляди + (з CUB) тайтли з історії переглядів цього року */
    countYear: function (ctx, year) {
        var r = compute(ctx, { all: false, year: year });
        if (!r.cub) return r.watched.length;
        var seen = {}, n = 0, i;
        for (i = 0; i < r.watched.length; i++) { seen[r.watched[i].key] = 1; n++; }
        for (i = 0; i < r.launched.length; i++) if (!seen[r.launched[i].key]) n++;
        return n;
    },

    /* Період за замовчуванням: поточний рік, якщо за нього є хоча б 3 тайтли; у січні — минулий,
     * якщо поточний ще майже порожній; інакше — весь час */
    choosePeriod: function (ctx) {
        var d = new Date(), y = d.getFullYear(), cur = 0, prev = 0, all = 0;
        ctx = ctx || gather();
        try { cur = Stats.countYear(ctx, y); } catch (e) {}
        if (d.getMonth() === 0 && cur < 3) {
            try { prev = Stats.countYear(ctx, y - 1); } catch (e) {}
            if (prev > cur) return { all: false, year: y - 1 };
        }
        if (cur >= 3) return { all: false, year: y };
        try {
            var r = compute(ctx, { all: true, year: 0 });
            all = r.watched.length + r.launched.length;
        } catch (e) {}
        if (cur > 0 && all <= cur) return { all: false, year: y };
        return { all: true, year: y };
    },

    quickCount: function (year) {
        return Stats.countYear(gather(), year);
    },

    quickAll: function () {
        var ctx = gather(), r = compute(ctx, { all: true, year: 0 });
        return r.watched.length + r.launched.length;
    }
};

/* ---- 04_style.js ---- */
/* ========================================================================
 * 04_style — CSS. Усі розміри в em: базовий font-size кореня рахується з
 * розміру екрана (20px на 1080p, 40px на 4K), тож макет однаковий на
 * Full HD і 4K. Анімуються лише transform/opacity (+filter поза lite-режимом).
 * Без CSS-змінних і flex-gap — для старих webOS/Tizen. Для рушіїв без
 * непрефіксованих анімацій CSS проганяється через prefixCss().
 * ===================================================================== */

var CSS = [
'.lr{position:fixed;left:0;top:0;width:100%;height:100%;z-index:9999;overflow:hidden;background:#05030b;color:#fff;',
'  font-family:"Montserrat","SegoeUI","Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;line-height:1.15;',
'  -webkit-font-smoothing:antialiased;-webkit-user-select:none;user-select:none;opacity:0;transition:opacity .6s ease}',
'.lr.lr--on{opacity:1}',
'.lr *{box-sizing:border-box}',
'.lr-fx{position:absolute;left:0;top:0;width:100%;height:100%;z-index:1;pointer-events:none}',

/* світлові плями */
'.lr-aura{position:absolute;left:-25%;top:-25%;width:150%;height:150%;z-index:0;pointer-events:none;transition:opacity 1.2s ease}',
'.lr-aura i{position:absolute;display:block;border-radius:50%;opacity:.9;will-change:transform}',
'.lr-aura .a1{width:60%;height:60%;left:5%;top:10%;background:radial-gradient(closest-side,rgba(124,58,237,.55),rgba(124,58,237,0));animation:lrDrift1 22s ease-in-out infinite alternate}',
'.lr-aura .a2{width:55%;height:55%;right:0;bottom:5%;background:radial-gradient(closest-side,rgba(217,70,239,.38),rgba(217,70,239,0));animation:lrDrift2 26s ease-in-out infinite alternate}',
'.lr-aura .a3{width:45%;height:45%;left:35%;top:35%;background:radial-gradient(closest-side,rgba(67,56,202,.45),rgba(67,56,202,0));animation:lrDrift3 18s ease-in-out infinite alternate}',
'@keyframes lrDrift1{from{transform:translate3d(0,0,0) scale(1)}to{transform:translate3d(12%,8%,0) scale(1.25)}}',
'@keyframes lrDrift2{from{transform:translate3d(0,0,0) scale(1.1)}to{transform:translate3d(-14%,-10%,0) scale(.9)}}',
'@keyframes lrDrift3{from{transform:translate3d(-10%,5%,0) scale(.8)}to{transform:translate3d(10%,-8%,0) scale(1.2)}}',
'.lr-tone-hot .a1{background:radial-gradient(closest-side,rgba(219,39,119,.5),rgba(219,39,119,0))}',
'.lr-tone-gold .a2{background:radial-gradient(closest-side,rgba(245,158,11,.28),rgba(245,158,11,0))}',
'.lr-tone-ice .a3{background:radial-gradient(closest-side,rgba(56,189,248,.3),rgba(56,189,248,0))}',
'.lr-tone-dark .lr-aura{opacity:.35}',

'.lr-vignette{position:absolute;left:0;top:0;width:100%;height:100%;z-index:6;pointer-events:none;',
'  background:radial-gradient(ellipse at center,rgba(0,0,0,0) 45%,rgba(0,0,0,.75) 100%)}',
'.lr-grain{position:absolute;left:0;top:0;width:100%;height:100%;z-index:5;pointer-events:none;opacity:.06;',
'  background-image:repeating-linear-gradient(0deg,rgba(255,255,255,.5) 0,rgba(255,255,255,.5) 1px,transparent 1px,transparent 3px)}',

/* сцена */
'.lr-stage{position:absolute;left:0;top:0;width:100%;height:100%;z-index:3;perspective:70em;perspective-origin:50% 50%}',
'.lr-scene{position:absolute;left:0;top:0;width:100%;height:100%;transform-style:preserve-3d;backface-visibility:hidden}',
'.lr-center{position:absolute;left:0;top:0;width:100%;height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center}',

/* HUD */
'.lr-hud{position:absolute;left:0;top:0;width:100%;z-index:8;padding:1.6em 3em 0;pointer-events:none}',
'.lr-progress{display:flex;width:100%;height:.28em}',
'.lr-seg{flex:1;height:100%;margin:0 .2em;border-radius:1em;background:rgba(255,255,255,.18);overflow:hidden}',
'.lr-seg b{display:block;height:100%;width:100%;border-radius:1em;background:linear-gradient(90deg,#a78bfa,#f0abfc);transform-origin:0 50%;transform:scaleX(0)}',
'.lr-seg.is-done b{transform:scaleX(1)}',
'.lr-seg.is-run b{animation:lrSeg linear forwards}',
'.lr.lr--paused .lr-seg.is-run b{animation-play-state:paused}',
'@keyframes lrSeg{from{transform:scaleX(0)}to{transform:scaleX(1)}}',
'.lr-top{display:flex;justify-content:space-between;align-items:center;margin-top:1em;font-size:.8em;letter-spacing:.3em;text-transform:uppercase;color:rgba(255,255,255,.55)}',
'.lr-top b{color:#fff;font-weight:800}',
'.lr-hidden{opacity:0 !important;pointer-events:none !important}',
'.lr-hud,.lr-nav{transition:opacity .5s ease}',

/* навігація */
'.lr-nav{position:absolute;left:0;bottom:0;width:100%;z-index:8;padding:0 3em 2.2em;display:flex;justify-content:space-between;align-items:center}',
'.lr-nav .lr-hint{font-size:.85em;color:rgba(255,255,255,.45);letter-spacing:.08em}',
'.lr-nav .lr-group{display:flex}',
'.lr-btn{display:inline-block;margin-left:.8em;padding:.75em 1.6em;border-radius:3em;font-size:.85em;font-weight:700;letter-spacing:.06em;cursor:pointer;',
'  color:rgba(255,255,255,.85);background:rgba(255,255,255,.08);border:.1em solid rgba(255,255,255,.14);transition:transform .25s ease,background .25s ease,box-shadow .25s ease}',
'.lr-btn.is-focus,.lr-btn:hover{background:#fff;color:#14051f;transform:scale(1.06);box-shadow:0 0 2em rgba(192,132,252,.6)}',
'.lr-note{position:absolute;left:50%;bottom:6.2em;width:70%;margin-left:-35%;z-index:7;text-align:center;font-size:.85em;line-height:1.45;color:rgba(255,255,255,.55);opacity:0;animation:lrFade 1s 2.2s ease forwards}',

/* типографіка */
'.lr-kicker{font-size:.95em;font-weight:700;letter-spacing:.45em;text-transform:uppercase;color:#c4b5fd}',
'.lr-h1{font-size:3.2em;font-weight:900;letter-spacing:-.02em;line-height:1.05}',
'.lr-h2{font-size:2.1em;font-weight:800;letter-spacing:-.01em;line-height:1.15}',
'.lr-sub{font-size:1.15em;color:rgba(255,255,255,.7);line-height:1.4}',
'.lr-grad{background:linear-gradient(100deg,#fff 0%,#e9d5ff 35%,#c084fc 65%,#f0abfc 100%);-webkit-background-clip:text;background-clip:text;color:transparent;-webkit-text-fill-color:transparent}',
'.lr-big{font-size:11em;font-weight:900;letter-spacing:-.05em;line-height:.9}',
'.lr-glow{text-shadow:0 0 .35em rgba(192,132,252,.55)}',
'.lr-mt{margin-top:.6em}.lr-mt2{margin-top:1.4em}',

/* поява */
'@keyframes lrFade{from{opacity:0}to{opacity:1}}',
'@keyframes lrUp{from{opacity:0;transform:translate3d(0,1.6em,0)}to{opacity:1;transform:translate3d(0,0,0)}}',
'@keyframes lrPop{0%{opacity:0;transform:scale(.6)}60%{opacity:1;transform:scale(1.06)}100%{opacity:1;transform:scale(1)}}',
'@keyframes lrBlurIn{from{opacity:0;filter:blur(1.2em);transform:scale(1.25)}to{opacity:1;filter:blur(0);transform:scale(1)}}',
'@keyframes lrLetter{from{opacity:0;filter:blur(.5em);transform:translate3d(0,.7em,0) rotateX(-70deg)}to{opacity:1;filter:blur(0);transform:translate3d(0,0,0) rotateX(0)}}',
'@keyframes lrSpace{from{opacity:0;letter-spacing:1em}to{opacity:1;letter-spacing:.02em}}',
'.lr-a{opacity:0;animation-fill-mode:both;animation-timing-function:cubic-bezier(.2,.8,.2,1)}',
'.lr-ch{display:inline-block;opacity:0;animation:lrLetter .9s cubic-bezier(.2,.8,.2,1) forwards}',

/* переходи між сценами */
'.lr-scene.lr-out{animation:lrOutFwd .9s cubic-bezier(.55,0,.6,.2) forwards;pointer-events:none}',
'.lr-scene.lr-out.lr-rev{animation-name:lrOutBack}',
'@keyframes lrOutFwd{from{opacity:1;transform:translate3d(0,0,0) scale(1);filter:blur(0)}to{opacity:0;transform:translate3d(0,0,12em) scale(1.25);filter:blur(.8em)}}',
'@keyframes lrOutBack{from{opacity:1;transform:scale(1)}to{opacity:0;transform:translate3d(0,0,-14em) scale(.85)}}',
'.lr-in{animation-duration:1.1s;animation-fill-mode:both;animation-timing-function:cubic-bezier(.16,.84,.24,1)}',
'.lr-in-tunnel{animation-name:lrInFade}',
'.lr-in-movies{animation-name:lrInRotY}',
'.lr-in-series{animation-name:lrInSlide}',
'.lr-in-genre{animation-name:lrInBlur}',
'.lr-in-actor{animation-name:lrInFade;animation-duration:.6s}',
'.lr-in-top{animation-name:lrInFlipX}',
'.lr-in-time{animation-name:lrInZoom}',
'.lr-in-habits{animation-name:lrInRise}',
'.lr-in-final,.lr-in-empty{animation-name:lrInIris;animation-duration:1.4s}',
'.lr-in.lr-rev{animation-name:lrInBack !important}',
'@keyframes lrInFade{from{opacity:0}to{opacity:1}}',
'@keyframes lrInRotY{from{opacity:0;transform:translate3d(0,0,-30em) rotateY(35deg)}to{opacity:1;transform:translate3d(0,0,0) rotateY(0)}}',
'@keyframes lrInSlide{from{opacity:0;transform:translate3d(40%,0,-10em) rotateY(-28deg)}to{opacity:1;transform:translate3d(0,0,0) rotateY(0)}}',
'@keyframes lrInBlur{from{opacity:0;filter:blur(2em);transform:scale(1.3)}to{opacity:1;filter:blur(0);transform:scale(1)}}',
'@keyframes lrInFlipX{from{opacity:0;transform:translate3d(0,20%,-20em) rotateX(40deg)}to{opacity:1;transform:translate3d(0,0,0) rotateX(0)}}',
'@keyframes lrInZoom{from{opacity:0;transform:scale(3)}to{opacity:1;transform:scale(1)}}',
'@keyframes lrInRise{from{opacity:0;transform:translate3d(0,35%,0) rotateX(-25deg)}to{opacity:1;transform:translate3d(0,0,0) rotateX(0)}}',
'@keyframes lrInIris{from{opacity:0;clip-path:circle(0% at 50% 50%)}to{opacity:1;clip-path:circle(150% at 50% 50%)}}',
'@keyframes lrInBack{from{opacity:0;transform:translate3d(0,0,10em) scale(1.12)}to{opacity:1;transform:translate3d(0,0,0) scale(1)}}',

/* постери */
'.lr-poster{position:absolute;width:9em;height:13.5em;border-radius:.7em;overflow:hidden;background:#1b1030;',
'  box-shadow:0 1.2em 3em rgba(0,0,0,.6),0 0 0 .06em rgba(255,255,255,.12)}',
'.lr-poster img,.lr-card img,.lr-pod img,.lr-strip img{width:100%;height:100%;object-fit:cover;display:block;opacity:0;transition:opacity .8s ease}',
'.lr-poster img.ok,.lr-card img.ok,.lr-pod img.ok,.lr-strip img.ok{opacity:1}',

/* === 1. Заставка === */
'.s-intro .lr-films{position:absolute;left:0;top:0;width:100%;height:100%;overflow:hidden}',
'.lr-film{position:absolute;left:-30%;width:160%;height:7.4em;padding:1.05em 0;display:flex;background:rgba(12,6,22,.92);opacity:.55;',
'  box-shadow:0 0 3em rgba(0,0,0,.6);will-change:transform}',
'.lr-film:before,.lr-film:after{content:"";position:absolute;left:0;width:100%;height:.55em;',
'  background:repeating-linear-gradient(90deg,transparent 0,transparent .45em,rgba(255,255,255,.35) .45em,rgba(255,255,255,.35) 1.05em,transparent 1.05em,transparent 1.5em)}',
'.lr-film:before{top:.25em}.lr-film:after{bottom:.25em}',
'.lr-strip{flex:0 0 auto;width:8.2em;height:5.3em;margin-right:.5em;border-radius:.2em;overflow:hidden;background:#24123d}',
'.lr-film.f1{top:4%;transform:rotate(-12deg);animation:lrFilmL 38s linear infinite}',
'.lr-film.f2{top:77%;transform:rotate(9deg);animation:lrFilmR 44s linear infinite}',
'.lr-film.f3{top:38%;transform:rotate(-4deg) scale(.7);opacity:.25;animation:lrFilmL2 60s linear infinite}',
'@keyframes lrFilmL{from{transform:rotate(-12deg) translate3d(0,0,0)}to{transform:rotate(-12deg) translate3d(-35%,0,0)}}',
'@keyframes lrFilmR{from{transform:rotate(9deg) translate3d(-35%,0,0)}to{transform:rotate(9deg) translate3d(0,0,0)}}',
'@keyframes lrFilmL2{from{transform:rotate(-4deg) scale(.7) translate3d(0,0,0)}to{transform:rotate(-4deg) scale(.7) translate3d(-35%,0,0)}}',
'.s-intro .lr-films{animation:lrFade 2.5s .3s ease both}',
'.s-intro .lr-center{z-index:2}',
'.s-intro .lr-center:before{content:"";position:absolute;left:50%;top:50%;width:70em;height:34em;margin:-17em 0 0 -35em;background:radial-gradient(ellipse at center,rgba(5,3,11,.85) 0%,rgba(5,3,11,.55) 45%,rgba(5,3,11,0) 70%);z-index:-1}',
'.lr-rings{position:absolute;left:50%;top:44%;width:0;height:0}',
'.lr-rings i{position:absolute;left:-20em;top:-20em;width:40em;height:40em;border-radius:50%;border:.12em solid rgba(192,132,252,.5);opacity:0;',
'  animation:lrRing 5s cubic-bezier(.2,.7,.3,1) infinite}',
'.lr-rings i:nth-child(2){animation-delay:1.66s}.lr-rings i:nth-child(3){animation-delay:3.33s}',
'@keyframes lrRing{0%{opacity:.9;transform:scale(.05)}100%{opacity:0;transform:scale(1.6)}}',
'.lr-logo{position:relative;display:flex;align-items:center;justify-content:center;animation:lrLogo 2s cubic-bezier(.2,.8,.2,1) both}',
'@keyframes lrLogo{0%{opacity:0;transform:scale(.4);filter:blur(1em) brightness(3)}60%{opacity:1;filter:blur(0) brightness(1.6)}100%{opacity:1;transform:scale(1);filter:brightness(1)}}',
'.lr-logo svg{width:5.2em;height:5.2em;margin-right:1em;filter:drop-shadow(0 0 1.2em rgba(192,132,252,.9))}',
'.lr-logo span{font-size:4.6em;font-weight:900;letter-spacing:.22em}',
'.lr-intro-title{margin-top:.5em;font-size:6.6em;font-weight:900;letter-spacing:-.02em;perspective:30em}',
'.lr-intro-title .lr-year{color:#c084fc}',
'.lr-intro-sub{margin-top:.6em;font-size:1.5em;color:rgba(255,255,255,.75);opacity:0;animation:lrSpace 1.6s 2.2s cubic-bezier(.2,.8,.2,1) forwards}',
'.lr-actions{margin-top:2.6em;display:flex;align-items:center;opacity:0;animation:lrUp 1s 2.8s cubic-bezier(.2,.8,.2,1) forwards}',
'.lr-cta{position:relative;padding:1em 3.4em;border-radius:4em;font-size:1.35em;font-weight:900;letter-spacing:.3em;cursor:pointer;',
'  background:linear-gradient(100deg,#7c3aed,#c026d3);box-shadow:0 0 0 .12em rgba(255,255,255,.25),0 1em 3em rgba(124,58,237,.5);transition:transform .25s ease,box-shadow .25s ease}',
'.lr-cta:after{content:"";position:absolute;left:-.5em;top:-.5em;right:-.5em;bottom:-.5em;border-radius:4em;border:.12em solid rgba(232,121,249,.6);animation:lrPulse 2s ease-out infinite}',
'@keyframes lrPulse{from{opacity:1;transform:scale(1)}to{opacity:0;transform:scale(1.3,1.6)}}',
'.lr-cta.is-focus,.lr-cta:hover{transform:scale(1.1);box-shadow:0 0 0 .15em #fff,0 0 4em rgba(232,121,249,.9)}',
'.lr-chip{margin-left:1.2em;padding:.8em 1.5em;border-radius:3em;font-size:.95em;font-weight:700;cursor:pointer;color:rgba(255,255,255,.8);',
'  background:rgba(255,255,255,.07);border:.1em solid rgba(255,255,255,.18);transition:transform .25s ease,background .25s ease}',
'.lr-chip.is-focus,.lr-chip:hover{background:#fff;color:#1a0a2e;transform:scale(1.07)}',
'.lr-loading{margin-top:2.4em;font-size:1em;color:rgba(255,255,255,.65);text-align:center}',
'.lr-bar{width:22em;height:.3em;margin:1em auto 0;border-radius:1em;background:rgba(255,255,255,.12);overflow:hidden}',
'.lr-bar b{display:block;height:100%;width:100%;background:linear-gradient(90deg,#8b5cf6,#e879f9);transform-origin:0 50%;transform:scaleX(0);transition:transform .4s ease}',

/* === 2. Тунель === */
'.s-tunnel .lr-tun{position:absolute;left:50%;top:50%;width:0;height:0;transform-style:preserve-3d;animation:lrCam 6.8s cubic-bezier(.45,.05,.35,1) forwards}',
'.s-tunnel .lr-poster{left:-4.5em;top:-6.75em}',
'@keyframes lrCam{from{transform:translate3d(0,0,-8em) rotateZ(0)}to{transform:translate3d(0,0,62em) rotateZ(25deg)}}',
'.s-tunnel .lr-center{z-index:4}',
'.s-tunnel .l1{opacity:0;animation:lrBlurIn 1.4s .6s cubic-bezier(.2,.8,.2,1) forwards}',
'.s-tunnel .l2{opacity:0;animation:lrSpace 1.8s 2.3s cubic-bezier(.2,.8,.2,1) forwards}',
'.s-tunnel .lr-flash{position:absolute;left:0;top:0;width:100%;height:100%;background:radial-gradient(circle,rgba(233,213,255,.9),rgba(124,58,237,0) 60%);opacity:0;animation:lrFlash 1.6s ease-out forwards}',
'@keyframes lrFlash{0%{opacity:.9}100%{opacity:0}}',

/* === 3. Фільми === */
'.s-movies .lr-orbit{position:absolute;left:50%;top:50%;width:0;height:0;transform-style:preserve-3d}',
'.s-movies .lr-slot{position:absolute;left:0;top:0;opacity:0;animation:lrScatter 1.4s cubic-bezier(.16,.84,.24,1) both}',
'.s-movies .lr-slot .lr-poster{position:relative;width:8em;height:12em}',
'.s-movies .q{max-width:15em}',
'@keyframes lrScatter{from{opacity:0;transform:translate3d(0,0,-40em) scale(.3) rotate(0)}to{opacity:1}}',
'.lr-float{animation:lrFloat 7s ease-in-out infinite alternate}',
'@keyframes lrFloat{from{transform:translate3d(0,-.6em,0)}to{transform:translate3d(0,.6em,0)}}',
'.s-movies .q{opacity:0;animation:lrUp 1s .4s cubic-bezier(.2,.8,.2,1) forwards}',
'.s-movies .lr-big{opacity:0;animation:lrPop 1.2s 1.6s cubic-bezier(.2,.8,.2,1) forwards}',
'.s-movies .after{opacity:0;animation:lrUp 1s 3.4s cubic-bezier(.2,.8,.2,1) forwards}',
'.lr-pill{display:inline-block;margin-top:1em;padding:.5em 1.2em;border-radius:2em;font-size:.85em;color:rgba(255,255,255,.75);background:rgba(255,255,255,.07);border:.08em solid rgba(255,255,255,.14)}',
'.lr-pill b{color:#fff;font-weight:800}',
'.lr-pill.ok{color:#d9f99d;border-color:rgba(190,242,100,.35);background:rgba(132,204,22,.12)}',
'.lr-pills .lr-pill{margin:1em .35em 0}',

/* === 4. Серіали === */
'.s-series .lr-left{position:absolute;left:7%;top:0;height:100%;width:40%;display:flex;flex-direction:column;justify-content:center}',
'.s-series .n1,.s-series .n2{opacity:0;animation:lrUp 1s cubic-bezier(.2,.8,.2,1) forwards}',
'.s-series .n1{animation-delay:.5s}.s-series .n2{animation-delay:1.3s}',
'.s-series .lr-big{font-size:8em}',
'.s-series .lr-deck{position:absolute;left:42%;top:50%;width:54%;height:22em;margin-top:-11em;perspective:60em}',
'.lr-card{position:absolute;top:0;width:11.5em;height:17.25em;border-radius:1em;overflow:hidden;background:#1b1030;',
'  box-shadow:0 2em 4em rgba(0,0,0,.65),0 0 0 .07em rgba(255,255,255,.14);opacity:0;animation:lrDeal 1.1s cubic-bezier(.16,.84,.24,1) forwards}',
'@keyframes lrDeal{from{opacity:0;transform:translate3d(25em,0,-15em) rotateY(-75deg)}to{opacity:1}}',
'.lr-card .cap{position:absolute;left:0;bottom:0;width:100%;padding:3em .9em .9em;background:linear-gradient(0deg,rgba(10,4,20,.95),rgba(10,4,20,0))}',
'.lr-card .cap b{display:block;font-size:.95em;line-height:1.2;max-height:2.4em;overflow:hidden}',
'.lr-card .cap span{display:block;margin-top:.35em;font-size:.8em;color:#d8b4fe;font-weight:700}',

/* === 5. Жанр === */
'.s-genre .lr-mosaic{position:absolute;left:-10%;top:-10%;width:120%;height:120%;display:flex;flex-wrap:wrap;align-content:flex-start;opacity:.22;animation:lrPan 18s linear forwards}',
'.s-genre .lr-mosaic div{width:10%;height:25%;padding:.3em}',
'.s-genre .lr-mosaic img{width:100%;height:100%;object-fit:cover;border-radius:.4em;opacity:0;transition:opacity 1s ease}',
'.s-genre .lr-mosaic img.ok{opacity:1}',
'@keyframes lrPan{from{transform:scale(1.15) translate3d(-2%,-2%,0) rotate(-3deg)}to{transform:scale(1) translate3d(2%,2%,0) rotate(0)}}',
'.s-genre .lr-shade{position:absolute;left:0;top:0;width:100%;height:100%;background:radial-gradient(ellipse at center,rgba(5,3,11,.55) 0%,rgba(5,3,11,.95) 70%)}',
'.lr-blob{position:absolute;left:50%;top:50%;width:34em;height:34em;margin:-17em 0 0 -17em;background:linear-gradient(135deg,rgba(124,58,237,.55),rgba(219,39,119,.35));',
'  border-radius:42% 58% 63% 37%/41% 44% 56% 59%;animation:lrMorph 9s ease-in-out infinite alternate,lrSpin 30s linear infinite;opacity:.55}',
'@keyframes lrMorph{0%{border-radius:42% 58% 63% 37%/41% 44% 56% 59%}50%{border-radius:68% 32% 41% 59%/58% 63% 37% 42%}100%{border-radius:35% 65% 49% 51%/36% 39% 61% 64%}}',
'@keyframes lrSpin{from{transform:rotate(0)}to{transform:rotate(360deg)}}',
'.s-genre .k{opacity:0;animation:lrUp .9s .5s ease forwards}',
'.s-genre .gname{font-size:6.4em;font-weight:900;letter-spacing:-.03em;margin-top:.15em;opacity:0;animation:lrReveal 1.4s 1s cubic-bezier(.2,.8,.2,1) forwards}',
'@keyframes lrReveal{from{opacity:0;clip-path:inset(0 100% 0 0);transform:translate3d(-.3em,0,0)}to{opacity:1;clip-path:inset(0 0 0 0);transform:translate3d(0,0,0)}}',
'.lr-ringbox{position:relative;width:11em;height:11em;margin-top:1.6em;opacity:0;animation:lrPop 1s 2s ease forwards}',
'.lr-ringbox svg{width:100%;height:100%;transform:rotate(-90deg)}',
'.lr-ringbox .val{position:absolute;left:0;top:0;width:100%;height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center}',
'.lr-ringbox .val b{font-size:2.8em;font-weight:900}.lr-ringbox .val span{font-size:.7em;color:rgba(255,255,255,.6);margin-top:.2em}',
'.lr-ringbox circle.fg{transition:stroke-dashoffset 2.4s cubic-bezier(.2,.8,.2,1)}',
'.lr-others{display:flex;margin-top:1.6em;opacity:0;animation:lrUp 1s 3.4s ease forwards}',
'.lr-others div{margin:0 .6em;padding:.55em 1.1em;border-radius:2em;background:rgba(255,255,255,.08);font-size:.85em}',
'.lr-others b{color:#d8b4fe;margin-left:.4em}',

/* === 6. Актор === */
'.s-actor .lr-beam{position:absolute;left:50%;top:-20%;width:60em;height:140%;margin-left:-30em;opacity:0;',
'  background:radial-gradient(ellipse at 50% 0%,rgba(233,213,255,.28),rgba(124,58,237,.08) 40%,rgba(0,0,0,0) 70%);animation:lrFade 2.5s .3s ease forwards}',
'.lr-portrait{position:absolute;left:12%;top:50%;width:21em;height:29em;margin-top:-14.5em;border-radius:1.4em;overflow:hidden;background:#000;',
'  box-shadow:0 0 6em rgba(124,58,237,.45),0 0 0 .08em rgba(255,255,255,.12)}',
'.lr-portrait img{width:100%;height:100%;object-fit:cover;display:block;opacity:0;filter:brightness(0) contrast(1.4);transform:scale(1.18)}',
'.lr-portrait img.ok{animation:lrEmerge 3.2s .4s cubic-bezier(.2,.7,.2,1) forwards}',
'@keyframes lrEmerge{0%{opacity:0;filter:brightness(0) contrast(1.4);transform:scale(1.18)}30%{opacity:1}100%{opacity:1;filter:brightness(1) contrast(1.05);transform:scale(1)}}',
'.lr-portrait .mask{position:absolute;left:0;top:0;width:100%;height:100%;background:radial-gradient(circle at 50% 40%,rgba(0,0,0,0) 0%,rgba(0,0,0,0) 30%,#000 75%);animation:lrIris2 3.4s .3s ease forwards}',
'@keyframes lrIris2{from{opacity:1;transform:scale(.6)}to{opacity:.35;transform:scale(2.2)}}',
'.lr-portrait .noimg{position:absolute;left:0;top:0;width:100%;height:100%;display:flex;align-items:center;justify-content:center;font-size:7em;font-weight:900;color:rgba(255,255,255,.15)}',
'.s-actor .lr-right{position:absolute;left:44%;top:0;width:50%;height:100%;display:flex;flex-direction:column;justify-content:center}',
'.s-actor .k{opacity:0;animation:lrUp 1s 1.4s ease forwards}',
'.s-actor .aname{color:#f5ecff;font-size:4.6em;font-weight:900;letter-spacing:-.02em;margin-top:.2em;line-height:1}',
'.s-actor .cnt{opacity:0;animation:lrUp 1s 3.2s ease forwards}',
'.s-actor .lr-row{display:flex;margin-top:1.6em}',
'.s-actor .lr-row .lr-poster{position:relative;width:6em;height:9em;margin-right:.8em;opacity:0;animation:lrUp .9s ease forwards}',

/* === 7. Топ-3 === */
'.s-top .lr-podium{position:absolute;left:0;top:50%;width:100%;height:30em;margin-top:-13em;display:flex;justify-content:center;align-items:flex-end;perspective:60em}',
'.lr-pod{position:relative;width:13em;margin:0 2em;text-align:center;opacity:0;transform-style:preserve-3d;animation:lrFlipIn 1.3s cubic-bezier(.16,.84,.24,1) forwards}',
'.lr-pod.p1{width:16.5em;margin-bottom:3em}',
'@keyframes lrFlipIn{from{opacity:0;transform:translate3d(0,6em,-20em) rotateY(-120deg)}to{opacity:1;transform:translate3d(0,0,0) rotateY(0)}}',
'.lr-pod .pic{position:relative;width:100%;padding-top:150%;border-radius:1em;overflow:hidden;background:#1b1030;box-shadow:0 2em 4em rgba(0,0,0,.6)}',
'.lr-pod .pic img{position:absolute;left:0;top:0}',
'.lr-pod.p1 .pic{box-shadow:0 0 0 .14em rgba(240,171,252,.85),0 0 5em rgba(192,132,252,.7),0 2em 4em rgba(0,0,0,.6)}',
'.lr-pod .pic:after{content:"";position:absolute;left:-60%;top:0;width:40%;height:100%;background:linear-gradient(100deg,rgba(255,255,255,0),rgba(255,255,255,.45),rgba(255,255,255,0));',
'  transform:skewX(-18deg);animation:lrShine 3.5s 1.2s ease-in-out infinite}',
'@keyframes lrShine{0%{left:-60%}35%{left:130%}100%{left:130%}}',
'.lr-pod .num{position:absolute;left:50%;top:-.55em;width:2em;margin-left:-1em;font-size:4.5em;font-weight:900;line-height:1;color:transparent;-webkit-text-stroke:.03em rgba(255,255,255,.7);z-index:2}',
'.lr-pod.p1 .num{color:#fff;-webkit-text-stroke:0;text-shadow:0 0 .4em rgba(232,121,249,.9)}',
'.lr-pod .t{margin-top:.9em;font-size:1em;font-weight:800;line-height:1.2;max-height:2.4em;overflow:hidden}',
'.lr-pod .m{margin-top:.3em;font-size:.78em;color:rgba(255,255,255,.55)}',
'.s-top .head{position:absolute;left:0;top:11%;width:100%;text-align:center;opacity:0;animation:lrUp 1s .2s ease forwards}',

/* === 8. Час === */
'.s-time .lr-pulse{position:absolute;left:50%;top:50%;width:0;height:0}',
'.s-time .lr-pulse i{position:absolute;left:-18em;top:-18em;width:36em;height:36em;border-radius:50%;opacity:0;',
'  background:radial-gradient(circle,rgba(192,132,252,0) 55%,rgba(192,132,252,.35) 68%,rgba(192,132,252,0) 72%);animation:lrRing 3.6s ease-out infinite}',
'.s-time .lr-pulse i:nth-child(2){animation-delay:1.2s}.s-time .lr-pulse i:nth-child(3){animation-delay:2.4s}',
'.s-time .k{opacity:0;animation:lrUp 1s .3s ease forwards}',
'.lr-clock{display:flex;align-items:flex-end;justify-content:center;margin-top:.2em;opacity:0;animation:lrBlurIn 1.6s .8s cubic-bezier(.2,.8,.2,1) forwards}',
'.lr-clock .v{font-size:10em;font-weight:900;letter-spacing:-.05em;line-height:.9}',
'.lr-clock .u{font-size:2.2em;font-weight:800;margin:0 .6em .45em .25em;color:#d8b4fe}',
'.s-time .fact{opacity:0;animation:lrUp 1s 3s ease forwards}',

/* === 9. Звички === */
'.s-habits .head{position:absolute;left:0;top:10%;width:100%;text-align:center;opacity:0;animation:lrUp 1s .2s ease forwards}',
'.lr-tiles{position:absolute;left:7%;top:24%;width:86%;display:flex;flex-wrap:wrap;justify-content:center;perspective:50em}',
'.lr-tile{position:relative;width:31%;min-height:11.5em;margin:0 1% 1.6em;padding:1.4em 1.6em;border-radius:1.2em;overflow:hidden;opacity:0;',
'  background:linear-gradient(160deg,rgba(76,29,149,.55),rgba(30,10,60,.55));box-shadow:inset 0 0 0 .07em rgba(255,255,255,.12),0 1.5em 3em rgba(0,0,0,.4);',
'  transform-origin:50% 0;animation:lrTile 1s cubic-bezier(.16,.84,.24,1) forwards}',
'@keyframes lrTile{from{opacity:0;transform:rotateX(-95deg) translate3d(0,0,-4em)}to{opacity:1;transform:rotateX(0)}}',
'.lr-tile .tk{font-size:.72em;letter-spacing:.25em;text-transform:uppercase;color:#c4b5fd;font-weight:700}',
'.lr-tile .tv{font-size:2.2em;font-weight:900;margin-top:.35em;line-height:1.05}',
'.lr-tile .ts{font-size:.78em;color:rgba(255,255,255,.6);margin-top:.4em;line-height:1.35}',
'.lr-bars{display:flex;align-items:flex-end;height:3.2em;margin-top:.8em}',
'.lr-bars i{flex:1;height:100%;margin:0 .08em;border-radius:.2em .2em 0 0;background:rgba(255,255,255,.22);transform-origin:50% 100%;transform:scaleY(0);transition:transform 1.2s cubic-bezier(.2,.8,.2,1)}',
'.lr-bars i.hi{background:linear-gradient(0deg,#a855f7,#f0abfc)}',
'.lr-tile .mini{position:absolute;right:1.2em;top:1.2em;width:4.2em;height:6.3em;border-radius:.4em;overflow:hidden;opacity:.9}',
'.lr-tile .mini img{width:100%;height:100%;object-fit:cover}',

/* === 10. Фінал === */
'.s-final .head{position:absolute;left:0;top:9%;width:100%;text-align:center}',
'.s-final .head .lr-h1{font-size:3.4em}',
'.lr-grid{position:absolute;left:8%;top:27%;width:84%;display:flex;flex-wrap:wrap;justify-content:center}',
'.lr-fcard{position:relative;width:23%;height:11em;margin:0 1% 1.4em;padding:1.2em 1.3em;border-radius:1.1em;overflow:hidden;opacity:0;',
'  background:linear-gradient(150deg,rgba(91,33,182,.6),rgba(24,8,48,.7));box-shadow:inset 0 0 0 .07em rgba(255,255,255,.14);',
'  animation:lrAssemble 1.4s cubic-bezier(.16,.84,.24,1) forwards}',
'@keyframes lrAssemble{from{opacity:0;filter:blur(.6em)}to{opacity:1;filter:blur(0);transform:translate3d(0,0,0) rotate(0) scale(1)}}',
'.lr-fcard .fk{font-size:.68em;letter-spacing:.22em;text-transform:uppercase;color:#c4b5fd;font-weight:700;position:relative;z-index:2}',
'.lr-fcard .fv{font-size:2.6em;font-weight:900;margin-top:.25em;line-height:1;position:relative;z-index:2}',
'.lr-fcard .fv.sm{font-size:1.45em;line-height:1.15;max-height:2.4em;overflow:hidden}',
'.lr-fcard .fs{font-size:.75em;color:rgba(255,255,255,.65);margin-top:.45em;position:relative;z-index:2}',
'.lr-fcard .bg{position:absolute;right:-1em;top:-1em;width:9em;height:13em;opacity:.35;transform:rotate(10deg);border-radius:.6em;overflow:hidden}',
'.lr-fcard .bg img{width:100%;height:100%;object-fit:cover}',
'.lr-fbtns{position:absolute;left:0;bottom:9%;width:100%;display:flex;justify-content:center;opacity:0;animation:lrUp 1s 2.4s ease forwards}',
'.lr-fbtns .lr-btn{font-size:1.05em;padding:.9em 2.2em;margin:0 .7em}',
'.lr-share{position:absolute;left:0;top:0;width:100%;height:100%;z-index:20;background:rgba(5,3,11,.97);display:flex;align-items:center;justify-content:center;animation:lrFade .5s ease}',
'.lr-share img{height:82%;border-radius:1em;box-shadow:0 0 6em rgba(124,58,237,.6)}',
'.lr-share .txt{margin-left:3em;max-width:24em;font-size:1em;line-height:1.5;color:rgba(255,255,255,.8)}',
'.lr-share .txt b{display:block;font-size:1.6em;margin-bottom:.6em;color:#fff}',

/* lite-режим: без розмиття, менше одночасних ефектів */
'.lr--lite .lr-aura i{animation:none}',
'.lr--lite .lr-grain{display:none}',
'.lr--lite .lr-film.f3{display:none}',
'.lr--lite .lr-in{animation-name:lrInFade !important}',
'.lr--lite .lr-scene.lr-out{animation-name:lrInFadeOut !important}',
'@keyframes lrInFadeOut{from{opacity:1}to{opacity:0}}',
'.lr--lite .lr-ch{animation-name:lrUp}',
'.lr--lite .lr-clock,.lr--lite .s-tunnel .l1{animation-name:lrPop}',
'.lr--lite .lr-portrait img.ok{animation-name:lrFade}',
'.lr--lite .lr-portrait img{filter:none;transform:none}',
'.lr--lite .lr-fcard{animation-name:lrUp}',
'.lr--lite .lr-blob{animation:none}',
'.lr--lite .lr-pod .pic:after{display:none}',
'.lr--lite .lr-logo svg{filter:none}',
'.lr--lite .lr-logo{animation-name:lrPop}',
'.lr--lite .lr-glow{text-shadow:none}'
].join('\n');

/* Префіксер для старих WebKit (webOS 3.x, ранні Tizen), де немає
 * непрефіксованих animation/transform. Сучасним рушіям повертає CSS як є. */
function prefixCss(css) {
    var st = document.createElement('div').style;
    if ('animation' in st && 'transform' in st && 'clipPath' in st) return css;
    var props = 'animation|animation-name|animation-duration|animation-delay|animation-fill-mode|animation-play-state|animation-timing-function|' +
        'transform|transform-origin|transform-style|perspective|perspective-origin|backface-visibility|filter|clip-path|' +
        'flex|flex-direction|flex-wrap|align-items|align-content|justify-content';
    css = css.replace(/@keyframes/g, '@-webkit-keyframes');
    css = css.replace(new RegExp('(^|[;{\\s])(' + props + ')\\s*:', 'g'), '$1-webkit-$2:');
    css = css.replace(/transition:([^;}]*)transform/g, 'transition:$1-webkit-transform');
    css = css.replace(/display:flex/g, 'display:-webkit-flex;display:flex');
    return css;
}

function injectCss() {
    if (document.getElementById('lampa-recap-css')) return;
    var s = document.createElement('style');
    s.id = 'lampa-recap-css';
    s.type = 'text/css';
    s.appendChild(document.createTextNode(prefixCss(CSS)));
    document.head.appendChild(s);
}

/* Встановлення transform з урахуванням префікса */
function tf(el, v) {
    el.style.webkitTransform = v;
    el.style.transform = v;
}

function anim(el, delay, dur) {
    if (delay !== undefined) { el.style.webkitAnimationDelay = delay + 'ms'; el.style.animationDelay = delay + 'ms'; }
    if (dur !== undefined) { el.style.webkitAnimationDuration = dur + 'ms'; el.style.animationDuration = dur + 'ms'; }
}

/* ---- 05_fx.js ---- */
/* ========================================================================
 * 05_fx — частинки на canvas.
 * Canvas рендериться у зниженій роздільності (не більше 1280 px по ширині)
 * і розтягується CSS — на 4K це в ~9 разів дешевше без видимої різниці для
 * розмитих світлових точок. Спрайт світіння малюється один раз.
 * Режими: drift (повільний пил), warp (зоряний тунель), burst (вибух).
 * ===================================================================== */

var raf = window.requestAnimationFrame || window.webkitRequestAnimationFrame || function (f) { return setTimeout(function () { f(now()); }, 33); };
var caf = window.cancelAnimationFrame || window.webkitCancelAnimationFrame || clearTimeout;

function FX(canvas, lite) {
    this.c = canvas;
    this.x = canvas.getContext ? canvas.getContext('2d') : null;
    this.lite = !!lite;
    this.mode = 'drift';
    this.p = [];
    this.id = 0;
    this.on = false;
    this.speed = 1;
    this.sprite = this.makeSprite();
    this.resize();
    this.seed();
}

FX.prototype.makeSprite = function () {
    var s = document.createElement('canvas');
    s.width = s.height = 32;
    var g = s.getContext && s.getContext('2d');
    if (!g) return null;
    var grd = g.createRadialGradient(16, 16, 0, 16, 16, 16);
    grd.addColorStop(0, 'rgba(255,255,255,1)');
    grd.addColorStop(0.25, 'rgba(233,213,255,.8)');
    grd.addColorStop(0.6, 'rgba(168,85,247,.25)');
    grd.addColorStop(1, 'rgba(168,85,247,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, 32, 32);
    return s;
};

FX.prototype.resize = function () {
    var w = window.innerWidth || 1280, h = window.innerHeight || 720;
    var k = Math.min(1, 1280 / w);
    this.w = Math.round(w * k);
    this.h = Math.round(h * k);
    this.c.width = this.w;
    this.c.height = this.h;
};

FX.prototype.count = function () { return this.lite ? 26 : 90; };

FX.prototype.rnd = function (p) {
    p.x = Math.random() * this.w;
    p.y = Math.random() * this.h;
    p.z = Math.random() * 1 + 0.15;
    p.r = (Math.random() * 1.6 + 0.6) * p.z;
    p.vx = (Math.random() - 0.5) * 0.15;
    p.vy = -(Math.random() * 0.35 + 0.08) * p.z;
    p.a = Math.random() * Math.PI * 2;
    p.tw = Math.random() * 0.03 + 0.01;
    return p;
};

FX.prototype.seed = function () {
    this.p = [];
    for (var i = 0; i < this.count(); i++) this.p.push(this.rnd({}));
};

FX.prototype.setMode = function (mode) {
    if (this.mode === mode) return;
    this.mode = mode;
    var cx = this.w / 2, cy = this.h / 2;
    for (var i = 0; i < this.p.length; i++) {
        var p = this.p[i];
        if (mode === 'warp') {
            p.wx = (Math.random() - 0.5) * this.w * 1.2;
            p.wy = (Math.random() - 0.5) * this.h * 1.2;
            p.wz = Math.random() * 1 + 0.05;
        } else if (mode === 'burst') {
            var ang = Math.random() * Math.PI * 2, sp = Math.random() * 6 + 2;
            p.x = cx; p.y = cy;
            p.vx = Math.cos(ang) * sp;
            p.vy = Math.sin(ang) * sp;
        }
    }
};

FX.prototype.start = function () {
    if (this.on || !this.x) return;
    this.on = true;
    var self = this;
    function loop() {
        if (!self.on) return;
        self.draw();
        self.id = raf(loop);
    }
    this.id = raf(loop);
};

FX.prototype.stop = function () {
    this.on = false;
    caf(this.id);
};

FX.prototype.draw = function () {
    var g = this.x, w = this.w, h = this.h, i, p, s;
    g.clearRect(0, 0, w, h);
    g.globalCompositeOperation = 'lighter';
    if (this.mode === 'warp') {
        var cx = w / 2, cy = h / 2;
        g.strokeStyle = 'rgba(221,190,255,.55)';
        g.lineWidth = 1.2;
        g.beginPath();
        for (i = 0; i < this.p.length; i++) {
            p = this.p[i];
            var pz = p.wz;
            p.wz -= 0.012 * this.speed;
            if (p.wz <= 0.02) {
                p.wx = (Math.random() - 0.5) * w * 1.2;
                p.wy = (Math.random() - 0.5) * h * 1.2;
                p.wz = 1;
                continue;
            }
            var x1 = cx + p.wx / pz * 0.35, y1 = cy + p.wy / pz * 0.35;
            var x2 = cx + p.wx / p.wz * 0.35, y2 = cy + p.wy / p.wz * 0.35;
            g.moveTo(x1, y1);
            g.lineTo(x2, y2);
        }
        g.stroke();
    } else {
        for (i = 0; i < this.p.length; i++) {
            p = this.p[i];
            if (this.mode === 'burst') {
                p.vx *= 0.985;
                p.vy *= 0.985;
                p.vy -= 0.004;
            }
            p.x += p.vx * this.speed;
            p.y += p.vy * this.speed;
            p.a += p.tw;
            if (p.y < -20 || p.x < -20 || p.x > w + 20 || p.y > h + 20) {
                this.rnd(p);
                p.y = h + 10;
            }
            var al = 0.35 + Math.sin(p.a) * 0.35;
            if (al <= 0.02) continue;
            g.globalAlpha = al;
            s = p.r * 7;
            if (this.sprite) g.drawImage(this.sprite, p.x - s / 2, p.y - s / 2, s, s);
        }
        g.globalAlpha = 1;
    }
    g.globalCompositeOperation = 'source-over';
};

/* Простий замір продуктивності: середній кадр за ~1.2 с */
function probeFps(cb) {
    var frames = 0, t0 = 0, done = false;
    function step(t) {
        if (done) return;
        if (!t0) t0 = t || now();
        frames++;
        var el = (t || now()) - t0;
        if (document.hidden) { t0 = 0; frames = 0; }
        if (el > 1200 && t0) {
            done = true;
            cb(frames / (el / 1000));
            return;
        }
        raf(step);
    }
    raf(step);
    return { stop: function () { done = true; } };
}

/* ---- 06_scenes.js ---- */
/* ========================================================================
 * 06_scenes — сцени історії. Кожна сцена: {id, dur, tone, fx, build(S, ctx)}.
 * dur — тривалість автопереходу (мс), 0 — ручний перехід.
 * ctx (див. 07_app) дає таймери/лічильники, що автоматично очищаються при
 * виході зі сцени, тому витоків таймерів і rAF немає.
 * ===================================================================== */

function div(cls, html) {
    var d = document.createElement('div');
    if (cls) d.className = cls;
    if (html !== undefined) d.innerHTML = html;
    return d;
}

function pimg(url) {
    var i = document.createElement('img');
    i.onload = function () { i.className += ' ok'; i.onload = i.onerror = null; };
    i.onerror = function () { i.style.visibility = 'hidden'; i.onload = i.onerror = null; };
    if (url) i.src = url;
    i.alt = '';
    return i;
}

function poster(url, cls) {
    var d = div('lr-poster' + (cls ? ' ' + cls : ''));
    if (url) d.appendChild(pimg(url));
    return d;
}

/* Розбиває текст на літери з поступовою затримкою появи */
function letters(text, delay, step, cls) {
    var out = '', d = delay;
    for (var i = 0; i < text.length; i++) {
        var ch = text.charAt(i);
        if (ch === ' ') { out += ' '; continue; }
        out += '<span class="lr-ch' + (cls ? ' ' + cls : '') + '" style="-webkit-animation-delay:' + d + 'ms;animation-delay:' + d + 'ms">' + esc(ch) + '</span>';
        d += step;
    }
    return out;
}

function cap(s) { s = String(s || ''); return s.charAt(0).toUpperCase() + s.slice(1); }

function rand(a, b) { return a + Math.random() * (b - a); }

var LOGO_SVG = '<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg">' +
    '<defs><linearGradient id="lrg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f5d0fe"/><stop offset="1" stop-color="#8b5cf6"/></linearGradient></defs>' +
    '<path d="M32 6c-10 0-18 8-18 18 0 6.5 3.4 11.4 7.6 15 1.6 1.4 2.4 3.3 2.4 5.4V48h16v-3.6c0-2.1.8-4 2.4-5.4C46.6 35.4 50 30.5 50 24c0-10-8-18-18-18z" fill="url(#lrg)"/>' +
    '<rect x="24" y="51" width="16" height="3.5" rx="1.7" fill="#e9d5ff"/><rect x="26.5" y="56.5" width="11" height="3.5" rx="1.7" fill="#c4b5fd"/>' +
    '<path d="M27 27l5 6 5-6" stroke="#2e1065" stroke-width="2.6" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>';

/* ---------------- 1. Заставка ---------------- */
var SceneIntro = {
    id: 'intro', dur: 0, tone: '', fx: 'drift',
    build: function (S, ctx) {
        var el = ctx.el, app = ctx.app;
        el.className += ' s-intro';

        var posters = app.quickPosters;
        var films = div('lr-films');
        var cls = ['f1', 'f2', 'f3'];
        for (var f = 0; f < 3; f++) {
            var strip = div('lr-film ' + cls[f]);
            for (var k = 0; k < 26; k++) {
                var fr = div('lr-strip');
                var url = posters.length ? posters[(k * 3 + f * 7) % posters.length] : '';
                if (url && k < (ctx.lite ? 12 : 26)) fr.appendChild(pimg(url));
                strip.appendChild(fr);
            }
            films.appendChild(strip);
        }
        el.appendChild(films);
        el.appendChild(div('lr-rings', '<i></i><i></i><i></i>'));

        var c = div('lr-center');
        c.appendChild(div('lr-logo', LOGO_SVG + '<span>LAMPA</span>'));
        c.appendChild(div('lr-intro-title', letters('RECAP', 900, 80) + ' <span class="lr-year">' + letters(String(app.yearLabel()), 1350, 90) + '</span>'));
        c.appendChild(div('lr-intro-sub', app.period.all ? 'Твоя історія в кіно — від першого перегляду.' : 'Твої підсумки року в кіно.'));

        var loading = div('lr-loading', '<div class="lt">Готую твій Recap…</div><div class="lr-bar"><b></b></div>');
        c.appendChild(loading);

        var actions = div('lr-actions');
        actions.style.display = 'none';
        var cta = div('lr-cta', 'ПОЧАТИ');
        var chip = div('lr-chip', app.period.all ? 'Період: весь час' : 'Період: ' + app.period.year);
        cta._act = function () { app.begin(); };
        chip._act = function () { app.togglePeriod(); };
        actions.appendChild(cta);
        actions.appendChild(chip);
        c.appendChild(actions);
        el.appendChild(c);

        ctx.loading = function (text, frac) {
            loading.querySelector('.lt').textContent = text;
            tf(loading.querySelector('.lr-bar b'), 'scaleX(' + Math.max(0.02, Math.min(1, frac)) + ')');
        };
        ctx.ready = function () {
            loading.style.display = 'none';
            actions.style.display = '';
            ctx.setButtons([cta, chip], 0);
        };
    }
};

/* ---------------- 2. Тунель ---------------- */
var SceneTunnel = {
    id: 'tunnel', dur: 6600, tone: 'dark', fx: 'warp',
    build: function (S, ctx) {
        var el = ctx.el;
        el.className += ' s-tunnel';
        var tun = div('lr-tun');
        var rings = ctx.lite ? 6 : 10, per = ctx.lite ? 4 : 6, n = 0;
        var posters = S.posters.length ? S.posters : [''];
        for (var r = 0; r < rings; r++) {
            for (var k = 0; k < per; k++) {
                var ang = (k / per) * Math.PI * 2 + r * 0.55;
                var rx = 24 + (r % 3) * 3, ry = 15 + (r % 2) * 3;
                var x = Math.cos(ang) * rx, y = Math.sin(ang) * ry, z = -r * 9 - 6;
                var p = poster(posters[n++ % posters.length]);
                tf(p, 'translate3d(' + x.toFixed(2) + 'em,' + y.toFixed(2) + 'em,' + z + 'em) rotateY(' + (-Math.cos(ang) * 28).toFixed(1) + 'deg) rotateX(' + (Math.sin(ang) * 18).toFixed(1) + 'deg)');
                tun.appendChild(p);
            }
        }
        el.appendChild(tun);
        el.appendChild(div('lr-flash'));
        var c = div('lr-center');
        c.appendChild(div('lr-h1 lr-glow l1', S.all ? 'Твоя кіноісторія насичена…' : 'Цей рік був насиченим…'));
        c.appendChild(div('lr-sub lr-mt2 l2', 'Давай згадаємо, що ти дивився.'));
        el.appendChild(c);
        ctx.t(function () { ctx.app.fx.speed = 2.2; }, 200);
    },
    leave: function (ctx) { ctx.app.fx.speed = 1; }
};

/* Підсумки для фінальних карток і «Поділитися» */
function movieSummary(S) {
    if (S.launched.cub && S.mv.total) return { v: fmtNum(S.mv.total), s: fmtNum(S.mv.full) + ' до кінця' };
    if (S.movies.count) return { v: fmtNum(S.movies.count), s: 'переглянуто повністю' };
    if (S.launched.movies.length) return { v: fmtNum(S.launched.movies.length), s: 'запущено' };
    return null;
}

function seriesSummary(S) {
    var e;
    if (S.launched.cub && S.sv.total) {
        e = Math.max(S.sv.histEps, S.series.episodes);
        return { v: fmtNum(S.sv.total), s: e ? fmtNum(e) + ' ' + plural(e, 'серія', 'серії', 'серій') : '' };
    }
    if (S.series.count) return { v: fmtNum(S.series.count), s: fmtNum(S.series.episodes) + ' ' + plural(S.series.episodes, 'епізод', 'епізоди', 'епізодів') };
    if (S.launched.series.length) return { v: fmtNum(S.launched.series.length), s: 'запущено' };
    return null;
}

/* ---------------- 3. Фільми ---------------- */
var SceneMovies = {
    id: 'movies', dur: 10500, tone: '', fx: 'drift',
    build: function (S, ctx) {
        var el = ctx.el, M = S.movies, LM = S.launched.movies, MV = S.mv;
        /* з історією CUB: усі фільми з історії переглядів + розбивка за тайм-кодами */
        var byHist = S.launched.cub && MV.total > 0;
        /* без CUB: немає повних переглядів, але є запуски — показуємо запуски з чесним підписом */
        var byLaunch = !byHist && !M.count && LM.length > 0;
        var showList = byHist ? MV.list : (byLaunch ? LM : M.list);
        el.className += ' s-movies';
        var orbit = div('lr-orbit');
        /* фіксовані слоти по краях кадру: центр лишається вільним для питання й лічильника */
        var SLOTS = [[-38, -16], [-22, -19], [22, -19], [38, -16], [-42, 1], [42, 1], [-36, 16], [-21, 18], [21, 18], [36, 16], [-7, -21], [7, -21]];
        if (ctx.lite) SLOTS = [SLOTS[0], SLOTS[3], SLOTS[4], SLOTS[5], SLOTS[6], SLOTS[9], SLOTS[1], SLOTS[2]];
        var list = showList.slice(0, SLOTS.length), n = list.length;
        for (var i = 0; i < n; i++) {
            var x = SLOTS[i][0] + rand(-1.2, 1.2), y = SLOTS[i][1] + rand(-1, 1), z = rand(-6, 3);
            var slot = div('lr-slot');
            tf(slot, 'translate3d(' + (x - 4).toFixed(2) + 'em,' + (y - 6).toFixed(2) + 'em,' + z.toFixed(1) + 'em) rotate(' + rand(-10, 10).toFixed(1) + 'deg)');
            anim(slot, 1700 + i * 120);
            var p = poster(posterOf(list[i].card, 'w342'), 'lr-float');
            anim(p, -rand(0, 7000), rand(5500, 8500));
            slot.appendChild(p);
            orbit.appendChild(slot);
        }
        el.appendChild(orbit);

        var c = div('lr-center');
        c.appendChild(div('lr-h2 lr-glow q', byLaunch ? 'Скільки фільмів ти запускав у Lampa?' : (byHist ? 'Скільки фільмів ти подивився ' + S.when + '?' : 'Скільки фільмів ти переглянув ' + S.when + '?')));
        var big = div('lr-big lr-grad lr-glow', '0');
        c.appendChild(big);
        var after = div('after');
        var shown = byHist ? MV.total : (byLaunch ? LM.length : M.count);
        if (byHist) {
            after.appendChild(div('lr-sub', plural(shown, 'фільм в історії переглядів', 'фільми в історії переглядів', 'фільмів в історії переглядів')));
            var pills = div('lr-pills');
            pills.appendChild(div('lr-pill ok', '✓ до кінця: <b>' + fmtNum(MV.full) + '</b>'));
            if (MV.part) pills.appendChild(div('lr-pill', '◐ не додивився: <b>' + fmtNum(MV.part) + '</b>'));
            if (MV.none) pills.appendChild(div('lr-pill', 'без тайм-коду: <b>' + fmtNum(MV.none) + '</b>'));
            after.appendChild(pills);
        }
        else if (byLaunch) after.appendChild(div('lr-sub', plural(shown, 'фільм запущено', 'фільми запущено', 'фільмів запущено')));
        else after.appendChild(div('lr-sub', plural(shown, 'фільм переглянуто повністю', 'фільми переглянуто повністю', 'фільмів переглянуто повністю')));
        if (!byHist && !byLaunch && M.started) after.appendChild(div('lr-pill', 'і ще ' + M.started + ' розпочато, але не завершено'));
        if (!byHist && !byLaunch && LM.length > M.count) after.appendChild(div('lr-pill', 'усього в історії запусків: ' + LM.length));
        c.appendChild(after);
        el.appendChild(c);
        ctx.count(big, shown, 2200, 1700);
        if (byHist) ctx.note('Список — з твоєї історії переглядів CUB. «До кінця» — збережена позиція ≥' + DONE + '% або ти дійшов до фінальних титрів.' + (MV.none ? ' «Без тайм-коду» — Lampa не зберегла позицію (зовнішній плеєр, інший пристрій), тож невідомо, чи фільм додивлено.' : ''));
        else ctx.note(byLaunch
            ? 'Lampa додає фільм в «Історію» при запуску, а прогрес перегляду (≥' + DONE + '%) збережено не для всіх. Тому це кількість запусків, а не повних переглядів.'
            : 'Переглянутим вважається фільм, дивлений щонайменше до ' + DONE + '% тривалості. Просто запуски не враховуються.');
    }
};

/* ---------------- 4. Серіали ---------------- */
var SceneSeries = {
    id: 'series', dur: 9500, tone: 'ice', fx: 'drift',
    build: function (S, ctx) {
        var el = ctx.el, Se = S.series, LS = S.launched.series, SV = S.sv;
        var byHist = S.launched.cub && SV.total > 0;
        var byLaunch = !byHist && !Se.count && LS.length > 0;
        var shownCount = byHist ? SV.total : (byLaunch ? LS.length : Se.count);
        var epN = byHist ? Math.max(SV.histEps, Se.episodes) : Se.episodes;
        el.className += ' s-series';
        var left = div('lr-left');
        var n1 = div('n1');
        n1.appendChild(div('lr-kicker', 'Серіали'));
        var big = div('lr-big lr-grad lr-glow', '0');
        n1.appendChild(big);
        n1.appendChild(div('lr-h2', plural(shownCount, 'серіал', 'серіали', 'серіалів') + (byLaunch ? ' запущено' : '')));
        left.appendChild(n1);
        var n2 = div('n2 lr-mt2');
        var eps = div('lr-h1', '0');
        n2.appendChild(eps);
        n2.appendChild(div('lr-sub', byHist ? plural(epN, 'серія в історії переглядів', 'серії в історії переглядів', 'серій в історії переглядів') : plural(epN, 'епізод переглянуто', 'епізоди переглянуто', 'епізодів переглянуто')));
        if (byHist && Se.episodes) n2.appendChild(div('lr-pill ok', '✓ до кінця за тайм-кодом: <b>' + fmtNum(Se.episodes) + '</b>'));
        if (epN) left.appendChild(n2);
        el.appendChild(left);

        var deck = div('lr-deck');
        var list = (byHist ? SV.list : (byLaunch ? LS : Se.list)).slice(0, 4);
        for (var i = 0; i < list.length; i++) {
            var it = list[i];
            var card = div('lr-card');
            card.appendChild(pimg(posterOf(it.card, 'w342')));
            card.appendChild(div('cap', '<b>' + esc(it.title) + '</b>' + (it.eps ? '<span>' + it.eps + ' ' + plural(it.eps, 'епізод', 'епізоди', 'епізодів') + '</span>' : '')));
            card.style.left = (i * 12.6) + 'em';
            card.style.zIndex = 10 - i;
            tf(card, 'translate3d(0,' + (i % 2 ? 1.8 : -0.8) + 'em,0) rotateY(' + (-10 + i * 5) + 'deg)');
            anim(card, 1100 + i * 420);
            deck.appendChild(card);
        }
        el.appendChild(deck);
        ctx.count(big, shownCount, 1600, 600);
        if (epN) ctx.count(eps, epN, 2000, 1400);
        if (byHist) ctx.note('Серіали й серії — з твоєї історії переглядів CUB.' + (Se.episodes ? ' «До кінця» — серії з позицією ≥' + DONE + '%.' : ''));
        if (byLaunch) ctx.note('Це серіали з «Історії» Lampa (запуски). Повністю переглянутих серій із збереженим прогресом не знайдено.');
    }
};

/* ---------------- 5. Жанр року ---------------- */
var SceneGenre = {
    id: 'genre', dur: 9500, tone: 'hot', fx: 'drift',
    build: function (S, ctx) {
        var el = ctx.el, G = S.genre;
        el.className += ' s-genre';
        var mos = div('lr-mosaic');
        var tiles = ctx.lite ? 20 : 40;
        var src = G.posters.length ? G.posters : S.posters;
        for (var i = 0; i < tiles; i++) {
            var cell = div('');
            if (src.length) cell.appendChild(pimg(src[i % src.length]));
            mos.appendChild(cell);
        }
        el.appendChild(mos);
        el.appendChild(div('lr-shade'));
        el.appendChild(div('lr-blob'));

        var c = div('lr-center');
        c.appendChild(div('lr-kicker k', 'Жанр ' + (S.all ? 'твоєї історії' : 'року')));
        c.appendChild(div('gname lr-grad', esc(cap(G.name))));
        var R = 54, L = 2 * Math.PI * R;
        var ring = div('lr-ringbox',
            '<svg viewBox="0 0 120 120"><defs><linearGradient id="lrgr" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f0abfc"/><stop offset="1" stop-color="#7c3aed"/></linearGradient></defs>' +
            '<circle cx="60" cy="60" r="' + R + '" fill="none" stroke="rgba(255,255,255,.12)" stroke-width="8"/>' +
            '<circle class="fg" cx="60" cy="60" r="' + R + '" fill="none" stroke="url(#lrgr)" stroke-width="8" stroke-linecap="round" stroke-dasharray="' + L.toFixed(1) + '" stroke-dashoffset="' + L.toFixed(1) + '"/></svg>' +
            '<div class="val"><b>0%</b><span>' + G.count + ' з ' + G.total + ' ' + plural(G.total, 'тайтлу', 'тайтлів', 'тайтлів') + '</span></div>');
        c.appendChild(ring);
        if (G.others.length) {
            var o = div('lr-others');
            for (var j = 0; j < G.others.length; j++) o.appendChild(div('', esc(cap(G.others[j].name)) + '<b>' + G.others[j].pct + '%</b>'));
            c.appendChild(o);
        }
        el.appendChild(c);
        ctx.t(function () {
            ring.querySelector('circle.fg').setAttribute('stroke-dashoffset', (L * (1 - G.pct / 100)).toFixed(1));
        }, 2100);
        ctx.count(ring.querySelector('.val b'), G.pct, 2300, 2100, function (v) { return v + '%'; });
        ctx.note('Відсоток — частка ' + (S.tasteLaunched ? (S.launched.cub ? 'фільмів і серіалів з історії переглядів' : 'переглянутих і запущених фільмів і серіалів') : 'переглянутих фільмів і серіалів') + ', у яких є цей жанр (за даними TMDB). Один тайтл може мати кілька жанрів.');
    }
};

/* ---------------- 6. Актор року ---------------- */
var SceneActor = {
    id: 'actor', dur: 9500, tone: 'dark', fx: 'drift',
    build: function (S, ctx) {
        var el = ctx.el, A = S.actor;
        el.className += ' s-actor';
        el.appendChild(div('lr-beam'));
        var pt = div('lr-portrait');
        if (A.photo) pt.appendChild(pimg(A.photo));
        else pt.appendChild(div('noimg', esc(A.name.charAt(0))));
        pt.appendChild(div('mask'));
        el.appendChild(pt);

        var r = div('lr-right');
        r.appendChild(div('lr-kicker k', 'Актор ' + (S.all ? 'твоєї історії' : 'року')));
        r.appendChild(div('aname lr-glow', letters(A.name, 2000, 55)));
        r.appendChild(div('lr-sub lr-mt cnt', 'Зустрічався у <b>' + A.count + '</b> ' + plural(A.count, 'твоєму проєкті', 'твоїх проєктах', 'твоїх проєктах')));
        var row = div('lr-row');
        for (var i = 0; i < A.posters.length; i++) {
            var p = poster(A.posters[i]);
            anim(p, 3700 + i * 160);
            row.appendChild(p);
        }
        r.appendChild(row);
        el.appendChild(r);
        ctx.note('Враховано головний акторський склад (до 12 імен) кожного ' + (S.tasteLaunched ? (S.launched.cub ? 'фільму чи серіалу з історії переглядів' : 'переглянутого чи запущеного фільму чи серіалу') : 'переглянутого фільму чи серіалу') + ' за даними TMDB.');
    }
};

/* ---------------- 7. Топ-3 ---------------- */
var SceneTop = {
    id: 'top', dur: 10500, tone: 'gold', fx: 'drift',
    build: function (S, ctx) {
        var el = ctx.el, T = S.top;
        el.className += ' s-top';
        var head = div('head');
        head.appendChild(div('lr-kicker', T.length > 1 ? 'Твої улюблені фільми' : 'Твій фільм ' + (S.all ? 'в історії' : 'року')));
        head.appendChild(div('lr-sub lr-mt', esc(S.topBasis)));
        el.appendChild(head);

        var pod = div('lr-podium');
        var order = T.length === 3 ? [1, 0, 2] : (T.length === 2 ? [0, 1] : [0]);
        var delays = { 0: 2800, 1: 1600, 2: 600 };
        if (T.length < 3) delays = { 0: 600, 1: 1500 };
        for (var i = 0; i < order.length; i++) {
            var idx = order[i], m = T[idx];
            var p = div('lr-pod p' + (idx + 1));
            var pic = div('pic');
            pic.appendChild(pimg(posterOf(m.card, idx === 0 ? 'w500' : 'w342')));
            p.appendChild(div('num', String(idx + 1)));
            p.appendChild(pic);
            var meta = [];
            if (cardYear(m.card)) meta.push(cardYear(m.card));
            if (m.views > 1) meta.push(m.views + ' ' + plural(m.views, 'перегляд', 'перегляди', 'переглядів'));
            if (m.card && m.card.vote_average) meta.push('TMDB ' + (+m.card.vote_average).toFixed(1));
            p.appendChild(div('t', esc(m.title)));
            p.appendChild(div('m', esc(meta.join(' · '))));
            anim(p, delays[idx]);
            pod.appendChild(p);
        }
        el.appendChild(pod);
        ctx.t(function () { ctx.app.fx.setMode('burst'); }, (delays[0] || 600) + 500);
    },
    leave: function (ctx) { ctx.app.fx.setMode('drift'); }
};

/* ---------------- 8. Час перегляду ---------------- */
var SceneTime = {
    id: 'time', dur: 9500, tone: '', fx: 'warp',
    build: function (S, ctx) {
        var el = ctx.el, T = S.time, t = hm(T.total);
        el.className += ' s-time';
        el.appendChild(div('lr-pulse', '<i></i><i></i><i></i>'));
        var c = div('lr-center');
        var approx = T.est > 0;
        c.appendChild(div('lr-kicker k', (approx ? 'Приблизний час' : 'Час') + ' перегляду ' + S.when));
        var clock = div('lr-clock');
        var vh = div('v lr-grad lr-glow', '0'), vm = div('v lr-grad lr-glow', '0');
        if (t.h) {
            clock.appendChild(vh);
            clock.appendChild(div('u', 'год'));
        }
        clock.appendChild(vm);
        clock.appendChild(div('u', 'хв'));
        c.appendChild(clock);

        var days = T.total / 86400, fact;
        if (days >= 1) {
            var D = Math.floor(days), Hh = Math.floor((T.total % 86400) / 3600);
            fact = 'Це ' + D + ' ' + plural(D, 'доба', 'доби', 'діб') + (Hh ? ' і ' + Hh + ' год' : '') + ' безперервного кіно';
        } else if (T.total >= 7200) {
            var f = Math.floor(T.total / 7200);
            fact = 'Стільки тривають ' + f + ' ' + plural(f, 'двогодинний фільм', 'двогодинні фільми', 'двогодинних фільмів');
        } else {
            fact = 'Кожна хвилина — твоя';
        }
        c.appendChild(div('lr-sub lr-mt2 fact', fact));
        el.appendChild(c);
        if (t.h) ctx.count(vh, t.h, 2600, 900);
        ctx.count(vm, t.m, 2000, 1200);
        ctx.t(function () { ctx.app.fx.speed = 2.5; }, 900);
        ctx.t(function () { ctx.app.fx.speed = 0.8; }, 3600);

        var note;
        if (T.exact > 0 && T.est > 0) note = 'Точно зафіксовано плагіном: ' + hmText(T.exact) + '. Ще ≈' + hmText(T.est) + ' оцінено за збереженими позиціями перегляду Lampa (без урахування повторів і перемотувань).';
        else if (T.est > 0) note = 'Оцінка за збереженими позиціями перегляду Lampa — без урахування повторів і перемотувань. Точний облік часу ведеться з моменту встановлення плагіна.';
        else note = 'Рахується лише реальне відтворення відео у плеєрі Lampa — без пауз, перемотувань і часу в меню.';
        ctx.note(note);
    },
    leave: function (ctx) { ctx.app.fx.speed = 1; }
};

/* ---------------- 9. Звички ---------------- */
function habitTiles(S) {
    var H = S.habits, tiles = [], i, order, bars;
    if (H.weekday) {
        order = [1, 2, 3, 4, 5, 6, 0];
        bars = [];
        for (i = 0; i < 7; i++) bars.push({ v: H.weekday.bars[order[i]], hi: order[i] === H.weekday.idx });
        tiles.push({ k: 'Найактивніший день', v: cap(WEEKDAYS[H.weekday.idx]), s: H.weekday.src === 'time' ? 'за часом перегляду' : (H.weekday.src === 'hist' ? 'за історією переглядів' : 'за кількістю завершених переглядів'), bars: bars });
    }
    if (H.hour) {
        bars = [];
        for (i = 0; i < 24; i++) bars.push({ v: H.hour.bars[i], hi: i === H.hour.idx });
        tiles.push({ k: 'Улюблений час', v: pad2(H.hour.idx) + ':00–' + pad2((H.hour.idx + 1) % 24) + ':00', s: H.hour.src === 'time' ? 'пік за часом перегляду' : (H.hour.src === 'hist' ? 'коли найчастіше дивишся' : 'коли найчастіше завершуєш перегляд'), bars: bars });
    }
    if (H.longest) {
        var d = parseDay(H.longest.day);
        tiles.push({ k: 'Найдовший день', v: d.getDate() + ' ' + MONTHS_GEN[d.getMonth()], s: hmText(H.longest.sec) + ' перегляду за день' + (S.all ? ' (' + d.getFullYear() + ')' : '') });
    }
    if (H.topSeries) {
        tiles.push({ k: 'Серіал №1', v: H.topSeries.title, sm: true, s: H.topSeries.eps + ' ' + plural(H.topSeries.eps, 'епізод', 'епізоди', 'епізодів'), poster: posterOf(H.topSeries.card, 'w185') });
    }
    if (H.activeDays) tiles.push({ k: 'Днів з кіно', v: fmtNum(H.activeDays), s: 'днів, коли ти щось дивився' });
    if (H.histEpisodes > H.episodes) tiles.push({ k: 'Серій в історії', v: fmtNum(H.histEpisodes), s: H.episodes ? fmtNum(H.episodes) + ' з них — до кінця за тайм-кодом' : 'за історією переглядів CUB' });
    else if (H.episodes) tiles.push({ k: 'Епізодів переглянуто', v: fmtNum(H.episodes), s: 'повністю, до ' + DONE + '% і більше' });
    if (H.rewatches !== null && H.rewatches !== undefined) {
        tiles.push({ k: 'Повторні перегляди', v: fmtNum(H.rewatches), s: H.rewatches ? 'фільми й серії, які ти переглянув знову' : 'повторів поки не зафіксовано' });
    }
    return tiles;
}

var SceneHabits = {
    id: 'habits', dur: 11500, tone: 'ice', fx: 'drift',
    build: function (S, ctx) {
        var el = ctx.el, tiles = habitTiles(S), H = S.habits;
        el.className += ' s-habits';
        var head = div('head');
        head.appendChild(div('lr-kicker', 'Твої звички'));
        head.appendChild(div('lr-h2 lr-mt', 'Як ти дивишся кіно'));
        el.appendChild(head);
        var box = div('lr-tiles');
        var barEls = [];
        for (var i = 0; i < tiles.length; i++) {
            var T = tiles[i];
            var t = div('lr-tile');
            t.appendChild(div('tk', esc(T.k)));
            t.appendChild(div('tv' + (T.sm ? ' sm' : ''), esc(T.v)));
            if (T.sm) t.lastChild.style.fontSize = '1.45em';
            t.appendChild(div('ts', esc(T.s)));
            if (T.poster) {
                var mi = div('mini');
                mi.appendChild(pimg(T.poster));
                t.appendChild(mi);
                t.style.paddingRight = '6.5em';
            }
            if (T.bars) {
                var bb = div('lr-bars'), mx = 0, j;
                for (j = 0; j < T.bars.length; j++) mx = Math.max(mx, T.bars[j].v || 0);
                for (j = 0; j < T.bars.length; j++) {
                    var b = document.createElement('i');
                    if (T.bars[j].hi) b.className = 'hi';
                    b._h = mx ? Math.max(0.04, (T.bars[j].v || 0) / mx) : 0.04;
                    bb.appendChild(b);
                    barEls.push(b);
                }
                t.appendChild(bb);
            }
            anim(t, 700 + i * 260);
            box.appendChild(t);
        }
        el.appendChild(box);
        ctx.t(function () {
            for (var k = 0; k < barEls.length; k++) tf(barEls[k], 'scaleY(' + barEls[k]._h.toFixed(3) + ')');
        }, 700 + tiles.length * 260 + 300);

        var notes = [];
        if (H.weekday && H.weekday.src === 'hist') notes.push('День і час — за датами з твоєї історії переглядів CUB.');
        else if (H.weekday && H.weekday.src === 'count') notes.push('День і час визначено за моментами завершення переглядів, які зберігає Lampa.');
        else if (H.weekday && S.since) {
            var sd = new Date(S.since);
            notes.push('Дні та години — за реальним часом відтворення з ' + sd.getDate() + ' ' + MONTHS_GEN[sd.getMonth()] + ' ' + sd.getFullYear() + ' (встановлення плагіна).');
        }
        if (H.rewatches === null) notes.push('Повторні перегляди почнуть рахуватися з моменту встановлення плагіна.');
        if (notes.length) ctx.note(notes.join(' '));
    }
};

/* ---------------- 10. Фінал ---------------- */
var SceneFinal = {
    id: 'final', dur: 0, tone: 'hot', fx: 'burst',
    build: function (S, ctx) {
        var el = ctx.el, app = ctx.app, cards = [];
        el.className += ' s-final';
        var head = div('head');
        head.appendChild(div('lr-kicker', 'LAMPA RECAP'));
        var title = S.all ? 'ЦЕ ТВОЯ ІСТОРІЯ В LAMPA' : 'ЦЕ БУВ ТВІЙ ' + S.year + ' РІК У LAMPA';
        head.appendChild(div('lr-h1 lr-mt lr-glow', letters(title, 300, 35)));
        el.appendChild(head);

        var ms = movieSummary(S), ss = seriesSummary(S);
        if (ms) cards.push({ k: 'Фільми', v: ms.v, s: ms.s });
        if (ss) cards.push({ k: 'Серіали', v: ss.v, s: ss.s });
        if (S.time.total >= 60) {
            var t = hm(S.time.total);
            cards.push({ k: 'Час перегляду', v: (S.time.est ? '≈' : '') + (t.h ? fmtNum(t.h) + ' год' : t.m + ' хв'), s: t.h ? t.m + ' хв' : '' });
        }
        if (S.genre) cards.push({ k: 'Жанр року', v: cap(S.genre.name), sm: true, s: S.genre.pct + '% тайтлів' });
        if (S.actor) cards.push({ k: 'Актор року', v: S.actor.name, sm: true, s: S.actor.count + ' ' + plural(S.actor.count, 'проєкт', 'проєкти', 'проєктів') });
        if (S.top.length) cards.push({ k: 'Фільм №1', v: S.top[0].title, sm: true, s: cardYear(S.top[0].card), poster: posterOf(S.top[0].card, 'w185') });
        if (S.habits.weekday) cards.push({ k: 'Улюблений день', v: cap(WEEKDAYS[S.habits.weekday.idx]), sm: true, s: S.habits.hour ? 'пік о ' + pad2(S.habits.hour.idx) + ':00' : '' });
        if (S.habits.rewatches) cards.push({ k: 'Повтори', v: fmtNum(S.habits.rewatches), s: 'переглянуто знову' });

        var grid = div('lr-grid');
        for (var i = 0; i < cards.length && i < 8; i++) {
            var C = cards[i];
            var fc = div('lr-fcard');
            if (C.poster) {
                var bg = div('bg');
                bg.appendChild(pimg(C.poster));
                fc.appendChild(bg);
            }
            fc.appendChild(div('fk', esc(C.k)));
            fc.appendChild(div('fv' + (C.sm ? ' sm' : ''), esc(C.v)));
            if (C.s) fc.appendChild(div('fs', esc(C.s)));
            tf(fc, 'translate3d(' + rand(-40, 40).toFixed(1) + 'em,' + rand(-25, 25).toFixed(1) + 'em,0) rotate(' + rand(-40, 40).toFixed(0) + 'deg) scale(' + rand(0.3, 0.7).toFixed(2) + ')');
            anim(fc, 500 + i * 110);
            grid.appendChild(fc);
        }
        el.appendChild(grid);

        var btns = div('lr-fbtns');
        var b1 = div('lr-btn', '↺ Переглянути ще раз'), b2 = div('lr-btn', 'Поділитися'), b3 = div('lr-btn', 'Вийти');
        b1._act = function () { app.replay(); };
        b2._act = function () { app.share(); };
        b3._act = function () { app.close(); };
        btns.appendChild(b1); btns.appendChild(b2); btns.appendChild(b3);
        el.appendChild(btns);
        ctx.setButtons([b1, b2, b3], 0);

        var notes = [];
        if (S.unmatched) notes.push(S.unmatched + ' ' + plural(S.unmatched, 'завершений перегляд', 'завершені перегляди', 'завершених переглядів') + ' не вдалося зіставити з карткою: вони враховані лише в часі та звичках.');
        if (S.undated) notes.push(S.undated + ' ' + plural(S.undated, 'запис', 'записи', 'записів') + ' історії без дати (стара версія Lampa) не увійшли в підсумки року — їх видно в режимі «весь час».');
        if (notes.length) ctx.note(notes.join(' '));
    }
};

/* ---------------- Порожня історія ---------------- */
var SceneEmpty = {
    id: 'empty', dur: 0, tone: 'dark', fx: 'drift',
    build: function (S, ctx) {
        var el = ctx.el, app = ctx.app;
        var c = div('lr-center');
        c.appendChild(div('lr-kicker', 'LAMPA RECAP'));
        c.appendChild(div('lr-h1 lr-mt lr-grad', S.all ? 'Історія поки порожня' : 'За ' + S.year + ' рік ще немає переглядів'));
        var sub = div('lr-sub lr-mt2', 'Recap будується лише з реальних даних: фільм чи серія вважаються переглянутими, коли їх подивились щонайменше до ' + DONE + '%.<br>Дивись кіно в Lampa — плагін уже веде облік, і твої підсумки зʼявляться тут.');
        sub.style.maxWidth = '40em';
        c.appendChild(sub);
        if (S.diag) {
            var dg = div('lr-pill', 'Діагностика: записів прогресу Lampa — ' + S.diag.timeline + ' (завершених ' + S.diag.done + '), карток в історії — ' + S.diag.history + ', усього карток — ' + S.diag.cards + ', зіставлено — ' + S.diag.matched + ', історія CUB — ' + (S.diag.cub < 0 ? 'синхронізацію вимкнено' : S.diag.cub + ' записів'));
            dg.style.marginTop = '2em';
            c.appendChild(dg);
        }
        var btns = div('lr-fbtns');
        btns.style.position = 'relative';
        btns.style.bottom = 'auto';
        btns.style.marginTop = '3em';
        var list = [];
        if (!S.all) {
            var ball = div('lr-btn', 'Показати за весь час');
            ball._act = function () { app.setPeriod(true); };
            list.push(ball);
            btns.appendChild(ball);
        }
        var bx = div('lr-btn', 'Закрити');
        bx._act = function () { app.close(); };
        list.push(bx);
        btns.appendChild(bx);
        c.appendChild(btns);
        el.appendChild(c);
        ctx.setButtons(list, 0);
    }
};

function habitsAvailable(S) { return habitTiles(S).length >= 2; }

function buildSceneList(S) {
    if (S.empty) return [SceneIntro, SceneEmpty];
    var list = [SceneIntro, SceneTunnel];
    if (S.movies.count || S.launched.movies.length) list.push(SceneMovies);
    if (S.series.count || S.launched.series.length) list.push(SceneSeries);
    if (S.genre) list.push(SceneGenre);
    if (S.actor) list.push(SceneActor);
    if (S.top.length) list.push(SceneTop);
    if (S.time.total >= 60) list.push(SceneTime);
    if (habitsAvailable(S)) list.push(SceneHabits);
    list.push(SceneFinal);
    return list;
}

/* ---- 07_app.js ---- */
/* ========================================================================
 * 07_app — рушій історії: оверлей, сцени, прогрес, автоперехід, пульт.
 *
 * Пульт (через Lampa.Controller, як у вбудованих компонентах):
 *   ◀ / ▶      — попередня / наступна сцена (на заставці й фіналі — фокус кнопок)
 *   OK         — далі (або натиснути кнопку у фокусі)
 *   ▲ / ▼      — пауза / продовжити
 *   Назад      — вийти з Recap
 * Миша/тач: кнопки внизу, клік по лівій третині — назад, по решті — далі.
 * ===================================================================== */

function Ctx(el, app, def) {
    this.el = el;
    this.app = app;
    this.def = def;
    this.lite = app.lite;
    this.tm = [];
    this.rafs = [];
    this.dead = false;
    this.buttons = [];
    this.focus = 0;
}

Ctx.prototype.t = function (fn, ms) {
    var self = this;
    var id = setTimeout(function () { if (!self.dead) fn(); }, ms);
    this.tm.push(id);
    return id;
};

/* Анімований лічильник з easeOutExpo */
Ctx.prototype.count = function (el, to, ms, delay, fmt) {
    var self = this;
    fmt = fmt || fmtNum;
    el.textContent = fmt(0);
    this.t(function () {
        var t0 = 0;
        function step(ts) {
            if (self.dead) return;
            if (!t0) t0 = ts || now();
            var k = Math.min(1, ((ts || now()) - t0) / ms);
            var e = k === 1 ? 1 : 1 - Math.pow(2, -10 * k);
            el.textContent = fmt(Math.round(to * e));
            if (k < 1) self.rafs.push(raf(step));
        }
        self.rafs.push(raf(step));
    }, delay || 0);
};

Ctx.prototype.note = function (text) {
    var n = div('lr-note', esc(text));
    this.el.appendChild(n);
};

Ctx.prototype.setButtons = function (list, focus) {
    this.buttons = list || [];
    var self = this;
    for (var i = 0; i < this.buttons.length; i++) {
        (function (b, idx) {
            b.onclick = function (e) {
                if (e && e.stopPropagation) e.stopPropagation();
                self.setFocus(idx);
                if (b._act) b._act();
            };
            b.onmouseenter = function () { self.setFocus(idx); };
        })(this.buttons[i], i);
    }
    this.setFocus(focus || 0);
};

Ctx.prototype.setFocus = function (i) {
    if (!this.buttons.length) return;
    this.focus = Math.max(0, Math.min(this.buttons.length - 1, i));
    for (var k = 0; k < this.buttons.length; k++) {
        var b = this.buttons[k];
        b.className = b.className.replace(/\s*is-focus/g, '') + (k === this.focus ? ' is-focus' : '');
    }
};

Ctx.prototype.kill = function () {
    this.dead = true;
    for (var i = 0; i < this.tm.length; i++) clearTimeout(this.tm[i]);
    for (var j = 0; j < this.rafs.length; j++) caf(this.rafs[j]);
    this.tm = [];
    this.rafs = [];
    for (var b = 0; b < this.buttons.length; b++) this.buttons[b].onclick = this.buttons[b].onmouseenter = null;
    this.buttons = [];
};

var App = {
    root: null,
    opened: false,

    yearLabel: function () { return this.period.all ? 'ALL TIME' : this.period.year; },

    /* Попередній вибір періоду (без історії CUB); після її завантаження Stats.build уточнює */
    defaultPeriod: function () {
        try { return Stats.choosePeriod(); } catch (e) {}
        return { all: true, year: new Date().getFullYear() };
    },

    quality: function () {
        var q = sfield(SETTING_QUALITY);
        if (!q) q = sget(SETTING_QUALITY, 'auto');
        return q === 'full' || q === 'lite' ? q : 'auto';
    },

    detectLite: function () {
        var q = this.quality();
        if (q === 'full') return false;
        if (q === 'lite') return true;
        var lite = false;
        try {
            var P = lampa().Platform;
            if (P && P.is && (P.is('orsay') || P.is('netcast'))) lite = true;
        } catch (e) {}
        if (sfield('light_version') === true) lite = true;
        return lite;
    },

    open: function () {
        if (this.opened) return;
        this.opened = true;
        injectCss();
        var self = this;

        try { this.prevController = lampa().Controller.enabled().name; } catch (e) { this.prevController = 'content'; }

        this.lite = this.detectLite();
        this.period = this.defaultPeriod();
        this.autoPeriod = true;
        this.S = null;
        this.scenes = [SceneIntro];
        this.idx = -1;
        this.paused = false;
        this.locked = false;

        var root = this.root = div('lr' + (this.lite ? ' lr--lite' : ''));
        var canvas = document.createElement('canvas');
        canvas.className = 'lr-fx';
        root.appendChild(div('lr-aura', '<i class="a1"></i><i class="a2"></i><i class="a3"></i>'));
        root.appendChild(canvas);
        this.stage = div('lr-stage');
        root.appendChild(this.stage);
        root.appendChild(div('lr-grain'));
        root.appendChild(div('lr-vignette'));

        this.hud = div('lr-hud lr-hidden');
        this.progress = div('lr-progress');
        this.hud.appendChild(this.progress);
        this.top = div('lr-top', '<span><b>LAMPA</b> RECAP</span><span class="per"></span>');
        this.hud.appendChild(this.top);
        root.appendChild(this.hud);

        this.nav = div('lr-nav lr-hidden');
        this.nav.appendChild(div('lr-hint', '◀ ▶ сцени · OK далі · ▲ пауза · Назад — вихід'));
        var g = div('lr-group');
        this.bPrev = div('lr-btn', '◀ Назад');
        this.bPause = div('lr-btn', '❚❚');
        this.bNext = div('lr-btn', 'Далі ▶');
        g.appendChild(this.bPrev); g.appendChild(this.bPause); g.appendChild(this.bNext);
        this.nav.appendChild(g);
        root.appendChild(this.nav);
        this.bPrev.onclick = function (e) { e.stopPropagation(); self.prev(); };
        this.bNext.onclick = function (e) { e.stopPropagation(); self.next(); };
        this.bPause.onclick = function (e) { e.stopPropagation(); self.togglePause(); };

        this.stage.onclick = function (e) {
            var c = self.cur;
            if (!c || c.ctx.buttons.length || self.idx <= 0) return;
            var x = e.clientX / (window.innerWidth || 1);
            if (x < 0.33) self.prev(); else self.next();
        };
        this.onMove = function (e) { self.parallax(e); };
        root.addEventListener('mousemove', this.onMove);

        document.body.appendChild(root);
        this.onResize = function () { self.resize(); };
        window.addEventListener('resize', this.onResize);
        this.resize();

        this.fx = new FX(canvas, this.lite);
        this.fx.start();

        this.bindController();
        this.quickPosters = this.collectQuickPosters();
        this.go(0, 1);

        setTimeout(function () { if (self.root) self.root.className += ' lr--on'; }, 30);

        /* якщо пристрій не тягне — вмикаємо lite на льоту */
        if (this.quality() === 'auto') this.probe = probeFps(function (fps) {
            if (fps < 32 && self.root && !self.lite) {
                self.lite = true;
                self.root.className += ' lr--lite';
                if (self.fx) { self.fx.lite = true; self.fx.seed(); }
            }
        });

        this.load();
    },

    collectQuickPosters: function () {
        var out = [], cards = gatherCards().cards;
        for (var k in cards) {
            var p = posterOf(cards[k], 'w185');
            if (p) out.push(p);
            if (out.length >= 40) break;
        }
        return out;
    },

    load: function () {
        var self = this;
        if (this.builder) this.builder.stop();
        this.S = null;
        this.builder = Stats.build({ all: this.period.all, year: this.period.year, auto: this.autoPeriod }, function (text, frac) {
            if (self.cur && self.cur.def === SceneIntro && self.cur.ctx.loading) self.cur.ctx.loading(text, frac);
        }, function (S) {
            self.builder = null;
            if (!self.opened) return;
            self.S = S;
            if (S.period && (S.period.all !== self.period.all || S.period.year !== self.period.year)) {
                self.period = S.period;
                var yl = self.root && self.root.querySelector('.lr-year');
                if (yl) yl.textContent = String(self.yearLabel());
            }
            self.scenes = buildSceneList(S);
            self.buildProgress();
            if (self.cur && self.cur.def === SceneIntro) {
                /* дати логотипу дограти */
                self.cur.ctx.t(function () { self.cur.ctx.ready(); }, 600);
            }
        });
    },

    togglePeriod: function () {
        this.setPeriod(!this.period.all);
    },

    setPeriod: function (all) {
        this.autoPeriod = false;
        this.period = { all: all, year: this.period.year };
        this.scenes = [SceneIntro];
        this.go(0, -1, true);
        this.load();
    },

    begin: function () {
        if (!this.S) return;
        if (this.scenes.length > 1) this.go(1, 1);
    },

    replay: function () {
        this.go(1, -1);
    },

    resize: function () {
        if (!this.root) return;
        var w = window.innerWidth || 1280, h = window.innerHeight || 720;
        this.root.style.fontSize = (Math.min(w / 1920, h / 1080) * 20).toFixed(3) + 'px';
        if (this.fx) this.fx.resize();
    },

    parallax: function (e) {
        if (this.lite || !this.cur) return;
        var w = window.innerWidth || 1, h = window.innerHeight || 1;
        var dx = (e.clientX / w - 0.5), dy = (e.clientY / h - 0.5);
        tf(this.stage, 'translate3d(' + (-dx * 1.2).toFixed(2) + 'em,' + (-dy * 0.8).toFixed(2) + 'em,0)');
        tf(this.root.querySelector('.lr-aura'), 'translate3d(' + (dx * 2.5).toFixed(2) + 'em,' + (dy * 2).toFixed(2) + 'em,0)');
    },

    buildProgress: function () {
        this.progress.innerHTML = '';
        this.segs = [];
        for (var i = 1; i < this.scenes.length; i++) {
            var s = div('lr-seg', '<b></b>');
            this.progress.appendChild(s);
            this.segs.push(s);
        }
        var per = this.top.querySelector('.per');
        if (per) per.textContent = this.period.all ? 'Весь час' : String(this.period.year);
    },

    updateProgress: function () {
        if (!this.segs) return;
        for (var i = 0; i < this.segs.length; i++) {
            var seg = this.segs[i], n = i + 1;
            var fresh = document.createElement('b');
            seg.replaceChild(fresh, seg.firstChild);
            seg.className = 'lr-seg' + (n < this.idx ? ' is-done' : '');
            if (n === this.idx) {
                var d = this.scenes[n].dur;
                if (d) {
                    seg.className += ' is-run';
                    fresh.style.webkitAnimationDuration = d + 'ms';
                    fresh.style.animationDuration = d + 'ms';
                } else seg.className += ' is-done';
            }
        }
    },

    go: function (i, dir, force) {
        if (!this.opened) return;
        if (i < 0 || i >= this.scenes.length) return;
        if (i === this.idx && !force) return;
        if (this.locked && !force) return;
        var self = this;
        this.locked = true;
        setTimeout(function () { self.locked = false; }, 650);

        this.clearAuto();
        this.paused = false;
        this.root.className = this.root.className.replace(/\s*lr--paused/g, '');
        this.bPause.textContent = '❚❚';

        /* попередня сцена: власна анімація виходу, потім видалення з DOM */
        var old = this.cur;
        if (old) {
            if (old.def.leave) { try { old.def.leave(old.ctx); } catch (e) {} }
            old.ctx.kill();
            old.el.className += ' lr-out' + (dir < 0 ? ' lr-rev' : '');
            var oe = old.el;
            setTimeout(function () { if (oe.parentNode) oe.parentNode.removeChild(oe); }, 950);
        }

        this.idx = i;
        var def = this.scenes[i];
        var el = div('lr-scene lr-in lr-in-' + def.id + (dir < 0 && i > 0 ? ' lr-rev' : ''));
        var ctx = new Ctx(el, this, def);
        this.cur = { el: el, ctx: ctx, def: def };

        this.root.className = this.root.className.replace(/\s*lr-tone-\w+/g, '') + (def.tone ? ' lr-tone-' + def.tone : '');
        if (this.fx) this.fx.setMode(def.fx || 'drift');

        try {
            def.build(this.S || {}, ctx);
        } catch (e) {
            try { console.log('LampaRecap', 'scene error', def.id, e); } catch (e2) {}
            /* зламана сцена не має блокувати історію */
            if (i > 0 && i < this.scenes.length - 1) {
                this.cur = null;
                this.locked = false;
                return this.go(i + (dir < 0 ? -1 : 1), dir, true);
            }
        }
        this.stage.appendChild(el);

        var story = i > 0 && def !== SceneEmpty;
        this.hud.className = 'lr-hud' + (story ? '' : ' lr-hidden');
        var withNav = story && !ctx.buttons.length;
        this.nav.className = 'lr-nav' + (withNav ? '' : ' lr-hidden');
        this.updateProgress();
        if (def.dur) this.startAuto(def.dur);
    },

    startAuto: function (ms) {
        var self = this;
        this.autoLeft = ms;
        this.autoStart = now();
        this.auto = setTimeout(function () {
            self.auto = null;
            self.next(true);
        }, ms);
    },

    clearAuto: function () {
        if (this.auto) clearTimeout(this.auto);
        this.auto = null;
    },

    togglePause: function () {
        if (!this.cur || !this.cur.def.dur) return;
        if (this.paused) {
            this.paused = false;
            this.root.className = this.root.className.replace(/\s*lr--paused/g, '');
            this.bPause.textContent = '❚❚';
            this.startAuto(Math.max(500, this.autoLeft));
        } else {
            this.paused = true;
            this.autoLeft = this.autoLeft - (now() - this.autoStart);
            this.clearAuto();
            this.root.className += ' lr--paused';
            this.bPause.textContent = '▶';
        }
    },

    next: function (auto) {
        if (!this.S) return;
        if (this.idx < this.scenes.length - 1) this.go(this.idx + 1, 1, !!auto);
    },

    prev: function () {
        if (this.idx > 1) this.go(this.idx - 1, -1);
    },

    /* ---------------- пульт ---------------- */
    key: function (k) {
        if (this.overlayKey) return this.overlayKey(k);
        var c = this.cur;
        if (!c) return;
        var B = c.ctx.buttons;
        if (k === 'back') return this.close();
        if (B.length) {
            if (k === 'left') c.ctx.setFocus(c.ctx.focus - 1);
            else if (k === 'right') c.ctx.setFocus(c.ctx.focus + 1);
            else if (k === 'enter') { var b = B[c.ctx.focus]; if (b && b._act) b._act(); }
            else if (k === 'up' && this.idx > 1) this.prev();
            return;
        }
        if (k === 'left') this.prev();
        else if (k === 'right' || k === 'enter') this.next();
        else if (k === 'up' || k === 'down') this.togglePause();
    },

    bindController: function () {
        var self = this, C = lampa().Controller;
        if (!C || !C.add) return;
        C.add('lampa_recap', {
            toggle: function () {
                try { C.collectionSet(self.root); } catch (e) {}
            },
            left: function () { self.key('left'); },
            right: function () { self.key('right'); },
            up: function () { self.key('up'); },
            down: function () { self.key('down'); },
            enter: function () { self.key('enter'); },
            back: function () { self.key('back'); }
        });
        C.toggle('lampa_recap');
    },

    /* ---------------- поділитися ---------------- */
    shareText: function () {
        var S = this.S, L = [];
        L.push('LAMPA RECAP ' + (S.all ? '· весь час' : S.year));
        var ms = movieSummary(S), ss = seriesSummary(S);
        if (ms) L.push('🎬 Фільми: ' + ms.v + (ms.s ? ' (' + ms.s + ')' : ''));
        if (ss) L.push('📺 Серіали: ' + ss.v + (ss.s ? ' (' + ss.s + ')' : ''));
        if (S.time.total >= 60) L.push('⏱ Час перегляду: ' + (S.time.est ? '≈' : '') + hmText(S.time.total));
        if (S.genre) L.push('🎭 Жанр року: ' + cap(S.genre.name) + ' (' + S.genre.pct + '%)');
        if (S.actor) L.push('⭐ Актор року: ' + S.actor.name + ' — ' + S.actor.count + ' ' + plural(S.actor.count, 'проєкт', 'проєкти', 'проєктів'));
        if (S.top.length) L.push('🏆 Фільм №1: ' + S.top[0].title);
        return L.join('\n');
    },

    shareImage: function () {
        var S = this.S, W = 1080, H = 1920;
        var c = document.createElement('canvas');
        c.width = W; c.height = H;
        var g = c.getContext && c.getContext('2d');
        if (!g) return '';
        var bg = g.createLinearGradient(0, 0, W, H);
        bg.addColorStop(0, '#12052a'); bg.addColorStop(0.5, '#2e1065'); bg.addColorStop(1, '#05030b');
        g.fillStyle = bg; g.fillRect(0, 0, W, H);
        var glow = g.createRadialGradient(W * 0.75, H * 0.2, 0, W * 0.75, H * 0.2, 700);
        glow.addColorStop(0, 'rgba(217,70,239,.55)'); glow.addColorStop(1, 'rgba(217,70,239,0)');
        g.fillStyle = glow; g.fillRect(0, 0, W, H);
        g.fillStyle = 'rgba(255,255,255,.85)';
        for (var i = 0; i < 120; i++) {
            g.globalAlpha = Math.random() * 0.6;
            g.fillRect(Math.random() * W, Math.random() * H, 2, 2);
        }
        g.globalAlpha = 1;
        var font = '"Montserrat","Segoe UI",Roboto,Arial,sans-serif';
        g.fillStyle = '#c4b5fd';
        g.font = '700 40px ' + font;
        g.fillText('L A M P A   R E C A P', 90, 190);
        g.fillStyle = '#fff';
        g.font = '900 150px ' + font;
        g.fillText(S.all ? 'ALL TIME' : String(S.year), 84, 340);

        var rows = [];
        var ms2 = movieSummary(S), ss2 = seriesSummary(S);
        if (ms2) rows.push(['ФІЛЬМИ' + (ms2.s ? ' · ' + ms2.s.toUpperCase() : ''), ms2.v]);
        if (ss2) rows.push(['СЕРІАЛИ' + (ss2.s ? ' · ' + ss2.s.toUpperCase() : ''), ss2.v]);
        if (S.time.total >= 60) rows.push(['ЧАС ПЕРЕГЛЯДУ', (S.time.est ? '≈' : '') + hmText(S.time.total)]);
        if (S.genre) rows.push(['ЖАНР РОКУ', cap(S.genre.name)]);
        if (S.actor) rows.push(['АКТОР РОКУ', S.actor.name]);
        if (S.top.length) rows.push(['ФІЛЬМ №1', S.top[0].title]);
        var y = 520;
        for (var r = 0; r < rows.length; r++) {
            g.fillStyle = 'rgba(255,255,255,.08)';
            g.fillRect(84, y - 70, W - 168, 190);
            g.fillStyle = '#c4b5fd';
            g.font = '700 30px ' + font;
            g.fillText(rows[r][0], 120, y - 10);
            g.fillStyle = '#fff';
            g.font = '900 64px ' + font;
            var txt = rows[r][1];
            while (g.measureText(txt).width > W - 260 && txt.length > 4) txt = txt.slice(0, -2);
            if (txt !== rows[r][1]) txt += '…';
            g.fillText(txt, 120, y + 75);
            y += 220;
        }
        g.fillStyle = 'rgba(255,255,255,.5)';
        g.font = '500 30px ' + font;
        g.fillText(S.all ? 'ЦЕ ТВОЯ ІСТОРІЯ В LAMPA' : 'ЦЕ БУВ ТВІЙ ' + S.year + ' РІК У LAMPA', 90, H - 110);
        try { return c.toDataURL('image/png'); } catch (e) { return ''; }
    },

    share: function () {
        var self = this, text = this.shareText(), png = this.shareImage();
        var isTv = false;
        try { isTv = lampa().Platform && lampa().Platform.tv && lampa().Platform.tv(); } catch (e) {}

        if (navigator.share && !isTv) {
            try {
                navigator.share({ title: 'LAMPA RECAP', text: text });
                return;
            } catch (e) {}
        }

        /* показуємо картку на екрані; на ПК — ще й завантажуємо PNG */
        var ov = div('lr-share');
        if (png) ov.appendChild(pimg(png));
        ov.appendChild(div('txt', '<b>Картка твого Recap</b>Текст підсумків скопійовано в буфер обміну (якщо пристрій це дозволяє).' +
            (png && !isTv ? '<br><br>PNG-зображення збережено у завантаження.' : '<br><br>Сфотографуй екран або поділись текстом з іншого пристрою.') +
            '<br><br><span style="opacity:.6">OK або Назад — закрити</span>'));
        this.root.appendChild(ov);

        var copied = function () {}, failed = function () {};
        try {
            if (lampa().Utils && lampa().Utils.copyTextToClipboard) lampa().Utils.copyTextToClipboard(text, copied, failed);
        } catch (e) {}
        if (png && !isTv) {
            try {
                var a = document.createElement('a');
                a.href = png;
                a.download = 'lampa-recap-' + (this.S.all ? 'all' : this.S.year) + '.png';
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
            } catch (e) {}
        }
        this.overlayKey = function (k) {
            if (k === 'enter' || k === 'back') {
                self.overlayKey = null;
                if (ov.parentNode) ov.parentNode.removeChild(ov);
            }
        };
        ov.onclick = function () { self.key('enter'); };
    },

    close: function () {
        if (!this.opened) return;
        this.opened = false;
        this.overlayKey = null;
        if (this.builder) { this.builder.stop(); this.builder = null; }
        if (this.probe) { this.probe.stop(); this.probe = null; }
        this.clearAuto();
        if (this.cur) {
            if (this.cur.def.leave) { try { this.cur.def.leave(this.cur.ctx); } catch (e) {} }
            this.cur.ctx.kill();
        }
        this.cur = null;
        if (this.fx) this.fx.stop();
        this.fx = null;
        window.removeEventListener('resize', this.onResize);
        var root = this.root;
        if (root) {
            root.removeEventListener('mousemove', this.onMove);
            this.stage.onclick = null;
            root.className = root.className.replace(/\s*lr--on/g, '');
            setTimeout(function () { if (root.parentNode) root.parentNode.removeChild(root); }, 650);
        }
        this.root = this.stage = this.hud = this.nav = this.progress = this.segs = null;
        this.S = null;
        Cache.data = null; /* звільняємо пам'ять — кеш уже збережено */
        try { lampa().Controller.toggle(this.prevController || 'content'); } catch (e) {}
    }
};

/* ---- 08_init.js ---- */
/* ========================================================================
 * 08_init — пункт меню, налаштування, запуск трекера.
 * ===================================================================== */

var MENU_ICON = '<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">' +
    '<path d="M12 2.5c-3.6 0-6.5 2.9-6.5 6.5 0 2.3 1.2 4.1 2.7 5.4.6.5.9 1.2.9 2V17h5.8v-.6c0-.8.3-1.5.9-2 1.5-1.3 2.7-3.1 2.7-5.4 0-3.6-2.9-6.5-6.5-6.5z" fill="currentColor"/>' +
    '<rect x="9" y="18.3" width="6" height="1.6" rx=".8" fill="currentColor"/><rect x="10" y="20.6" width="4" height="1.4" rx=".7" fill="currentColor"/></svg>';

function addMenu() {
    try {
        if (!window.$ || document.querySelector('.menu__item[data-action="lampa_recap"]')) return;
        var year = new Date().getFullYear();
        var item = $('<li class="menu__item selector" data-action="lampa_recap"><div class="menu__ico">' + MENU_ICON + '</div><div class="menu__text">Recap ' + year + '</div></li>');
        item.on('hover:enter', function () { App.open(); });
        $('.menu .menu__list').eq(0).append(item);
    } catch (e) {
        try { console.log('LampaRecap', 'menu error', e); } catch (e2) {}
    }
}

function addSettings() {
    var SA = lampa().SettingsApi;
    if (!SA || !SA.addComponent) return;
    try {
        SA.addComponent({ component: 'lampa_recap', name: 'Lampa Recap', icon: MENU_ICON });
        SA.addParam({
            component: 'lampa_recap',
            param: { name: 'lampa_recap_open', type: 'button' },
            field: { name: 'Відкрити Recap', description: 'Анімовані підсумки твого року в кіно' },
            onChange: function () { App.open(); }
        });
        SA.addParam({
            component: 'lampa_recap',
            param: { name: SETTING_TRACK, type: 'trigger', 'default': true },
            field: { name: 'Вести журнал переглядів', description: 'Точний час перегляду, дні, години та повтори. Дані зберігаються лише на цьому пристрої.' }
        });
        SA.addParam({
            component: 'lampa_recap',
            param: { name: SETTING_QUALITY, type: 'select', values: { auto: 'Автоматично', full: 'Максимальна', lite: 'Економна (слабкі ТВ)' }, 'default': 'auto' },
            field: { name: 'Якість анімацій', description: 'Автоматично: плагін сам вмикає економний режим, якщо пристрій не встигає.' }
        });
        SA.addParam({
            component: 'lampa_recap',
            param: { name: 'lampa_recap_clear', type: 'button' },
            field: { name: 'Очистити журнал Recap', description: 'Видаляє лише дані плагіна. Історія Lampa не змінюється.' },
            onChange: function () {
                var C = lampa().Controller, back = 'settings_component';
                try { back = C.enabled().name; } catch (e) {}
                if (lampa().Select && lampa().Select.show) {
                    lampa().Select.show({
                        title: 'Очистити журнал Recap?',
                        items: [{ title: 'Так, очистити', clear: true }, { title: 'Скасувати' }],
                        onSelect: function (a) {
                            if (a.clear) {
                                Journal.clear();
                                Cache.clear();
                                noty('Журнал Recap очищено');
                            }
                            try { C.toggle(back); } catch (e) {}
                        },
                        onBack: function () { try { C.toggle(back); } catch (e) {} }
                    });
                } else {
                    Journal.clear();
                    Cache.clear();
                    noty('Журнал Recap очищено');
                }
            }
        });
    } catch (e) {
        try { console.log('LampaRecap', 'settings error', e); } catch (e2) {}
    }
}

function start() {
    if (window.lampa_recap_started) return;
    window.lampa_recap_started = true;
    Tracker.install();
    addMenu();
    addSettings();
}

window.LampaRecap = {
    version: VERSION,
    open: function () { App.open(); },
    close: function () { App.close(); },
    /* для діагностики з консолі */
    stats: function (opts, cb) {
        return Stats.build(opts || { all: true }, function () {}, cb || function (S) { try { console.log('LampaRecap', S); } catch (e) {} });
    },
    _internal: {
        Cub: Cub, isDone: isDone, Journal: Journal, Tracker: Tracker, Stats: Stats, compute: compute, finalize: finalize, gather: gather,
        App: App, cardKey: cardKey, hashStr: hashStr, plural: plural, buildSceneList: buildSceneList, Cache: Cache
    }
};

if (window.appready) start();
else if (lampa().Listener && lampa().Listener.follow) {
    lampa().Listener.follow('app', function (e) {
        if (e.type === 'ready') start();
    });
}

})();

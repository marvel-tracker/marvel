// שולח התראות. רץ ב-GitHub Actions. הלוג ציבורי: מדפיסים רק מספרים, לעולם לא שמות או תוכן
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const SITE = 'https://marvel-tracker.github.io/marvel/';
const DAY = 86400000;
const HOSTS = ['.googleapis.com', '.push.services.mozilla.com', '.push.apple.com', '.notify.windows.com'];

// החגים והסרטים העתידיים נקראים מתוך האתר עצמו, כדי שלא יהיו שתי רשימות
export function fromSite(html) {
    const cut = (from, to) => { const a = html.indexOf(from), b = html.indexOf(to, a); if (a < 0 || b < 0) throw new Error('missing ' + from); return html.slice(a, b); };
    const autoAt = new Function(cut('var autoKnown = false', 'window.autoSeasonAt = autoAt;') + ';return autoAt;')();
    const start = html.indexOf('SEASONS = {');
    let depth = 0, end = start + 'SEASONS = '.length;
    for (; end < html.length; end++) {
        if (html[end] === '{') depth++;
        else if (html[end] === '}' && --depth === 0) break;
    }
    const seasons = new Function('return ' + html.slice(start + 'SEASONS = '.length, end + 1))();
    const movies = [...html.matchAll(/title: "([^"]+)"[^\n{}]*?releaseDate: "(\d{4}-\d\d-\d\d)"/g)].map((m) => ({ title: m[1], releaseDate: m[2] }));
    return { autoAt, seasons, movies };
}

function israel(now) {
    const p = {};
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
        .formatToParts(new Date(now)).forEach((q) => { p[q.type] = q.value; });
    return { date: p.year + '-' + p.month + '-' + p.day, hour: Number(p.hour) };
}

function findMovies(value, out) {
    if (Array.isArray(value)) value.forEach((v) => findMovies(v, out));
    else if (value && typeof value === 'object') {
        if (typeof value.title === 'string' && /^\d{4}-\d\d-\d\d$/.test(value.releaseDate || '')) out.push(value);
        Object.values(value).forEach((v) => findMovies(v, out));
    } else if (typeof value === 'string' && /^[[{]/.test(value)) { try { findMovies(JSON.parse(value), out); } catch (_) {} }
    return out;
}

const goodSub = (s) => {
    try { const u = new URL(s.endpoint); return u.protocol === 'https:' && HOSTS.some((h) => u.hostname.endsWith(h)) && !!s.keys.p256dh && !!s.keys.auth; } catch (_) { return false; }
};

export async function run({ db, webpush, remove, now, html }) {
    const site = fromSite(html);
    const server = db.collection('pushServer');
    // מפתחות ההתראות נוצרים פעם אחת. הסודי נשמר במקום שאף משתמש לא יכול לקרוא
    let keys = (await server.doc('keys').get()).data();
    if (!keys) { keys = webpush.generateVAPIDKeys(); await server.doc('keys').set(keys); }
    webpush.setVapidDetails(SITE, keys.publicKey, keys.privateKey);
    await db.collection('shared').doc('pushKey').set({ key: keys.publicKey, at: now });

    const state = (await server.doc('state').get()).data() || null;
    const first = !state;
    const since = (state ? state.lastRun : now) - 10 * 60000;   // מרווח לשעונים לא מדויקים
    const sent = new Set((state && state.sent) || []);
    const had = (state && state.had) || {};
    const queue = [];
    let current = null;   // המפתח של ההתראה, כדי לדלג על מכשיר שכבר קיבל אותה מהאתר עצמו
    const once = (key, add) => { if (sent.has(key)) return; sent.add(key); if (!first) { current = key; add(); current = null; } };

    const users = (await db.collection('users').where('push.on', '==', true).get()).docs.map((d) => ({ uid: d.id, push: d.data().push || {} }));
    const banned = new Map((await db.collection('bans').get()).docs.map((d) => [d.id, d.data()]));
    const active = users.filter((u) => { const b = banned.get(u.uid); return !b || (b.until !== 0 && b.until < now); });
    const byId = new Map(active.map((u) => [u.uid, u]));
    const names = {};
    const nameOf = async (uid) => {
        if (!(uid in names)) { const d = (await db.collection('directory').doc(uid).get()).data(); names[uid] = (d && d.name) || ''; }
        return names[uid];
    };
    const push = (uid, type, he, en, tag, k) => { if (byId.has(uid)) queue.push({ uid, type, he, en, tag, k: k || current }); };
    const all = (type, he, en, tag) => active.forEach((u) => push(u.uid, type, he, en, tag));

    const shared = {};
    (await db.collection('shared').get()).docs.forEach((d) => { shared[d.id] = d.data(); });
    for (const [id, d] of Object.entries(shared)) {
        const m = /^(announcement|secret|poll|season)(?:_(.+))?$/.exec(id);
        if (!m) continue;
        const kind = m[1], one = m[2];
        const to = (type, he, en) => one ? push(one, type, he, en, id) : all(type, he, en, id);
        if (kind === 'announcement') {
            if (d.text) once(id + ':' + d.created, () => to('msg', ['📢 הודעה חדשה', String(d.text).slice(0, 140)], ['📢 New message', String(d.text).slice(0, 140)]));
            continue;
        }
        if (!d.id || (d.until && d.until < now)) continue;
        if (kind === 'secret') once(id + ':' + d.id, () => to('challenge', ['🕵️ אתגר סודי חדש', 'היכנסו לאתר למצוא אותו'], ['🕵️ New secret challenge', 'Open the site and find it']));
        if (kind === 'poll') once(id + ':' + d.id, () => to('challenge', ['🗳️ סקר חדש', 'בואו להצביע'], ['🗳️ New poll', 'Come and vote']));
        if (kind === 'season' && site.seasons[d.kind]) {
            const s = site.seasons[d.kind];
            once(id + ':' + d.id, () => to('holiday', [s[0] + ' ' + s[1], String(d.text || s[2])], [s[0] + ' A new event on the site', 'Come and see']));
        }
    }

    for (const d of (await db.collection('chats').where('lastAt', '>', since).get()).docs) {
        const c = d.data(), to = (c.members || []).find((u) => u !== c.lastFrom);
        if (!c.lastFrom || !byId.has(to)) continue;
        const name = await nameOf(c.lastFrom);
        once('chat:' + d.id + ':' + c.lastAt, () => push(to, 'chat', ['💬 הודעה חדשה בצ׳אט', name ? 'מאת ' + name : 'מחבר'], ['💬 New chat message', name ? 'From ' + name : 'From a friend'], 'chat-' + d.id));
    }
    for (const d of (await db.collection('friendships').where('updated', '>', since).get()).docs) {
        const f = d.data(), to = (f.members || []).find((u) => u !== f.from);
        if (f.status !== 'pending' || !byId.has(to)) continue;
        const name = await nameOf(f.from);
        once('friend:' + d.id + ':' + f.updated, () => push(to, 'friend', ['🤝 בקשת חברות', name ? name + ' רוצה להיות חבר שלך' : 'מישהו רוצה להיות חבר שלך'], ['🤝 Friend request', name ? name + ' wants to be your friend' : 'Someone wants to be your friend'], 'friend-' + d.id));
    }

    for (const u of active) {
        const s = (await db.collection('support').doc(u.uid).get()).data() || {};
        const given = (s.coins && s.coins.given) || 0, gifts = s.gifts || [], before = had[u.uid];
        if (before) {
            if (given > before.given) push(u.uid, 'gift', ['🪙 קיבלת מטבעות', '+' + (given - before.given) + ' מטבעות מהמנהל'], ['🪙 You got coins', '+' + (given - before.given) + ' coins from the admin'], 'coins', 'coins:' + given);
            const fresh = gifts.filter((g) => !before.gifts.includes(g));
            if (fresh.length) push(u.uid, 'gift', ['🎁 קיבלת מתנה', 'היכנס לראות מה'], ['🎁 You got a gift', 'Open the site to see it'], 'gift', 'gift:' + fresh[fresh.length - 1]);
        }
        had[u.uid] = { given, gifts };
        if (s.note && s.note.text) once('note:' + u.uid + ':' + s.note.at, () => push(u.uid, 'msg', ['✉️ הודעה אישית', String(s.note.text).slice(0, 140)], ['✉️ Personal message', String(s.note.text).slice(0, 140)], 'note'));
        if (u.push.test > since) once('test:' + u.uid + ':' + u.push.test, () => push(u.uid, 'test', ['✅ ההתראות עובדות', 'זו התראת בדיקה'], ['✅ Notifications work', 'This is a test'], 'test'));
    }

    const t = israel(now);
    if (t.hour >= 9 && t.hour < 22) {
        const movies = findMovies(shared.movies, site.movies.slice());
        movies.filter((m) => m.releaseDate === t.date).forEach((m) => once('rel:' + m.title + ':' + m.releaseDate,
            () => all('release', ['🎬 יוצא היום!', m.title], ['🎬 Out today!', m.title], 'release')));
        const a = site.autoAt(new Date(now));
        if (a && site.seasons[a.kind]) {
            const s = site.seasons[a.kind];
            once(a.id, () => active.forEach((u) => {
                const set = shared['seasonauto_' + u.uid] && shared['seasonauto_' + u.uid].id ? shared['seasonauto_' + u.uid] : shared.seasonauto || {};
                if (!set.off && set.skip !== a.id) push(u.uid, 'holiday', [s[0] + ' ' + s[1], s[2]], [s[0] + ' A holiday on the site', 'Come and see'], 'holiday');
            }));
        }
    }
    if (t.hour >= 19 && t.hour < 22) {
        const yesterday = israel(now - DAY).date;
        active.forEach((u) => {
            if (u.push.lastOpen && israel(u.push.lastOpen).date === yesterday) once('streak:' + u.uid + ':' + t.date,
                () => push(u.uid, 'streak', ['🔥 הרצף שלך בסכנה', 'עוד לא נכנסת היום'], ['🔥 Your streak is at risk', "You haven't visited today"], 'streak'));
        });
    }

    let ok = 0, gone = 0, failed = 0;
    for (const q of queue) {
        const u = byId.get(q.uid);
        if ((u.push.off || []).includes(q.type)) continue;
        const text = u.push.lang === 'en' ? q.en : q.he;
        for (const [key, sub] of Object.entries(u.push.subs || {}).slice(0, 5)) {
            if (!sub || !goodSub(sub)) continue;
            if (q.k && ((u.push.seen || {})[key] || []).includes(q.k)) continue;
            try { await webpush.sendNotification(sub, JSON.stringify({ title: text[0], body: text[1], tag: q.tag }), { TTL: 86400 }); ok++; }
            catch (e) {
                if (e.statusCode === 404 || e.statusCode === 410) { gone++; delete u.push.subs[key]; await db.collection('users').doc(q.uid).update({ ['push.subs.' + key]: remove }); }
                else failed++;
            }
        }
    }
    await server.doc('state').set({ lastRun: now, sent: [...sent].slice(-3000), had });
    return { subscribers: active.length, sent: ok, removed: gone, failed, first };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    if (!process.env.FIREBASE_KEY) { console.log('FIREBASE_KEY is not set yet, nothing to do'); process.exit(0); }
    let account;
    try { account = JSON.parse(process.env.FIREBASE_KEY); } catch (_) { console.error('FIREBASE_KEY is not valid JSON'); process.exit(1); }
    const { initializeApp, cert } = await import('firebase-admin/app');
    const { getFirestore, FieldValue } = await import('firebase-admin/firestore');
    const webpush = (await import('web-push')).default;
    initializeApp({ credential: cert(account) });
    const html = fs.readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
    try { console.log(await run({ db: getFirestore(), webpush, remove: FieldValue.delete(), now: Date.now(), html })); }
    catch (e) { console.error('failed:', e.code || e.name); process.exit(1); }
    process.exit(0);
}

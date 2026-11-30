import { h, fmtClock, minsUntil, setText } from './util.js';
import { fetchDepartures, fetchAlerts } from './data.js';
import { GO_LINES, GO_BUS, SUBWAY, REFRESH_MS, FAVOURITES } from './config.js';

const DIRWORD = { N: 'northbound', E: 'eastbound', S: 'southbound', W: 'westbound' };
const dirWordCap = d => { const w = DIRWORD[d] || ''; return w ? w[0].toUpperCase() + w.slice(1) : ''; };

// Dismissed alerts live for the session, across board remounts.
const dismissedAlerts = new Set();
const DEP_CACHE_KEY = 'wf_deps';

function lineMeta(agency, key, dep) {
  if (agency === 'ttc') { const m = SUBWAY[key]; return { name: m ? m.name : 'TTC Subway', color: m ? m.color : '#E31837' }; }
  if (GO_LINES[key]) return GO_LINES[key];
  return { name: dep?.lineName || GO_BUS.name, color: GO_BUS.color };
}

export function errorText(e) {
  if (!navigator.onLine) return 'You are offline.';
  if (e?.message === 'not-configured') return 'Set WORKER_URL in js/config.js to connect this page to your Worker.';
  return 'Could not reach the data source.';
}

export function mountBoard(ctx) {
  const { state, root, header, save } = ctx;
  let deps = [], err = null, updated = 0, loaded = false, busy = false, lastSr = '', lastTarget = '', stale = false;
  let alerts = [], alertsAt = 0, curAlert = null, curOther = null;
  const timers = [];
  const isGo = () => state.agency === 'go';
  const sec = () => (isGo() ? state.go : state.ttc);
  const station = () => (isGo() ? state.go.stop : state.ttc.station);
  const target = () => {
    const s = station();
    return isGo()
      ? { kind: 'go', code: s.code, name: s.name, lat: s.lat, lng: s.lng }
      : { kind: 'subway', codes: s.codes, name: s.name, lat: s.lat, lng: s.lng, line: state.ttc.line };
  };
  const targetKey = () => {
    const s = station();
    return s ? `${state.agency}:${isGo() ? s.code : (s.codes || []).join(',')}` : '';
  };

  const num = h('span', { class: 'num' });
  const unit = h('span', { class: 'unit' });
  const clock = h('p', { class: 'clock' });
  const next = h('p', { class: 'next' });
  // The spinning arrow from the original concept: a chunky cartoon arrow
  // with a shadow, turning slowly around the countdown, on the line-colour
  // background. It is decoration, so it is hidden from screen readers.
  const arrow = h('div', { class: 'spin-arrow', 'aria-hidden': 'true' });
  arrow.innerHTML = '<svg viewBox="0 0 100 100"><defs><marker id="wfa" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" fill="currentColor"></path></marker></defs><path d="M50 10 A40 40 0 1 1 12 38" fill="none" stroke="currentColor" stroke-width="6" stroke-linecap="round" marker-end="url(#wfa)"></path></svg>';
  const leaveChip = h('button', { class: 'leave-chip', type: 'button', hidden: true, onclick: () => ctx.navigate('leave') });
  // The station name is the way to change it. GO opens the service map;
  // TTC opens the picker. (The title button switches GO lines instead,
  // so it cannot do this job.)
  const where = h('button', { class: 'where', type: 'button', onclick: () => ctx.pickStation(), 'aria-label': 'Change station' });
  const favs = h('div', { class: 'favs', role: 'group', 'aria-label': 'Favourite stations' });
  for (const f of FAVOURITES) {
    favs.append(h('button', { class: 'fav', type: 'button', onclick: () => applyFav(f) }, f.label));
  }
  const alertText = h('span', { class: 'alert-text' });
  const alertBox = h('div', { class: 'alert', hidden: true },
    h('span', { class: 'alert-ico', 'aria-hidden': 'true' }, '!'),
    alertText,
    h('button', { class: 'alert-x', type: 'button', 'aria-label': 'Dismiss alert', onclick: () => { if (curAlert) dismissedAlerts.add(curAlert.id || curAlert.text); drawAlert(); } }, '✕'));
  const depsList = h('ul', { class: 'deps' });
  const otherRow = h('button', { class: 'other-dir', type: 'button', hidden: true, onclick: () => { if (curOther) { sec().dir = curOther.dir; save(); draw(); } } });
  const note = h('p', { class: 'note' });
  const sr = h('p', { class: 'sr', 'aria-live': 'polite' });
  const board = h('div', { class: 'board' },
    h('div', { class: 'radar', 'aria-hidden': 'true' }, arrow, h('div', { class: 'timebox' }, num, unit)),
    clock, next, leaveChip, where, favs, alertBox, depsList, otherRow, note, sr);
  const lead = h('p', { class: 'lead' });
  const empty = h('div', { class: 'empty' }, lead,
    h('button', { class: 'btn', type: 'button', onclick: () => ctx.pickStation() }, 'Choose a station'));
  root.className = 'center';
  root.replaceChildren(board, empty);

  function isFavActive(f) {
    if (f.agency === 'go') return state.agency === 'go' && state.go.stop?.code === f.code;
    return state.agency === 'ttc' && state.ttc.station?.name === f.name;
  }
  function applyFav(f) {
    if (f.agency === 'go') {
      state.agency = 'go';
      state.go = { stop: { code: f.code, name: f.name, lat: f.lat, lng: f.lng }, line: f.line, dir: null };
    } else {
      state.agency = 'ttc';
      state.ttc = { line: f.line, station: { name: f.name, lat: f.lat, lng: f.lng, codes: f.codes }, dir: null };
    }
    state.target = null; save();
    // Re-mount the board so the header logo, palette and departures all
    // follow the new agency.
    ctx.navigate('board');
  }

  function compute() {
    const now = Date.now();
    const live = deps.filter(d => d.ts > now - 45000);
    const lines = [...new Set(live.map(d => d.line))];
    const s = sec();
    const line = isGo() ? (lines.includes(s.line) ? s.line : lines[0]) : state.ttc.line;
    const ofLine = live.filter(d => d.line === line);
    const dirs = [...new Set(ofLine.map(d => d.dir).filter(Boolean))];
    const dir = dirs.includes(s.dir) ? s.dir : dirs[0] || s.dir || null;
    const list = ofLine.filter(d => !d.dir || !dir || d.dir === dir).sort((a, b) => a.ts - b.ts);
    const other = dir ? ofLine.filter(d => d.dir && d.dir !== dir).sort((a, b) => a.ts - b.ts)[0] || null : null;
    return { now, lines, line, dirs, dir, list, other };
  }

  // Alerts for this line or station. De-duplicated by text first: the TTC
  // feed repeats one closure as several entities, and dismissing one should
  // dismiss the rest of the same message.
  function matchingAlerts() {
    const c = compute();
    const seen = new Set();
    return alerts.filter(a => {
      if (!a || !a.text || seen.has(a.text)) return false;
      seen.add(a.text);
      if (dismissedAlerts.has(a.id || a.text)) return false;
      if (a.lines?.length) return a.lines.includes(c.line);
      if (a.stops?.length) {
        const codes = isGo() ? [station().code] : (station().codes || []);
        return a.stops.some(s => codes.includes(String(s)));
      }
      return true; // no line or stop given: system-wide, show it
    });
  }
  function drawAlert() {
    const list = station() ? matchingAlerts() : [];
    curAlert = list[0] || null;
    alertBox.hidden = !curAlert;
    if (curAlert) alertText.textContent = curAlert.text + (list.length > 1 ? ` (+${list.length - 1} more)` : '');
  }
  async function loadAlerts() {
    if (!station()) return;
    try { alerts = await fetchAlerts(state.agency); alertsAt = Date.now(); }
    catch { alerts = []; } // a dead alerts feed is not a board error: show nothing
    drawAlert();
  }

  function draw() {
    const has = !!station();
    empty.hidden = has; board.hidden = !has;
    if (!has) {
      setText(lead, isGo() ? 'Pick a GO station to see the next departures.' : state.ttc.station === null && !ctx.subwayReady() ? 'Subway station data has not been built yet. See the README.' : 'Pick a subway station to see the next trains.');
      setText(header.title, isGo() ? 'GO Transit' : 'TTC Subway');
      setText(header.dir, '·');
      ctx.setPalette(isGo() ? GO_BUS.color : '#E31837');
      return;
    }
    const c = compute();
    const first = c.list[0], second = c.list[1];
    const meta = lineMeta(state.agency, c.line, first || deps[0]);
    ctx.setPalette(meta.color);
    setText(header.title, meta.name);
    setText(header.dir, c.dir || '·');
    header.dirBtn.setAttribute('aria-label', c.dir ? `Direction ${DIRWORD[c.dir]}. Tap to change.` : 'Direction');
    header.titleBtn.setAttribute('aria-label', isGo() ? `${meta.name}. Tap to switch line.` : `${meta.name}. Tap to choose a station.`);
    setText(where, station().name);
    [...favs.children].forEach((b, i) => b.setAttribute('aria-pressed', String(isFavActive(FAVOURITES[i]))));

    if (first) {
      const m = minsUntil(first.ts, c.now);
      setText(num, m <= 0 ? 'Now' : String(m));
      setText(unit, m <= 0 ? '' : m === 1 ? 'minute' : 'minutes');
      let line = fmtClock(first.ts);
      if (first.platform) line += ` · Platform ${first.platform}`;
      if (first.schedTs && Math.abs(first.schedTs - first.ts) >= 60000) line += ` · Scheduled ${fmtClock(first.schedTs)}`;
      setText(clock, line);
      setText(next, second ? `Then ${fmtClock(second.ts)} · ${Math.max(0, minsUntil(second.ts, c.now))} min` : 'No later departure listed');
      const srText = `${meta.name}${c.dir ? ' ' + DIRWORD[c.dir] : ''} at ${station().name}, ${m <= 0 ? 'now' : m + ' minutes'}`;
      if (srText !== lastSr) { lastSr = srText; sr.textContent = srText; }
      // Leave time, from the saved walk time: the whole loop on one screen.
      // The chip is about the next train you can still make, not the next
      // train overall: if the leave time for the first train has passed, it
      // counts down to the next one you can make instead.
      if (state.walk != null) {
        const total = (Number(state.walk) + Number(state.spare || 0)) * 60000;
        const makeable = c.list.find(d => d.ts - total >= c.now - 15000);
        if (makeable) {
          const left = minsUntil(makeable.ts - total, c.now);
          setText(leaveChip, left <= 0 ? 'Leave now' : `Leave in ${left} min`);
          leaveChip.hidden = false;
        } else leaveChip.hidden = true;
      } else {
        setText(leaveChip, 'Set your walk time');
        leaveChip.hidden = false;
      }
    } else {
      setText(num, !loaded ? '…' : '·'); setText(unit, '');
      setText(clock, !loaded ? 'Loading departures' : err ? '' : 'No departures listed right now');
      setText(next, '');
      leaveChip.hidden = true;
    }
    drawAlert();
    // While the first fetch is still out, show skeleton rows instead of a
    // blank list: the board should never flash empty on load.
    if (!loaded) {
      depsList.replaceChildren(...[0, 1, 2].map(() => h('li', { class: 'skel' }, h('span', { class: 'skel-bar' }))));
    } else {
      // The next few departures, as real buttons: the board should read as
      // something you can tap, not a poster. Tapping one opens Leave by, so
      // you can see when to head out for that departure.
      depsList.replaceChildren(...c.list.slice(0, 5).map((d, i) => {
        const m = minsUntil(d.ts, c.now);
        return h('li', {}, h('button', { type: 'button', 'aria-current': String(i === 0), onclick: () => ctx.navigate('leave') },
          h('span', { class: 'dep-time' }, fmtClock(d.ts)),
          h('span', { class: 'dep-dest' }, d.dest || d.lineName || ''),
          h('span', { class: 'dep-mins' }, m <= 0 ? 'Now' : m + ' min'),
          h('span', { class: 'chev', 'aria-hidden': 'true' }, '›')));
      }));
    }
    // The other direction, one tap to switch: no more flipping back and
    // forth to check the train home.
    curOther = c.other;
    if (c.other) {
      const m = minsUntil(c.other.ts, c.now);
      otherRow.hidden = false;
      otherRow.setAttribute('aria-label', `Switch to ${DIRWORD[c.other.dir]}. Next train ${fmtClock(c.other.ts)}.`);
      otherRow.replaceChildren(
        h('span', {}, `${dirWordCap(c.other.dir)} next`),
        h('span', { class: 'dep-time' }, fmtClock(c.other.ts)),
        h('span', { class: 'dep-mins' }, m <= 0 ? 'Now' : m + ' min'),
        h('span', { class: 'chev', 'aria-hidden': 'true' }, '›'));
    } else {
      otherRow.hidden = true;
    }
    setText(note, !navigator.onLine
      ? (stale ? `Offline. Showing the last known times from ${fmtClock(updated)}.` : 'Offline. Showing the last known times.')
      : stale ? `Showing the last known times from ${fmtClock(updated)}.`
      : err ? `${errorText(err)}${updated ? ` Showing the update from ${fmtClock(updated)}.` : ''}` : '');

    const t = { ...target(), line: c.line, dir: c.dir, color: meta.color };
    const sig = JSON.stringify(t);
    if (sig !== lastTarget) { lastTarget = sig; state.target = t; save(); }
  }

  async function load() {
    if (!station() || busy || document.hidden) return;
    busy = true;
    if (Date.now() - alertsAt > 120000) loadAlerts();
    try {
      deps = await fetchDepartures(target());
      err = null; updated = Date.now(); stale = false;
      try { localStorage.setItem(DEP_CACHE_KEY, JSON.stringify({ key: targetKey(), deps, updated })); } catch {}
    } catch (e) {
      err = e; stale = false;
      // Offline: fall back to the last known departures for this target,
      // so the board still shows something in the subway.
      try {
        const c = JSON.parse(localStorage.getItem(DEP_CACHE_KEY) || 'null');
        if (c && c.key === targetKey() && Array.isArray(c.deps) && c.deps.length) {
          deps = c.deps; updated = c.updated; stale = true;
        }
      } catch {}
    }
    loaded = true; busy = false; draw();
  }

  header.titleBtn.onclick = () => {
    if (!isGo()) return ctx.pickStation();
    const c = compute();
    if (c.lines.length < 2) return;
    state.go.line = c.lines[(c.lines.indexOf(c.line) + 1) % c.lines.length];
    state.go.dir = null; save(); draw();
  };
  header.dirBtn.onclick = () => {
    const c = compute();
    if (c.dirs.length < 2) return;
    sec().dir = c.dirs[(c.dirs.indexOf(c.dir) + 1) % c.dirs.length]; save(); draw();
  };
  const onVis = () => { if (!document.hidden) { load(); draw(); } };
  document.addEventListener('visibilitychange', onVis);
  timers.push(setInterval(load, REFRESH_MS), setInterval(draw, 1000));
  draw(); load(); loadAlerts();
  return { unmount() { timers.forEach(clearInterval); document.removeEventListener('visibilitychange', onVis); header.titleBtn.onclick = header.dirBtn.onclick = null; } };
}

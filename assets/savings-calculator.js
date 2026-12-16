// Live savings calculator (index.html #calculator).
// Pick a hotel and dates; the planner API (planner-api/src/compare.ts) looks up the Booking.com price, the
// hotel's own website price (both from Google Hotels) and the Elitinerary member price (liteAPI), all-in for
// the whole stay. The three fields below stay editable, so visitors can also type prices themselves.
(() => {
  const $ = (id) => document.getElementById(id);
  if (!$('calcForm')) return;
  const API = ((document.querySelector('meta[name="planner-api"]') || {}).content || '').replace(/\/$/, '');
  const TOKEN_KEY = 'elitinerary.planner.token';
  const eur = (n) => '€' + Math.round(n).toLocaleString('en-US').replace(/,/g, '.');
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const num = (id) => { const v = parseFloat($(id).value); return isFinite(v) && v > 0 ? v : 0; };

  // Last live result. Cleared as soon as someone types a price by hand.
  let live = null;

  // ---------- result panel ----------
  function run() {
    const bk = num('cBk'), ht = num('cHt'), yr = Math.max(0, Math.round(num('cYr')));
    const locked = live && live.memberLocked;
    let el = num('cEl');
    let save, pct;
    if (locked && live.saving) {
      // Exact member price stays behind the login; the saving is public.
      ({ amount: save, pct } = live.saving);
      el = Math.min(...[bk, ht].filter((v) => v > 0)) - save;
    }
    const opts = [['Booking.com', bk], ['Hotel website', ht], ['Elitinerary', el]].filter((o) => o[1] > 0);
    const max = Math.max(...opts.map((o) => o[1]), 1);
    const min = Math.min(...opts.map((o) => o[1]));
    $('rCmp').innerHTML = opts.map(([n, v]) => {
      const hidden = locked && n === 'Elitinerary';
      const val = hidden ? '<div class="v lock"><a href="login.html">Members</a></div>' : '<div class="v">' + eur(v) + '</div>';
      return '<div class="r' + (v === min ? ' best' : '') + '"><b>' + n + '</b><div class="t"><i style="width:' + (v / max * 100).toFixed(1) + '%"></i></div>' + val + '</div>';
    }).join('');

    const others = [bk, ht].filter((v) => v > 0);
    const big = $('rBig');
    if (locked && !live.saving) {
      $('rHead').textContent = 'Member price available';
      big.textContent = '🔒'; big.classList.add('neg');
      $('rSub').textContent = 'Sign in as a member to see your price for these dates.';
      $('rYear').textContent = '';
      return links();
    }
    if (!el || !others.length) {
      $('rHead').textContent = live ? 'Not enough prices for these dates' : 'Fill in at least two prices';
      big.textContent = '–'; big.classList.add('neg');
      $('rSub').textContent = live ? missingText() : '';
      $('rYear').textContent = '';
      return links();
    }
    if (save === undefined) {
      const best = Math.min(...others);
      save = best - el; pct = save / best * 100;
    }
    const vs = bk > 0 && ht > 0 ? (bk <= ht ? 'Booking.com' : 'the hotel website') : '';
    if (save > 0.5) {
      $('rHead').textContent = 'You save with Elitinerary';
      big.textContent = eur(save); big.classList.remove('neg');
      $('rSub').textContent = pct.toFixed(1) + '% less than the cheapest alternative' + (vs ? ' (' + vs + ')' : '') + '.';
      $('rYear').innerHTML = yr > 0 ? 'Book ' + yr + ' stays like this a year and you keep <b>' + eur(save * yr) + '</b> in your own pocket.' : '';
    } else if (save > -0.5) {
      $('rHead').textContent = 'Same price'; big.textContent = '€0'; big.classList.add('neg');
      $('rSub').textContent = 'Elitinerary matches the cheapest alternative here.'; $('rYear').textContent = '';
    } else {
      $('rHead').textContent = 'Cheaper elsewhere this time'; big.textContent = eur(-save); big.classList.add('neg');
      $('rSub').textContent = 'Book this one ' + (bk > 0 && ht > 0 && ht < bk ? 'directly with the hotel' : 'elsewhere') + ". We'd do the same.";
      $('rYear').textContent = '';
    }
    links();
  }

  function missingText() {
    const miss = [];
    if (!live.booking) miss.push('Booking.com');
    if (!live.direct) miss.push("the hotel's website");
    if (!live.member) miss.push('our booking partner');
    return miss.length ? 'No live price from ' + miss.join(' or ') + '. You can type one in yourself.' : '';
  }

  function links() {
    const box = $('rLinks'), meta = $('rMeta');
    if (!live) { box.innerHTML = ''; meta.textContent = ''; return; }
    const a = [];
    if (live.member && live.member.link) {
      const href = 'login.html?to=' + encodeURIComponent(live.member.link);
      a.push('<a class="primary" href="' + esc(href) + '">' + (live.memberLocked ? 'Members: sign in to book' : 'Book at member price') + '</a>');
    }
    if (live.booking && live.booking.link) a.push('<a href="' + esc(live.booking.link) + '" target="_blank" rel="noopener nofollow">Booking.com</a>');
    if (live.direct && live.direct.link) a.push('<a href="' + esc(live.direct.link) + '" target="_blank" rel="noopener nofollow">Hotel website</a>');
    box.innerHTML = a.join('');
    const room = live.member && live.member.room ? ' Member price: ' + live.member.room + (live.member.board ? ', ' + live.member.board.toLowerCase() : '') + (live.member.refundable ? ', free cancellation.' : ', non-refundable.') : '';
    meta.textContent = live.hotel.name + ', ' + live.nights + (live.nights === 1 ? ' night' : ' nights') + ', ' + live.adults + (live.adults === 1 ? ' guest' : ' guests') +
      '. Live totals incl. taxes and fees, checked just now.' + room;
  }

  // ---------- fill the fields from a live result ----------
  function apply(r) {
    live = r;
    $('cBk').value = r.booking ? Math.round(r.booking.total) : '';
    $('cHt').value = r.direct ? Math.round(r.direct.total) : '';
    const elField = $('cEl');
    if (r.memberLocked) {
      elField.value = ''; elField.disabled = true; elField.placeholder = 'Members only';
      elField.parentElement.classList.add('locked');
    } else {
      unlock();
      elField.value = r.member && r.member.total ? Math.round(r.member.total) : '';
    }
    $('cYr').value = $('cYr').value || 1;
    run();
  }
  function unlock() {
    const f = $('cEl'); f.disabled = false; f.placeholder = ''; f.parentElement.classList.remove('locked');
  }

  ['cBk', 'cHt', 'cEl'].forEach((id) => $(id).addEventListener('input', () => {
    if (live && live.memberLocked) { $('cEl').value = ''; unlock(); }
    live = null; links(); run();
  }));
  $('cYr').addEventListener('input', run);

  // ---------- API ----------
  async function api(path, body) {
    if (!API) throw new Error('Live prices are not connected yet. You can still type prices yourself.');
    const headers = { 'content-type': 'application/json' };
    const token = localStorage.getItem(TOKEN_KEY);
    if (token && path === '/compare') headers.Authorization = 'Bearer ' + token;
    const r = await fetch(API + path, { method: 'POST', headers, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Live prices are unavailable right now. Please try again in a minute.');
    return j;
  }

  // ---------- hotel picker ----------
  const input = $('cHotel'), list = $('cHotelList');
  let picked = null, items = [], active = -1, timer = 0, seq = 0;
  function show(hotels, emptyText) {
    items = hotels; active = -1;
    list.innerHTML = hotels.length
      ? hotels.map((h, i) => '<li role="option" id="cOpt' + i + '" data-i="' + i + '">' + esc(h.name) + '<small>' + esc(h.address) + '</small></li>').join('')
      : '<li class="empty">' + esc(emptyText || 'No hotels found') + '</li>';
    list.hidden = false; input.setAttribute('aria-expanded', 'true');
  }
  function hide() { list.hidden = true; input.setAttribute('aria-expanded', 'false'); }
  function choose(i) {
    const h = items[i]; if (!h) return;
    picked = h; input.value = h.name; hide(); status('');
    if (!$('cIn').value) $('cIn').focus(); else if (!$('cOut').value) $('cOut').focus();
  }
  input.addEventListener('input', () => {
    picked = null; clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 3) return hide();
    timer = setTimeout(async () => {
      const mine = ++seq;
      try {
        const j = await api('/compare/hotels', { q });
        if (mine === seq) show(j.hotels || []);
      } catch (e) { if (mine === seq) show([], e.message); }
    }, 300);
  });
  input.addEventListener('keydown', (e) => {
    if (list.hidden || !items.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      [...list.children].forEach((li, i) => li.setAttribute('aria-selected', i === active ? 'true' : 'false'));
      input.setAttribute('aria-activedescendant', 'cOpt' + active);
    } else if (e.key === 'Enter') { e.preventDefault(); choose(active < 0 ? 0 : active); }
    else if (e.key === 'Escape') hide();
  });
  list.addEventListener('mousedown', (e) => { const li = e.target.closest('li[data-i]'); if (li) { e.preventDefault(); choose(+li.dataset.i); } });
  input.addEventListener('blur', () => setTimeout(hide, 150));

  // ---------- dates ----------
  const iso = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const today = new Date();
  $('cIn').min = iso(today);
  $('cIn').addEventListener('change', () => {
    const a = $('cIn').value; if (!a) return;
    const next = new Date(a + 'T12:00:00'); next.setDate(next.getDate() + 1);
    $('cOut').min = iso(next);
    if (!$('cOut').value || $('cOut').value <= a) { next.setDate(next.getDate() + 1); $('cOut').value = iso(next); }
  });

  // ---------- compare ----------
  function status(t, err) { const s = $('cStatus'); s.textContent = t; s.classList.toggle('err', !!err); }
  $('cGo').addEventListener('click', async () => {
    if (!picked) { status('Start typing a hotel name and pick it from the list.', true); return input.focus(); }
    const checkin = $('cIn').value, checkout = $('cOut').value;
    if (!checkin || !checkout) { status('Pick check-in and check-out dates.', true); return; }
    const btn = $('cGo');
    btn.disabled = true; btn.innerHTML = '<span class="spin" aria-hidden="true"></span>Checking live prices…';
    status('Asking Booking.com, the hotel and our booking partner. This takes about 10 seconds.');
    try {
      const r = await api('/compare', { ...picked, checkin, checkout, adults: +$('cAdults').value || 2 });
      apply(r);
      status('');
    } catch (e) { status(e.message, true); }
    finally { btn.disabled = false; btn.textContent = 'Compare live prices'; }
  });

  run();
})();

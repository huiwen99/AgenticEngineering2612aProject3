// Cat Club front end: a plain script with no build step, loaded at the end of <body> by index.html.

// Values shared with the Worker (emoji, photo size, limits) come from GET /api/config once signed in
// (see loadConfig). They are set before anything that needs them renders.
let EMOJI = [],
  EMOJI_LABEL = {},
  IMG_SIZE = 0,
  MAX_IMAGES = 0,
  CAT_NAME_MAX = 0,
  configLoaded = false
// Settings that only the browser cares about.
const JPEG_QUALITY = 0.85,
  CROP_SIZE = 360,
  THUMB = 56
const SESSION_ENDED = 'Your session ended. Please log in again.'

let me = null,
  registerMode = false,
  members = [],
  authNotice = ''
const filters = { kind: '', owner: '' }

const byId = (id) => document.getElementById(id)
const $app = byId('app')
const dlg = byId('dlg'),
  dlgForm = byId('dlgForm')
const view = () => byId('view')

/* ---------- icons (one stroke weight, drawn once) ---------- */
const ico = (p, fill = false) =>
  `<svg viewBox="0 0 24 24" fill="${fill ? 'currentColor' : 'none'}" stroke="${fill ? 'none' : 'currentColor'}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`
const ICON = {
  left: ico('<path d="M15 5l-7 7 7 7"/>'),
  right: ico('<path d="M9 5l7 7-7 7"/>'),
  plus: ico('<path d="M12 5v14M5 12h14"/>'),
  x: ico('<path d="M6 6l12 12M18 6L6 18"/>'),
  chev: ico('<path d="M6 9l6 6 6-6"/>'),
  star: ico('<path d="M12 2.8l2.8 5.8 6.3.9-4.6 4.4 1.1 6.3L12 17.2l-5.6 3 1.1-6.3L2.9 9.5l6.3-.9z"/>', true),
  sun: ico(
    '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  ),
  moon: ico('<path d="M20.5 13.6A8.5 8.5 0 1 1 10.4 3.5a6.8 6.8 0 0 0 10.1 10.1z"/>'),
  auto: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor"/></svg>`,
  paw: ico(
    '<ellipse cx="6.2" cy="10.4" rx="2.1" ry="2.7"/><ellipse cx="10.6" cy="6" rx="2.1" ry="2.9"/><ellipse cx="15.4" cy="6" rx="2.1" ry="2.9"/><ellipse cx="19.2" cy="10.4" rx="2.1" ry="2.7"/><path d="M12.9 11.4c-3.1 0-6 2.8-6 5.3 0 1.8 1.5 2.7 3.3 2.7 1 0 1.8-.5 2.7-.5s1.7.5 2.7.5c1.8 0 3.3-.9 3.3-2.7 0-2.5-2.9-5.3-6-5.3z"/>',
    true,
  ),
}
const MARK = `<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M4 6l7 5.5q5-1.5 10 0L28 6v16q0 7-12 7T4 22z" fill="currentColor"/><circle cx="12" cy="19" r="1.8" fill="#fff"/><circle cx="20" cy="19" r="1.8" fill="#fff"/></svg>`

/* ---------- theme: Auto -> Light -> Dark ---------- */
const THEMES = ['auto', 'light', 'dark']
const THEME_LABEL = { auto: 'Auto (follows your device)', light: 'Light', dark: 'Dark' }
// The page's own data-theme attribute is the source of truth (theme-init.js set it from storage before first paint);
// storage only carries the choice across visits, so a blocked storage can't break cycling.
function getTheme() {
  const t = document.documentElement.getAttribute('data-theme')
  return t === 'light' || t === 'dark' ? t : 'auto'
}
function setTheme(t) {
  try {
    if (t === 'auto') localStorage.removeItem('theme')
    else localStorage.setItem('theme', t)
  } catch {
    /* storage blocked: the choice just won't persist */
  }
  if (t === 'auto') document.documentElement.removeAttribute('data-theme')
  else document.documentElement.setAttribute('data-theme', t)
}
const nextTheme = () => THEMES[(THEMES.indexOf(getTheme()) + 1) % 3]
function paintThemeBtn() {
  const b = byId('theme')
  if (!b) return
  const t = getTheme(),
    next = nextTheme()
  b.innerHTML = ICON[t === 'auto' ? 'auto' : t === 'light' ? 'sun' : 'moon']
  b.setAttribute('aria-label', `Theme: ${THEME_LABEL[t]}. Switch to ${THEME_LABEL[next]}.`)
  b.title = `Theme: ${THEME_LABEL[t]}. Click for ${THEME_LABEL[next]}.`
}

/* ---------- API ---------- */
async function request(path, opts = {}) {
  const res = await fetch(path, opts)
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw Object.assign(new Error(data.error || 'Something went wrong'), { status: res.status })
  return { res, data }
}
const api = async (path, opts) => (await request(path, opts)).data
// Like api() but for paged lists: also returns the cursor for the next page (null when there is none).
async function apiPage(path) {
  const { res, data } = await request(path)
  return { posts: data, next: res.headers.get('X-Next-Before') }
}
const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

async function loadConfig() {
  if (configLoaded) return
  const cfg = await api('/api/config')
  EMOJI = cfg.emoji
  EMOJI_LABEL = cfg.emojiLabel
  IMG_SIZE = cfg.imgSize
  MAX_IMAGES = cfg.maxImages
  CAT_NAME_MAX = cfg.catNameMax
  configLoaded = true
}
// Everything the signed-in screens need before they render.
async function loadSession() {
  ;[members] = await Promise.all([api('/api/members'), loadConfig()])
}

// Back to the login screen. A session that ended (401) mid-action passes a notice to show there.
function signedOut(notice = '') {
  if (dlg.open) dlg.close()
  me = null
  if (notice) authNotice = notice
  location.hash = ''
  renderAuth()
}
const sessionExpired = () => signedOut(SESSION_ENDED)
// Error handling shared by the dialogs: a 401 signs out, anything else shows in the dialog.
function dialogError(err, { notice = '' } = {}) {
  if (err.status === 401) return signedOut(notice)
  byId('dErr').textContent = err.message
}

/* ---------- small helpers ---------- */
const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const kindTag = (k) => `<span class="tag ${k === 'stray' ? 'stray' : ''}">${k === 'stray' ? 'stray' : 'pet'}</span>`
const postCount = (n) => `${n} post${n === 1 ? '' : 's'}`
const emptyHtml = (msg, sub = '', btn = '') =>
  `<div class="empty">${ICON.paw}<p>${msg}</p>${sub ? `<small>${sub}</small>` : ''}${btn}</div>`

const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })
function ago(s) {
  const t = new Date(s.replace(' ', 'T') + 'Z').getTime(),
    m = Math.round((t - Date.now()) / 60000)
  if (m > -1) return 'just now'
  if (m > -60) return rtf.format(m, 'minute')
  const h = Math.round(m / 60)
  if (h > -24) return rtf.format(h, 'hour')
  const d = Math.round(h / 24)
  if (d > -14) return rtf.format(d, 'day')
  return new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

// Each print gets its own small tilt and tape colour, derived from its id so it stays stable. The values travel in
// a data-vars attribute and are applied through the style object (paintVars), because markup carrying style=""
// attributes would not survive a strict Content-Security-Policy.
const TILTS = [-1.2, 0.8, -0.6, 1.1, -0.9, 0.5]
const tiltVars = (id, i) => `--tilt:${TILTS[id % TILTS.length]}deg;--tape:var(--tape-${(id % 3) + 1});--i:${i}`
const paintVars = (root) =>
  root.querySelectorAll('[data-vars]').forEach((el) => {
    el.style.cssText = el.dataset.vars
  })
function setHtml(el, html) {
  el.innerHTML = html
  paintVars(el)
}

/* ---------- auth ---------- */
async function init() {
  try {
    me = await api('/api/me')
  } catch {
    return renderAuth()
  }
  try {
    await loadSession()
    route()
  } catch (e) {
    if (e.status === 401) {
      me = null
      return renderAuth()
    }
    $app.innerHTML = `<div class="empty"><p>Couldn't load Cat Club.</p><button class="primary" id="retry">Tap to retry</button></div>`
    byId('retry').onclick = init
  }
}
function renderAuth() {
  $app.innerHTML = `
    <form class="auth" id="authForm">
      <div class="brand">${MARK}<span>Cat Club</span></div>
      <p class="sub">A private place to look at cats.</p>
      <input name="username" placeholder="Username" aria-label="Username" autocomplete="username" required>
      <input name="password" type="password" placeholder="Password" aria-label="Password" autocomplete="${registerMode ? 'new-password' : 'current-password'}" required>
      ${registerMode ? '<input name="invite" placeholder="Group invite code" aria-label="Group invite code" required>' : ''}
      <div class="err" id="err" role="alert"></div>
      <button class="primary">${registerMode ? 'Join the club' : 'Log in'}</button>
      <button type="button" class="link" id="toggle">${registerMode ? 'Already a member? Log in' : 'New here? Join with invite code'}</button>
    </form>`
  byId('err').textContent = authNotice
  byId('toggle').onclick = () => {
    registerMode = !registerMode
    renderAuth()
  }
  byId('authForm').onsubmit = async (e) => {
    e.preventDefault()
    authNotice = ''
    const f = Object.fromEntries(new FormData(e.target))
    try {
      me = await api(registerMode ? '/api/register' : '/api/login', json('POST', f))
      await loadSession()
      location.hash = '#/'
      route()
    } catch (err) {
      byId('err').textContent = err.message
    }
  }
}

/* ---------- shell + routing ---------- */
function ensureShell() {
  if (view()) return
  $app.innerHTML = `
    <header><a class="brand" href="#/">${MARK}<span>Cat Club</span></a>
      <nav aria-label="Main"><a href="#/" id="nav-feed">Feed</a><a href="#/cats" id="nav-cats">Cats</a></nav>
      <div class="hdr-right"><span class="who">${esc(me.username)}</span>
        <button class="theme-btn" id="theme" type="button"></button>
        <button class="primary" id="add">${ICON.plus}Add cat</button>
        <button class="link" id="acct">Account</button>
        <button class="link" id="out">Log out</button></div></header>
    <main id="view"></main>`
  byId('add').onclick = openAdd
  paintThemeBtn()
  byId('theme').onclick = () => {
    setTheme(nextTheme())
    paintThemeBtn()
  }
  byId('acct').onclick = openAccount
  byId('out').onclick = async () => {
    await api('/api/logout', { method: 'POST' })
    signedOut()
  }
}
let viewSeq = 0
async function route() {
  if (!me) return renderAuth()
  ensureShell()
  const h = location.hash || '#/'
  const m = h.match(/^#\/cat\/(\d+)$/)
  byId('nav-feed').classList.toggle('on', h === '#/' || h === '')
  byId('nav-cats').classList.toggle('on', h === '#/cats')
  const seq = ++viewSeq // a newer route/filter change makes this render stale
  try {
    if (m) await viewCat(m[1], seq)
    else if (h === '#/cats') await viewCats(seq)
    else await viewFeed(seq)
  } catch (e) {
    if (seq !== viewSeq) return
    if (e.status === 401) {
      me = null
      return renderAuth()
    }
    if (e.status === 404 && m) {
      location.hash = '#/'
      return
    } // cat vanished (its last post was deleted)
    view().innerHTML = `<div class="empty"><p>${esc(e.message)}</p></div>`
  }
}
window.addEventListener('hashchange', route)
const reload = () => route()

/* ---------- filters ---------- */
function filterBar() {
  const chip = (k, label) =>
    `<button data-kind="${k}" class="${filters.kind === k ? 'on' : ''}" aria-pressed="${filters.kind === k}">${label}</button>`
  return `<div class="filters" id="filters">
    ${chip('', 'All')}${chip('pet', 'Pets')}${chip('stray', 'Strays')}
    <label class="sel"><span class="sr" hidden>Friend</span><select id="ownerSel" aria-label="Filter by friend"><option value="">Everyone</option>
      ${members.map((m) => `<option ${filters.owner === m ? 'selected' : ''}>${esc(m)}</option>`).join('')}</select>${ICON.chev}</label></div>`
}
function bindFilters(onChange) {
  const el = byId('filters')
  el.onclick = (e) => {
    const b = e.target.closest('button[data-kind]')
    if (b) {
      filters.kind = b.dataset.kind
      onChange()
    }
  }
  byId('ownerSel').onchange = (e) => {
    filters.owner = e.target.value
    onChange()
  }
}
const clearFilters = () => {
  filters.kind = ''
  filters.owner = ''
  reload()
}
// Wire up whichever "Clear filters" / "Add a cat" buttons the empty state rendered.
function bindEmptyActions() {
  const clr = byId('clear')
  if (clr) clr.onclick = clearFilters
  const ea = byId('emptyAdd')
  if (ea) ea.onclick = openAdd
}

/* ---------- posts ---------- */
const reactsHtml = (p) =>
  EMOJI.map(
    (e) =>
      `<button data-e="${e}" class="${p.myReaction === e ? 'on' : ''}" aria-pressed="${p.myReaction === e}" aria-label="${EMOJI_LABEL[e]}${p.reactions[e] ? ', ' + p.reactions[e] : ''}">${e}${p.reactions[e] ? `<small>${p.reactions[e]}</small>` : ''}</button>`,
  ).join('')

function postHtml(p, { showCat = true, featured = false, i = 0 } = {}) {
  const multi = p.images.length > 1
  // the featured card's tilt/tape come from the .card.featured rule in app.css
  return `<article class="card ${featured ? 'featured' : ''}" data-id="${p.id}"${featured ? '' : ` data-vars="${tiltVars(p.id, i)}"`}>
    ${featured ? `<div class="ribbon">${ICON.star}Cat of the week</div>` : ''}
    <div class="carousel">
      <div class="slides">${p.images.map((id) => `<img loading="lazy" src="/api/images/${id}" alt="${esc(p.cat.name)}, photo by ${esc(p.owner)}">`).join('')}</div>
      ${
        multi
          ? `<button class="nav prev" data-nav="-1" aria-label="Previous photo">${ICON.left}</button>
                 <button class="nav next" data-nav="1" aria-label="Next photo">${ICON.right}</button>
                 <div class="dots">${p.images.map((_, n) => `<i class="${n ? '' : 'on'}"></i>`).join('')}</div>`
          : ''
      }
    </div>
    <div class="meta">${showCat ? `<div class="name"><a href="#/cat/${p.cat.id}"><b>${esc(p.cat.name)}</b></a>${kindTag(p.cat.kind)}</div>` : ''}
      <div class="by">by ${esc(p.owner)} · <time datetime="${p.createdAt.replace(' ', 'T')}Z">${ago(p.createdAt)}</time></div></div>
    <div class="reacts">${reactsHtml(p)}</div>
    ${p.mine ? `<div class="owner"><button class="link" data-act="edit">Edit cat</button><button class="link" data-act="del">Delete post</button></div>` : ''}
  </article>`
}

function bindPosts(container, posts) {
  container.onclick = async (e) => {
    const btn = e.target.closest('button')
    if (!btn) return
    const card = btn.closest('.card')
    if (!card) return
    const p = posts.find((x) => String(x.id) === card.dataset.id)
    try {
      if (btn.dataset.nav) {
        const s = card.querySelector('.slides')
        s.scrollBy({ left: s.clientWidth * Number(btn.dataset.nav), behavior: 'smooth' })
      } else if (btn.dataset.e) {
        // Optimistic: update the card at once, send requests one at a time per post (so rapid taps
        // apply in order), and roll back to the last server-confirmed state if a request fails.
        const rx =
          p.rx ||
          (p.rx = { chain: Promise.resolve(), epoch: 0, ok: { mine: p.myReaction, counts: { ...p.reactions } } })
        const paint = () => {
          if (card.isConnected) card.querySelector('.reacts').innerHTML = reactsHtml(p)
        } // in place so the carousel doesn't jump
        const prev = p.myReaction,
          next = prev === btn.dataset.e ? null : btn.dataset.e
        if (prev) p.reactions[prev] = Math.max(0, (p.reactions[prev] || 1) - 1)
        if (next) p.reactions[next] = (p.reactions[next] || 0) + 1
        p.myReaction = next
        paint()
        const epoch = rx.epoch
        rx.chain = rx.chain.then(async () => {
          if (epoch !== rx.epoch) return // an earlier tap failed and rolled back; drop taps queued after it
          try {
            if (next) await api(`/api/photos/${p.id}/reaction`, json('PUT', { emoji: next }))
            else await api(`/api/photos/${p.id}/reaction`, { method: 'DELETE' })
            if (rx.ok.mine) rx.ok.counts[rx.ok.mine] = Math.max(0, (rx.ok.counts[rx.ok.mine] || 1) - 1)
            if (next) rx.ok.counts[next] = (rx.ok.counts[next] || 0) + 1
            rx.ok.mine = next
          } catch (err) {
            rx.epoch++
            p.myReaction = rx.ok.mine
            p.reactions = { ...rx.ok.counts }
            paint()
            if (err.status === 401) return sessionExpired()
            alert(err.message)
          }
        })
      } else if (btn.dataset.act === 'del') {
        if (confirm('Delete this post and its photos?')) {
          await api(`/api/photos/${p.id}`, { method: 'DELETE' })
          reload()
        }
      } else if (btn.dataset.act === 'edit') openEditCat(p.cat)
    } catch (err) {
      if (err.status === 401) return sessionExpired()
      alert(err.message)
    }
  }
  container.addEventListener(
    'scroll',
    (e) => {
      const s = e.target
      if (!s.classList || !s.classList.contains('slides')) return
      const i = Math.round(s.scrollLeft / s.clientWidth)
      s.parentElement.querySelectorAll('.dots i').forEach((d, n) => d.classList.toggle('on', n === i))
    },
    true,
  )
}

/* ---------- "Load more" paging (cursor = X-Next-Before from the server) ---------- */
function bindMore(box, posts, basePath, next, { showCat = true, skip = null } = {}) {
  const old = box.nextElementSibling
  if (old && old.classList.contains('more')) old.remove()
  if (!next) return
  const wrap = document.createElement('div')
  wrap.className = 'more'
  wrap.innerHTML = '<button type="button">Load more</button>'
  box.after(wrap)
  const btn = wrap.firstChild
  btn.onclick = async () => {
    btn.disabled = true
    btn.textContent = 'Loading…'
    try {
      const page = await apiPage(basePath + (basePath.includes('?') ? '&' : '?') + 'before=' + next)
      if (!box.isConnected) return // the view was replaced while loading
      const fresh = page.posts.filter((p) => !skip || p.id !== skip.id) // cat of the week is already pinned above
      fresh.forEach((p) => box.insertAdjacentHTML('beforeend', postHtml(p, { showCat })))
      paintVars(box)
      posts.push(...fresh)
      next = page.next
      if (!next) wrap.remove()
      else {
        btn.disabled = false
        btn.textContent = 'Load more'
      }
    } catch (e) {
      if (e.status === 401) return sessionExpired()
      btn.disabled = false
      btn.textContent = 'Load more'
      alert(e.message)
    }
  }
}

/* ---------- views ---------- */
async function viewFeed(seq) {
  view().innerHTML = filterBar() + '<div id="featured"></div><div id="posts"></div>'
  bindFilters(reload)
  const qs = new URLSearchParams(Object.entries(filters).filter(([, v]) => v)).toString()
  const filtered = !!qs
  const feedPath = '/api/photos' + (qs ? '?' + qs : '')
  const [page, featured] = await Promise.all([apiPage(feedPath), filtered ? null : api('/api/featured')])
  if (seq !== viewSeq) return // a newer filter/route change superseded this fetch
  const allPosts = page.posts
  const posts = featured ? allPosts.filter((p) => p.id !== featured.id) : allPosts // don't show it twice
  const box = byId('posts'),
    fbox = byId('featured')
  if (featured) setHtml(fbox, postHtml(featured, { featured: true }))
  if (posts.length) setHtml(box, posts.map((p, i) => postHtml(p, { i: i + (featured ? 1 : 0) })).join(''))
  else if (!featured)
    box.innerHTML = filtered
      ? emptyHtml('No cats match these filters.', '', '<button id="clear">Clear filters</button>')
      : emptyHtml(
          'No cats yet. Be the first to add one!',
          'Photos you add show up here for everyone in the club.',
          `<button class="primary" id="emptyAdd">${ICON.plus}Add a cat</button>`,
        )
  bindEmptyActions()
  // featured and feed copies are separate objects; bind both containers against their own lists
  bindPosts(fbox, [featured].filter(Boolean))
  bindPosts(box, posts)
  bindMore(box, posts, feedPath, page.next, { skip: featured })
}

async function viewCats(seq) {
  view().innerHTML = filterBar() + '<div id="cats"></div>'
  bindFilters(reload)
  const all = await api('/api/cats')
  if (seq !== viewSeq) return
  const cats = all.filter(
    (c) => (!filters.kind || c.kind === filters.kind) && (!filters.owner || c.owner === filters.owner),
  )
  setHtml(
    byId('cats'),
    cats.length
      ? `<div class="grid">${cats
          .map(
            (c, i) => `
        <a class="tile" href="#/cat/${c.id}" data-vars="${tiltVars(c.id, i)}"><img loading="lazy" src="/api/images/${c.cover}" alt="">
          <div class="cap"><b>${esc(c.name)}</b><small>${esc(c.owner)} · ${postCount(c.photos)}</small>${kindTag(c.kind)}</div></a>`,
          )
          .join('')}</div>`
      : emptyHtml(
          'No cats match these filters.',
          '',
          filters.kind || filters.owner ? '<button id="clear">Clear filters</button>' : '',
        ),
  )
  bindEmptyActions()
}

async function viewCat(id, seq) {
  const catPath = '/api/photos?cat=' + id
  const [cat, page] = await Promise.all([api('/api/cats/' + id), apiPage(catPath)])
  if (seq !== viewSeq) return
  const posts = page.posts
  setHtml(
    view(),
    `
    <div class="cathead"><h2>${esc(cat.name)} ${kindTag(cat.kind)}</h2>
      <span class="by">${cat.kind === 'stray' ? 'Found' : 'Owned'} by ${esc(cat.owner)} · ${postCount(cat.photos)}</span>
      ${cat.mine ? '<button id="editCat">Edit cat</button>' : ''}</div>
    <div id="posts">${posts.map((p, i) => postHtml(p, { showCat: false, i })).join('')}</div>`,
  )
  if (cat.mine) byId('editCat').onclick = () => openEditCat(cat)
  bindPosts(byId('posts'), posts)
  bindMore(byId('posts'), posts, catPath, page.next, { showCat: false })
}

/* ---------- dialogs ---------- */
// Fill the shared <dialog>: title, the caller's fields (`body`), an error line, then Cancel + the primary button.
//   submit: { label, attrs }   attrs are extra attributes for the primary button (e.g. ' id="ok" disabled')
//   onSubmit                   runs when the form is submitted (preventDefault is done here); omit for a dialog
//                              whose primary button is type="button" and handles its own click (Enter then does nothing)
//   cancel                     label of the cancel button; pin keeps the button row stuck to the bottom of a long form
// Cancel closes the dialog; callers that need more cleanup (the Add dialog) replace #cancel's onclick.
// The form's onsubmit is always reassigned, so Enter never runs a handler left over from an earlier dialog.
function dialogForm(title, body, submit, onSubmit, { cancel = 'Cancel', pin = false } = {}) {
  dlgForm.innerHTML = `<h3>${title}</h3>
    ${body}
    <div class="err" id="dErr" role="alert"></div>
    <div class="row${pin ? ' pin' : ''}"><button type="button" id="cancel">${cancel}</button><button class="primary"${submit.attrs || ''}>${submit.label}</button></div>`
  byId('cancel').onclick = () => dlg.close()
  dlgForm.onsubmit = (e) => {
    e.preventDefault()
    return onSubmit?.(e)
  }
}
const kindSelect = (selected) =>
  `<select name="kind" aria-label="Pet or stray"><option value="pet"${selected === 'pet' ? ' selected' : ''}>My pet</option><option value="stray"${selected === 'stray' ? ' selected' : ''}>A stray I found</option></select>`
const catNameInput = (name, attrs = '') =>
  `<input name="${name}" ${attrs} placeholder="Cat's name" aria-label="Cat's name" maxlength="${CAT_NAME_MAX}" required>`

// Draw the square window of `item` (offsets ox/oy in 0..1 pick which part of the long side is kept).
function drawSquare(item, ctx, size) {
  const { bmp, ox, oy } = item,
    s = Math.min(bmp.width, bmp.height)
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, size, size)
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(bmp, (bmp.width - s) * ox, (bmp.height - s) * oy, s, s, 0, 0, size, size)
}
function renderBlob(item) {
  const c = document.createElement('canvas')
  c.width = c.height = IMG_SIZE
  drawSquare(item, c.getContext('2d'), IMG_SIZE)
  return new Promise((res, rej) =>
    c.toBlob((b) => (b ? res(b) : rej(new Error('Could not process image'))), 'image/jpeg', JPEG_QUALITY),
  )
}

async function openAdd() {
  let mine = []
  try {
    mine = (await api('/api/cats')).filter((c) => c.mine)
  } catch {
    /* not signed in or offline: show no own cats */
  }
  const items = []
  let sel = 0
  const closeAll = () => {
    items.forEach((i) => i.bmp.close())
    items.length = 0
    dlg.close()
  }

  dialogForm(
    'Add a cat',
    `
    <input type="file" id="files" accept="image/*" multiple aria-label="Choose photos">
    <div id="cropWrap" hidden>
      <div class="cropper"><canvas id="cropCanvas" width="${CROP_SIZE}" height="${CROP_SIZE}"></canvas></div>
      <div class="hint" id="cropHint"></div>
      <div class="previews" id="thumbs"></div>
    </div>
    <div class="hint">Up to ${MAX_IMAGES} photos, saved as ${IMG_SIZE}×${IMG_SIZE} squares so the feed stays uniform.</div>
    ${catNameInput('catName', 'list="mycats" autocomplete="off"')}
    <datalist id="mycats">${mine.map((c) => `<option value="${esc(c.name)}">`).join('')}</datalist>
    ${kindSelect()}`,
    { label: 'Post', attrs: ' id="ok" disabled' },
    onSubmit,
    { pin: true },
  )
  const okBtn = byId('ok'),
    err = byId('dErr')
  const wrap = byId('cropWrap'),
    canvas = byId('cropCanvas'),
    ctx = canvas.getContext('2d')
  const nameEl = dlgForm.querySelector('[name=catName]'),
    kindEl = dlgForm.querySelector('[name=kind]')
  byId('cancel').onclick = closeAll

  // Picking one of your existing cats keeps its pet/stray setting.
  nameEl.oninput = () => {
    const hit = mine.find((c) => c.name.toLowerCase() === nameEl.value.trim().toLowerCase())
    if (hit) {
      kindEl.value = hit.kind
      kindEl.disabled = true
    } else kindEl.disabled = false
  }

  function paintThumb(i) {
    const t = document.querySelector(`#thumbs [data-i="${i}"] canvas`)
    if (t) drawSquare(items[i], t.getContext('2d'), THUMB)
  }
  function renderThumbs() {
    byId('thumbs').innerHTML = items
      .map(
        (_, i) =>
          `<div class="thumb ${i === sel ? 'on' : ''}" data-i="${i}"><canvas width="${THUMB}" height="${THUMB}"></canvas>
       <button type="button" class="x" data-rm="${i}" aria-label="Remove photo ${i + 1}">${ICON.x}</button></div>`,
      )
      .join('')
    items.forEach((_, i) => paintThumb(i))
  }
  function show() {
    wrap.hidden = !items.length
    okBtn.disabled = !items.length
    if (!items.length) return
    sel = Math.min(sel, items.length - 1)
    drawSquare(items[sel], ctx, canvas.width)
    const it = items[sel],
      movable = it.bmp.width !== it.bmp.height
    byId('cropHint').textContent = movable
      ? 'Drag the photo to choose what part is kept.'
      : 'This photo is already square.'
    canvas.parentElement.classList.toggle('movable', movable)
    renderThumbs()
  }

  byId('thumbs').onclick = (e) => {
    const rm = e.target.closest('[data-rm]')
    if (rm) {
      items.splice(+rm.dataset.rm, 1)[0].bmp.close()
      sel = 0
      show()
      return
    }
    const t = e.target.closest('.thumb')
    if (t) {
      sel = +t.dataset.i
      show()
    }
  }

  // Drag to reposition along the photo's long side.
  let drag = null
  canvas.onpointerdown = (e) => {
    if (items[sel]) {
      drag = { x: e.clientX, y: e.clientY }
      canvas.setPointerCapture(e.pointerId)
    }
  }
  canvas.onpointermove = (e) => {
    if (!drag) return
    const it = items[sel],
      s = Math.min(it.bmp.width, it.bmp.height),
      F = canvas.getBoundingClientRect().width
    const dx = e.clientX - drag.x,
      dy = e.clientY - drag.y
    drag = { x: e.clientX, y: e.clientY }
    const clamp = (v) => Math.max(0, Math.min(1, v))
    if (it.bmp.width > s) it.ox = clamp(it.ox - (dx * s) / F / (it.bmp.width - s))
    if (it.bmp.height > s) it.oy = clamp(it.oy - (dy * s) / F / (it.bmp.height - s))
    drawSquare(it, ctx, canvas.width)
  }
  canvas.onpointerup = canvas.onpointercancel = () => {
    if (drag) {
      drag = null
      paintThumb(sel)
    }
  }

  byId('files').onchange = async (e) => {
    err.textContent = ''
    const files = [...e.target.files]
    if (items.length + files.length > MAX_IMAGES) {
      err.textContent = `Please pick at most ${MAX_IMAGES} photos.`
      e.target.value = ''
      return
    }
    try {
      for (const f of files)
        items.push({ bmp: await createImageBitmap(f, { imageOrientation: 'from-image' }), ox: 0.5, oy: 0.5 })
    } catch {
      err.textContent = "Couldn't read one of those photos. Try JPEG or PNG."
    }
    e.target.value = ''
    show()
  }

  async function onSubmit() {
    if (!items.length) {
      err.textContent = 'Please choose at least one photo.'
      return
    }
    okBtn.disabled = true
    okBtn.textContent = 'Posting…'
    try {
      const fd = new FormData()
      for (let i = 0; i < items.length; i++) fd.append('photo', await renderBlob(items[i]), `cat${i}.jpg`)
      fd.append('catName', nameEl.value)
      fd.append('kind', kindEl.value) // value read even when select is disabled
      await api('/api/photos', { method: 'POST', body: fd })
      members = await api('/api/members')
      closeAll()
      if (location.hash === '#/' || location.hash === '') reload()
      else location.hash = '#/'
    } catch (e2) {
      if (e2.status === 401) return sessionExpired()
      err.textContent = e2.message
      okBtn.disabled = false
      okBtn.textContent = 'Post'
    }
  }
  const release = () => {
    items.forEach((i) => i.bmp.close())
    items.length = 0
  }
  dlg.oncancel = release // Esc key
  dlg.onclose = release // any other close (e.g. session expiry); idempotent after closeAll
  dlg.showModal()
}

function openEditCat(cat) {
  dialogForm(
    'Edit cat',
    `
    ${catNameInput('name', `value="${esc(cat.name)}"`)}
    ${kindSelect(cat.kind)}
    <div class="hint">Changes apply to all of this cat's posts.</div>`,
    { label: 'Save' },
    async () => {
      try {
        await api(`/api/cats/${cat.id}`, json('PATCH', Object.fromEntries(new FormData(dlgForm))))
        dlg.close()
        reload()
      } catch (err) {
        dialogError(err, { notice: SESSION_ENDED })
      }
    },
  )
  dlg.showModal()
}

function openAccount() {
  dialogForm(
    'Account',
    `
    <div class="hint">Signed in as ${esc(me.username)}.</div>
    <div class="row start"><button type="button" id="outHere">Log out</button><button type="button" id="outAll">Log out everywhere</button></div>
    <hr class="sep">
    <div class="hint">Leaving deletes your cats, posts, photos and reactions for good, and frees your seat.</div>
    <input type="password" name="password" placeholder="Your password" autocomplete="current-password" aria-label="Your password">`,
    { label: 'Delete my account', attrs: ' type="button" id="delAcct"' },
    null,
    { cancel: 'Close' },
  )
  byId('outHere').onclick = () => {
    dlg.close()
    byId('out').click()
  }
  byId('outAll').onclick = async () => {
    try {
      await api('/api/logout-all', { method: 'POST' })
      signedOut()
    } catch (err) {
      dialogError(err)
    }
  }
  byId('delAcct').onclick = async () => {
    if (!confirm('Delete your account and everything you posted? This cannot be undone.')) return
    try {
      await api('/api/account/delete', json('POST', { password: dlgForm.querySelector('[name=password]').value }))
      signedOut()
    } catch (err) {
      dialogError(err)
    } // a 401 here means the session expired
  }
  dlg.showModal()
}
init()

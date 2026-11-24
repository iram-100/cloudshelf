/* CloudShelf Library member site. Plain browser JavaScript, no build step.
   API data only ever reaches the page through textContent, so a book title
   can never run as markup. Every event is attached with addEventListener. */
(function () {
  'use strict';

  var SESSION_KEY = 'cloudshelf.session';
  var SEARCH_DELAY_MS = 300;
  var NOTICE_MS = 7000;
  var BOOK_LIMIT = 50;
  var SECTIONS = ['catalogue', 'basket', 'loans', 'holds', 'librarian', 'account'];
  var STAFF_ROLES = ['librarian', 'admin'];
  var ROLE_OPTIONS = ['member', 'librarian', 'admin'];
  var GENRE_CLASSES = { fiction: 'fiction', science: 'science', technology: 'technology', history: 'history' };
  var HOLD_LABELS = {
    waiting: 'Waiting',
    ready: 'Ready to collect',
    fulfilled: 'Collected',
    cancelled: 'Cancelled',
    expired: 'Expired'
  };
  var DATE_OPTIONS = { day: 'numeric', month: 'short', year: 'numeric' };

  var state = {
    session: readSession(),
    genres: [],
    basketCount: 0,
    bookRequestId: 0
  };
  var searchTimer = null;

  // ---------- Session (sessionStorage only) ----------

  function readSession() {
    try {
      var raw = window.sessionStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      return parsed && typeof parsed.token === 'string' && parsed.token ? parsed : null;
    } catch (err) {
      // Storage can be blocked (private windows). Treat the visitor as logged out.
      return null;
    }
  }

  function saveSession(session) {
    state.session = session;
    try {
      window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
    } catch (err) {
      // Storage blocked: the session still works for this page load.
    }
  }

  function forgetSession() {
    state.session = null;
    state.basketCount = 0;
    try {
      window.sessionStorage.removeItem(SESSION_KEY);
    } catch (err) {
      // Nothing to clear when storage is blocked.
    }
  }

  function isStaff() {
    return Boolean(state.session) && STAFF_ROLES.indexOf(state.session.role) !== -1;
  }

  function isAdmin() {
    return Boolean(state.session) && state.session.role === 'admin';
  }

  function memberId() {
    return state.session ? state.session.memberId : null;
  }

  // ---------- DOM helpers ----------

  function $(id) {
    return document.getElementById(id);
  }

  function el(tag, options, children) {
    var node = document.createElement(tag);
    var opts = options || {};
    if (opts.className) node.className = opts.className;
    if (opts.text !== undefined && opts.text !== null) node.textContent = String(opts.text);
    if (opts.attrs) {
      Object.keys(opts.attrs).forEach(function (name) {
        node.setAttribute(name, opts.attrs[name]);
      });
    }
    if (opts.on) {
      Object.keys(opts.on).forEach(function (type) {
        node.addEventListener(type, opts.on[type]);
      });
    }
    (children || []).forEach(function (child) {
      if (child === null || child === undefined || child === false) return;
      node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
    });
    return node;
  }

  function emptyState(text) {
    return el('p', { className: 'empty', text: text });
  }

  function listOrEmpty(nodes, emptyText) {
    return nodes.length ? nodes : [emptyState(emptyText)];
  }

  function cell(text) {
    return el('td', { text: text });
  }

  function buildTable(headers, rows) {
    var headRow = el('tr', {}, headers.map(function (label) {
      return el('th', { text: label, attrs: { scope: 'col' } });
    }));
    return el('table', { className: 'data-table' }, [
      el('thead', {}, [headRow]),
      el('tbody', {}, rows)
    ]);
  }

  function setBusy(control, busy) {
    control.disabled = busy;
    if (busy) control.setAttribute('aria-busy', 'true');
    else control.removeAttribute('aria-busy');
  }

  // Disables the control while the task runs, then re-enables it.
  async function withButton(control, task) {
    setBusy(control, true);
    try {
      return await task();
    } finally {
      setBusy(control, false);
    }
  }

  function notify(message, kind) {
    var region = $('notices');
    if (!region || !message) return;
    var item = el('div', { className: 'notice notice-' + (kind || 'info'), text: message });
    region.appendChild(item);
    window.setTimeout(function () {
      if (item.parentNode) item.parentNode.removeChild(item);
    }, NOTICE_MS);
  }

  function plural(count, word) {
    return count + ' ' + word + (count === 1 ? '' : 's');
  }

  function formatDate(value) {
    if (!value) return '';
    var date = new Date(value);
    if (isNaN(date.getTime())) return '';
    return date.toLocaleDateString('en-GB', DATE_OPTIONS);
  }

  function genreClass(genre) {
    var key = String(genre || '').toLowerCase();
    return Object.prototype.hasOwnProperty.call(GENRE_CLASSES, key) ? GENRE_CLASSES[key] : 'default';
  }

  // ---------- API ----------

  function apiError(status, message, body) {
    var error = new Error(message);
    error.status = status;
    error.body = body || null;
    return error;
  }

  async function readBody(response) {
    try {
      return await response.json();
    } catch (err) {
      return null;
    }
  }

  // options: { method, body, anonymous }. Sends the bearer token unless anonymous.
  async function api(path, options) {
    var opts = options || {};
    var headers = { Accept: 'application/json' };
    var init = { method: opts.method || 'GET', headers: headers };
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }
    var sendToken = !opts.anonymous && Boolean(state.session);
    if (sendToken) headers.Authorization = 'Bearer ' + state.session.token;

    var response;
    try {
      response = await window.fetch(path, init);
    } catch (networkError) {
      throw apiError(0, 'Could not reach the library. Check your connection and try again.', null);
    }

    var body = await readBody(response);
    if (response.status === 401 && sendToken) {
      endSessionAndShowLogin();
      throw apiError(401, 'Your session has ended. Please log in again.', body);
    }
    if (!response.ok) {
      var message = body && body.error ? body.error : 'Something went wrong (' + response.status + ').';
      throw apiError(response.status, message, body);
    }
    return body;
  }

  // A 401 has already ended the session and shown a notice, so only report other errors.
  function reportError(err) {
    if (err.status !== 401) notify(err.message, 'error');
  }

  function endSessionAndShowLogin() {
    forgetSession();
    renderHeader();
    renderAccount();
    notify('Your session has ended. Please log in again.', 'info');
    goTo('account');
  }

  // ---------- Header, session UI and basket badge ----------

  function renderBasketBadge() {
    var badge = $('basket-count');
    if (badge) badge.textContent = String(state.basketCount);
  }

  function renderHeader() {
    $('nav-librarian').hidden = !isStaff();
    renderBasketBadge();

    var area = $('auth-area');
    if (!state.session) {
      area.replaceChildren(
        el('a', { className: 'button button-ghost', text: 'Log in', attrs: { href: '#account' } })
      );
      return;
    }
    area.replaceChildren(
      el('span', { className: 'who', text: state.session.fullName + ' (' + state.session.role + ')' }),
      el('span', { className: 'muted', text: '·', attrs: { 'aria-hidden': 'true' } }),
      el('button', { className: 'button button-ghost', text: 'Log out', attrs: { type: 'button' }, on: { click: logOut } })
    );
  }

  function renderAccount() {
    var loggedIn = Boolean(state.session);
    $('account-forms').hidden = loggedIn;
    $('account-status').hidden = !loggedIn;
    if (loggedIn) {
      $('account-status-text').textContent =
        'You are logged in as ' + state.session.fullName + ' (' + state.session.email + ').';
    }
  }

  function logOut() {
    forgetSession();
    renderHeader();
    renderAccount();
    notify('You have logged out.', 'info');
    goTo('catalogue');
  }

  async function refreshBasketCount() {
    if (!state.session) {
      state.basketCount = 0;
      renderBasketBadge();
      return;
    }
    try {
      var basket = await api('/api/basket/' + memberId());
      state.basketCount = basket.count || 0;
    } catch (err) {
      reportError(err);
    }
    renderBasketBadge();
  }

  // ---------- Routing (hash based sections) ----------

  function routeName() {
    var name = (window.location.hash || '').replace('#', '');
    return SECTIONS.indexOf(name) === -1 ? 'catalogue' : name;
  }

  function goTo(route) {
    if (window.location.hash === '#' + route) {
      showRoute();
    } else {
      window.location.hash = route;
    }
  }

  function redirect(route, message) {
    notify(message, 'info');
    goTo(route);
  }

  function showRoute() {
    var route = routeName();
    if (route === 'librarian' && !isStaff()) {
      redirect('catalogue', 'The librarian desk is for library staff only.');
      return;
    }
    if ((route === 'basket' || route === 'loans' || route === 'holds') && !state.session) {
      redirect('account', 'Please log in to see that page.');
      return;
    }

    SECTIONS.forEach(function (name) {
      $('section-' + name).hidden = name !== route;
    });
    document.querySelectorAll('.nav a').forEach(function (link) {
      if (link.getAttribute('data-route') === route) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });

    renderAccount();
    loadRoute(route);
  }

  function loadRoute(route) {
    if (route === 'catalogue') loadBooks();
    else if (route === 'basket') loadBasket();
    else if (route === 'loans') loadLoans();
    else if (route === 'holds') loadHolds();
    else if (route === 'librarian') loadLibrarian();
  }

  // ---------- Genres ----------

  function fillGenreSelect(select, firstLabel, valueKey) {
    if (!select) return;
    var options = [el('option', { text: firstLabel, attrs: { value: '' } })];
    state.genres.forEach(function (genre) {
      options.push(el('option', { text: genre.name, attrs: { value: String(genre[valueKey]) } }));
    });
    select.replaceChildren.apply(select, options);
  }

  async function loadGenres() {
    try {
      var body = await api('/api/genres', { anonymous: true });
      state.genres = body.data || [];
    } catch (err) {
      reportError(err);
    }
    fillGenreSelect($('genre-filter'), 'All genres', 'name');
    fillGenreSelect($('book-genre'), 'Choose a genre', 'id');
  }

  // ---------- Catalogue ----------

  async function loadBooks() {
    var requestId = ++state.bookRequestId;
    var results = $('book-results');
    var status = $('book-status');
    status.textContent = 'Loading books...';

    var params = new URLSearchParams();
    params.set('limit', String(BOOK_LIMIT));
    var query = $('search').value.trim();
    if (query.length >= 2) params.set('q', query);
    var genre = $('genre-filter').value;
    if (genre) params.set('genre', genre);
    if ($('available-only').checked) params.set('available', 'true');

    try {
      var body = await api('/api/books?' + params.toString(), { anonymous: true });
      if (requestId !== state.bookRequestId) return;
      var books = body.data || [];
      results.replaceChildren.apply(results, listOrEmpty(books.map(bookCard), 'No books match that search yet.'));
      var total = body.meta ? body.meta.total : books.length;
      status.textContent = books.length
        ? 'Showing ' + books.length + ' of ' + total + ' book' + (total === 1 ? '' : 's') + '.'
        : '';
    } catch (err) {
      if (requestId !== state.bookRequestId) return;
      status.textContent = 'Could not load books.';
      reportError(err);
    }
  }

  function bookCard(book) {
    var available = Number(book.available_copies) || 0;
    var total = Number(book.total_copies) || 0;
    var year = book.publish_year ? String(book.publish_year) : 'Year unknown';
    return el('article', { className: 'book-card' }, [
      el('div', { className: 'spine spine-' + genreClass(book.genre), attrs: { 'aria-hidden': 'true' } }),
      el('div', { className: 'book-body' }, [
        el('p', { className: 'book-genre', text: book.genre }),
        el('h3', { className: 'book-title', text: book.title }),
        el('p', { className: 'book-author', text: book.author }),
        el('p', { className: 'book-meta', text: 'Shelf ' + book.shelf_location + ' · ' + year }),
        el('p', {
          className: 'stock ' + (available > 0 ? 'stock-in' : 'stock-out'),
          text: available > 0 ? available + ' of ' + total + ' on the shelf' : 'All copies out'
        }),
        bookAction(book, available)
      ])
    ]);
  }

  function bookAction(book, available) {
    var config;
    if (!state.session) {
      config = {
        label: 'Log in to borrow',
        style: 'button-ghost',
        onClick: function () { goTo('account'); }
      };
    } else if (available > 0) {
      config = {
        label: 'Add to basket',
        style: 'button-primary',
        onClick: function (event) { addToBasket(book, event.currentTarget); }
      };
    } else {
      config = {
        label: 'Place hold',
        style: 'button-ghost',
        onClick: function (event) { placeHold(book.id, event.currentTarget, book.title); }
      };
    }
    return el('button', {
      className: 'button card-action ' + config.style,
      text: config.label,
      attrs: { type: 'button' },
      on: { click: config.onClick }
    });
  }

  async function addToBasket(book, button) {
    try {
      await withButton(button, async function () {
        var basket = await api('/api/basket/' + memberId() + '/items', {
          method: 'POST',
          body: { bookId: book.id }
        });
        state.basketCount = basket.count;
        renderBasketBadge();
        notify('Added "' + book.title + '" to your basket.', 'success');
      });
    } catch (err) {
      reportError(err);
    }
  }

  async function placeHold(bookId, button, title) {
    try {
      var result = await withButton(button, function () {
        return api('/api/holds', { method: 'POST', body: { bookId: bookId } });
      });
      notify(result.message || 'Hold placed' + (title ? ' on "' + title + '".' : '.'), 'success');
    } catch (err) {
      reportError(err);
    }
  }

  // ---------- Basket and checkout ----------

  async function loadBasket() {
    if (!state.session) return;
    try {
      var basket = await api('/api/basket/' + memberId());
      state.basketCount = basket.count || 0;
      renderBasketBadge();
      renderBasket(basket);
    } catch (err) {
      reportError(err);
    }
  }

  function renderBasket(basket) {
    var items = basket.items || [];
    $('basket-list').replaceChildren.apply(
      $('basket-list'),
      listOrEmpty(items.map(basketRow), 'Your basket is empty. Browse the catalogue to add books.')
    );
    $('borrow-all').disabled = items.length === 0;

    var expiry = '';
    if (items.length && basket.expiresInSeconds) {
      var minutes = Math.max(1, Math.round(basket.expiresInSeconds / 60));
      expiry = 'Held for about ' + plural(minutes, 'more minute') + '.';
    }
    $('basket-expiry').textContent = expiry;
  }

  function basketRow(item) {
    var remove = el('button', { className: 'button button-quiet', text: 'Remove', attrs: { type: 'button' } });
    remove.addEventListener('click', function () {
      removeFromBasket(item.bookId, remove);
    });
    return el('div', { className: 'row' }, [
      el('div', { className: 'row-text' }, [
        el('strong', { text: item.title }),
        el('span', { className: 'muted', text: item.author })
      ]),
      remove
    ]);
  }

  async function removeFromBasket(bookId, button) {
    try {
      var basket = await withButton(button, function () {
        return api('/api/basket/' + memberId() + '/items/' + encodeURIComponent(bookId), { method: 'DELETE' });
      });
      state.basketCount = basket.count || 0;
      renderBasketBadge();
      renderBasket(basket);
      notify('Removed from your basket.', 'info');
    } catch (err) {
      reportError(err);
    }
  }

  async function checkout(button) {
    $('checkout-result').replaceChildren();
    try {
      var body = await withButton(button, function () {
        return api('/api/loans', { method: 'POST', body: {} });
      });
      notify(body.message, 'success');
      renderCheckoutResult(body.loans || [], body.unavailable || []);
    } catch (err) {
      reportError(err);
      if (err.body && Array.isArray(err.body.unavailable)) {
        renderCheckoutResult([], err.body.unavailable);
      }
    }
    loadBasket();
  }

  function renderCheckoutResult(loans, unavailable) {
    var box = $('checkout-result');
    var nodes = [];
    if (loans.length) {
      nodes.push(el('h3', { text: 'Borrowed' }));
      nodes.push(el('div', { className: 'stack' }, loans.map(function (loan) {
        return el('p', { className: 'item-meta', text: loan.title + ', due back ' + formatDate(loan.dueAt) });
      })));
    }
    if (unavailable.length) {
      nodes.push(el('h3', { text: 'Not borrowed' }));
      nodes.push(el('p', { className: 'muted', text: 'These were gone from the shelf. You can place a hold on each one.' }));
      nodes.push(el('div', { className: 'stack' }, unavailable.map(unavailableRow)));
    }
    box.replaceChildren.apply(box, nodes);
  }

  function unavailableRow(item) {
    var title = item.title || 'This book';
    var hold = el('button', { className: 'button button-ghost', text: 'Place hold', attrs: { type: 'button' } });
    hold.addEventListener('click', function () {
      placeHold(item.bookId, hold, title);
    });
    return el('div', { className: 'row' }, [
      el('div', { className: 'row-text' }, [
        el('strong', { text: title }),
        el('span', { className: 'muted', text: item.reason || 'Not available' })
      ]),
      hold
    ]);
  }

  // ---------- My loans ----------

  async function loadLoans() {
    if (!state.session) return;
    try {
      var body = await api('/api/loans/member/' + memberId());
      var loans = body.loans || [];
      var onLoan = loans.filter(function (loan) { return loan.status === 'active'; });
      var returned = loans.filter(function (loan) { return loan.status === 'returned'; });
      $('loans-active').replaceChildren.apply($('loans-active'),
        listOrEmpty(onLoan.map(loanCard), 'Nothing on loan right now.'));
      $('loans-history').replaceChildren.apply($('loans-history'),
        listOrEmpty(returned.map(historyCard), 'No returned books yet.'));
    } catch (err) {
      reportError(err);
    }
  }

  function loanCard(loan) {
    var children = [
      el('h3', { className: 'item-title', text: loan.title }),
      el('p', { className: 'muted', text: loan.author }),
      el('p', { className: 'item-meta', text: 'Borrowed ' + formatDate(loan.borrowedAt) + ' · Due ' + formatDate(loan.dueAt) })
    ];
    if (loan.isOverdue) {
      children.push(el('span', { className: 'badge badge-danger', text: 'Overdue by ' + plural(loan.daysOverdue, 'day') }));
    }
    var renew = el('button', { className: 'button button-ghost', text: 'Renew', attrs: { type: 'button' } });
    var giveBack = el('button', { className: 'button button-primary', text: 'Return', attrs: { type: 'button' } });
    renew.addEventListener('click', function () { renewLoan(loan._id, renew); });
    giveBack.addEventListener('click', function () { returnLoan(loan._id, giveBack); });
    children.push(el('div', { className: 'row-actions' }, [renew, giveBack]));
    return el('article', { className: 'item-card' }, children);
  }

  function historyCard(loan) {
    return el('article', { className: 'item-card item-card-muted' }, [
      el('h3', { className: 'item-title', text: loan.title }),
      el('p', { className: 'muted', text: loan.author }),
      el('p', { className: 'item-meta', text: 'Returned ' + formatDate(loan.returnedAt) })
    ]);
  }

  async function renewLoan(loanId, button) {
    try {
      var result = await withButton(button, function () {
        return api('/api/loans/' + encodeURIComponent(loanId) + '/renew', { method: 'POST' });
      });
      notify(result.message, 'success');
      loadLoans();
    } catch (err) {
      reportError(err);
    }
  }

  async function returnLoan(loanId, button) {
    try {
      var result = await withButton(button, function () {
        return api('/api/loans/' + encodeURIComponent(loanId) + '/return', { method: 'POST' });
      });
      notify(result.message, 'success');
      loadLoans();
    } catch (err) {
      reportError(err);
    }
  }

  // ---------- My holds ----------

  async function loadHolds() {
    if (!state.session) return;
    try {
      var body = await api('/api/holds/member/' + memberId());
      var holds = body.holds || [];
      var open = holds.filter(function (hold) { return hold.status === 'waiting' || hold.status === 'ready'; });
      var closed = holds.filter(function (hold) { return open.indexOf(hold) === -1; });
      $('holds-active').replaceChildren.apply($('holds-active'),
        listOrEmpty(open.map(holdCard), 'You have no holds right now.'));
      $('holds-past').replaceChildren.apply($('holds-past'),
        listOrEmpty(closed.map(holdCard), 'No past holds yet.'));
    } catch (err) {
      reportError(err);
    }
  }

  function holdCard(hold) {
    var status = hold.status;
    var children = [
      el('h3', { className: 'item-title', text: hold.title }),
      el('p', { className: 'muted', text: hold.author }),
      el('span', { className: 'badge badge-' + status, text: HOLD_LABELS[status] || status })
    ];
    if (status === 'waiting') {
      children.push(el('p', { className: 'item-meta', text: 'Number ' + hold.queuePosition + ' in the queue' }));
    }
    if (status === 'ready') {
      children.push(el('p', { className: 'item-meta', text: 'Ready to collect until ' + formatDate(hold.readyUntil) }));
    }
    if (status === 'waiting' || status === 'ready') {
      var cancel = el('button', { className: 'button button-ghost', text: 'Cancel hold', attrs: { type: 'button' } });
      cancel.addEventListener('click', function () { cancelHold(hold._id, cancel); });
      children.push(el('div', { className: 'row-actions' }, [cancel]));
    }
    return el('article', { className: 'item-card' }, children);
  }

  async function cancelHold(holdId, button) {
    try {
      var result = await withButton(button, function () {
        return api('/api/holds/' + encodeURIComponent(holdId), { method: 'DELETE' });
      });
      notify(result.message, 'success');
      loadHolds();
    } catch (err) {
      reportError(err);
    }
  }

  // ---------- Librarian desk (staff) ----------

  async function loadLibrarian() {
    if (!isStaff()) return;
    $('admin-panel').hidden = !isAdmin();
    loadStats();
    loadOverdue();
    if (isAdmin()) loadMembers();
  }

  async function loadStats() {
    try {
      var stats = await api('/api/loans/stats');
      $('stat-active').textContent = String(stats.active);
      $('stat-overdue').textContent = String(stats.overdue);
      $('stat-waiting').textContent = String(stats.holds.waiting);
      $('stat-ready').textContent = String(stats.holds.ready);
    } catch (err) {
      reportError(err);
    }
  }

  async function loadOverdue() {
    try {
      var body = await api('/api/loans/overdue');
      var rows = (body.loans || []).map(function (loan) {
        return el('tr', {}, [
          cell(String(loan.memberId)),
          cell(loan.title),
          cell(formatDate(loan.dueAt)),
          cell(String(loan.daysOverdue))
        ]);
      });
      $('overdue-table').replaceChildren(
        rows.length
          ? buildTable(['Member ID', 'Title', 'Due', 'Days overdue'], rows)
          : emptyState('Nothing is overdue.')
      );
    } catch (err) {
      reportError(err);
    }
  }

  function bookPayload(form) {
    var data = new FormData(form);
    var text = function (name) { return String(data.get(name) || '').trim(); };
    var payload = {
      isbn: text('isbn'),
      title: text('title'),
      author: text('author'),
      genre_id: Number(text('genre_id')),
      shelf_location: text('shelf_location'),
      total_copies: Number(text('total_copies'))
    };
    var year = text('publish_year');
    if (year) payload.publish_year = Number(year);
    var publisher = text('publisher');
    if (publisher) payload.publisher = publisher;
    var description = text('description');
    if (description) payload.description = description;
    return payload;
  }

  async function handleAddBook(event) {
    event.preventDefault();
    var form = event.currentTarget;
    var button = $('book-submit');
    var payload = bookPayload(form);
    try {
      await withButton(button, function () {
        return api('/api/books', { method: 'POST', body: payload });
      });
      notify('Added "' + payload.title + '" to the catalogue.', 'success');
      form.reset();
    } catch (err) {
      reportError(err);
    }
  }

  async function loadMembers() {
    try {
      var body = await api('/api/admin/members');
      var rows = (body.members || []).map(memberRow);
      $('members-table').replaceChildren(
        rows.length ? buildTable(['Name', 'Email', 'Role'], rows) : emptyState('No members yet.')
      );
    } catch (err) {
      reportError(err);
    }
  }

  function memberRow(member) {
    var select = el('select', {
      className: 'role-select',
      attrs: { 'aria-label': 'Role for ' + member.full_name }
    });
    ROLE_OPTIONS.forEach(function (role) {
      var option = el('option', { text: role, attrs: { value: role } });
      option.selected = role === member.role;
      select.appendChild(option);
    });

    var previous = member.role;
    select.addEventListener('change', async function () {
      var next = select.value;
      setBusy(select, true);
      try {
        await api('/api/admin/members/' + encodeURIComponent(member.id) + '/role', {
          method: 'PATCH',
          body: { role: next }
        });
        previous = next;
        notify(member.full_name + ' is now a ' + next + '.', 'success');
      } catch (err) {
        select.value = previous;
        reportError(err);
      } finally {
        setBusy(select, false);
      }
    });

    return el('tr', {}, [
      cell(member.full_name),
      cell(member.email),
      el('td', {}, [select])
    ]);
  }

  // ---------- Account forms ----------

  async function handleLogin(event) {
    event.preventDefault();
    var form = event.currentTarget;
    var button = $('login-submit');
    var data = new FormData(form);
    var credentials = {
      email: String(data.get('email') || '').trim(),
      password: String(data.get('password') || '')
    };
    try {
      var result = await withButton(button, function () {
        return api('/api/auth/login', { method: 'POST', body: credentials, anonymous: true });
      });
      saveSession({
        token: result.token,
        role: result.role,
        memberId: result.memberId,
        fullName: result.fullName,
        email: result.email
      });
      form.reset();
      renderHeader();
      renderAccount();
      await refreshBasketCount();
      notify('Welcome back, ' + result.fullName + '.', 'success');
      goTo('catalogue');
    } catch (err) {
      reportError(err);
    }
  }

  async function handleRegister(event) {
    event.preventDefault();
    var form = event.currentTarget;
    var button = $('register-submit');
    var data = new FormData(form);
    var payload = {
      full_name: String(data.get('full_name') || '').trim(),
      email: String(data.get('email') || '').trim(),
      password: String(data.get('password') || '')
    };
    var phone = String(data.get('phone') || '').trim();
    if (phone) payload.phone = phone;
    try {
      var result = await withButton(button, function () {
        return api('/api/auth/register', { method: 'POST', body: payload, anonymous: true });
      });
      form.reset();
      $('login-email').value = payload.email;
      notify(result.message || 'Account created. You can log in now.', 'success');
    } catch (err) {
      reportError(err);
    }
  }

  // ---------- Startup ----------

  function bindEvents() {
    $('search').addEventListener('input', function () {
      window.clearTimeout(searchTimer);
      searchTimer = window.setTimeout(function () { loadBooks(); }, SEARCH_DELAY_MS);
    });
    $('genre-filter').addEventListener('change', function () { loadBooks(); });
    $('available-only').addEventListener('change', function () { loadBooks(); });
    $('borrow-all').addEventListener('click', function (event) {
      checkout(event.currentTarget);
    });
    $('login-form').addEventListener('submit', handleLogin);
    $('register-form').addEventListener('submit', handleRegister);
    $('book-form').addEventListener('submit', handleAddBook);
    $('account-logout').addEventListener('click', logOut);
    window.addEventListener('hashchange', showRoute);
  }

  function init() {
    bindEvents();
    renderHeader();
    renderAccount();
    loadGenres();
    refreshBasketCount();
    showRoute();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();

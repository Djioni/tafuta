/* Smart Search AI. Budget 10KB: no dependencies. Typing retrieves products
   only; the AI answer is requested once, on submit. */
(function () {
  'use strict';

  var DEBOUNCE_MS = 250;

  function money(value, currency) {
    try {
      return new Intl.NumberFormat(document.documentElement.lang || 'en', {
        style: 'currency', currency: currency || 'USD'
      }).format(value);
    } catch (e) {
      return value + ' ' + (currency || '');
    }
  }

  function init(root) {
    if (root.dataset.ssReady) return;
    root.dataset.ssReady = '1';

    var form = root.querySelector('[data-smartsearch-form]');
    var input = root.querySelector('[data-smartsearch-input]');
    var submit = root.querySelector('[data-smartsearch-submit]');
    var results = root.querySelector('[data-smartsearch-results]');
    var answer = root.querySelector('[data-smartsearch-answer]');
    var grid = root.querySelector('[data-smartsearch-grid]');

    var api = (root.dataset.api || '').replace(/\/+$/, '');
    var shop = root.dataset.shop;
    var limit = parseInt(root.dataset.limit, 10) || 6;
    var aiEnabled = root.dataset.ai !== 'false';
    // Relative on purpose: it resolves against the shop's own domain, i.e.
    // through Shopify's signing app proxy — the only path that can mint tokens.
    var proxyPath = (root.dataset.proxyPath || '/apps/smart-search').replace(/\/+$/, '');
    var timer, controller;

    // The token lives in this closure only — storage, DOM and URLs are all
    // readable by other theme scripts.
    var sessionToken = null;
    var sessionPromise = null;

    function ensureSession() {
      if (sessionToken) return Promise.resolve(sessionToken);
      if (!sessionPromise) {
        sessionPromise = fetch(proxyPath + '/session', {
          headers: { Accept: 'application/json' }
        }).then(function (res) {
          if (!res.ok) throw new Error('session unavailable');
          return res.json();
        }).then(function (data) {
          if (!data || !data.token) throw new Error('session unavailable');
          sessionToken = data.token;
          sessionPromise = null;
          return sessionToken;
        }).catch(function (err) {
          sessionPromise = null;
          throw err;
        });
      }
      return sessionPromise;
    }

    function resetSession() {
      sessionToken = null;
      sessionPromise = null;
    }

    if (aiEnabled) ensureSession().catch(function () {});

    fetch(api + '/storefront/activated', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ shop: shop }),
      keepalive: true
    }).catch(function () {});

    function plain(text) {
      return text
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/__([^_]+)__/g, '$1')
        .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s.,!?)]|$)/g, '$1$2');
    }

    function setAnswer(text, pending) {
      if (!text) { answer.hidden = true; return; }
      answer.hidden = false;
      answer.textContent = plain(text);
      if (pending) answer.setAttribute('data-state', 'pending');
      else answer.removeAttribute('data-state');
    }

    function render(products) {
      grid.textContent = '';
      if (!products || !products.length) {
        var empty = document.createElement('li');
        empty.className = 'smartsearch__empty';
        empty.textContent = root.dataset.emptyText || 'Nothing matched that.';
        grid.appendChild(empty);
        return;
      }
      products.forEach(function (p) {
        var li = document.createElement('li');
        li.className = 'smartsearch__item';

        var host = p.productUrl ? document.createElement('a') : document.createElement('div');
        if (p.productUrl) host.href = p.productUrl;

        if (p.imageUrl) {
          var img = document.createElement('img');
          img.className = 'smartsearch__media';
          img.src = p.imageUrl;
          img.alt = '';
          img.loading = 'lazy';
          host.appendChild(img);
        }
        var name = document.createElement('div');
        name.className = 'smartsearch__name';
        name.textContent = p.name;
        name.title = p.name;

        var price = document.createElement('div');
        price.className = 'smartsearch__price';
        price.textContent = money(p.price, p.currency);

        host.appendChild(name);
        host.appendChild(price);

        if (p.inStock === false) {
          var stock = document.createElement('div');
          stock.className = 'smartsearch__stock';
          stock.textContent = root.dataset.outText || 'Out of stock';
          host.appendChild(stock);
        }
        li.appendChild(host);
        grid.appendChild(li);
      });
    }

    function aiOffline() {
      setAnswer(root.dataset.aiOfflineText ||
        'AI answers are unavailable right now — showing matching products.', false);
    }

    function run(query, withAi) {
      if (!query || query.trim().length < 2) { results.hidden = true; return; }
      if (controller) controller.abort();
      var rc = new AbortController();
      controller = rc;
      submit.disabled = true;
      if (withAi) setAnswer(root.dataset.thinkingText || 'Reading your question…', true);

      // If no proxy token can be had, the shopper still gets products and a
      // plain note that the AI half is off — never an error.
      var flow = withAi
        ? ensureSession().then(function (token) {
            return doSearch(query, true, token, rc, true);
          }, function () {
            aiOffline();
            return doSearch(query, false, null, rc, false, true);
          })
        : doSearch(query, false, null, rc, false);

      flow.catch(function (err) {
        if (err && err.name === 'AbortError') return;
        setAnswer(root.dataset.errorText || 'Search is unavailable right now.', false);
        results.hidden = false;
      }).then(function () {
        if (controller === rc) submit.disabled = false;
      });
    }

    function doSearch(query, withAi, token, rc, canRenew, keepAnswer) {
      var headers = { 'Content-Type': 'application/json' };
      if (withAi && token) headers.Authorization = 'Bearer ' + token;

      return fetch(api + '/storefront/search/stream', {
        method: 'POST',
        headers: headers,
        body: JSON.stringify({ shop: shop, query: query.trim(), limit: limit, ai: !!withAi }),
        signal: rc.signal
      }).then(function (res) {
        if (res.status === 401 && withAi) {
          resetSession();
          if (canRenew) {
            return ensureSession().then(function (fresh) {
              return doSearch(query, true, fresh, rc, false, keepAnswer);
            }, function () {
              aiOffline();
              return doSearch(query, false, null, rc, false, true);
            });
          }
          aiOffline();
          return doSearch(query, false, null, rc, false, true);
        }
        if (!res.ok) {
          return res.json().catch(function () { return {}; }).then(function (payload) {
            var failure = new Error(payload.message || 'Search request failed');
            failure.status = res.status;
            throw failure;
          });
        }
        if (!res.body) return res.json().then(function (d) { apply(d, withAi, keepAnswer); });

        // Newline-delimited JSON: products land first, the answer follows.
        var reader = res.body.getReader();
        var decoder = new TextDecoder();
        var buffer = '';
        return (function pump() {
          return reader.read().then(function (chunk) {
            buffer += decoder.decode(chunk.value || new Uint8Array(), { stream: !chunk.done });
            var lines = buffer.split('\n');
            buffer = lines.pop();
            lines.forEach(function (line) {
              if (!line) return;
              var frame;
              try { frame = JSON.parse(line); } catch (e) { return; }
              if (frame.type === 'products') {
                render(frame.products);
                results.hidden = false;
                if (!withAi && !keepAnswer) setAnswer(null);
              } else if (frame.type === 'message') {
                setAnswer(frame.message, false);
              } else if (frame.type === 'error') {
                setAnswer(root.dataset.errorText || 'Search is unavailable right now.', false);
                results.hidden = false;
              }
            });
            if (!chunk.done) return pump();
          });
        })();
      });
    }

    function apply(data, withAi, keepAnswer) {
      render(data.products);
      results.hidden = false;
      if (withAi && data.message) setAnswer(data.message, false);
      else if (!withAi && !keepAnswer) setAnswer(null);
    }

    input.addEventListener('input', function () {
      clearTimeout(timer);
      var value = input.value;
      timer = setTimeout(function () { run(value, false); }, DEBOUNCE_MS);
    });

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      clearTimeout(timer);
      run(input.value, aiEnabled);
    });

    // On /search?q=... the shopper already submitted their question in the
    // theme's own field, so it is adopted and answered on arrival — as a
    // submitted search, AI included.
    var initial = new URLSearchParams(window.location.search).get('q');
    if (initial) {
      input.value = initial;
      run(initial, aiEnabled);
    }
  }

  function boot() {
    document.querySelectorAll('[data-smartsearch]').forEach(init);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
  // Theme editor re-renders blocks without a page load.
  document.addEventListener('shopify:section:load', boot);
})();

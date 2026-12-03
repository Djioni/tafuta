export function generateWidgetJs(config: {
  apiKey: string;
  apiBaseUrl: string;
  bgColor: string;
}): string {
  const safeConfig = JSON.stringify(config);

  return `
(function() {
  'use strict';
  var CONFIG = ${safeConfig};
  var container = document.getElementById('smart-search');
  if (!container) return;

  var wrapper = document.createElement('div');
  wrapper.style.cssText = 'font-family:system-ui,sans-serif;max-width:600px;margin:0 auto;position:relative;';

  var input = document.createElement('input');
  input.type = 'text';
  input.placeholder = 'Search products...';
  input.style.cssText = 'width:100%;padding:12px 16px;border:2px solid #e2e8f0;border-radius:8px;font-size:16px;outline:none;box-sizing:border-box;';

  var results = document.createElement('div');
  results.style.cssText = 'position:absolute;top:100%;left:0;right:0;background:white;border:1px solid #e2e8f0;border-radius:8px;margin-top:4px;max-height:400px;overflow-y:auto;display:none;z-index:9999;box-shadow:0 4px 6px rgba(0,0,0,0.1);';

  wrapper.appendChild(input);
  wrapper.appendChild(results);
  container.appendChild(wrapper);

  // Typing retrieves only — no model calls, nothing metered. The AI runs once,
  // when the shopper actually submits, so one question costs one AI search
  // instead of one per pause in their typing.
  var debounceTimer;
  input.addEventListener('input', function() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(function() { doSearch(input.value, false); }, 250);
  });

  input.addEventListener('keydown', function(e) {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    clearTimeout(debounceTimer);
    doSearch(input.value, true);
  });

  function doSearch(query, useAi) {
    if (!query || query.length < 2) { results.style.display = 'none'; return; }
    fetch(CONFIG.apiBaseUrl + '/widget/search/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': CONFIG.apiKey },
      body: JSON.stringify({ query: query, limit: 5, ai: !!useAi })
    })
    .then(function(res) {
      if (!res.body) { return res.json().then(function(d) { renderResults(d, query); }); }
      // Newline-delimited JSON: render the products frame immediately, then
      // fill in the message frame when it arrives ~1s later.
      var reader = res.body.getReader();
      var decoder = new TextDecoder();
      var buffer = '';
      var data = {};
      function pump() {
        return reader.read().then(function(chunk) {
          buffer += decoder.decode(chunk.value || new Uint8Array(), { stream: !chunk.done });
          var lines = buffer.split('\\n');
          buffer = lines.pop();
          lines.forEach(function(line) {
            if (!line) return;
            var frame;
            try { frame = JSON.parse(line); } catch (e) { return; }
            if (frame.type === 'products') { data = frame; renderResults(data, query); }
            else if (frame.type === 'message') { data.message = frame.message; renderResults(data, query); }
          });
          if (!chunk.done) return pump();
        });
      }
      return pump();
    })
    .catch(function() { results.style.display = 'none'; });
  }

  function renderResults(data, query) {
    while (results.firstChild) { results.removeChild(results.firstChild); }

    if (!data.products || data.products.length === 0) {
      var noResult = document.createElement('div');
      noResult.style.cssText = 'padding:16px;color:#718096;';
      noResult.textContent = 'No products found for "' + query + '"';
      results.appendChild(noResult);
      results.style.display = 'block';
      return;
    }

    if (data.message) {
      var msgDiv = document.createElement('div');
      msgDiv.style.cssText = 'padding:12px 16px;background:' + CONFIG.bgColor + '10;border-bottom:1px solid #e2e8f0;font-size:14px;color:#4a5568;';
      msgDiv.textContent = data.message;
      results.appendChild(msgDiv);
    }

    data.products.forEach(function(product) {
      var item = document.createElement('a');
      item.href = product.productUrl || '#';
      item.target = '_blank';
      item.rel = 'noopener';
      item.style.cssText = 'display:flex;align-items:center;padding:12px 16px;text-decoration:none;color:inherit;border-bottom:1px solid #f7fafc;cursor:pointer;';

      if (product.imageUrl) {
        var img = document.createElement('img');
        img.src = product.imageUrl;
        img.alt = product.name;
        img.style.cssText = 'width:48px;height:48px;object-fit:cover;border-radius:4px;margin-right:12px;';
        item.appendChild(img);
      }

      var info = document.createElement('div');
      info.style.cssText = 'flex:1;';

      var nameEl = document.createElement('div');
      nameEl.style.cssText = 'font-weight:600;font-size:14px;';
      nameEl.textContent = product.name;
      info.appendChild(nameEl);

      var priceEl = document.createElement('div');
      priceEl.style.cssText = 'font-size:14px;color:' + CONFIG.bgColor + ';margin-top:2px;';
      priceEl.textContent = product.price + ' ' + (product.currency || 'EUR');
      info.appendChild(priceEl);

      item.appendChild(info);
      results.appendChild(item);

      item.addEventListener('mouseenter', function() { item.style.background = '#f7fafc'; });
      item.addEventListener('mouseleave', function() { item.style.background = 'transparent'; });
    });

    results.style.display = 'block';
  }

  document.addEventListener('click', function(e) {
    if (!wrapper.contains(e.target)) { results.style.display = 'none'; }
  });
})();
`;
}

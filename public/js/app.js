(() => {
  'use strict';

  const OPENFREEMAP_STYLE = 'https://tiles.openfreemap.org/styles/positron';
  const VILNIUS_BOUNDS = [
    [24.5, 54.3],
    [26.05, 55.25],
  ];

  const lang = document.body?.dataset?.lang || 'lt';
  let pageData = {};
  const dataEl = document.getElementById('vrap-page-data');
  if (dataEl && dataEl.textContent) {
    try {
      pageData = JSON.parse(dataEl.textContent);
    } catch {
      pageData = {};
    }
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function tr(key, fallback, vars = {}) {
    const dict = pageData.i18n || {};
    let str = typeof dict[key] === 'string' && dict[key] ? dict[key] : fallback;
    for (const [k, v] of Object.entries(vars)) {
      str = str.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v));
    }
    return str;
  }

  function contrastTextForHex(hex) {
    const m = String(hex || '')
      .replace('#', '')
      .match(/^([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
    if (!m) return '#FFFFFF';
    const [r, g, b] = [1, 2, 3].map((i) => {
      const c = Number.parseInt(m[i], 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    return lum > 0.42 ? '#0F172A' : '#FFFFFF';
  }

  // 1. Expandable / collapsible top announcement carousel
  const alertBar = document.getElementById('slim-top-alert');
  if (alertBar) {
    const STORAGE_KEY = 'vrap_alert_bar_collapsed';
    const expandedEl = document.getElementById('slim-top-alert-body');
    const collapsedEl = alertBar.querySelector('[data-alert-collapsed]');
    const toggleBtns = [...alertBar.querySelectorAll('[data-toggle-alert-bar]')];
    const viewport = alertBar.querySelector('.top-notice__viewport');
    const track = alertBar.querySelector('[data-alert-track]');
    const slides = track ? [...track.querySelectorAll('[data-alert-slide]')] : [];
    const prevBtn = alertBar.querySelector('[data-alert-prev]');
    const nextBtn = alertBar.querySelector('[data-alert-next]');
    const counterEl = alertBar.querySelector('[data-alert-counter]');
    const autoplayMs = Number(alertBar.dataset.autoplayMs) || 6000;

    let currentIdx = 0;
    let collapsed = false;
    let hovered = false;
    let focusedInside = false;
    let autoplayTimer = null;

    function stopAutoplay() {
      if (autoplayTimer !== null) {
        clearInterval(autoplayTimer);
        autoplayTimer = null;
      }
    }

    function goTo(nextIdx) {
      if (slides.length <= 1 || !track) return;
      const total = slides.length;
      currentIdx = ((nextIdx % total) + total) % total;
      track.style.transform = `translateX(-${currentIdx * 100}%)`;
      slides.forEach((slide, i) => {
        const active = i === currentIdx;
        slide.classList.toggle('is-active', active);
        slide.setAttribute('aria-hidden', active ? 'false' : 'true');
        const link = slide.querySelector('a');
        if (link) link.setAttribute('tabindex', active ? '0' : '-1');
      });
      if (counterEl) {
        counterEl.textContent = `${currentIdx + 1} / ${total}`;
      }
    }

    function startAutoplay() {
      stopAutoplay();
      if (collapsed || hovered || focusedInside || document.hidden || slides.length <= 1) {
        return;
      }
      autoplayTimer = setInterval(() => {
        goTo(currentIdx + 1);
      }, autoplayMs);
    }

    function setCollapsed(nextState, persist) {
      collapsed = Boolean(nextState);
      alertBar.classList.toggle('is-collapsed', collapsed);
      if (expandedEl) expandedEl.hidden = collapsed;
      if (collapsedEl) collapsedEl.hidden = !collapsed;
      toggleBtns.forEach((btn) => {
        btn.setAttribute('aria-expanded', String(!collapsed));
      });
      if (persist) {
        try {
          localStorage.setItem(STORAGE_KEY, collapsed ? '1' : '0');
        } catch {
          // ignore storage access errors
        }
      }
      if (collapsed) {
        stopAutoplay();
      } else {
        startAutoplay();
      }
    }

    try {
      if (localStorage.getItem(STORAGE_KEY) === '1') {
        collapsed = true;
      }
    } catch {
      // ignore storage access errors
    }

    toggleBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        setCollapsed(!collapsed, true);
      });
    });

    if (prevBtn) {
      prevBtn.addEventListener('click', () => {
        goTo(currentIdx - 1);
        startAutoplay();
      });
    }
    if (nextBtn) {
      nextBtn.addEventListener('click', () => {
        goTo(currentIdx + 1);
        startAutoplay();
      });
    }

    if (slides.length > 1) {
      alertBar.addEventListener('keydown', (ev) => {
        if (collapsed) return;
        if (ev.key === 'ArrowLeft') {
          ev.preventDefault();
          goTo(currentIdx - 1);
          startAutoplay();
        } else if (ev.key === 'ArrowRight') {
          ev.preventDefault();
          goTo(currentIdx + 1);
          startAutoplay();
        }
      });

      if (viewport) {
        let touchStartX = null;
        let touchStartY = null;
        viewport.addEventListener(
          'touchstart',
          (ev) => {
            if (!ev.touches || ev.touches.length !== 1) return;
            touchStartX = ev.touches[0].clientX;
            touchStartY = ev.touches[0].clientY;
          },
          { passive: true },
        );
        viewport.addEventListener(
          'touchend',
          (ev) => {
            if (touchStartX === null || !ev.changedTouches || !ev.changedTouches.length) return;
            const dx = ev.changedTouches[0].clientX - touchStartX;
            const dy = ev.changedTouches[0].clientY - touchStartY;
            touchStartX = null;
            touchStartY = null;
            if (Math.abs(dx) >= 40 && Math.abs(dx) > Math.abs(dy)) {
              goTo(dx < 0 ? currentIdx + 1 : currentIdx - 1);
              startAutoplay();
            }
          },
          { passive: true },
        );
      }

      alertBar.addEventListener('mouseenter', () => {
        hovered = true;
        stopAutoplay();
      });
      alertBar.addEventListener('mouseleave', () => {
        hovered = false;
        startAutoplay();
      });
      alertBar.addEventListener('focusin', () => {
        focusedInside = true;
        stopAutoplay();
      });
      alertBar.addEventListener('focusout', (ev) => {
        if (!alertBar.contains(ev.relatedTarget)) {
          focusedInside = false;
          startAutoplay();
        }
      });
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) stopAutoplay();
        else startAutoplay();
      });
    }

    setCollapsed(collapsed, false);
  }

  // 2. Accessibility text/UI scaling & high contrast + close header switchers on outside click or Escape
  const UI_SCALE_STORAGE = 'vrap_ui_scale';
  const HIGH_CONTRAST_STORAGE = 'vrap_high_contrast';
  const a11ySwitcher = document.getElementById('a11y-switcher');

  function applyUiScale(scaleVal, persist = true) {
    const allowed = ['100', '115', '130', '150'];
    const clean = allowed.includes(String(scaleVal)) ? String(scaleVal) : '100';
    if (clean === '100') {
      delete document.documentElement.dataset.uiScale;
    } else {
      document.documentElement.dataset.uiScale = clean;
    }
    if (persist) {
      try {
        if (clean === '100') localStorage.removeItem(UI_SCALE_STORAGE);
        else localStorage.setItem(UI_SCALE_STORAGE, clean);
      } catch {
        // ignore storage restrictions
      }
    }
    if (a11ySwitcher) {
      a11ySwitcher.querySelectorAll('[data-scale-choice]').forEach((btn) => {
        const active = btn.dataset.scaleChoice === clean;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    }
  }

  function applyHighContrast(enabled, persist = true) {
    const active = Boolean(enabled);
    if (active) {
      document.documentElement.dataset.contrast = 'high';
    } else {
      delete document.documentElement.dataset.contrast;
    }
    if (persist) {
      try {
        if (active) localStorage.setItem(HIGH_CONTRAST_STORAGE, 'high');
        else localStorage.removeItem(HIGH_CONTRAST_STORAGE);
      } catch {
        // ignore storage restrictions
      }
    }
    const hcBtn = a11ySwitcher?.querySelector('[data-contrast-toggle]');
    if (hcBtn) {
      hcBtn.classList.toggle('is-active', active);
      hcBtn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
  }

  try {
    applyUiScale(localStorage.getItem(UI_SCALE_STORAGE) || '100', false);
    applyHighContrast(localStorage.getItem(HIGH_CONTRAST_STORAGE) === 'high', false);
  } catch {
    applyUiScale('100', false);
    applyHighContrast(false, false);
  }

  if (a11ySwitcher) {
    a11ySwitcher.querySelectorAll('[data-scale-choice]').forEach((btn) => {
      btn.addEventListener('click', () => applyUiScale(btn.dataset.scaleChoice, true));
    });
    a11ySwitcher.querySelector('[data-contrast-toggle]')?.addEventListener('click', () => {
      const next = document.documentElement.dataset.contrast !== 'high';
      applyHighContrast(next, true);
    });
    a11ySwitcher.querySelector('[data-a11y-reset]')?.addEventListener('click', () => {
      applyUiScale('100', true);
      applyHighContrast(false, true);
    });
  }

  const langSwitcher = document.querySelector('.lang-switcher');
  document.addEventListener('click', (ev) => {
    if (langSwitcher && !langSwitcher.contains(ev.target)) langSwitcher.removeAttribute('open');
    if (a11ySwitcher && !a11ySwitcher.contains(ev.target)) a11ySwitcher.removeAttribute('open');
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      if (langSwitcher) langSwitcher.removeAttribute('open');
      if (a11ySwitcher) a11ySwitcher.removeAttribute('open');
    }
  });

  // 3. Place autocomplete attachment
  function attachAutocomplete(input, hiddenIdInput) {
    if (!input || input.dataset.acBound === '1') return;
    input.dataset.acBound = '1';
    const wrap = input.closest('.autocomplete-wrap');
    const list = wrap ? wrap.querySelector('.autocomplete-list') : null;
    if (!list) return;

    let timer = null;
    let activeIdx = -1;
    let items = [];

    // Mobile (<=640px): the field opens as a full-height slide-up sheet instead of a cramped
    // dropdown under the input, so suggestions stay visible above the on-screen keyboard.
    const sheetMq = window.matchMedia ? window.matchMedia('(max-width: 640px)') : null;
    let sheetCloseBtn = null;

    function closeSheet() {
      if (!wrap.classList.contains('is-sheet')) return;
      wrap.classList.remove('is-sheet');
      document.body.classList.remove('has-ac-sheet');
    }

    function openSheet() {
      if (!sheetMq || !sheetMq.matches || wrap.classList.contains('is-sheet')) return;
      if (!sheetCloseBtn) {
        sheetCloseBtn = el('button', 'autocomplete-sheet__close', '×');
        sheetCloseBtn.type = 'button';
        sheetCloseBtn.setAttribute('aria-label', tr('close', 'Close'));
        sheetCloseBtn.addEventListener('pointerdown', (ev) => {
          ev.preventDefault();
          closeSheet();
          input.blur();
        });
        wrap.prepend(sheetCloseBtn);
      }
      const lbl = input.id ? document.querySelector(`label[for="${input.id}"]`) : null;
      wrap.dataset.sheetTitle = lbl ? lbl.textContent.trim() : '';
      wrap.classList.add('is-sheet');
      document.body.classList.add('has-ac-sheet');
    }

    function closeList() {
      list.hidden = true;
      list.replaceChildren();
      activeIdx = -1;
      items = [];
    }

    function selectItem(place) {
      input.value = place.label;
      if (hiddenIdInput) hiddenIdInput.value = place.id || '';
      input.dataset.placeId = place.id || '';
      closeList();
      if (wrap.classList.contains('is-sheet')) {
        closeSheet();
        input.blur();
      }
    }

    input.addEventListener('focus', openSheet);

    function renderItems(results) {
      list.replaceChildren();
      items = results || [];
      activeIdx = -1;
      if (items.length === 0) {
        list.hidden = true;
        return;
      }
      items.forEach((place, idx) => {
        const btn = el('button', 'autocomplete-item');
        btn.type = 'button';
        btn.setAttribute('role', 'option');

        const content = el('div', 'autocomplete-item__content');
        content.appendChild(el('div', 'autocomplete-item__label', place.label));

        const metaParts = [];
        if (place.source === 'stop') {
          if (Array.isArray(place.routes) && place.routes.length > 0) {
            metaParts.push(`${tr('colRoutes', 'Routes')}: ${place.routes.slice(0, 6).join(', ')}`);
          }
          if (Number.isFinite(place.platformCount) && place.platformCount > 1) {
            const pText = tr('platformsCount', '{count} platforms', { count: place.platformCount });
            metaParts.push(place.spreadM > 150 ? `${pText} (${place.spreadM} m)` : pText);
          } else if (place.subtitle && metaParts.length === 0) {
            metaParts.push(place.subtitle);
          }
        } else {
          if (place.subtitle || place.seniunija) {
            metaParts.push(place.subtitle || place.seniunija);
          }
          if (Number.isFinite(place.nearestStopDistM)) {
            metaParts.push(tr('nearestStopMeta', 'nearest stop {meters} m', { meters: place.nearestStopDistM }));
          }
        }
        if (metaParts.length > 0) {
          content.appendChild(el('div', 'autocomplete-item__meta', metaParts.join(' · ')));
        }
        btn.appendChild(content);

        let kindLabel;
        if (place.source === 'stop') {
          kindLabel = tr('stopTypeLabel', 'Stop');
        } else if (place.kind === 'settlement') {
          kindLabel = tr('settlementTypeLabel', 'Settlement');
        } else if (place.kind === 'street') {
          kindLabel = tr('streetTypeLabel', 'Street');
        } else if (place.kind === 'business') {
          kindLabel = tr('businessTypeLabel', 'Business');
        } else if (place.kind === 'poi') {
          kindLabel = tr('placeTypeLabel', 'Place');
        } else {
          kindLabel = tr('addressTypeLabel', place.kind || 'Address');
        }
        btn.appendChild(el('span', 'autocomplete-kind', kindLabel));
        btn.addEventListener('pointerdown', (ev) => {
          ev.preventDefault();
          selectItem(place);
        });
        btn.addEventListener('mouseover', () => {
          activeIdx = idx;
        });
        list.appendChild(btn);
      });
      list.hidden = false;
    }

    input.addEventListener('input', () => {
      if (hiddenIdInput) hiddenIdInput.value = '';
      delete input.dataset.placeId;
      const q = input.value.trim();
      clearTimeout(timer);
      if (q.length < 2) {
        closeList();
        return;
      }
      timer = setTimeout(async () => {
        try {
          const res = await fetch(`/api/places/search?q=${encodeURIComponent(q)}&limit=8`);
          if (!res.ok) return;
          const data = await res.json();
          renderItems(data.results || []);
        } catch {
          closeList();
        }
      }, 220);
    });

    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && wrap.classList.contains('is-sheet')) {
        closeList();
        closeSheet();
        input.blur();
        return;
      }
      if (list.hidden || items.length === 0) return;
      const btns = Array.from(list.querySelectorAll('.autocomplete-item'));
      if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        activeIdx = (activeIdx + 1) % btns.length;
      } else if (ev.key === 'ArrowUp') {
        ev.preventDefault();
        activeIdx = (activeIdx - 1 + btns.length) % btns.length;
      } else if (ev.key === 'Enter' && activeIdx >= 0) {
        ev.preventDefault();
        selectItem(items[activeIdx]);
        return;
      } else if (ev.key === 'Escape') {
        closeList();
        return;
      } else {
        return;
      }
      btns.forEach((b, i) => b.classList.toggle('is-highlighted', i === activeIdx));
    });

    input.addEventListener('blur', () => {
      setTimeout(() => {
        closeList();
        if (!wrap.contains(document.activeElement)) closeSheet();
      }, 150);
    });
  }

  const fromInput = document.getElementById('from-input');
  const fromIdInput = document.getElementById('from-id');
  const toInput = document.getElementById('to-input');
  const toIdInput = document.getElementById('to-id');
  attachAutocomplete(fromInput, fromIdInput);
  attachAutocomplete(toInput, toIdInput);
  document.querySelectorAll('#via-container .js-place-input').forEach((inp) => attachAutocomplete(inp, null));

  // 4. Swap origin & destination with tactile rotation
  const swapBtn = document.getElementById('swap-stops-btn');
  if (swapBtn && fromInput && toInput) {
    swapBtn.addEventListener('click', () => {
      swapBtn.classList.add('is-swapping');
      setTimeout(() => swapBtn.classList.remove('is-swapping'), 260);
      const tmpVal = fromInput.value;
      fromInput.value = toInput.value;
      toInput.value = tmpVal;
      if (fromIdInput && toIdInput) {
        const tmpId = fromIdInput.value;
        fromIdInput.value = toIdInput.value;
        toIdInput.value = tmpId;
      }
    });
  }

  // 5. Via stops add/remove (max 3)
  const viaContainer = document.getElementById('via-container');
  const addViaBtn = document.getElementById('add-via-btn');
  function syncViaButton() {
    if (!viaContainer || !addViaBtn) return;
    const count = viaContainer.querySelectorAll('.via-row').length;
    addViaBtn.disabled = count >= 3;
  }

  if (viaContainer) {
    viaContainer.addEventListener('click', (ev) => {
      const removeBtn = ev.target.closest('.js-remove-via');
      if (removeBtn) {
        removeBtn.closest('.via-row')?.remove();
        syncViaButton();
      }
    });
  }

  if (addViaBtn && viaContainer) {
    addViaBtn.addEventListener('click', () => {
      const idx = viaContainer.querySelectorAll('.via-row').length;
      if (idx >= 3) return;
      const row = el('div', 'via-row');
      row.dataset.viaIndex = String(idx);

      const fg1 = el('div', 'field-group field-group--grow');
      const lbl1 = el('label', 'field-label', `${tr('viaLabel', 'Via')} ${idx + 1}`);
      lbl1.setAttribute('for', `via-input-${idx}`);
      const acWrap = el('div', 'autocomplete-wrap');
      const inp = el('input', 'input js-place-input');
      inp.id = `via-input-${idx}`;
      inp.type = 'text';
      inp.name = 'via';
      inp.autocomplete = 'off';
      inp.placeholder = fromInput?.placeholder || '';
      const lb = el('div', 'autocomplete-list');
      lb.setAttribute('role', 'listbox');
      lb.hidden = true;
      acWrap.append(inp, lb);
      fg1.append(lbl1, acWrap);

      const minsUnit = tr('minsUnit', 'min');
      const fg2 = el('div', 'field-group field-group--stopover');
      const lbl2 = el('label', 'field-label', minsUnit);
      lbl2.setAttribute('for', `via-stopover-${idx}`);
      const sel = el('select', 'input');
      sel.id = `via-stopover-${idx}`;
      sel.name = 'viaStopover';
      [0, 15, 30, 60].forEach((m) => {
        const opt = el('option', '', `${m} ${minsUnit}`);
        opt.value = String(m);
        sel.appendChild(opt);
      });
      fg2.append(lbl2, sel);

      const rmBtn = el('button', 'btn btn--ghost btn--icon js-remove-via', '×');
      rmBtn.type = 'button';
      rmBtn.setAttribute('aria-label', tr('removeVia', 'Remove via stop'));

      row.append(fg1, fg2, rmBtn);
      viaContainer.appendChild(row);
      attachAutocomplete(inp, null);
      syncViaButton();
      inp.focus();
    });
  }

  // 6. Now button
  const nowBtn = document.getElementById('now-btn');
  const dateInput = document.getElementById('plan-date');
  const timeInput = document.getElementById('plan-time');
  if (nowBtn && dateInput && timeInput) {
    nowBtn.addEventListener('click', () => {
      const d = new Date();
      const fmt = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Europe/Vilnius',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
      const parts = Object.fromEntries(fmt.formatToParts(d).map((p) => [p.type, p.value]));
      dateInput.value = `${parts.year}-${parts.month}-${parts.day}`;
      timeInput.value = `${parts.hour === '24' ? '00' : parts.hour}:${parts.minute}`;
    });
  }

  // 7. Lazy-loaded MapLibre GL + OpenFreeMap
  let mapInstance = null;
  let mapAssetsLoaded = false;
  let activeMarkers = [];
  let activeMarkerMeta = [];
  let activeTempPopup = null;
  let currentRenderedItineraryIdx = 0;
  let currentMapState = { board: null, dest: null, nearby: [], routeBounds: null };

  function loadMapLibreAssets() {
    if (mapAssetsLoaded) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = '/vendor/maplibre-gl.css';
      document.head.appendChild(link);

      const script = document.createElement('script');
      script.src = '/vendor/maplibre-gl.js';
      script.onload = () => {
        mapAssetsLoaded = true;
        resolve();
      };
      script.onerror = reject;
      document.head.appendChild(script);
    });
  }

  function buildRadiusCircleGeoJson(lon, lat, radiusM) {
    const numLon = Number(lon);
    const numLat = Number(lat);
    const rM = Number(radiusM);
    if (!Number.isFinite(numLon) || !Number.isFinite(numLat) || !Number.isFinite(rM) || rM < 50) {
      return { type: 'FeatureCollection', features: [] };
    }
    const R = 6371000;
    const latRad = (numLat * Math.PI) / 180;
    const lonRad = (numLon * Math.PI) / 180;
    const d = rM / R;
    const coords = [];
    for (let i = 0; i <= 48; i += 1) {
      const brg = (i / 48) * 2 * Math.PI;
      const sinLat = Math.sin(latRad) * Math.cos(d) + Math.cos(latRad) * Math.sin(d) * Math.cos(brg);
      const pLat = Math.asin(sinLat);
      const pLon = lonRad + Math.atan2(Math.sin(brg) * Math.sin(d) * Math.cos(latRad), Math.cos(d) - Math.sin(latRad) * sinLat);
      coords.push([(pLon * 180) / Math.PI, (pLat * 180) / Math.PI]);
    }
    return {
      type: 'FeatureCollection',
      features: [{ type: 'Feature', properties: { radiusM: rM }, geometry: { type: 'Polygon', coordinates: [coords] } }],
    };
  }

  function buildMapExternalLinks(lat, lon) {
    const numLat = Number(lat);
    const numLon = Number(lon);
    if (!Number.isFinite(numLat) || !Number.isFinite(numLon)) return null;
    const box = el('div', 'map-popup__links');
    box.appendChild(el('span', 'map-popup__coords tabular-nums', `${numLat.toFixed(5)}, ${numLon.toFixed(5)}`));
    const gmLink = el('a', '', `${tr('openGoogleMaps', 'Google Maps')} ↗`);
    gmLink.href = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${numLat.toFixed(6)},${numLon.toFixed(6)}`)}`;
    gmLink.target = '_blank';
    gmLink.rel = 'noopener noreferrer';
    const osmLink = el('a', '', `${tr('openExternalMap', 'OSM')} ↗`);
    osmLink.href = `https://www.openstreetmap.org/?mlat=${numLat.toFixed(6)}&mlon=${numLon.toFixed(6)}#map=17/${numLat.toFixed(6)}/${numLon.toFixed(6)}`;
    osmLink.target = '_blank';
    osmLink.rel = 'noopener noreferrer';
    box.append(gmLink, osmLink);
    return box;
  }

  const SVG_NS = 'http://www.w3.org/2000/svg';

  function createSvgNode(tag, attrs = {}) {
    const node = document.createElementNS(SVG_NS, tag);
    Object.entries(attrs).forEach(([k, v]) => node.setAttribute(k, String(v)));
    return node;
  }

  function createMapIconSvg(kind = 'map-pin', className = 'ui-icon') {
    const svg = createSvgNode('svg', {
      class: className,
      width: kind === 'walk' ? 14 : kind === 'map-pin' ? 18 : 16,
      height: kind === 'walk' ? 14 : kind === 'map-pin' ? 18 : 16,
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': kind === 'close' ? '2.2' : '2.1',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
    });
    if (kind === 'map-pin') {
      svg.append(
        createSvgNode('path', { d: 'M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z' }),
        createSvgNode('circle', { cx: 12, cy: 10, r: 3 }),
      );
    } else if (kind === 'walk') {
      svg.append(
        createSvgNode('circle', { cx: 12, cy: 4.5, r: 1.8 }),
        createSvgNode('path', { d: 'M9 11.5l3-2 2.5 2 2.5-.5' }),
        createSvgNode('path', { d: 'M12 9.5v5l-2.5 6' }),
        createSvgNode('path', { d: 'M12 14.5l3 2.5 1 3.5' }),
      );
    } else if (kind === 'expand') {
      svg.append(
        createSvgNode('polyline', { points: '15 3 21 3 21 9' }),
        createSvgNode('polyline', { points: '9 21 3 21 3 15' }),
        createSvgNode('line', { x1: 21, y1: 3, x2: 14, y2: 10 }),
        createSvgNode('line', { x1: 3, y1: 21, x2: 10, y2: 14 }),
      );
    } else if (kind === 'close') {
      svg.append(
        createSvgNode('line', { x1: 18, y1: 6, x2: 6, y2: 18 }),
        createSvgNode('line', { x1: 6, y1: 6, x2: 18, y2: 18 }),
      );
    } else if (kind === 'arrow-right') {
      svg.append(
        createSvgNode('line', { x1: 5, y1: 12, x2: 19, y2: 12 }),
        createSvgNode('polyline', { points: '12 5 19 12 12 19' }),
      );
    }
    return svg;
  }

  function calcDistMeters(lat1, lon1, lat2, lon2) {
    const aLat = Number(lat1);
    const aLon = Number(lon1);
    const bLat = Number(lat2);
    const bLon = Number(lon2);
    if (!Number.isFinite(aLat) || !Number.isFinite(aLon) || !Number.isFinite(bLat) || !Number.isFinite(bLon)) {
      return Infinity;
    }
    const rLat = ((aLat + bLat) / 2) * (Math.PI / 180);
    const dx = (bLon - aLon) * 111320 * Math.cos(rLat);
    const dy = (bLat - aLat) * 110540;
    return Math.hypot(dx, dy);
  }

  function calcBearingDeg(lat1, lon1, lat2, lon2) {
    const aLat = Number(lat1);
    const aLon = Number(lon1);
    const bLat = Number(lat2);
    const bLon = Number(lon2);
    if (!Number.isFinite(aLat) || !Number.isFinite(aLon) || !Number.isFinite(bLat) || !Number.isFinite(bLon)) {
      return null;
    }
    if (Math.abs(aLat - bLat) < 1e-7 && Math.abs(aLon - bLon) < 1e-7) return null;
    const rad = Math.PI / 180;
    const p1 = aLat * rad;
    const p2 = bLat * rad;
    const dl = (bLon - aLon) * rad;
    const y = Math.sin(dl) * Math.cos(p2);
    const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
    return (Math.round((((Math.atan2(y, x) * 180) / Math.PI) % 360 + 360) % 360)) % 360;
  }

  function bearingDiffDeg(a, b) {
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
    return Math.abs((((a - b + 540) % 360) + 360) % 360 - 180);
  }

  function computeLegDepartureBearing(leg) {
    const coords = Array.isArray(leg?.shapeGeoJson?.coordinates) ? leg.shapeGeoJson.coordinates : [];
    if (coords.length >= 2) {
      const [lon0, lat0] = coords[0];
      for (let i = 1; i < coords.length; i += 1) {
        const [lonI, latI] = coords[i];
        if (calcDistMeters(lat0, lon0, latI, lonI) >= 15 || i === coords.length - 1) {
          const brg = calcBearingDeg(lat0, lon0, latI, lonI);
          if (brg !== null) return brg;
        }
      }
    }
    const stops = Array.isArray(leg?.stops) ? leg.stops : [];
    if (stops.length >= 2) {
      for (let i = 1; i < stops.length; i += 1) {
        const brg = calcBearingDeg(stops[0].lat, stops[0].lon, stops[i].lat, stops[i].lon);
        if (brg !== null) return brg;
      }
    }
    return null;
  }

  function computeLegArrivalBearing(leg) {
    const coords = Array.isArray(leg?.shapeGeoJson?.coordinates) ? leg.shapeGeoJson.coordinates : [];
    if (coords.length >= 2) {
      const [lonEnd, latEnd] = coords[coords.length - 1];
      for (let i = coords.length - 2; i >= 0; i -= 1) {
        const [lonI, latI] = coords[i];
        if (calcDistMeters(latI, lonI, latEnd, lonEnd) >= 15 || i === 0) {
          const brg = calcBearingDeg(latI, lonI, latEnd, lonEnd);
          if (brg !== null) return brg;
        }
      }
    }
    const stops = Array.isArray(leg?.stops) ? leg.stops : [];
    if (stops.length >= 2) {
      const endStop = stops[stops.length - 1];
      for (let i = stops.length - 2; i >= 0; i -= 1) {
        const brg = calcBearingDeg(stops[i].lat, stops[i].lon, endStop.lat, endStop.lon);
        if (brg !== null) return brg;
      }
    }
    return null;
  }

  function createDirectionChevronImage() {
    const size = 24;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.clearRect(0, 0, size, size);
    ctx.beginPath();
    ctx.moveTo(6, 5);
    ctx.lineTo(19, 12);
    ctx.lineTo(6, 19);
    ctx.lineTo(9.5, 12);
    ctx.closePath();
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2.6;
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.85)';
    ctx.stroke();
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    return ctx.getImageData(0, 0, size, size);
  }

  function buildDirectionalPinElement({ badge = '', title = '', variant = 'start', bearingDeg = null, directionHint = '' }) {
    const pin = el('button', `map-dir-pin map-dir-pin--${variant}`);
    pin.type = 'button';
    const labelParts = [title, directionHint].filter(Boolean);
    const accessible = labelParts.length > 0 ? labelParts.join(' · ') : badge;
    if (accessible) {
      pin.setAttribute('aria-label', accessible);
      pin.title = accessible;
    }
    if (bearingDeg !== null && Number.isFinite(Number(bearingDeg))) {
      const deg = ((Math.round(Number(bearingDeg)) % 360) + 360) % 360;
      pin.dataset.bearingDeg = String(deg);
      const cone = el('span', 'map-dir-pin__cone', '');
      cone.setAttribute('aria-hidden', 'true');
      cone.style.transform = `rotate(${deg}deg)`;
      const arrowSvg = createSvgNode('svg', {
        class: 'map-dir-pin__arrow-svg',
        width: 52,
        height: 52,
        viewBox: '0 0 52 52',
        'aria-hidden': 'true',
      });
      arrowSvg.appendChild(
        createSvgNode('path', {
          d: 'M26 1 L35 16 L26 12.5 L17 16 Z',
          fill: 'currentColor',
          stroke: '#FFFFFF',
          'stroke-width': '2.2',
          'stroke-linejoin': 'round',
        }),
      );
      cone.appendChild(arrowSvg);
      pin.appendChild(cone);
    }
    pin.appendChild(el('span', 'map-dir-pin__dot', badge));
    return pin;
  }

  function dedupeNearbyMarkers(candidates, seedMarkers = []) {
    const kept = [];
    const seenCoords = seedMarkers
      .filter((m) => Number.isFinite(Number(m.lat)) && Number.isFinite(Number(m.lon)))
      .map((m) => ({
        lat: Number(m.lat),
        lon: Number(m.lon),
        bearingDeg: Number.isFinite(Number(m.bearingDeg)) ? Number(m.bearingDeg) : null,
      }));
    for (const c of candidates) {
      const lat = Number(c.lat);
      const lon = Number(c.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      const brg = Number.isFinite(Number(c.bearingDeg)) ? Number(c.bearingDeg) : null;
      const isDupMirror = !c.alwaysKeep && seenCoords.some((k) => {
        if (calcDistMeters(lat, lon, k.lat, k.lon) >= 25) return false;
        if (brg === null || k.bearingDeg === null) return true;
        return bearingDiffDeg(brg, k.bearingDeg) < 35;
      });
      if (isDupMirror) continue;
      kept.push(c);
      seenCoords.push({ lat, lon, bearingDeg: brg });
    }
    return kept;
  }

  function buildLabeledPinElement(shortLabel, titleText, variant = 'start', bearingDeg = null) {
    return buildDirectionalPinElement({
      badge: shortLabel,
      title: titleText,
      variant,
      bearingDeg,
    });
  }

  function buildStopPopupDom(s) {
    const wrap = el('div', 'map-popup');
    const titleRow = el('div', 'map-popup__title');
    const stopName = s.stop_name || s.stopName || '';
    const stopId = s.stop_id || s.stopId;
    const url = s.url || (stopId ? `/${encodeURIComponent(lang)}/stop/${encodeURIComponent(stopId)}` : '');
    if (!s.isCurrent && !s.isSelected && url) {
      const link = el('a', '', stopName);
      link.href = url;
      titleRow.appendChild(link);
    } else {
      titleRow.appendChild(el('strong', '', stopName));
    }
    if (s.isCurrent || s.isSelected) {
      titleRow.appendChild(document.createTextNode(' '));
      titleRow.appendChild(el('span', 'badge badge--direct', tr('currentStopBadge', 'Selected')));
    }
    wrap.appendChild(titleRow);
    if (s.directionSummary) {
      wrap.appendChild(el('div', 'map-popup__dir', s.directionSummary));
    }
    if (Array.isArray(s.routes) && s.routes.length > 0) {
      wrap.appendChild(el('div', 'map-popup__routes', `${tr('colRoutes', 'Routes')}: ${s.routes.join(', ')}`));
    }
    if (!s.isCurrent && !s.isSelected && Number.isFinite(s.distanceM) && s.distanceM > 0) {
      const walkText = Number.isFinite(s.walkMinutes) ? ` (${s.walkMinutes} ${tr('minsUnit', 'min')})` : '';
      wrap.appendChild(el('div', 'map-popup__dist', `${s.distanceM} m${walkText}`));
    }
    if (Array.isArray(s.nextDepartures) && s.nextDepartures.length > 0) {
      const depsRow = el('div', 'map-popup__deps');
      s.nextDepartures.slice(0, 4).forEach((d) => {
        depsRow.appendChild(el('span', 'nearby-dep-pill', `${d.routeShortName} ${d.departureHm}`));
      });
      wrap.appendChild(depsRow);
    }
    const linksNode = buildMapExternalLinks(s.stop_lat ?? s.lat, s.stop_lon ?? s.lon);
    if (linksNode) wrap.appendChild(linksNode);
    return wrap;
  }

  function buildJourneyMarkerDom(badgeText, titleText, detailText, lat, lon, variant = 'start') {
    const wrap = el('div', 'map-popup');
    if (badgeText) {
      const badgeCls =
        variant === 'end'
          ? 'badge badge--transfer'
          : variant === 'nearby'
            ? 'badge badge--nearby'
            : 'badge badge--direct';
      wrap.appendChild(el('span', badgeCls, badgeText));
    }
    wrap.appendChild(el('strong', '', titleText));
    if (detailText) wrap.appendChild(el('div', 'map-popup__dir', detailText));
    const linksNode = buildMapExternalLinks(lat, lon);
    if (linksNode) wrap.appendChild(linksNode);
    return wrap;
  }

  let stopLayerClickBound = false;

  async function ensureMapAndRender(featureCollection, markers = [], mapOpts = {}) {
    const shell = document.getElementById('planner-map-shell');
    const canvas = document.getElementById('planner-map');
    const toggleBtn = document.getElementById('toggle-map-btn');
    if (!shell || !canvas) return;

    if (mapOpts.openShell !== false) {
      shell.hidden = false;
      if (toggleBtn) {
        toggleBtn.setAttribute('aria-expanded', 'true');
        toggleBtn.textContent = tr('mapToggleHide', 'Hide map');
      }
    }

    await loadMapLibreAssets();
    if (!window.maplibregl) return;

    const initCenter = Array.isArray(mapOpts.focusCenter) ? mapOpts.focusCenter : [25.28, 54.78];
    const initZoom = Number.isFinite(mapOpts.focusZoom) ? mapOpts.focusZoom : 10.5;

    if (!mapInstance) {
      mapInstance = new window.maplibregl.Map({
        container: 'planner-map',
        style: OPENFREEMAP_STYLE,
        center: initCenter,
        zoom: initZoom,
        maxBounds: VILNIUS_BOUNDS,
        attributionControl: false,
      });
      mapInstance.addControl(new window.maplibregl.AttributionControl({ compact: true }), 'bottom-right');
      mapInstance.addControl(new window.maplibregl.NavigationControl({ showCompass: true }), 'top-right');
      await new Promise((res) => mapInstance.on('load', res));
    }

    const emptyFc = { type: 'FeatureCollection', features: [] };
    const stopPointsFc = mapOpts.stopPoints || emptyFc;
    const radiusFc = mapOpts.radiusCircle || emptyFc;

    const radiusSourceId = 'vrap-nearby-radius';
    if (mapInstance.getSource(radiusSourceId)) {
      mapInstance.getSource(radiusSourceId).setData(radiusFc);
    } else {
      mapInstance.addSource(radiusSourceId, { type: 'geojson', data: radiusFc });
      mapInstance.addLayer({
        id: 'vrap-nearby-radius-fill',
        type: 'fill',
        source: radiusSourceId,
        paint: {
          'fill-color': '#0E4D44',
          'fill-opacity': 0.08,
        },
      });
      mapInstance.addLayer({
        id: 'vrap-nearby-radius-line',
        type: 'line',
        source: radiusSourceId,
        paint: {
          'line-color': '#0E4D44',
          'line-width': 2,
          'line-dasharray': [3, 2],
          'line-opacity': 0.65,
        },
      });
    }

    const sourceId = 'vrap-route-lines';
    if (mapInstance.getSource(sourceId)) {
      mapInstance.getSource(sourceId).setData(featureCollection);
    } else {
      mapInstance.addSource(sourceId, { type: 'geojson', data: featureCollection });
      mapInstance.addLayer({
        id: 'vrap-route-before-layer',
        type: 'line',
        source: sourceId,
        filter: ['==', ['get', 'kind'], 'before'],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['coalesce', ['get', 'color'], '#B41F24'],
          'line-width': 4,
          'line-dasharray': [3, 2],
          'line-opacity': 0.9,
        },
      });
      mapInstance.addLayer({
        id: 'vrap-route-casing',
        type: 'line',
        source: sourceId,
        filter: ['all', ['!=', ['get', 'kind'], 'walk'], ['!=', ['get', 'kind'], 'before']],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#FFFFFF',
          'line-width': 8,
          'line-opacity': 0.9,
        },
      });
      mapInstance.addLayer({
        id: 'vrap-route-lines-layer',
        type: 'line',
        source: sourceId,
        filter: ['all', ['!=', ['get', 'kind'], 'walk'], ['!=', ['get', 'kind'], 'before']],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['coalesce', ['get', 'color'], '#0E4D44'],
          'line-width': 5,
          'line-opacity': 0.95,
        },
      });
      if (!mapInstance.hasImage('vrap-dir-chevron')) {
        const chevronImg = createDirectionChevronImage();
        if (chevronImg) mapInstance.addImage('vrap-dir-chevron', chevronImg);
      }
      mapInstance.addLayer({
        id: 'vrap-route-arrows-layer',
        type: 'symbol',
        source: sourceId,
        filter: ['all', ['!=', ['get', 'kind'], 'walk'], ['!=', ['get', 'kind'], 'before']],
        layout: {
          'symbol-placement': 'line',
          'symbol-spacing': 72,
          'icon-image': 'vrap-dir-chevron',
          'icon-size': 0.72,
          'icon-allow-overlap': true,
          'icon-rotation-alignment': 'map',
        },
      });
      mapInstance.addLayer({
        id: 'vrap-route-walk-layer',
        type: 'line',
        source: sourceId,
        filter: ['==', ['get', 'kind'], 'walk'],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#B45309',
          'line-width': 3.5,
          'line-dasharray': [2, 2],
          'line-opacity': 0.95,
        },
      });
    }

    const stopsSourceId = 'vrap-route-stops';
    if (mapInstance.getSource(stopsSourceId)) {
      mapInstance.getSource(stopsSourceId).setData(stopPointsFc);
    } else {
      mapInstance.addSource(stopsSourceId, { type: 'geojson', data: stopPointsFc });
      mapInstance.addLayer({
        id: 'vrap-route-stops-layer',
        type: 'circle',
        source: stopsSourceId,
        paint: {
          'circle-radius': 4.5,
          'circle-color': ['coalesce', ['get', 'color'], '#0E4D44'],
          'circle-stroke-width': 2,
          'circle-stroke-color': '#FFFFFF',
        },
      });
    }

    if (!stopLayerClickBound) {
      stopLayerClickBound = true;
      mapInstance.on('click', 'vrap-route-stops-layer', (ev) => {
        const feat = ev.features && ev.features[0];
        if (!feat || !feat.geometry?.coordinates) return;
        const p = feat.properties || {};
        const [pLon, pLat] = feat.geometry.coordinates;
        const popNode = buildJourneyMarkerDom(p.routeLabel || '', p.stopName || '', p.departureHm || '', pLat, pLon, 'start');
        new window.maplibregl.Popup({ offset: 10 })
          .setLngLat(feat.geometry.coordinates)
          .setDOMContent(popNode)
          .addTo(mapInstance);
      });
      mapInstance.on('mouseenter', 'vrap-route-stops-layer', () => {
        mapInstance.getCanvas().style.cursor = 'pointer';
      });
      mapInstance.on('mouseleave', 'vrap-route-stops-layer', () => {
        mapInstance.getCanvas().style.cursor = '';
      });
    }

    if (activeTempPopup) {
      activeTempPopup.remove();
      activeTempPopup = null;
    }
    activeMarkers.forEach((mk) => mk.remove());
    activeMarkers = [];
    activeMarkerMeta = [];

    const bounds = new window.maplibregl.LngLatBounds();
    let hasBounds = false;
    (featureCollection.features || []).forEach((f) => {
      (f.geometry?.coordinates || []).forEach((c) => {
        bounds.extend(c);
        hasBounds = true;
      });
    });

    const fitSubset = Array.isArray(mapOpts.fitMarkers) && mapOpts.fitMarkers.length > 0 ? mapOpts.fitMarkers : markers;
    fitSubset.forEach((m) => {
      if (Number.isFinite(Number(m.lon)) && Number.isFinite(Number(m.lat))) {
        bounds.extend([Number(m.lon), Number(m.lat)]);
        hasBounds = true;
      }
    });

    let openedOne = false;
    markers.forEach((m) => {
      const mLon = Number(m.lon);
      const mLat = Number(m.lat);
      if (Number.isFinite(mLon) && Number.isFinite(mLat)) {
        const popup = new window.maplibregl.Popup({ offset: 18 });
        if (m.popupDom) {
          popup.setDOMContent(m.popupDom);
        } else {
          popup.setText(m.label || '');
        }
        const markerOpts = m.htmlElement
          ? { element: m.htmlElement, anchor: m.anchor || 'bottom' }
          : { color: m.color || '#B41F24', scale: m.scale || 1 };
        const marker = new window.maplibregl.Marker(markerOpts)
          .setLngLat([mLon, mLat])
          .setPopup(popup)
          .addTo(mapInstance);
        const mkEl = marker.getElement();
        if (mkEl) {
          if (mkEl.dataset && mkEl.dataset.pinHasVisibleText === '1') {
            mkEl.removeAttribute('aria-label');
          } else if (m.label) {
            mkEl.setAttribute('aria-label', m.label);
          }
          mkEl.style.zIndex =
            m.role === 'board' || m.role === 'alight' || m.role === 'current'
              ? '6'
              : m.role === 'transfer'
                ? '4'
                : '1';
        }
        if (m.openPopup && !openedOne) {
          marker.togglePopup();
          openedOne = true;
        }
        activeMarkers.push(marker);
        activeMarkerMeta.push({
          marker,
          lat: mLat,
          lon: mLon,
          stopId: m.stopId || '',
          stopName: m.label || '',
          role: m.role || '',
        });
      }
    });

    currentMapState.routeBounds = hasBounds ? bounds : null;

    if (Array.isArray(mapOpts.focusCenter) && (!Array.isArray(mapOpts.fitMarkers) || mapOpts.fitMarkers.length <= 1)) {
      mapInstance.jumpTo({ center: mapOpts.focusCenter, zoom: initZoom });
    } else if (hasBounds) {
      mapInstance.fitBounds(bounds, {
        padding: mapOpts.padding ?? 42,
        maxZoom: mapOpts.maxZoom ?? 14,
      });
    }
    mapInstance.resize();
  }

  function setActiveFocusButton(activeId) {
    ['map-focus-board', 'map-focus-nearby', 'map-focus-route', 'map-focus-dest'].forEach((id) => {
      const btn = document.getElementById(id);
      if (!btn) return;
      const isAct = id === activeId;
      btn.classList.toggle('is-active', isAct);
      btn.setAttribute('aria-pressed', isAct ? 'true' : 'false');
    });
  }

  function renderItineraryOptionSwitcher(activeIdx) {
    const switcher = document.getElementById('map-option-switcher');
    const total = Array.isArray(pageData.itineraries) ? pageData.itineraries.length : 0;
    if (!switcher) return;
    switcher.replaceChildren();
    if (total <= 1) {
      switcher.hidden = true;
      return;
    }
    pageData.itineraries.forEach((it, idx) => {
      const fullTitle = `${tr('mapOptionLabel', 'Option {num}', { num: idx + 1 })} (${it.departureHm}→${it.arrivalHm})`;
      const btn = el(
        'button',
        `map-option-btn${idx === activeIdx ? ' is-active' : ''}`,
        `#${idx + 1} · ${it.departureHm}`,
      );
      btn.type = 'button';
      btn.title = fullTitle;
      btn.setAttribute('aria-label', fullTitle);
      btn.setAttribute('aria-pressed', idx === activeIdx ? 'true' : 'false');
      btn.addEventListener('click', () => {
        renderItineraryOnMap(idx);
        setActiveFocusButton('map-focus-route');
      });
      switcher.appendChild(btn);
    });
    switcher.hidden = false;
  }

  function syncFocusBarVisibility(show) {
    const focusBar = document.getElementById('map-focus-controls');
    if (focusBar) focusBar.hidden = !show;
  }

  async function renderNearbyStopsOnMap() {
    const nearby = Array.isArray(pageData.nearbyOriginStops) ? pageData.nearbyOriginStops : [];
    const fromMeta = pageData.from;
    const summaryEl = document.getElementById('map-route-summary');
    renderItineraryOptionSwitcher(-1);
    const validNearby = nearby.filter((s) => Number.isFinite(Number(s.lat)) && Number.isFinite(Number(s.lon)));
    if (validNearby.length === 0 && !(fromMeta && Number.isFinite(Number(fromMeta.lat)) && Number.isFinite(Number(fromMeta.lon)))) {
      if (summaryEl) summaryEl.textContent = '';
      syncFocusBarVisibility(false);
      return ensureMapAndRender({ type: 'FeatureCollection', features: [] }, []);
    }
    const centerLat = Number(fromMeta?.lat ?? validNearby[0].lat);
    const centerLon = Number(fromMeta?.lon ?? validNearby[0].lon);
    const effRadius = Number(pageData.walkRadiusM) === 0 ? 1000 : Number(pageData.walkRadiusM || 1000);
    const deduped = dedupeNearbyMarkers(
      validNearby.map((s) => ({
        lat: Number(s.lat),
        lon: Number(s.lon),
        bearingDeg: s.bearingDeg ?? null,
        alwaysKeep: Boolean(s.isSelected),
        raw: s,
      })),
    );
    const markers = deduped.map(({ raw: s }) => ({
      lat: s.lat,
      lon: s.lon,
      stopId: s.stopId,
      role: s.isSelected ? 'board' : 'nearby',
      bearingDeg: s.bearingDeg ?? null,
      anchor: 'center',
      label: s.stopName,
      htmlElement: buildDirectionalPinElement({
        badge: s.isSelected ? 'A' : '',
        title: s.stopName,
        variant: s.isSelected ? 'start' : 'nearby',
        bearingDeg: s.bearingDeg ?? null,
        directionHint: s.directionSummary || (s.nextStopName ? `→ ${s.nextStopName}` : ''),
      }),
      popupDom: buildStopPopupDom(s),
    }));
    currentMapState.board = validNearby[0] ? { lat: Number(validNearby[0].lat), lon: Number(validNearby[0].lon) } : null;
    currentMapState.dest = null;
    currentMapState.nearby = deduped.map(({ lat, lon, raw: s }) => ({ lat, lon, stopId: s.stopId }));
    syncFocusBarVisibility(true);
    setActiveFocusButton('map-focus-nearby');
    if (summaryEl) summaryEl.textContent = fromMeta?.label || validNearby[0]?.stopName || '';
    return ensureMapAndRender(
      { type: 'FeatureCollection', features: [] },
      markers,
      {
        radiusCircle: buildRadiusCircleGeoJson(centerLon, centerLat, effRadius),
        fitMarkers: markers,
        padding: 48,
        maxZoom: 15,
      },
    );
  }

  async function renderItineraryOnMap(idx) {
    currentRenderedItineraryIdx = idx;
    const itins = Array.isArray(pageData.itineraries) ? pageData.itineraries : [];
    const itin = itins[idx];
    const summaryEl = document.getElementById('map-route-summary');
    document.querySelectorAll('.itinerary-card').forEach((card) => {
      card.classList.toggle('is-map-selected', Number(card.dataset.itineraryIndex) === idx);
    });
    renderItineraryOptionSwitcher(idx);

    const nearby = Array.isArray(pageData.nearbyOriginStops) ? pageData.nearbyOriginStops : [];
    if (!itin) {
      if (nearby.length > 0) return renderNearbyStopsOnMap();
      if (summaryEl) summaryEl.textContent = '';
      syncFocusBarVisibility(false);
      return ensureMapAndRender({ type: 'FeatureCollection', features: [] }, []);
    }

    const transitLegs = (itin.legs || []).filter((l) => l.mode === 'bus');
    if (summaryEl) {
      const routeChain = transitLegs
        .map((l) => (l.vehicleKind === 'trolleybus' ? `T${l.routeShortName}` : l.routeShortName))
        .join(' → ');
      summaryEl.textContent = `${itin.departureHm}–${itin.arrivalHm}${routeChain ? ` · ${routeChain}` : ''} · ${itin.distanceKm} km`;
    }

    const features = [];
    const stopPoints = [];
    const markers = [];
    const routeFitMarkers = [];

    itin.legs.forEach((leg) => {
      if (leg.mode === 'bus') {
        const isTrolley = leg.vehicleKind === 'trolleybus' || Number(leg.routeType) === 800;
        const color = isTrolley ? '#B41F24' : leg.isCityConnector ? '#1D4ED8' : '#0E4D44';
        const coords =
          Array.isArray(leg.shapeGeoJson?.coordinates) && leg.shapeGeoJson.coordinates.length >= 2
            ? leg.shapeGeoJson.coordinates
            : (leg.stops || []).filter((s) => Number.isFinite(s.lon) && Number.isFinite(s.lat)).map((s) => [s.lon, s.lat]);

        if (coords.length >= 2) {
          features.push({
            type: 'Feature',
            properties: { color, kind: 'transit', mode: leg.vehicleKind || 'bus' },
            geometry: { type: 'LineString', coordinates: coords },
          });
        }
        const routeBadgeLabel = isTrolley
          ? tr('rideTrolleybusLeg', 'Trolleybus No. {route}', { route: leg.routeShortName })
          : tr('rideLeg', 'Bus No. {route}', { route: leg.routeShortName });
        (leg.stops || []).forEach((s) => {
          if (Number.isFinite(s.lon) && Number.isFinite(s.lat)) {
            stopPoints.push({
              type: 'Feature',
              properties: {
                stopName: s.stopName,
                departureHm: s.departureHm || s.arrivalHm || '',
                color,
                routeLabel: routeBadgeLabel,
              },
              geometry: { type: 'Point', coordinates: [s.lon, s.lat] },
            });
          }
        });
      } else if (leg.mode === 'walk' || leg.mode === 'transfer') {
        const coords = leg.shapeGeoJson?.coordinates;
        if (
          Array.isArray(coords) &&
          coords.length >= 2 &&
          (coords[0][0] !== coords[coords.length - 1][0] || coords[0][1] !== coords[coords.length - 1][1])
        ) {
          features.push({
            type: 'Feature',
            properties: { color: '#B45309', kind: 'walk', mode: leg.mode },
            geometry: { type: 'LineString', coordinates: coords },
          });
        }
      }
    });

    currentMapState.board = null;
    currentMapState.dest = null;
    currentMapState.nearby = [];

    let firstStopId = '';
    const nearbyById = new Map(nearby.filter((n) => n && n.stopId).map((n) => [n.stopId, n]));
    const primarySeeds = [];
    if (transitLegs.length > 0) {
      const firstLeg = transitLegs[0];
      const firstStop = firstLeg.stops?.[0];
      const lastLeg = transitLegs[transitLegs.length - 1];
      const lastStop = lastLeg.stops?.[lastLeg.stops.length - 1];
      if (firstStop && Number.isFinite(firstStop.lat) && Number.isFinite(firstStop.lon)) {
        firstStopId = firstStop.stopId || firstLeg.fromStopId || '';
        const boardBearing = computeLegDepartureBearing(firstLeg) ?? nearbyById.get(firstStopId)?.bearingDeg ?? null;
        currentMapState.board = { lat: firstStop.lat, lon: firstStop.lon, stopId: firstStopId, bearingDeg: boardBearing };
        const boardMk = {
          lat: firstStop.lat,
          lon: firstStop.lon,
          stopId: firstStopId,
          role: 'board',
          bearingDeg: boardBearing,
          anchor: 'center',
          label: firstStop.stopName,
          htmlElement: buildDirectionalPinElement({
            badge: 'A',
            title: firstStop.stopName,
            variant: 'start',
            bearingDeg: boardBearing,
            directionHint: firstLeg.tripHeadsign ? `→ ${firstLeg.tripHeadsign}` : '',
          }),
          popupDom: buildJourneyMarkerDom(
            tr('mapStartLabel', 'Start'),
            firstStop.stopName,
            `${firstLeg.departureHm} · ${firstLeg.routeShortName}${firstLeg.tripHeadsign ? ` → ${firstLeg.tripHeadsign}` : ''}`,
            firstStop.lat,
            firstStop.lon,
            'start',
          ),
        };
        markers.push(boardMk);
        routeFitMarkers.push(boardMk);
        primarySeeds.push(boardMk);
      }
      for (let tIdx = 0; tIdx < transitLegs.length - 1; tIdx += 1) {
        const curLast = transitLegs[tIdx].stops?.[transitLegs[tIdx].stops.length - 1];
        if (curLast && Number.isFinite(curLast.lat) && Number.isFinite(curLast.lon)) {
          const nextLeg = transitLegs[tIdx + 1];
          const trBearing = computeLegDepartureBearing(nextLeg) ?? computeLegArrivalBearing(transitLegs[tIdx]);
          const trMk = {
            lat: curLast.lat,
            lon: curLast.lon,
            stopId: curLast.stopId || transitLegs[tIdx].toStopId || '',
            role: 'transfer',
            bearingDeg: trBearing,
            anchor: 'center',
            label: curLast.stopName,
            htmlElement: buildDirectionalPinElement({
              badge: 'T',
              title: curLast.stopName,
              variant: 'transfer',
              bearingDeg: trBearing,
              directionHint: nextLeg.tripHeadsign ? `→ ${nextLeg.tripHeadsign}` : '',
            }),
            popupDom: buildJourneyMarkerDom(
              tr('mapTransferLabel', 'Transfer'),
              curLast.stopName,
              `${transitLegs[tIdx].routeShortName} → ${nextLeg.routeShortName} (${nextLeg.departureHm})`,
              curLast.lat,
              curLast.lon,
              'transfer',
            ),
          };
          markers.push(trMk);
          routeFitMarkers.push(trMk);
          primarySeeds.push(trMk);
        }
      }
      if (lastStop && Number.isFinite(lastStop.lat) && Number.isFinite(lastStop.lon)) {
        const endStopId = lastStop.stopId || lastLeg.toStopId || '';
        const endBearing = computeLegArrivalBearing(lastLeg);
        currentMapState.dest = { lat: lastStop.lat, lon: lastStop.lon, stopId: endStopId, bearingDeg: endBearing };
        const endMk = {
          lat: lastStop.lat,
          lon: lastStop.lon,
          stopId: endStopId,
          role: 'alight',
          bearingDeg: endBearing,
          anchor: 'center',
          label: lastStop.stopName,
          htmlElement: buildDirectionalPinElement({
            badge: 'B',
            title: lastStop.stopName,
            variant: 'end',
            bearingDeg: endBearing,
          }),
          popupDom: buildJourneyMarkerDom(
            tr('mapEndLabel', 'Destination'),
            lastStop.stopName,
            `${lastLeg.arrivalHm} · ${lastLeg.routeShortName}`,
            lastStop.lat,
            lastStop.lon,
            'end',
          ),
        };
        markers.push(endMk);
        routeFitMarkers.push(endMk);
        primarySeeds.push(endMk);
      }
    }

    const nearbyCandidates = [];
    nearby.forEach((ns) => {
      const nLat = Number(ns.lat);
      const nLon = Number(ns.lon);
      if (!Number.isFinite(nLat) || !Number.isFinite(nLon)) return;
      if (ns.stopId && ns.stopId === firstStopId) return;
      nearbyCandidates.push({
        lat: nLat,
        lon: nLon,
        bearingDeg: ns.bearingDeg ?? null,
        raw: ns,
      });
    });

    dedupeNearbyMarkers(nearbyCandidates, primarySeeds).forEach(({ lat: nLat, lon: nLon, raw: ns }) => {
      currentMapState.nearby.push({ lat: nLat, lon: nLon, stopId: ns.stopId });
      markers.push({
        lat: nLat,
        lon: nLon,
        stopId: ns.stopId,
        role: 'nearby',
        bearingDeg: ns.bearingDeg ?? null,
        anchor: 'center',
        label: ns.stopName,
        htmlElement: buildDirectionalPinElement({
          badge: '',
          title: `${ns.stopName} (${ns.distanceM ?? 0} m)`,
          variant: 'nearby',
          bearingDeg: ns.bearingDeg ?? null,
          directionHint: ns.directionSummary || (ns.nextStopName ? `→ ${ns.nextStopName}` : ''),
        }),
        popupDom: buildStopPopupDom(ns),
      });
    });

    const centerLat = Number(pageData.from?.lat ?? currentMapState.board?.lat ?? nearby[0]?.lat);
    const centerLon = Number(pageData.from?.lon ?? currentMapState.board?.lon ?? nearby[0]?.lon);
    const effRadius = Number(pageData.walkRadiusM) === 0 ? 1000 : Number(pageData.walkRadiusM || 1000);
    const radiusCircle =
      nearby.length > 0 && Number.isFinite(centerLat) && Number.isFinite(centerLon)
        ? buildRadiusCircleGeoJson(centerLon, centerLat, effRadius)
        : null;

    syncFocusBarVisibility(true);
    setActiveFocusButton('map-focus-route');
    return ensureMapAndRender(
      { type: 'FeatureCollection', features },
      markers,
      {
        stopPoints: { type: 'FeatureCollection', features: stopPoints },
        radiusCircle,
        fitMarkers: routeFitMarkers.length > 0 ? routeFitMarkers : markers,
        padding: 48,
        maxZoom: 14.5,
      },
    );
  }

  const toggleMapBtn = document.getElementById('toggle-map-btn');
  const hideMapBtn = document.getElementById('hide-map-btn');
  const expandMapBtn = document.getElementById('expand-map-btn');
  const fitNearbyBtn = document.getElementById('fit-nearby-btn');
  const mapShell = document.getElementById('planner-map-shell');

  function scheduleMapResize() {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        if (mapInstance && typeof mapInstance.resize === 'function') mapInstance.resize();
      });
    }
    setTimeout(() => {
      if (mapInstance && typeof mapInstance.resize === 'function') mapInstance.resize();
    }, 200);
  }

  function setMapExpanded(expanded) {
    if (!mapShell) return;
    const next = Boolean(expanded);
    mapShell.classList.toggle('is-expanded', next);
    document.body.classList.toggle('is-map-expanded', next);
    if (next) {
      mapShell.setAttribute('role', 'dialog');
      mapShell.setAttribute('aria-modal', 'true');
    } else {
      mapShell.removeAttribute('role');
      mapShell.removeAttribute('aria-modal');
    }
    if (expandMapBtn) {
      const label = next ? tr('mapReduce', 'Reduce') : tr('mapExpand', 'Expand map');
      expandMapBtn.setAttribute('aria-pressed', next ? 'true' : 'false');
      expandMapBtn.setAttribute('aria-label', label);
      expandMapBtn.title = label;
      expandMapBtn.classList.toggle('btn--primary', next);
      expandMapBtn.classList.toggle('btn--secondary', !next);
      const iconHost = expandMapBtn.querySelector('.expand-map-btn__icon');
      const labelHost = expandMapBtn.querySelector('.btn-label-desktop');
      if (iconHost && labelHost) {
        iconHost.replaceChildren(createMapIconSvg(next ? 'close' : 'expand', 'ui-icon'));
        labelHost.textContent = label;
      } else {
        expandMapBtn.textContent = next ? `✕ ${label}` : `⤢ ${label}`;
      }
    }
    scheduleMapResize();
  }

  function buildStopMapMarkers() {
    const rawStops =
      Array.isArray(pageData.nearbyStops) && pageData.nearbyStops.length > 0
        ? pageData.nearbyStops
        : pageData.stop
          ? [{ ...pageData.stop, isCurrent: true, isSameName: true, distanceM: 0 }]
          : [];
    const deduped = dedupeNearbyMarkers(
      rawStops.map((s) => ({
        lat: Number(s.stop_lat),
        lon: Number(s.stop_lon),
        bearingDeg: s.bearingDeg ?? null,
        alwaysKeep: Boolean(s.isCurrent),
        raw: s,
      })),
    );
    return deduped.map(({ raw: s }) => {
      const variant = s.isCurrent ? 'end' : s.isSameName ? 'start' : 'nearby';
      const tag = s.isCurrent ? '★' : s.isSameName ? '⇄' : '';
      return {
        lat: s.stop_lat,
        lon: s.stop_lon,
        stopId: s.stop_id,
        role: s.isCurrent ? 'current' : 'nearby',
        bearingDeg: s.bearingDeg ?? null,
        anchor: 'center',
        distanceM: s.distanceM ?? 0,
        label: s.stop_name,
        htmlElement: buildDirectionalPinElement({
          badge: tag,
          title: s.stop_name,
          variant,
          bearingDeg: s.bearingDeg ?? null,
          directionHint: s.directionSummary || (s.nextStopName ? `→ ${s.nextStopName}` : ''),
        }),
        openPopup: false,
        popupDom: buildStopPopupDom(s),
      };
    });
  }

  let activeComparisonSpec = pageData.page === 'route' ? pageData.changeComparison || null : null;
  let activeComparisonMode = 'both';

  function syncComparisonToolbarUI(spec, mode) {
    const titleEl = document.getElementById('alert-map-title');
    if (titleEl && spec?.title) {
      titleEl.textContent = spec.title;
    }
    const routeLink = document.getElementById('alert-map-route-link');
    if (routeLink) {
      if (spec?.primaryRouteUrl) {
        routeLink.href = spec.primaryRouteUrl;
        routeLink.textContent = spec.primaryRouteShort
          ? tr('openRouteTimetable', 'Route {route} timetable', { route: spec.primaryRouteShort })
          : tr('openRouteMap', 'Route map');
        routeLink.hidden = false;
      } else {
        routeLink.hidden = true;
      }
    }
    const compareBar = document.getElementById('map-compare-bar');
    const compareLegend = document.getElementById('map-compare-legend');
    const showDiff = Boolean(spec?.hasBeforeAfterDiff);
    if (compareBar) compareBar.hidden = !showDiff;
    if (compareLegend) compareLegend.hidden = !showDiff;
    document.querySelectorAll('[data-map-compare-mode]').forEach((btn) => {
      const active = btn.dataset.mapCompareMode === mode;
      btn.classList.toggle('is-active', active);
      btn.classList.toggle('btn--primary', active);
      btn.classList.toggle('btn--secondary', !active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    const pendingEl = document.getElementById('map-pending-note');
    if (pendingEl) {
      const pending = Array.isArray(spec?.pendingStopNames) ? spec.pendingStopNames : [];
      if (pending.length > 0) {
        pendingEl.textContent = tr(
          'pendingGtfsStopNote',
          'Newly announced stop ({stops}) — coordinates are not yet published in GTFS.',
          { stops: pending.join(', ') },
        );
        pendingEl.hidden = false;
      } else {
        pendingEl.hidden = true;
      }
    }
  }

  async function renderComparisonMap(spec, mode = 'both') {
    if (!spec) return;
    activeComparisonSpec = spec;
    activeComparisonMode = mode;
    syncComparisonToolbarUI(spec, mode);

    const features = [];
    if (mode === 'both' || mode === 'before') {
      (spec.beforeFeatures || []).forEach((f) => {
        features.push({
          ...f,
          properties: { ...(f.properties || {}), kind: 'before', color: '#B41F24' },
        });
      });
    }
    if (mode === 'both' || mode === 'after') {
      (spec.afterFeatures || []).forEach((f) => {
        features.push({
          ...f,
          properties: { ...(f.properties || {}), kind: 'after', color: '#0E4D44' },
        });
      });
    }

    const baseStops = Array.isArray(spec.stops) ? spec.stops : [];
    const stopPoints = baseStops
      .filter((s) => Number.isFinite(Number(s.lon ?? s.stop_lon)) && Number.isFinite(Number(s.lat ?? s.stop_lat)))
      .map((s) => ({
        type: 'Feature',
        properties: {
          stopName: s.stopName || s.stop_name || '',
          departureHm: '',
          color: mode === 'before' ? '#B41F24' : '#0E4D44',
          routeLabel: spec.primaryRouteShort || spec.routeShortName || '',
        },
        geometry: { type: 'Point', coordinates: [Number(s.lon ?? s.stop_lon), Number(s.lat ?? s.stop_lat)] },
      }));

    const markers = [];
    (spec.changedStops || []).forEach((cs) => {
      if (cs.kind === 'added' && mode === 'before') return;
      if (cs.kind === 'removed' && mode === 'after') return;
      const useOld = cs.kind === 'relocated' && mode === 'before' && Number.isFinite(Number(cs.oldLat));
      const lat = Number(useOld ? cs.oldLat : cs.lat);
      const lon = Number(useOld ? cs.oldLon : cs.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
      const tag = cs.kind === 'added' ? '+' : cs.kind === 'removed' ? '−' : '⇄';
      const variant = cs.kind === 'added' ? 'start' : cs.kind === 'removed' ? 'end' : 'transfer';
      const badgeLabel =
        cs.kind === 'added'
          ? tr('stopAddedBadge', 'Added stop')
          : cs.kind === 'removed'
            ? tr('stopRemovedBadge', 'Removed stop')
            : tr('stopRelocatedBadge', 'Relocated');
      const stopPopup = buildStopPopupDom({
        stop_id: cs.stopId,
        stop_name: cs.stopName,
        stop_lat: lat,
        stop_lon: lon,
        directionSummary: `${badgeLabel}${cs.routeShortName ? ` · #${cs.routeShortName}` : ''}`,
      });
      markers.push({
        lat,
        lon,
        stopId: cs.stopId,
        role: cs.kind === 'removed' ? 'alight' : cs.kind === 'added' ? 'board' : 'transfer',
        label: cs.stopName,
        htmlElement: buildLabeledPinElement(tag, cs.stopName, variant),
        popupDom: stopPopup,
      });
    });

    if (markers.length === 0 && baseStops.length > 0 && !spec.hasBeforeAfterDiff) {
      const first = baseStops[0];
      const last = baseStops[baseStops.length - 1];
      markers.push({
        lat: first.lat ?? first.stop_lat,
        lon: first.lon ?? first.stop_lon,
        stopId: first.stopId || first.stop_id,
        role: 'board',
        label: first.stopName || first.stop_name,
        htmlElement: buildLabeledPinElement('A', first.stopName || first.stop_name, 'start'),
        popupDom: buildStopPopupDom(first),
      });
      if (last && last !== first) {
        markers.push({
          lat: last.lat ?? last.stop_lat,
          lon: last.lon ?? last.stop_lon,
          stopId: last.stopId || last.stop_id,
          role: 'alight',
          label: last.stopName || last.stop_name,
          htmlElement: buildLabeledPinElement('B', last.stopName || last.stop_name, 'end'),
          popupDom: buildStopPopupDom(last),
        });
      }
    }

    return ensureMapAndRender(
      { type: 'FeatureCollection', features },
      markers,
      {
        stopPoints: { type: 'FeatureCollection', features: stopPoints },
        padding: 48,
        maxZoom: 14,
      },
    );
  }

  async function openContextMap(showAllNearby = false) {
    if (pageData.page === 'route') {
      if (pageData.changeComparison?.hasBeforeAfterDiff) {
        return renderComparisonMap(pageData.changeComparison, 'both');
      }
      const fc = pageData.shapesGeoJson || { type: 'FeatureCollection', features: [] };
      const rawStops = Array.isArray(pageData.stops) ? pageData.stops : [];
      const stopFeatures = rawStops
        .filter((s) => Number.isFinite(Number(s.stop_lat)) && Number.isFinite(Number(s.stop_lon)))
        .map((s) => ({
          type: 'Feature',
          properties: {
            stopName: s.stop_name,
            departureHm: s.first_time_hm ? `${s.first_time_hm}–${s.last_time_hm || ''}` : '',
            color: '#0E4D44',
            routeLabel: pageData.route?.route_short_name || '',
          },
          geometry: { type: 'Point', coordinates: [Number(s.stop_lon), Number(s.stop_lat)] },
        }));
      const endpointMarkers = [];
      if (rawStops.length > 0) {
        const first = rawStops[0];
        endpointMarkers.push({
          lat: first.stop_lat,
          lon: first.stop_lon,
          stopId: first.stop_id,
          label: first.stop_name,
          htmlElement: buildLabeledPinElement('A', first.stop_name, 'start'),
          popupDom: buildJourneyMarkerDom(tr('mapStartLabel', 'Start'), first.stop_name, '', first.stop_lat, first.stop_lon, 'start'),
        });
      }
      if (rawStops.length > 1) {
        const last = rawStops[rawStops.length - 1];
        endpointMarkers.push({
          lat: last.stop_lat,
          lon: last.stop_lon,
          stopId: last.stop_id,
          label: last.stop_name,
          htmlElement: buildLabeledPinElement('B', last.stop_name, 'end'),
          popupDom: buildJourneyMarkerDom(tr('mapEndLabel', 'Destination'), last.stop_name, '', last.stop_lat, last.stop_lon, 'end'),
        });
      }
      return ensureMapAndRender(fc, endpointMarkers, {
        stopPoints: { type: 'FeatureCollection', features: stopFeatures },
        padding: 46,
        maxZoom: 14,
      });
    }
    if (pageData.page === 'stop' && pageData.stop) {
      const markers = buildStopMapMarkers();
      const closeSubset = showAllNearby ? markers : markers.filter((m) => m.distanceM <= 900);
      return ensureMapAndRender(
        { type: 'FeatureCollection', features: [] },
        markers,
        {
          radiusCircle: buildRadiusCircleGeoJson(pageData.stop.stop_lon, pageData.stop.stop_lat, 1000),
          fitMarkers: closeSubset.length > 1 ? closeSubset : markers.slice(0, 1),
          focusCenter: [pageData.stop.stop_lon, pageData.stop.stop_lat],
          focusZoom: 16,
          padding: 54,
          maxZoom: 16.5,
        },
      );
    }
    if (pageData.page === 'contacts' && Array.isArray(pageData.locations)) {
      const contactMarkers = pageData.locations.map((loc) => ({
        lat: loc.lat,
        lon: loc.lon,
        label: loc.title || '',
        anchor: loc.key === 'depot' ? 'bottom' : 'top',
        htmlElement: buildLabeledPinElement(loc.key === 'depot' ? 'D' : 'A', loc.title || '', loc.key === 'depot' ? 'end' : 'start'),
        openPopup: loc.key === 'admin' && window.innerWidth >= 768,
        popupDom: buildJourneyMarkerDom(loc.title || '', loc.address || '', loc.hours || '', loc.lat, loc.lon, loc.key === 'depot' ? 'end' : 'start'),
      }));
      return ensureMapAndRender(
        { type: 'FeatureCollection', features: [] },
        contactMarkers,
        { fitMarkers: contactMarkers, padding: { top: 75, bottom: 75, left: 85, right: 85 }, maxZoom: 14.5 },
      );
    }
    return renderItineraryOnMap(0);
  }

  async function focusStopOnMap({
    lat,
    lon,
    stopId,
    stopName,
    itineraryIndex,
    zoom = 16.5,
    openPopup = false,
    focusButtonId = '',
  }) {
    const numLat = Number(lat);
    const numLon = Number(lon);
    if (!Number.isFinite(numLat) || !Number.isFinite(numLon)) return;
    if (pageData.page === 'planner' && Number.isFinite(itineraryIndex)) {
      if (mapShell?.hidden || currentRenderedItineraryIdx !== itineraryIndex || !mapInstance) {
        await renderItineraryOnMap(itineraryIndex);
      }
    } else if (mapShell?.hidden || !mapInstance) {
      await openContextMap(false);
    }
    if (!mapInstance) return;
    if (focusButtonId) setActiveFocusButton(focusButtonId);
    mapShell?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    mapInstance.flyTo({ center: [numLon, numLat], zoom, duration: 500 });

    if (activeTempPopup) {
      activeTempPopup.remove();
      activeTempPopup = null;
    }
    let matched = null;
    for (const meta of activeMarkerMeta) {
      const pop = meta.marker.getPopup();
      if (pop && pop.isOpen()) pop.remove();
      if (!matched && stopId && meta.stopId === stopId) matched = meta;
    }
    if (!openPopup) return;
    if (!matched) {
      matched = activeMarkerMeta.find(
        (m) => Math.abs(m.lat - numLat) < 0.00025 && Math.abs(m.lon - numLon) < 0.00025,
      );
    }
    if (matched) {
      matched.marker.togglePopup();
    } else if (window.maplibregl) {
      const popNode = buildJourneyMarkerDom(tr('locateStopBtn', 'Stop'), stopName || '', '', numLat, numLon, 'nearby');
      activeTempPopup = new window.maplibregl.Popup({ offset: 16 })
        .setLngLat([numLon, numLat])
        .setDOMContent(popNode)
        .addTo(mapInstance);
    }
  }

  if ((pageData.page === 'stop' || pageData.page === 'contacts') && mapShell) {
    openContextMap(false);
  } else if (pageData.page === 'route' && mapShell) {
    const routeParams = new URLSearchParams(window.location.search);
    if (routeParams.get('map') === '1' || window.location.hash === '#route-map') {
      if (routeParams.get('compare') === '1' && pageData.changeComparison?.hasBeforeAfterDiff) {
        renderComparisonMap(pageData.changeComparison, 'both');
      } else {
        openContextMap(false);
      }
    }
  } else if (
    pageData.page === 'planner' &&
    ((Array.isArray(pageData.itineraries) && pageData.itineraries.length > 0) ||
      (Array.isArray(pageData.nearbyOriginStops) && pageData.nearbyOriginStops.length > 0)) &&
    mapShell &&
    !mapShell.hidden
  ) {
    renderItineraryOnMap(0);
  }
  if (fitNearbyBtn && pageData.page === 'stop') {
    fitNearbyBtn.addEventListener('click', () => openContextMap(true));
  }

  if (toggleMapBtn && mapShell) {
    mapShell.addEventListener('beforematch', () => {
      if (mapShell.hidden) {
        openContextMap();
      }
    });
    toggleMapBtn.addEventListener('click', () => {
      if (mapShell.hidden) {
        openContextMap();
      } else {
        setMapExpanded(false);
        mapShell.setAttribute('hidden', 'until-found');
        toggleMapBtn.setAttribute('aria-expanded', 'false');
        toggleMapBtn.textContent = tr('mapToggleShow', 'Show map');
      }
    });
  }
  if (hideMapBtn && mapShell) {
    hideMapBtn.addEventListener('click', () => {
      setMapExpanded(false);
      mapShell.setAttribute('hidden', 'until-found');
      if (toggleMapBtn) {
        toggleMapBtn.setAttribute('aria-expanded', 'false');
        toggleMapBtn.textContent = tr('mapToggleShow', 'Show map');
      }
    });
  }
  if (expandMapBtn && mapShell) {
    expandMapBtn.addEventListener('click', () => {
      const expanding = !mapShell.classList.contains('is-expanded');
      if (expanding && mapShell.hidden) {
        openContextMap();
      }
      setMapExpanded(expanding);
    });
  }
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && mapShell?.classList.contains('is-expanded')) {
      setMapExpanded(false);
      expandMapBtn?.focus();
    }
  });
  window.addEventListener('resize', () => {
    if (mapShell?.classList.contains('is-expanded') && mapInstance && typeof mapInstance.resize === 'function') {
      mapInstance.resize();
    }
  });

  document.getElementById('map-focus-board')?.addEventListener('click', () => {
    if (currentMapState.board) {
      focusStopOnMap({
        ...currentMapState.board,
        itineraryIndex: currentRenderedItineraryIdx,
        zoom: 16.8,
        focusButtonId: 'map-focus-board',
      });
    }
  });
  document.getElementById('map-focus-dest')?.addEventListener('click', () => {
    if (currentMapState.dest) {
      focusStopOnMap({
        ...currentMapState.dest,
        itineraryIndex: currentRenderedItineraryIdx,
        zoom: 16.8,
        focusButtonId: 'map-focus-dest',
      });
    }
  });
  document.getElementById('map-focus-nearby')?.addEventListener('click', () => {
    if (!mapInstance || !window.maplibregl) return;
    const pts = [];
    if (currentMapState.board) pts.push(currentMapState.board);
    currentMapState.nearby.forEach((p) => pts.push(p));
    if (pts.length === 0) return;
    const b = new window.maplibregl.LngLatBounds();
    pts.forEach((p) => b.extend([p.lon, p.lat]));
    mapInstance.fitBounds(b, { padding: 54, maxZoom: 15.5 });
    setActiveFocusButton('map-focus-nearby');
  });
  document.getElementById('map-focus-route')?.addEventListener('click', () => {
    if (mapInstance && currentMapState.routeBounds) {
      mapInstance.fitBounds(currentMapState.routeBounds, { padding: 48, maxZoom: 14.5 });
      setActiveFocusButton('map-focus-route');
    }
  });

  document.addEventListener('click', (ev) => {
    const focusBtn = ev.target.closest('.js-focus-stop-map');
    if (focusBtn) {
      const idxRaw = focusBtn.dataset.itineraryIndex;
      const idxParsed = idxRaw !== undefined && idxRaw !== '' ? Number.parseInt(idxRaw, 10) : NaN;
      focusStopOnMap({
        lat: focusBtn.dataset.lat,
        lon: focusBtn.dataset.lon,
        stopId: focusBtn.dataset.stopId || '',
        stopName: focusBtn.dataset.stopName || '',
        itineraryIndex: Number.isFinite(idxParsed) ? idxParsed : undefined,
      });
      return;
    }
    const compareModeBtn = ev.target.closest('[data-map-compare-mode]');
    if (compareModeBtn) {
      const nextMode = compareModeBtn.dataset.mapCompareMode || 'both';
      if (activeComparisonSpec) {
        renderComparisonMap(activeComparisonSpec, nextMode);
      }
      return;
    }
    const alertMapBtn = ev.target.closest('.js-open-alert-map');
    if (alertMapBtn) {
      const slug = alertMapBtn.dataset.alertSlug || '';
      const spec = pageData.alertMaps?.[slug];
      if (spec) {
        renderComparisonMap(spec, spec.hasBeforeAfterDiff ? 'both' : 'after');
        mapShell?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
      return;
    }
    const routeCompareBtn = ev.target.closest('.js-route-compare-map');
    if (routeCompareBtn) {
      const spec = pageData.changeComparison || {
        title: pageData.route?.route_long_name || '',
        hasBeforeAfterDiff: false,
        beforeFeatures: [],
        afterFeatures: pageData.shapesGeoJson?.features || [],
        stops: pageData.stops || [],
        changedStops: [],
        pendingStopNames: [],
      };
      const wantCompare = routeCompareBtn.dataset.compare === '1' && Boolean(spec.hasBeforeAfterDiff);
      renderComparisonMap(spec, wantCompare ? 'both' : 'after');
      mapShell?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      return;
    }
    const btn = ev.target.closest('.js-show-itinerary-map');
    if (btn) {
      const idx = Number.parseInt(btn.dataset.itineraryIndex || '0', 10) || 0;
      const focusBoard = btn.dataset.focusBoard === '1';
      renderItineraryOnMap(idx).then(() => {
        if (focusBoard && currentMapState.board) {
          focusStopOnMap({
            ...currentMapState.board,
            itineraryIndex: idx,
            zoom: 16.8,
            openPopup: false,
            focusButtonId: 'map-focus-board',
          });
        } else {
          setActiveFocusButton('map-focus-route');
          mapShell?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      });
    }
  });

  // 8. Progressive planner AJAX submit
  const plannerForm = document.getElementById('planner-form');
  const resultsEl = document.getElementById('planner-results');
  const nearbyPanel = document.getElementById('nearby-stops-panel');
  const walkRadiusSelect = document.getElementById('walk-radius-select');

  if (walkRadiusSelect) {
    const urlParams = new URLSearchParams(window.location.search);
    if (!urlParams.has('walkRadiusM')) {
      try {
        const saved = localStorage.getItem('vrap_walk_radius_m');
        if (saved !== null && ['0', '500', '1000', '1500', '2000'].includes(saved)) {
          walkRadiusSelect.value = saved;
        }
      } catch {
        // ignore storage restrictions
      }
    }
    walkRadiusSelect.addEventListener('change', () => {
      try {
        localStorage.setItem('vrap_walk_radius_m', walkRadiusSelect.value);
      } catch {
        // ignore
      }
      if (plannerForm && fromInput?.value?.trim() && toInput?.value?.trim()) {
        if (typeof plannerForm.requestSubmit === 'function') plannerForm.requestSubmit();
        else plannerForm.submit();
      }
    });
  }

  function makeStopFocusButton(stopObj, role, itineraryIdx, withText = false) {
    const lat = Number(stopObj?.lat ?? stopObj?.stop_lat);
    const lon = Number(stopObj?.lon ?? stopObj?.stop_lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    const stopName = stopObj.stopName || stopObj.stop_name || '';
    const stopId = stopObj.stopId || stopObj.stop_id || '';
    const btn = el(
      'button',
      'focus-stop-btn js-focus-stop-map',
      withText ? `⌖ ${tr('locateOnMap', 'On map')}` : '⌖',
    );
    btn.type = 'button';
    btn.dataset.role = role;
    btn.dataset.stopId = stopId;
    btn.dataset.stopName = stopName;
    btn.dataset.lat = String(lat);
    btn.dataset.lon = String(lon);
    if (Number.isFinite(itineraryIdx)) btn.dataset.itineraryIndex = String(itineraryIdx);
    const aria = `${tr('locateStopBtn', 'Show on map')}: ${stopName}`;
    btn.setAttribute('aria-label', aria);
    btn.title = tr('locateStopBtn', 'Show on map');
    return btn;
  }

  function buildItineraryCardDom(itin, idx) {
    const minsUnit = tr('minsUnit', 'min');
    const card = el('article', 'card itinerary-card');
    card.dataset.itineraryIndex = String(idx);

    const header = el('header', 'itinerary-card__scan-top');
    const times = el('div', 'itinerary-card__times tabular-nums');
    times.append(
      el('strong', '', itin.departureHm),
      document.createTextNode(' → '),
      el('strong', '', itin.arrivalHm),
      document.createTextNode(' '),
      el('span', 'itinerary-card__duration', `(${itin.durationMin} ${minsUnit})`),
    );
    const scanMeta = el('div', 'itinerary-card__scan-meta');
    const transferText =
      itin.transfers === 0
        ? tr('directBadge', 'Direct')
        : tr('transfersBadge', 'Transfers: {count}', { count: itin.transfers });
    scanMeta.append(
      el('span', itin.transfers === 0 ? 'badge badge--direct' : 'badge badge--transfer', transferText),
      el('span', 'itinerary-card__price tabular-nums', `${Number(itin.fare?.full || 0).toFixed(2)} €`),
    );
    header.append(times, scanMeta);

    const busLegs = (itin.legs || []).filter((l) => l.mode === 'bus');
    const firstBus = busLegs[0] || (itin.legs && itin.legs[0]);
    const lastBus = busLegs[busLegs.length - 1] || (itin.legs && itin.legs[itin.legs.length - 1]);
    const scanRoute = el('div', 'itinerary-card__scan-route');
    const scanMain = el('div', 'itinerary-card__scan-main');
    const routesStrip = el('div', 'itinerary-card__routes');
    busLegs.forEach((l, bIdx) => {
      if (bIdx > 0) routesStrip.appendChild(el('span', 'route-arrow', '→'));
      const bg = /^[0-9a-fA-F]{6}$/.test(String(l.routeColor || '')) ? `#${l.routeColor}` : '#0E4D44';
      const pill = el('span', 'route-pill', l.routeShortName);
      pill.style.background = bg;
      pill.style.color = contrastTextForHex(bg);
      routesStrip.appendChild(pill);
    });
    scanMain.appendChild(routesStrip);
    const stopsSummaryText = firstBus && lastBus ? `${firstBus.fromName} → ${lastBus.toName}` : '';
    if (stopsSummaryText) {
      scanMain.appendChild(el('span', 'itinerary-card__stops-summary', stopsSummaryText));
    }
    if (itin.boardingStopMeta?.isNearbyAlternate) {
      const walkSpan = el('span', 'itinerary-card__walk-tag tabular-nums', '');
      walkSpan.append(
        createMapIconSvg('walk', 'ui-icon itinerary-card__walk-icon'),
        el('span', '', `${itin.boardingStopMeta.distanceM ?? 0} m (${itin.boardingStopMeta.walkMinutes ?? 0} ${minsUnit})`),
      );
      scanMain.appendChild(walkSpan);
    }
    if (itin.includesCityConnector) {
      scanMain.appendChild(el('span', 'badge badge--city-connector', tr('cityConnectorBadge', 'Vilnius City (JUDU)')));
    }
    const cardMapBtnLabel = `${tr('viewOnMap', 'Map')}${stopsSummaryText ? `: ${stopsSummaryText}` : ''}`;
    const cardMapBtn = el('button', 'btn itinerary-card__map-btn js-show-itinerary-map', '');
    cardMapBtn.type = 'button';
    cardMapBtn.dataset.itineraryIndex = String(idx);
    cardMapBtn.dataset.focusBoard = '1';
    cardMapBtn.setAttribute('aria-label', cardMapBtnLabel);
    cardMapBtn.title = cardMapBtnLabel;
    cardMapBtn.appendChild(createMapIconSvg('map-pin', 'itinerary-card__map-icon'));
    scanRoute.append(scanMain, cardMapBtn);

    const legList = el('ol', 'leg-list');
    itin.legs.forEach((leg) => {
      const li = el('li', `leg-item leg-item--${leg.mode}`);
      if (leg.mode === 'bus') {
        const head = el('div', 'leg-bus-head');
        head.appendChild(el('span', 'leg-time tabular-nums', `${leg.departureHm}–${leg.arrivalHm}`));
        const rideText =
          leg.vehicleKind === 'trolleybus'
            ? tr('rideTrolleybusLeg', 'Trolleybus No. {route}', { route: leg.routeShortName })
            : tr('rideLeg', 'Bus No. {route}', { route: leg.routeShortName });
        const bg = /^[0-9a-fA-F]{6}$/.test(String(leg.routeColor || '')) ? `#${leg.routeColor}` : '#0E4D44';
        const link = el('a', 'route-pill', rideText);
        link.style.background = bg;
        link.style.color = contrastTextForHex(bg);
        link.href = `/${encodeURIComponent(lang)}/route/${encodeURIComponent(leg.routeId)}`;
        head.appendChild(link);
        if (leg.isCityConnector) {
          head.appendChild(el('span', 'badge badge--city-connector', tr('cityConnectorBadge', 'Vilnius City (JUDU)')));
        }
        head.appendChild(el('span', 'leg-headsign', leg.headsign || leg.routeLongName || `${leg.fromName} → ${leg.toName}`));
        li.appendChild(head);
        const stopsCountLeg = Math.max(1, (Array.isArray(leg.stops) ? leg.stops.length : 2) - 1);
        li.appendChild(
          el(
            'p',
            'leg-guidance',
            tr('boardGuidance', 'Board at {from} · {stops} stops · Get off at {to}', {
              from: leg.fromName,
              headsign: leg.headsign || leg.toName,
              stops: stopsCountLeg,
              to: leg.toName,
            }),
          ),
        );
        const endpoints = el('div', 'leg-endpoints');
        const fromPair = el('span', 'leg-endpoint-pair');
        const fromStopLink = el('a', '', leg.fromName);
        fromStopLink.href = `/${encodeURIComponent(lang)}/stop/${encodeURIComponent(leg.fromStopId)}`;
        fromPair.appendChild(fromStopLink);
        const firstStop = Array.isArray(leg.stops) && leg.stops.length > 0 ? leg.stops[0] : null;
        const boardFocusBtn = makeStopFocusButton(
          { ...(firstStop || {}), stopId: leg.fromStopId, stopName: leg.fromName },
          'board',
          idx,
          true,
        );
        if (boardFocusBtn) fromPair.appendChild(boardFocusBtn);
        endpoints.appendChild(fromPair);
        endpoints.appendChild(el('span', '', '→'));
        const toPair = el('span', 'leg-endpoint-pair');
        const toStopLink = el('a', '', leg.toName);
        toStopLink.href = `/${encodeURIComponent(lang)}/stop/${encodeURIComponent(leg.toStopId)}`;
        toPair.appendChild(toStopLink);
        const lastStop = Array.isArray(leg.stops) && leg.stops.length > 0 ? leg.stops[leg.stops.length - 1] : null;
        const alightFocusBtn = makeStopFocusButton(
          { ...(lastStop || {}), stopId: leg.toStopId, stopName: leg.toName },
          'alight',
          idx,
          false,
        );
        if (alightFocusBtn) toPair.appendChild(alightFocusBtn);
        endpoints.appendChild(toPair);
        li.appendChild(endpoints);

        if (Array.isArray(leg.stops) && leg.stops.length > 0) {
          const details = el('details', 'leg-stops');
          details.appendChild(el('summary', '', tr('stopsCount', '{count} stops', { count: leg.stops.length })));
          const stopOl = el('ol', 'leg-stops__list');
          leg.stops.forEach((s) => {
            const sli = el('li', '');
            const sa = el('a', '', s.stopName);
            sa.href = `/${encodeURIComponent(lang)}/stop/${encodeURIComponent(s.stopId)}`;
            sli.append(sa, document.createTextNode(' '), el('span', 'tabular-nums', s.departureHm || ''));
            stopOl.appendChild(sli);
          });
          details.appendChild(stopOl);
          li.appendChild(details);
        }
      } else if (leg.mode === 'stopover') {
        li.appendChild(el('span', 'leg-time tabular-nums', `${leg.departureHm}–${leg.arrivalHm}`));
        li.appendChild(
          el(
            'span',
            'leg-desc',
            tr('stopoverAt', 'Stopover at {stop} ({minutes} min)', {
              stop: leg.placeName,
              minutes: leg.durationMin,
            }),
          ),
        );
      } else if (leg.mode === 'transfer') {
        li.appendChild(el('span', 'leg-time tabular-nums', `${leg.departureHm}–${leg.arrivalHm}`));
        li.appendChild(
          el(
            'span',
            'leg-desc',
            `${tr('transferLabel', 'Transfer')}: ${leg.fromName} → ${leg.toName} (${leg.durationMin} ${minsUnit})`,
          ),
        );
        const meters = Math.round(Number(leg.distanceKm || 0) * 1000);
        const guidanceText =
          leg.fromName === leg.toName && Number(leg.distanceKm || 0) < 0.04
            ? tr('transferSameStopGuidance', 'Transfer at {from} (wait {minutes} min)', {
                from: leg.fromName,
                minutes: leg.durationMin,
              })
            : tr('transferGuidance', 'Transfer at {from} → {to} ({meters} m, wait {minutes} min)', {
                from: leg.fromName,
                to: leg.toName,
                meters,
                minutes: leg.durationMin,
              });
        li.appendChild(el('p', 'leg-guidance', guidanceText));
      } else {
        li.appendChild(el('span', 'leg-time tabular-nums', `${leg.departureHm}–${leg.arrivalHm}`));
        const meters = Math.round(Number(leg.distanceKm || 0) * 1000);
        li.appendChild(
          el(
            'span',
            'leg-desc',
            `${tr('walkLeg', 'Walk {minutes} min ({meters} m)', { minutes: leg.durationMin, meters })}: ${leg.fromName} → ${leg.toName}`,
          ),
        );
      }
      legList.appendChild(li);
    });

    const footer = el('footer', 'itinerary-card__footer');
    const fare = el('div', 'fare-strip tabular-nums');
    const fullRow = el('span', '', '');
    fullRow.append(el('strong', '', `${tr('fullFare', 'Full fare')}: `), document.createTextNode(`${Number(itin.fare?.full || 0).toFixed(2)} €`));
    fare.append(
      fullRow,
      el('span', '', `${tr('halfFare', '50%')}: ${Number(itin.fare?.discount50 || 0).toFixed(2)} €`),
      el('span', '', `${tr('discount80', '80%')}: ${Number(itin.fare?.discount80 || 0).toFixed(2)} €`),
      el('span', '', `${tr('studentFare', 'Student')}: ${Number(itin.fare?.student || 0).toFixed(2)} €`),
    );
    if (itin.includesCityConnector) {
      fare.appendChild(
        el('p', 'fare-note', tr('vrapFareOnlyNote', 'VRAP fare only; separate Vilnius City (JUDU) ticket applies.')),
      );
    }
    const mapBtn = el('button', 'btn btn--secondary btn--sm js-show-itinerary-map', tr('viewOnMap', 'Map'));
    mapBtn.type = 'button';
    mapBtn.dataset.itineraryIndex = String(idx);
    footer.append(fare, mapBtn);

    const alertCount = (itin.alerts ? itin.alerts.length : 0) + (itin.overrides ? itin.overrides.length : 0);
    const details = el('details', 'itinerary-details');
    const summary = el('summary', 'itinerary-details__summary');
    summary.appendChild(el('span', '', tr('detailsToggle', 'Stops, guidance & fares')));
    if (alertCount > 0) {
      summary.appendChild(el('span', 'badge badge--transfer', tr('alertsCompact', 'Notice ({count})', { count: alertCount })));
    } else {
      summary.appendChild(el('span', 'itinerary-card__dist tabular-nums', `${itin.distanceKm} km`));
    }
    const detailsBody = el('div', 'itinerary-details__body');
    if (alertCount > 0) {
      const alertBox = el('div', 'itinerary-alerts');
      (itin.alerts || []).forEach((a) => {
        const chip = el(
          'a',
          `inline-alert-chip inline-alert-chip--${a.severity || 'info'}`,
          `${tr('inlineAlertTitle', 'Notice')}: ${a.translations?.[lang]?.title || a.titleLt}`,
        );
        chip.href = a.slug
          ? `/${encodeURIComponent(lang)}/alerts#alert-${encodeURIComponent(a.slug)}`
          : `/${encodeURIComponent(lang)}/alerts`;
        alertBox.appendChild(chip);
      });
      (itin.overrides || []).forEach((o) => {
        alertBox.appendChild(
          el(
            'span',
            'inline-alert-chip inline-alert-chip--schedule_change',
            `${tr('overrideNotice', 'Schedule adjusted per operational notice')}: ${o.noteTranslations?.[lang] || o.noteLt}`,
          ),
        );
      });
      detailsBody.appendChild(alertBox);
    }
    detailsBody.appendChild(legList);
    if (itin.includesCityConnector) {
      const juduBox = el('div', 'judu-guidance-box');
      juduBox.appendChild(el('p', 'judu-guidance-box__text', tr('juduGuidanceHint', 'Separate city ticket applies.')));
      const schemaLink = el(
        'a',
        'judu-schema-link',
        `${tr('juduSchemaLink', 'Vilnius City public transit map (JUDU)')} ↗`,
      );
      schemaLink.href = 'https://judu.lt/viesojo-transporto-keleiviams/marsrutu-tvarkarasciai/viesojo-transporto-schema/';
      schemaLink.target = '_blank';
      schemaLink.rel = 'noopener noreferrer';
      juduBox.appendChild(schemaLink);
      detailsBody.appendChild(juduBox);
    }
    detailsBody.appendChild(footer);
    details.append(summary, detailsBody);
    card.append(header, scanRoute, details);
    return card;
  }

  function renderNearbyStopsPanelDom(nearbyStops, data) {
    if (!nearbyPanel) return;
    nearbyPanel.replaceChildren();
    if (!Array.isArray(nearbyStops) || nearbyStops.length === 0) {
      nearbyPanel.hidden = true;
      return;
    }
    const rawRadius = Number(data?.walkRadiusM ?? walkRadiusSelect?.value ?? 1000);
    const effRadius = rawRadius === 0 ? 1000 : rawRadius;
    const radiusLabel = effRadius >= 1000 ? `${effRadius / 1000} km` : `${effRadius} m`;

    const disclosure = el('details', 'nearby-stops-disclosure');
    const summary = el('summary', 'nearby-stops-disclosure__summary');
    summary.append(
      el(
        'span',
        'nearby-stops-disclosure__label',
        tr('nearbyStopsToggle', 'Nearby stops ({count}, within {radius})', {
          count: nearbyStops.length,
          radius: radiusLabel,
        }),
      ),
      el('span', 'badge badge--transfer', String(nearbyStops.length)),
    );
    disclosure.appendChild(summary);

    const bodyWrap = el('div', 'nearby-stops-disclosure__body');
    bodyWrap.appendChild(el('p', 'muted-note', tr('nearbyStopsSub', '')));

    const grid = el('div', 'nearby-stops-grid');
    nearbyStops.forEach((ns) => {
      const card = el('article', `card nearby-stop-card${ns.isSelected ? ' is-selected' : ''}`);
      const cardHead = el('div', 'nearby-stop-card__head');
      const link = el('a', 'nearby-stop-card__title', '');
      link.href = `/${encodeURIComponent(lang)}/stop/${encodeURIComponent(ns.stopId)}`;
      link.appendChild(el('strong', '', ns.stopName));
      cardHead.appendChild(link);
      if (ns.isSelected) {
        cardHead.appendChild(el('span', 'badge badge--direct', tr('currentStopBadge', 'Selected')));
      } else {
        cardHead.appendChild(
          el('span', 'nearby-dist-tag tabular-nums', `${ns.distanceM ?? 0} m (${ns.walkMinutes ?? 0} ${tr('minsUnit', 'min')})`),
        );
      }
      card.appendChild(cardHead);
      if (ns.directionSummary) {
        card.appendChild(el('p', 'nearby-stop-card__dir', ns.directionSummary));
      }
      if (Array.isArray(ns.routes) && ns.routes.length > 0) {
        const routesRow = el('div', 'nearby-routes');
        ns.routes.forEach((r) => routesRow.appendChild(el('span', 'route-pill route-pill--sm', r)));
        card.appendChild(routesRow);
      }
      if (Array.isArray(ns.nextDepartures) && ns.nextDepartures.length > 0) {
        const depsRow = el('div', 'nearby-dep-list');
        ns.nextDepartures.forEach((d) => {
          const pillWrap = el('span', `nearby-dep-pill${d.servesDestination ? ' is-direct-dest' : ''}`);
          if (d.headsign) pillWrap.title = d.headsign;
          const bg = /^[0-9a-fA-F]{6}$/.test(String(d.routeColor || '')) ? `#${d.routeColor}` : '#0E4D44';
          const rPill = el('span', 'route-pill route-pill--sm', d.routeShortName);
          rPill.style.background = bg;
          rPill.style.color = contrastTextForHex(bg);
          pillWrap.append(rPill, el('span', 'tabular-nums', d.departureHm));
          depsRow.appendChild(pillWrap);
        });
        card.appendChild(depsRow);
      }
      const actions = el('div', 'nearby-stop-card__actions');
      const focusBtn = el('button', 'btn btn--secondary btn--sm js-focus-stop-map', `⌖ ${tr('locateStopBtn', 'Show on map')}`);
      focusBtn.type = 'button';
      focusBtn.dataset.stopId = ns.stopId || '';
      focusBtn.dataset.stopName = ns.stopName || '';
      focusBtn.dataset.lat = String(ns.lat);
      focusBtn.dataset.lon = String(ns.lon);
      focusBtn.dataset.role = 'nearby';
      actions.appendChild(focusBtn);
      if (!ns.isSelected) {
        const pParams = new URLSearchParams({
          fromId: `stop:${ns.stopId}`,
          from: ns.stopName,
          walkRadiusM: String(rawRadius),
        });
        const curToId = toIdInput?.value?.trim();
        const curToVal = toInput?.value?.trim();
        if (curToId) pParams.set('toId', curToId);
        if (curToVal) pParams.set('to', curToVal);
        if (dateInput?.value) pParams.set('date', dateInput.value);
        if (timeInput?.value) pParams.set('timeHm', timeInput.value);
        const planLink = el('a', 'btn btn--ghost btn--sm', tr('planFromHere', 'Plan from here'));
        planLink.href = `/${encodeURIComponent(lang)}/?${pParams.toString()}`;
        actions.appendChild(planLink);
      }
      card.appendChild(actions);
      grid.appendChild(card);
    });
    bodyWrap.appendChild(grid);
    disclosure.appendChild(bodyWrap);
    nearbyPanel.appendChild(disclosure);
    nearbyPanel.hidden = false;
  }

  if (plannerForm && resultsEl) {
    plannerForm.addEventListener('submit', async (ev) => {
      if (!window.fetch) return;
      ev.preventDefault();

      const params = new URLSearchParams();
      const fromVal = (fromIdInput?.value || fromInput?.value || '').trim();
      const toVal = (toIdInput?.value || toInput?.value || '').trim();
      if (!fromVal || !toVal) return;
      params.set('from', fromVal);
      params.set('to', toVal);

      const viaRows = Array.from(viaContainer?.querySelectorAll('.via-row') || []);
      viaRows.forEach((row) => {
        const inp = row.querySelector('.js-place-input');
        const sel = row.querySelector('select[name="viaStopover"]');
        const val = (inp?.dataset?.placeId || inp?.value || '').trim();
        if (val) {
          params.append('via', val);
          params.append('viaStopover', sel?.value || '0');
        }
      });

      const mode = plannerForm.querySelector('input[name="mode"]:checked')?.value || 'depart_at';
      params.set('mode', mode);
      if (dateInput?.value) params.set('date', dateInput.value);
      if (timeInput?.value) params.set('timeHm', timeInput.value);
      if (walkRadiusSelect) params.set('walkRadiusM', walkRadiusSelect.value);
      params.set('limit', '8');

      resultsEl.hidden = false;
      resultsEl.replaceChildren(el('div', 'card', tr('loading', 'Searching for the best connections...')));

      try {
        const res = await fetch(`/api/plan?${params.toString()}`);
        const data = await res.json();
        pageData.itineraries = data.itineraries || [];
        pageData.from = data.from || null;
        pageData.to = data.to || null;
        pageData.nearbyOriginStops = data.nearbyOriginStops || [];
        pageData.walkRadiusM = data.walkRadiusM ?? Number(walkRadiusSelect?.value || 1000);

        const browserUrl = new URL(window.location.href);
        browserUrl.search = params.toString();
        window.history.replaceState({}, '', browserUrl.toString());

        renderNearbyStopsPanelDom(pageData.nearbyOriginStops, data);

        resultsEl.replaceChildren();
        document.querySelector('.hero-planner')?.classList.toggle(
          'hero-planner--has-results',
          Boolean(data.ok && data.itineraries && data.itineraries.length > 0),
        );
        if (!data.ok || !data.itineraries || data.itineraries.length === 0) {
          const empty = el('div', 'card empty-state');
          empty.appendChild(el('h2', '', tr('noRoutesTitle', 'No routes found')));
          const hint = tr('noRoutesHint', '');
          if (hint) empty.appendChild(el('p', '', hint));
          resultsEl.appendChild(empty);
          if (mapShell) {
            if (pageData.nearbyOriginStops.length > 0) {
              renderNearbyStopsOnMap();
            } else {
              mapShell.hidden = true;
              syncFocusBarVisibility(false);
              if (toggleMapBtn) toggleMapBtn.setAttribute('aria-expanded', 'false');
            }
          }
          return;
        }
        const isFallback = Boolean(data.fallbackApplied);
        const summaryPrefix = isFallback && data.date ? `${data.date} · ` : '';
        const sectionHead = el('div', 'section-head');
        sectionHead.append(
          el('h2', '', tr('resultsHeading', 'Journey options')),
          el('span', 'tabular-nums', `${summaryPrefix}${data.from?.label || fromInput?.value || fromVal} → ${data.to?.label || toInput?.value || toVal}`),
        );
        const list = el('div', 'itinerary-list');
        data.itineraries.forEach((it, idx) => list.appendChild(buildItineraryCardDom(it, idx)));
        if (isFallback) {
          const isTomorrow = Number(data.fallbackDaysAhead) === 1;
          const vars = {
            date: data.date || '',
            requestedDate: data.requestedDate || '',
            requestedTime: data.requestedTimeHm || '',
          };
          const banner = el('div', 'card fallback-date-banner');
          banner.setAttribute('role', 'status');
          const head = el('div', 'fallback-date-banner__head');
          head.appendChild(
            el(
              'span',
              'fallback-date-banner__badge',
              tr(
                isTomorrow ? 'nextDayTomorrowTitle' : 'nextDayFutureTitle',
                isTomorrow ? `Showing tomorrow's departures (${vars.date})` : `Showing next operating day (${vars.date})`,
                vars,
              ),
            ),
          );
          const body = el(
            'p',
            'fallback-date-banner__body',
            tr(
              isTomorrow ? 'nextDayTomorrowBody' : 'nextDayFutureBody',
              `Showing trips for ${vars.date}.`,
              vars,
            ),
          );
          banner.append(head, body);
          resultsEl.append(sectionHead, banner, list);
        } else {
          resultsEl.append(sectionHead, list);
        }
        document.querySelector('.hero-planner')?.classList.add('hero-planner--has-results');
        if (mapShell && !mapShell.hidden) {
          renderItineraryOnMap(0);
        } else if (mapShell && toggleMapBtn) {
          toggleMapBtn.textContent = tr('mapToggleShow', 'Show map');
          toggleMapBtn.setAttribute('aria-expanded', 'false');
        }
      } catch {
        plannerForm.submit();
      }
    });
  }

  // 9. Routes live client-side filter
  const routesSearch = document.querySelector('.js-route-filter');
  const routesGrid = document.getElementById('routes-grid');
  const routesCountLabel = document.getElementById('routes-count-label');
  if (routesSearch && routesGrid) {
    routesSearch.addEventListener('input', () => {
      const q = routesSearch.value.trim().toLowerCase();
      let visible = 0;
      routesGrid.querySelectorAll('.js-route-row').forEach((row) => {
        const hay = row.dataset.search || '';
        const match = !q || hay.includes(q);
        row.hidden = !match;
        if (match) visible += 1;
      });
      if (routesCountLabel) routesCountLabel.textContent = String(visible);
    });
  }

  // 10. Copy helpers (stop links, copy-target code blocks, inline copy-text buttons)
  async function writeClipboardText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return;
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
  }

  function flashCopiedState(btn) {
    const labelTarget = btn.querySelector('span:last-child') || btn;
    const orig = labelTarget.textContent;
    labelTarget.textContent = btn.dataset.copiedLabel || tr('copiedBtn', 'Copied!');
    setTimeout(() => {
      labelTarget.textContent = orig;
    }, 2000);
  }

  document.querySelectorAll('.js-copy-link').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await writeClipboardText(btn.dataset.copyUrl || window.location.href);
        flashCopiedState(btn);
      } catch {
        // ignore clipboard error
      }
    });
  });

  document.querySelectorAll('.js-copy-target').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const target = document.getElementById(btn.dataset.copyTarget || '');
      if (!target) return;
      try {
        await writeClipboardText(target.textContent || '');
        flashCopiedState(btn);
      } catch {
        // ignore clipboard error
      }
    });
  });

  document.querySelectorAll('.js-copy-text').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await writeClipboardText(btn.dataset.copyText || '');
        flashCopiedState(btn);
      } catch {
        // ignore clipboard error
      }
    });
  });

  // 11. Winter snowfall canvas (lightweight, opt-outable, pauses when tab hidden)
  const snowCanvas = document.getElementById('winter-snow-canvas');
  const snowToggleBtn = document.getElementById('snow-toggle-btn');
  if (snowCanvas && snowCanvas.getContext) {
    const ctx = snowCanvas.getContext('2d');
    const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let storedPref = null;
    try {
      storedPref = localStorage.getItem('vrap_winter_snow');
    } catch {
      storedPref = null;
    }
    let snowEnabled = storedPref !== null ? storedPref === '1' : !reduceMotion;
    const speedFactor = reduceMotion ? 0.45 : 1;
    let rafId = 0;
    const flakes = [];

    function seedFlake(w, h, randomY) {
      return {
        x: Math.random() * w,
        y: randomY ? Math.random() * h : -6,
        r: 2.0 + Math.random() * 2.6,
        vy: 0.45 + Math.random() * 0.75,
        vx: -0.25 + Math.random() * 0.5,
      };
    }

    function syncSnowToggleUi() {
      if (!snowToggleBtn) return;
      snowToggleBtn.setAttribute('aria-pressed', snowEnabled ? 'true' : 'false');
      const labelSpan = snowToggleBtn.querySelector('span:last-child');
      if (labelSpan) {
        labelSpan.textContent = snowEnabled ? tr('snowToggleOn', 'Snow: On') : tr('snowToggleOff', 'Snow: Off');
      }
    }

    function resizeSnow() {
      const rect = snowCanvas.getBoundingClientRect();
      const w = Math.max(rect.width || 0, 320);
      const h = Math.max(rect.height || 0, 200);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      snowCanvas.width = Math.max(1, Math.floor(w * dpr));
      snowCanvas.height = Math.max(1, Math.floor(h * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const targetCount = window.innerWidth < 768 ? 44 : 68;
      if (flakes.length > targetCount) flakes.length = targetCount;
      while (flakes.length < targetCount) {
        flakes.push(seedFlake(w, h, true));
      }
      for (const f of flakes) {
        if (f.x > w + 6) f.x = Math.random() * w;
        if (f.y > h + 6) f.y = Math.random() * h;
      }
    }

    function drawSnowFrame() {
      if (!snowEnabled || document.hidden) {
        rafId = 0;
        return;
      }
      const w = snowCanvas.clientWidth || 320;
      const h = snowCanvas.clientHeight || 200;
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
      ctx.strokeStyle = 'rgba(14, 77, 68, 0.24)';
      ctx.lineWidth = 0.85;
      for (const f of flakes) {
        f.y += f.vy * speedFactor;
        f.x += f.vx * speedFactor;
        if (f.y > h + 6) {
          f.y = -6;
          f.x = Math.random() * w;
        }
        if (f.x < -6) f.x = w + 6;
        if (f.x > w + 6) f.x = -6;
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        if (f.r >= 3.4) {
          const arm = f.r * 1.45;
          ctx.beginPath();
          for (let k = 0; k < 3; k += 1) {
            const ang = (Math.PI / 3) * k;
            const dx = Math.cos(ang) * arm;
            const dy = Math.sin(ang) * arm;
            ctx.moveTo(f.x - dx, f.y - dy);
            ctx.lineTo(f.x + dx, f.y + dy);
          }
          ctx.stroke();
        }
      }
      rafId = window.requestAnimationFrame(drawSnowFrame);
    }

    function updateSnowState() {
      syncSnowToggleUi();
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (!snowEnabled) {
        ctx.clearRect(0, 0, snowCanvas.clientWidth || 320, snowCanvas.clientHeight || 200);
        return;
      }
      resizeSnow();
      rafId = window.requestAnimationFrame(drawSnowFrame);
    }

    if (typeof window.ResizeObserver === 'function' && snowCanvas.parentElement) {
      const snowRo = new window.ResizeObserver(() => {
        if (snowEnabled) resizeSnow();
      });
      snowRo.observe(snowCanvas.parentElement);
    } else {
      window.addEventListener('resize', () => {
        if (snowEnabled) resizeSnow();
      });
    }
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && snowEnabled && !rafId) {
        rafId = window.requestAnimationFrame(drawSnowFrame);
      }
    });
    if (snowToggleBtn) {
      snowToggleBtn.addEventListener('click', () => {
        snowEnabled = !snowEnabled;
        try {
          localStorage.setItem('vrap_winter_snow', snowEnabled ? '1' : '0');
        } catch {
          // ignore
        }
        updateSnowState();
      });
    }
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(() => updateSnowState(), { timeout: 600 });
    } else {
      window.setTimeout(updateSnowState, 250);
    }
  }

  // 12. Interactive miniature winter bus toast
  const busEggBtn = document.querySelector('.winter-bus-btn');
  const busEggToast = document.getElementById('winter-bus-toast');
  if (busEggBtn && busEggToast) {
    let toastTimer = null;
    busEggBtn.addEventListener('click', () => {
      busEggBtn.classList.add('is-honking');
      busEggToast.textContent = busEggBtn.dataset.greeting || tr('busTrackGreeting', 'Beep beep!');
      busEggToast.hidden = false;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        busEggBtn.classList.remove('is-honking');
        busEggToast.hidden = true;
      }, 4200);
    });
  }

  // 13. Quick popular route presets & recent searches (localStorage)
  const recentStorageName = 'vrap_recent_searches';
  const recentBar = document.getElementById('recent-searches-bar');

  function loadRecentSearches() {
    try {
      const parsed = JSON.parse(localStorage.getItem(recentStorageName) || '[]');
      return Array.isArray(parsed) ? parsed.slice(0, 4) : [];
    } catch {
      return [];
    }
  }

  function renderRecentSearches() {
    if (!recentBar || !fromInput || !toInput || !plannerForm) return;
    const list = loadRecentSearches();
    recentBar.replaceChildren();
    if (list.length === 0) {
      recentBar.hidden = true;
      return;
    }
    recentBar.appendChild(el('span', 'quick-routes__label', `${tr('recentSearches', 'Recent searches')}:`));
    for (const item of list) {
      const btn = el('button', 'quick-route-chip');
      btn.type = 'button';
      btn.setAttribute('translate', 'no');
      btn.lang = 'lt';
      btn.append(
        document.createTextNode(`${item.from} `),
        createMapIconSvg('arrow-right', 'ui-icon'),
        document.createTextNode(` ${item.to}`),
      );
      btn.addEventListener('click', () => {
        fromInput.value = item.from;
        if (fromIdInput) fromIdInput.value = item.fromId || '';
        toInput.value = item.to;
        if (toIdInput) toIdInput.value = item.toId || '';
        if (typeof plannerForm.requestSubmit === 'function') plannerForm.requestSubmit();
        else plannerForm.submit();
      });
      recentBar.appendChild(btn);
    }
    recentBar.hidden = false;
  }

  function recordRecentSearch(fromLabel, fromId, toLabel, toId) {
    if (!fromLabel || !toLabel) return;
    const list = loadRecentSearches().filter((x) => !(x.from === fromLabel && x.to === toLabel));
    list.unshift({ from: fromLabel, fromId: fromId || '', to: toLabel, toId: toId || '' });
    try {
      localStorage.setItem(recentStorageName, JSON.stringify(list.slice(0, 4)));
    } catch {
      // ignore
    }
    renderRecentSearches();
  }

  document.querySelectorAll('.js-quick-route').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!fromInput || !toInput || !plannerForm) return;
      fromInput.value = btn.dataset.quickFrom || '';
      if (fromIdInput) fromIdInput.value = btn.dataset.quickFromId || '';
      toInput.value = btn.dataset.quickTo || '';
      if (toIdInput) toIdInput.value = btn.dataset.quickToId || '';
      if (typeof plannerForm.requestSubmit === 'function') plannerForm.requestSubmit();
      else plannerForm.submit();
    });
  });

  if (plannerForm) {
    plannerForm.addEventListener('submit', () => {
      const fLabel = (fromInput?.value || '').trim();
      const tLabel = (toInput?.value || '').trim();
      if (fLabel && tLabel) {
        recordRecentSearch(fLabel, fromIdInput?.value || '', tLabel, toIdInput?.value || '');
      }
    });
    renderRecentSearches();
  }

  // 14. Lost & Found progressive form submit & lookup
  const lfForm = document.getElementById('lost-found-form');
  const lfResult = document.getElementById('lf-submit-result');
  const lfError = document.getElementById('lf-submit-error');
  if (lfForm && lfResult && lfError) {
    const tsInput = lfForm.querySelector('[data-wb-shield="ts"]');
    if (tsInput && !tsInput.value) {
      tsInput.value = String(Math.floor(Date.now() / 1000));
    }
    lfForm.addEventListener('submit', async (ev) => {
      if (!window.fetch) return;
      ev.preventDefault();
      lfResult.hidden = true;
      lfError.hidden = true;
      const fd = new FormData(lfForm);
      const payload = Object.fromEntries(fd.entries());
      payload.lang = lang;
      try {
        const res = await fetch('/api/lost-found', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          const msg = res.status === 429 && pageData?.i18n?.rateLimitedError
            ? pageData.i18n.rateLimitedError
            : (data.message || 'Error');
          lfError.replaceChildren(el('p', '', msg));
          lfError.hidden = false;
          return;
        }
        const ticket = data.ticket || {};
        const statusMsg =
          ticket.emailStatus === 'sent'
            ? (pageData?.i18n?.emailSentNote || '')
            : ticket.emailStatus === 'redirected'
              ? (pageData?.i18n?.emailRedirectedNote || pageData?.i18n?.emailFallbackNote || '')
              : (pageData?.i18n?.emailFallbackNote || '');
        const mailtoSubject = `VRAP Radiniai ${ticket.refCode || ''} (${ticket.itemCategory || ''}, ${ticket.lostDate || ''})`;
        const mailtoBody = [
          `Ref: ${ticket.refCode || ''}`,
          `Item: ${ticket.itemCategory || '-'}`,
          `Route: ${ticket.routeHint || '-'} (${ticket.directionHint || '-'})`,
          `Date: ${ticket.lostDate || '-'} ${ticket.lostTimeApprox || ''}`.trim(),
          '',
          String(ticket.description || payload.description || '').slice(0, 600),
        ].join('\n');
        const mailtoHref = `mailto:info@vrap.lt?subject=${encodeURIComponent(mailtoSubject)}&body=${encodeURIComponent(mailtoBody)}`;

        const children = [
          el('h2', '', ticket.refCode || ''),
          el('p', '', `${ticket.itemCategory || ''} · ${ticket.lostDate || ''}`),
        ];
        if (statusMsg) children.push(el('p', 'muted-note lf-email-status-note', statusMsg));
        const mailLink = el('a', 'btn btn--secondary', pageData?.i18n?.sendEmailCopyBtn || 'info@vrap.lt');
        mailLink.href = mailtoHref;
        const wrap = el('p', 'lf-mailto-wrap');
        wrap.appendChild(mailLink);
        children.push(wrap);

        lfResult.replaceChildren(...children);
        lfResult.hidden = false;
        lfForm.reset();
        if (tsInput) tsInput.value = String(Math.floor(Date.now() / 1000));
      } catch {
        lfForm.submit();
      }
    });
  }

  // 15. PWA Service Worker registration & cross-device install CTA
  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
  }

  const installCard = document.getElementById('pwa-install-card');
  const installBtn = document.getElementById('pwa-install-btn');
  const installCloseBtn = document.getElementById('pwa-install-close');
  const installHintEl = document.getElementById('pwa-install-hint');
  const reopenBtn = document.getElementById('pwa-reopen-btn');

  if (installCard) {
    const pwaDismissStorageAt = 'vrap_pwa_install_dismissed_at';
    const pwaLegacyDismissStorage = 'vrap_pwa_install_dismissed';
    const FOURTEEN_DAYS_MS = 14 * 24 * 60 * 60 * 1000;
    const ua = navigator.userAgent || '';

    const isStandalone =
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      window.navigator.standalone === true;
    const isIos =
      (/iphone|ipad|ipod/i.test(ua) || (navigator.platform === 'MacIntel' && Number(navigator.maxTouchPoints || 0) > 1)) &&
      !window.MSStream;
    const isAndroid = /android/i.test(ua);
    const isInApp = /FBAN|FBAV|FB_IAB|Instagram|Line|MicroMessenger|Telegram|TikTok|Snapchat/i.test(ua);
    const isCoarsePointer = Boolean(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
    const isMobileOrTablet = isIos || isAndroid || isCoarsePointer;

    let isDismissed = false;
    try {
      const legacyVal = localStorage.getItem(pwaLegacyDismissStorage);
      if (legacyVal === '1') {
        localStorage.removeItem(pwaLegacyDismissStorage);
        if (!localStorage.getItem(pwaDismissStorageAt)) {
          localStorage.setItem(pwaDismissStorageAt, String(Date.now()));
        }
      }
      const dismissedAt = Number(localStorage.getItem(pwaDismissStorageAt) || '0');
      if (Number.isFinite(dismissedAt) && dismissedAt > 0) {
        if (Date.now() - dismissedAt < FOURTEEN_DAYS_MS) {
          isDismissed = true;
        } else {
          localStorage.removeItem(pwaDismissStorageAt);
        }
      }
    } catch {
      isDismissed = false;
    }

    function pickOsHintText() {
      if (!installHintEl) return '';
      if (isInApp) return installHintEl.dataset.inappHint || installHintEl.textContent || '';
      if (isIos) return installHintEl.dataset.iosHint || installHintEl.textContent || '';
      if (isAndroid) return installHintEl.dataset.androidHint || installHintEl.textContent || '';
      return installHintEl.dataset.desktopHint || installHintEl.dataset.androidHint || installHintEl.textContent || '';
    }

    let deferredInstallPrompt = null;

    if (isStandalone) {
      installCard.hidden = true;
      if (reopenBtn) reopenBtn.hidden = true;
    } else {
      if (reopenBtn) reopenBtn.hidden = false;

      window.addEventListener('beforeinstallprompt', (ev) => {
        ev.preventDefault();
        deferredInstallPrompt = ev;
        if (installBtn) {
          installBtn.disabled = false;
          installBtn.hidden = false;
        }
        if (installHintEl) installHintEl.hidden = true;
        if (!isDismissed) {
          installCard.hidden = false;
        }
      });

      // Phone / tablet (iOS Safari/Chrome, Android Custom Tabs/Firefox, first-visit Chrome before engagement):
      // visibly offer saving the app icon without waiting on beforeinstallprompt.
      if (!isDismissed && isMobileOrTablet) {
        installCard.hidden = false;
        if (installBtn) installBtn.hidden = false;
      }
    }

    async function triggerNativeOrHint(forceExpandHint) {
      if (deferredInstallPrompt) {
        if (installBtn) installBtn.disabled = true;
        try {
          deferredInstallPrompt.prompt();
          const choice = await deferredInstallPrompt.userChoice;
          if (choice?.outcome === 'accepted') {
            if (installBtn) {
              installBtn.textContent = installBtn.dataset.installedLabel || installBtn.textContent;
            }
            if (installHintEl) installHintEl.hidden = true;
            setTimeout(() => {
              installCard.hidden = true;
              if (reopenBtn) reopenBtn.hidden = true;
            }, 1200);
          } else if (installBtn) {
            installBtn.disabled = false;
          }
        } catch {
          if (installBtn) installBtn.disabled = false;
        }
        deferredInstallPrompt = null;
        return;
      }

      if (installHintEl) {
        const nextHidden = forceExpandHint ? false : !installHintEl.hidden;
        installHintEl.textContent = pickOsHintText();
        installHintEl.hidden = nextHidden;
      }
    }

    if (installBtn) {
      installBtn.addEventListener('click', () => {
        triggerNativeOrHint(false);
      });
    }

    if (installCloseBtn) {
      installCloseBtn.addEventListener('click', () => {
        installCard.hidden = true;
        isDismissed = true;
        try {
          localStorage.setItem(pwaDismissStorageAt, String(Date.now()));
        } catch {
          // ignore
        }
      });
    }

    if (reopenBtn) {
      reopenBtn.addEventListener('click', () => {
        isDismissed = false;
        try {
          localStorage.removeItem(pwaDismissStorageAt);
        } catch {
          // ignore
        }
        installCard.hidden = false;
        if (installBtn) installBtn.hidden = false;
        triggerNativeOrHint(true);
      });
    }

    window.addEventListener('appinstalled', () => {
      installCard.hidden = true;
      if (reopenBtn) reopenBtn.hidden = true;
      deferredInstallPrompt = null;
    });
  }

  // Video caption controls: strictly OFF by default, localized visible toggle on player bar
  function disableAllTextTracks(video) {
    if (!video || !video.textTracks) return;
    const tracks = video.textTracks;
    for (let i = 0; i < tracks.length; i += 1) {
      if (tracks[i].mode !== 'disabled') {
        tracks[i].mode = 'disabled';
      }
    }
  }

  function syncCaptionToggleButton(btn, video) {
    if (!btn || !video) return;
    const tracks = video.textTracks || [];
    let isShowing = false;
    for (let i = 0; i < tracks.length; i += 1) {
      if (tracks[i].mode === 'showing') {
        isShowing = true;
        break;
      }
    }
    btn.setAttribute('aria-pressed', isShowing ? 'true' : 'false');
    btn.textContent = isShowing
      ? (btn.dataset.labelHide || 'Hide captions')
      : (btn.dataset.labelShow || 'Captions (CC)');
  }

  function initVideoCaptionsToggle() {
    const buttons = document.querySelectorAll('[data-video-cc-toggle]');
    buttons.forEach((btn) => {
      const targetId = btn.dataset.videoCcToggle;
      const video = targetId ? document.getElementById(targetId) : null;
      if (!video) return;

      const enforceDefaultOff = () => {
        if (video.dataset.ccUserToggled !== '1') {
          disableAllTextTracks(video);
        }
        syncCaptionToggleButton(btn, video);
      };

      enforceDefaultOff();
      video.addEventListener('loadedmetadata', enforceDefaultOff);

      if (video.textTracks && typeof video.textTracks.addEventListener === 'function') {
        video.textTracks.addEventListener('addtrack', enforceDefaultOff);
        video.textTracks.addEventListener('change', () => syncCaptionToggleButton(btn, video));
      }

      btn.addEventListener('click', () => {
        const tracks = video.textTracks || [];
        if (tracks.length === 0) return;

        video.dataset.ccUserToggled = '1';
        let currentlyShowing = false;
        for (let i = 0; i < tracks.length; i += 1) {
          if (tracks[i].mode === 'showing') {
            currentlyShowing = true;
            break;
          }
        }

        if (currentlyShowing) {
          disableAllTextTracks(video);
        } else {
          const preferredLang = (btn.dataset.lang || 'lt') === 'lt' ? 'lt' : 'en';
          let picked = null;
          for (let i = 0; i < tracks.length; i += 1) {
            if (tracks[i].language === preferredLang) {
              picked = tracks[i];
              break;
            }
          }
          if (!picked) picked = tracks[0];
          for (let i = 0; i < tracks.length; i += 1) {
            tracks[i].mode = tracks[i] === picked ? 'showing' : 'disabled';
          }
        }

        syncCaptionToggleButton(btn, video);
      });
    });
  }

  initVideoCaptionsToggle();

  // Homepage Zhongtong V7 bus hero link -> accessible <dialog> video modal with lazy load & autoplay
  (function initHeroVideoModal() {
    const trigger = document.getElementById('hero-video-trigger');
    const modal = document.getElementById('hero-video-modal');
    const video = document.getElementById('hero-video-player');
    const closeBtn = document.getElementById('hero-video-modal-close');
    const ccBtn = document.getElementById('hero-video-cc-toggle');
    if (!trigger || !modal || !video) return;

    function isModalOpen() {
      return Boolean(modal.open || modal.hasAttribute('open'));
    }

    function ensureVideoLoaded() {
      if (video.dataset.loaded === '1') return;
      video.preload = 'auto';
      video.dataset.loaded = '1';
      if (typeof video.load === 'function') {
        video.load();
      }
      if (video.dataset.ccUserToggled !== '1') {
        disableAllTextTracks(video);
        syncCaptionToggleButton(ccBtn, video);
      }
    }

    function openVideoModal() {
      if (!isModalOpen()) {
        if (typeof modal.showModal === 'function') {
          modal.showModal();
        } else {
          modal.setAttribute('open', '');
        }
      }
      document.body.classList.add('has-video-modal');
      ensureVideoLoaded();
      if (video.dataset.ccUserToggled !== '1') {
        disableAllTextTracks(video);
        syncCaptionToggleButton(ccBtn, video);
      }
      const playPromise = video.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch((err) => {
          if (!isModalOpen() || (err && err.name === 'AbortError')) return;
          video.muted = true;
          if (isModalOpen()) video.play().catch(() => {});
        });
      }
      if (closeBtn) closeBtn.focus();
    }

    function closeVideoModal() {
      if (!isModalOpen()) return;
      if (typeof modal.close === 'function' && modal.open) {
        modal.close();
      } else {
        modal.removeAttribute('open');
      }
      document.body.classList.remove('has-video-modal');
      try {
        video.pause();
        video.currentTime = 0;
      } catch {
        // ignore media state errors
      }
      trigger.focus();
    }

    trigger.addEventListener('click', (ev) => {
      ev.preventDefault();
      openVideoModal();
    });
    trigger.addEventListener('keydown', (ev) => {
      if (ev.key === ' ') {
        ev.preventDefault();
        openVideoModal();
      }
    });

    modal.querySelectorAll('[data-video-modal-close]').forEach((el) => {
      el.addEventListener('click', () => closeVideoModal());
    });

    modal.addEventListener('click', (ev) => {
      if (ev.target === modal) {
        closeVideoModal();
      }
    });

    modal.addEventListener('cancel', (ev) => {
      ev.preventDefault();
      closeVideoModal();
    });

    document.addEventListener('keydown', (ev) => {
      if (!isModalOpen()) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        closeVideoModal();
      }
    });
  })();
})();

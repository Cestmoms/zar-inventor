document.addEventListener('DOMContentLoaded', () => {
  // ================= HELPERS =================
  function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => (
      { '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]
    ));
  }
  function el(id) { return document.getElementById(id); }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
  function showToast(message, duration = 2200) {
    const t = el('toast');
    t.textContent = message;
    t.classList.remove('hidden');
    clearTimeout(t._timeout);
    t._timeout = setTimeout(() => t.classList.add('hidden'), duration);
  }
  function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

  // ================= NAVIGATION =================
  const tabs = document.querySelectorAll('.tabbar button');
  const screens = document.querySelectorAll('.screen');
  let currentTab = 'dashboard';

  tabs.forEach(btn => {
    btn.addEventListener('click', () => {
      if (currentTab === 'scan' && btn.dataset.tab !== 'scan') stopCamera();
      tabs.forEach(b => b.classList.remove('active'));
      screens.forEach(s => s.classList.remove('active'));
      btn.classList.add('active');
      el('screen-' + btn.dataset.tab).classList.add('active');
      currentTab = btn.dataset.tab;
      if (currentTab === 'dashboard') refreshDashboard();
      if (currentTab === 'produits') refreshProductsScreen();
      if (currentTab === 'historique') refreshMovements();
      if (currentTab === 'scan') updateScanUI();
      if (currentTab === 'bl') refreshBLScreen();
    });
  });
  document.querySelector('.tabbar button').classList.add('active');

  const badge = el('online-badge');
  const setOnline = () => badge.textContent = navigator.onLine ? '● En ligne' : '● Hors ligne';
  window.addEventListener('online', setOnline);
  window.addEventListener('offline', setOnline);
  setOnline();

  setTimeout(() => {
    console.log('[ZarInventor] Tesseract chargé :', typeof Tesseract !== 'undefined');
    console.log('[ZarInventor] pdf.js chargé :', typeof pdfjsLib !== 'undefined');
  }, 1500);

  // ================= CLÉ API GEMINI =================
  const GEMINI_KEY_STORAGE = 'zarinventor_gemini_key';

  function getGeminiKey() {
    return localStorage.getItem(GEMINI_KEY_STORAGE) || '';
  }

  function initGeminiKeyUI() {
    const input = el('gemini-api-key');
    const btn = el('save-gemini-key');
    if (!input || !btn) return;
    input.value = getGeminiKey();
    btn.addEventListener('click', () => {
      const key = input.value.trim();
      if (key) {
        localStorage.setItem(GEMINI_KEY_STORAGE, key);
        showToast('Clé API enregistrée');
      } else {
        localStorage.removeItem(GEMINI_KEY_STORAGE);
        showToast('Clé API supprimée');
      }
    });
  }

  // ================= GEMINI — APPEL API =================
  async function callGemini(model, apiKey, prompt, mimeType, base64Data, withJsonMime) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    const body = {
      contents: [{
        parts: [
          { text: prompt },
          { inline_data: { mime_type: mimeType, data: base64Data } }
        ]
      }]
    };
    if (withJsonMime) {
      body.generationConfig = { responseMimeType: 'application/json' };
    }

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify(body)
    });

    if (!response.ok) {
      const errText = await response.text();
      const err = new Error('Erreur Gemini ' + response.status + ' — ' + errText.slice(0, 400));
      err.status = response.status;
      err.raw = errText;
      throw err;
    }

    const data = await response.json();
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) throw new Error('Réponse Gemini vide');
    return text;
  }

  function extractJsonArray(text) {
    let cleaned = String(text || '').trim();
    cleaned = cleaned.replace(/```json\s*/i, '').replace(/```\s*$/i, '').trim();
    try {
      const parsed = JSON.parse(cleaned);
      if (Array.isArray(parsed)) return parsed;
    } catch (e) {}

    const start = cleaned.indexOf('[');
    const end = cleaned.lastIndexOf(']');
    if (start >= 0 && end > start) {
      const sub = cleaned.slice(start, end + 1);
      try {
        const parsed = JSON.parse(sub);
        if (Array.isArray(parsed)) return parsed;
      } catch (e) {}
    }
    throw new Error('Réponse Gemini non JSON : ' + cleaned.slice(0, 300));
  }

  const GEMINI_MODELS = ['gemini-3.8-flash', 'gemini-3.8-pro', 'gemini-3.7-flash'];

  async function analyzeBLWithGemini(dataUrl, onStatus) {
    const apiKey = getGeminiKey();
    if (!apiKey) {
      throw new Error('Clé API Gemini manquante. Renseigne-la dans Réglages IA.');
    }

    const match = dataUrl.match(/^data:(image\/[a-zA-Z+]+);base64,(.+)$/);
    if (!match) throw new Error("Format d'image non reconnu");
    const mimeType = match[1];
    const base64Data = match[2];

    const prompt = `Tu es un assistant expert en lecture de bons de livraison (BL) français.
Analyse l'image et extrais TOUTES les lignes de produits du tableau.

Pour chaque ligne, renvoie un objet JSON avec exactement ces champs :
- "ref" : la référence article (ex: "711463")
- "barcode" : le code-barres (ex: "3108837114635") ou "" s'il n'y en a pas
- "designation" : la désignation du produit (ex: "FAIT INOX D24 CHARLESTON BRILL")
- "qty" : la quantité totale de pièces livrées (nombre)
- "expectedColis" : le nombre de colis/cartons (nombre)

Réponds UNIQUEMENT par un tableau JSON valide, sans texte avant ni après.
Si tu ne trouves aucune ligne, renvoie [].

Exemple de réponse attendue :
[{"ref":"711463","barcode":"3108837114635","designation":"FAIT INOX D24 CHARLESTON BRILL","qty":12,"expectedColis":3}]`;

    let lastErr = null;

    for (const model of GEMINI_MODELS) {
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          if (onStatus) onStatus(`${model} — essai ${attempt}/3…`);
          let text;
          try {
            text = await callGemini(model, apiKey, prompt, mimeType, base64Data, true);
          } catch (err) {
            if (err.status === 400 && /responseMimeType|generationConfig/i.test(err.raw || '')) {
              text = await callGemini(model, apiKey, prompt, mimeType, base64Data, false);
            } else {
              throw err;
            }
          }

          const lines = extractJsonArray(text);

          return lines
            .map(l => {
              const qty = Number(l.qty) || 0;
              const colis = Math.max(1, Number(l.expectedColis) || 1);
              return {
                ref: String(l.ref || '').trim(),
                barcode: String(l.barcode || '').trim(),
                designation: String(l.designation || '').trim(),
                qty,
                expectedColis: colis,
                piecesPerCarton: Math.max(1, Math.round((qty || 1) / colis))
              };
            })
            .filter(l => l.ref || l.designation);
        } catch (err) {
          lastErr = err;
          const transient = err.status === 503 || err.status === 429;
          if (transient && attempt < 3) {
            const wait = Math.min(8000, 1000 * Math.pow(2, attempt - 1));
            if (onStatus) onStatus(`Surcharge (${err.status}) — nouvel essai dans ${Math.round(wait/1000)}s…`);
            await sleep(wait);
            continue;
          }
          break; // passe au modèle suivant
        }
      }
    }

    throw lastErr || new Error('Analyse IA impossible');
  }

  // ================= CATÉGORIES =================
  const catSelect = el('category-select');

  async function refreshCategories() {
    const cats = await stockStore.listCategories();
    const current = catSelect.value;
    catSelect.innerHTML = '<option value="">— Catégorie —</option>'
      + cats.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
    if (current && cats.find(c => c.id === current)) catSelect.value = current;
  }

  el('add-category').addEventListener('click', async () => {
    const input = el('new-category');
    const name = input.value.trim();
    if (!name) return;
    try {
      const cat = await stockStore.addCategory(name);
      input.value = '';
      await refreshCategories();
      catSelect.value = cat.id;
      await refreshProductsScreen();
    } catch (e) { alert(e.message); }
  });

  async function refreshCategoryList() {
    const [cats, products] = await Promise.all([
      stockStore.listCategories(),
      stockStore.listProducts()
    ]);
    const counts = {};
    products.forEach(p => { counts[p.categoryId] = (counts[p.categoryId] || 0) + 1; });
    const ul = el('category-list');
    ul.innerHTML = cats.map(c => `
      <li>
        <div><strong>${escapeHtml(c.name)}</strong>
          <br><small>${counts[c.id] || 0} produit(s)</small></div>
        <div class="row-actions">
          <button data-action="rename" data-id="${c.id}">Renommer</button>
          <button data-action="delete" data-id="${c.id}" class="danger">Suppr.</button>
        </div>
      </li>
    `).join('') || '<li><small>Aucune catégorie.</small></li>';
  }

  el('category-list').addEventListener('click', async (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    const id = btn.dataset.id;
    const action = btn.dataset.action;
    if (action === 'rename') {
      const current = (await stockStore.listCategories()).find(c => c.id === id);
      const next = prompt('Nouveau nom de la catégorie :', current?.name || '');
      if (next === null) return;
      try {
        await stockStore.renameCategory(id, next);
        await refreshCategories();
        await refreshProductsScreen();
      } catch (err) { alert(err.message); }
    } else if (action === 'delete') {
      openCategoryDeleteModal(id);
    }
  });

  async function openCategoryDeleteModal(id) {
    const cats = await stockStore.listCategories();
    const cat = cats.find(c => c.id === id);
    const products = await stockStore.productsInCategory(id);
    const modal = el('category-delete-modal');
    const info = el('category-delete-info');
    const targetSelect = el('category-delete-target');

    if (products.length === 0) {
      if (!confirm(`Supprimer la catégorie « ${cat.name} » ? (elle est vide)`)) return;
      try {
        await stockStore.deleteCategory(id, null);
        await refreshCategories();
        await refreshProductsScreen();
      } catch (err) { alert(err.message); }
      return;
    }
    info.textContent = `Cette catégorie contient ${products.length} produit(s). Choisis la catégorie de destination :`;
    const others = cats.filter(c => c.id !== id);
    targetSelect.innerHTML = others.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
    if (others.length === 0) info.textContent = 'Impossible de supprimer : aucune autre catégorie disponible.';
    modal.dataset.categoryId = id;
    modal.classList.remove('hidden');
  }

  el('category-delete-cancel').addEventListener('click', () => el('category-delete-modal').classList.add('hidden'));
  el('category-delete-confirm').addEventListener('click', async () => {
    const modal = el('category-delete-modal');
    const id = modal.dataset.categoryId;
    const targetId = el('category-delete-target').value;
    if (!targetId) { alert('Choisis une destination'); return; }
    try {
      await stockStore.deleteCategory(id, targetId);
      modal.classList.add('hidden');
      await refreshCategories();
      await refreshProductsScreen();
    } catch (err) { alert(err.message); }
  });

  // ================= PRODUITS =================
  const form = el('product-form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    if (!fd.get('category')) { alert('Choisis une catégorie'); return; }
    try {
      await stockStore.addProduct({
        ref: fd.get('ref'),
        barcode: fd.get('barcode'),
        designation: fd.get('designation'),
        categoryId: fd.get('category'),
        piecesPerCarton: fd.get('piecesPerCarton')
      });
      form.reset();
      await refreshProductsScreen();
    } catch (err) { alert(err.message); }
  });

  async function refreshProductsScreen() {
    await refreshCategories();
    await refreshCategoryList();
    await refreshProductList();
  }

  async function refreshProductList() {
    const [products, cats] = await Promise.all([
      stockStore.listProducts(),
      stockStore.listCategories()
    ]);
    const catMap = Object.fromEntries(cats.map(c => [c.id, c.name]));
    const ul = el('product-list');
    ul.innerHTML = products.map(p => `
      <li>
        <div>
          <strong>${escapeHtml(p.ref)}</strong> — ${escapeHtml(p.designation)}
          <br><small>${escapeHtml(catMap[p.categoryId] || '?')} · ${p.piecesPerCarton} pcs/carton${p.barcodes.length ? ' · ' + p.barcodes.map(escapeHtml).join(', ') : ''}</small>
          <br><small>Stock : ${p.stockCartons} carton(s) · ${p.stockPieces} pièce(s)</small>
        </div>
        <div class="row-actions">
          <button data-action="edit" data-id="${p.id}">Modifier</button>
          <button data-action="delete" data-id="${p.id}" class="danger">Suppr.</button>
        </div>
      </li>
    `).join('') || '<li><small>Aucun produit.</small></li>';
  }

  el('product-list').addEventListener('click', async (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    const id = btn.dataset.id;
    if (btn.dataset.action === 'edit') openProductModal(id);
    else if (btn.dataset.action === 'delete') {
      const p = await stockStore.getProduct(id);
      if (confirm(`Supprimer le produit « ${p.designation} » ?`)) {
        await stockStore.deleteProduct(id);
        await refreshProductsScreen();
      }
    }
  });

  // ================= MODALE PRODUIT =================
  let editingProductId = null;

  async function openProductModal(id) {
    const p = await stockStore.getProduct(id);
    if (!p) return;
    editingProductId = id;
    const modal = el('product-modal');
    const f = el('product-edit-form');
    f.ref.value = p.ref;
    f.designation.value = p.designation;
    f.piecesPerCarton.value = p.piecesPerCarton;
    const cats = await stockStore.listCategories();
    const editCat = el('edit-category-select');
    editCat.innerHTML = cats.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
    editCat.value = p.categoryId;
    renderEditBarcodes(p.barcodes);
    modal.classList.remove('hidden');
  }

  function renderEditBarcodes(barcodes) {
    const ul = el('edit-barcode-list');
    if (!barcodes.length) { ul.innerHTML = '<li><small>Aucun code-barres</small></li>'; return; }
    ul.innerHTML = barcodes.map(b => `
      <li>
        <span>${escapeHtml(b)}</span>
        <button type="button" data-remove="${escapeHtml(b)}" class="danger">×</button>
      </li>
    `).join('');
  }

  el('edit-barcode-list').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-remove]');
    if (!btn || !editingProductId) return;
    try {
      const p = await stockStore.removeBarcode(editingProductId, btn.dataset.remove);
      renderEditBarcodes(p.barcodes);
    } catch (err) { alert(err.message); }
  });

  el('edit-add-barcode').addEventListener('click', async () => {
    const input = el('edit-new-barcode');
    const code = input.value.trim();
    if (!code || !editingProductId) return;
    try {
      const p = await stockStore.addBarcode(editingProductId, code);
      input.value = '';
      renderEditBarcodes(p.barcodes);
    } catch (err) { alert(err.message); }
  });

  el('product-edit-cancel').addEventListener('click', () => {
    el('product-modal').classList.add('hidden');
    editingProductId = null;
  });

  el('product-edit-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!editingProductId) return;
    const f = el('product-edit-form');
    try {
      await stockStore.updateProduct(editingProductId, {
        ref: f.ref.value,
        designation: f.designation.value,
        categoryId: el('edit-category-select').value,
        piecesPerCarton: f.piecesPerCarton.value
      });
      el('product-modal').classList.add('hidden');
      editingProductId = null;
      await refreshProductsScreen();
    } catch (err) { alert(err.message); }
  });

  // ================= DASHBOARD =================
  async function refreshDashboard() {
    const t = await stockStore.totals();
    el('total-refs').textContent = t.refs;
    el('total-cartons').textContent = t.cartons;
    el('total-pieces').textContent = t.pieces;
  }

  // ================= HISTORIQUE =================
  async function refreshMovements() {
    const movements = await stockStore.listMovements();
    const ul = el('movement-list');
    if (movements.length === 0) { ul.innerHTML = '<li><small>Aucun mouvement.</small></li>'; return; }
    const typeLabel = { entry: 'Entrée', exit: 'Sortie', inventory: 'Inventaire' };
    ul.innerHTML = movements.slice(0, 200).map(m => {
      const d = new Date(m.date).toLocaleString('fr-FR');
      const sign = n => (n >= 0 ? '+' : '') + n;
      return `<li>
        <div>
          <strong>${typeLabel[m.type] || m.type}</strong> — ${escapeHtml(m.productRef)} — ${escapeHtml(m.productDesignation)}
          <br><small>${d}</small>
          <br><small>${sign(m.cartonsDelta)} carton(s) · ${sign(m.piecesDelta)} pièce(s)</small>
          ${m.note ? `<br><small>Note : ${escapeHtml(m.note)}</small>` : ''}
        </div>
      </li>`;
    }).join('');
  }

  // ================= BL — EXTRACTION TEXTE PDF =================
  async function extractPDFText(file) {
    if (!window.pdfjsLib) throw new Error('pdf.js non chargé');
    pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
    const buf = await file.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
    let text = '';
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      const rows = {};
      content.items.forEach(item => {
        const y = Math.round(item.transform[5]);
        if (!rows[y]) rows[y] = [];
        rows[y].push({ x: item.transform[4], str: item.str });
      });
      const sortedYs = Object.keys(rows).map(Number).sort((a, b) => b - a);
      for (const y of sortedYs) {
        const items = rows[y].sort((a, b) => a.x - b.x);
        text += items.map(i => i.str).join(' ') + '\n';
      }
    }
    return text;
  }

  async function renderPDFPageToDataURL(page, scale = 2) {
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    const ctx = canvas.getContext('2d');
    await page.render({ canvasContext: ctx, viewport }).promise;
    return canvas.toDataURL('image/png');
  }

  async function renderPDFFirstPage(file) {
    const buf = await file.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
    const page = await pdf.getPage(1);
    return await renderPDFPageToDataURL(page, 2);
  }

  // ================= OCR (secours) =================
  function showOCRProgress(show, text, pct) {
    const box = el('ocr-progress');
    if (!show) { box.classList.add('hidden'); return; }
    box.classList.remove('hidden');
    el('ocr-progress-text').textContent = text || 'OCR en cours…';
    el('ocr-progress-fill').style.width = Math.round((pct || 0) * 100) + '%';
  }

  async function downscaleImageIfNeeded(dataUrl, maxSize = 2000) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const w = img.width, h = img.height;
        if (Math.max(w, h) <= maxSize) { resolve(dataUrl); return; }
        const scale = maxSize / Math.max(w, h);
        const cw = Math.round(w * scale);
        const ch = Math.round(h * scale);
        const canvas = document.createElement('canvas');
        canvas.width = cw;
        canvas.height = ch;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, cw, ch);
        ctx.drawImage(img, 0, 0, cw, ch);
        resolve(canvas.toDataURL('image/jpeg', 0.92));
      };
      img.onerror = () => resolve(dataUrl);
      img.src = dataUrl;
    });
  }

  async function ocrImageDataURL(dataUrl, onProgress) {
    if (typeof Tesseract === 'undefined') throw new Error('Tesseract.js non chargé');
    const processed = await downscaleImageIfNeeded(dataUrl, 2000);
    const worker = await Tesseract.createWorker('fra+eng', 1, {
      logger: m => { if (onProgress) onProgress(m); }
    });
    try {
      const { data } = await worker.recognize(processed);
      return (data.text || '').trim();
    } finally {
      try { await worker.terminate(); } catch (e) {}
    }
  }

  async function ocrPDF(file, onProgress) {
    const buf = await file.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
    let allText = '';
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const dataUrl = await renderPDFPageToDataURL(page, 2);
      const text = await ocrImageDataURL(dataUrl, (m) => {
        if (onProgress) onProgress({ page: i, total: pdf.numPages, progress: m.progress, status: m.status });
      });
      allText += text + '\n';
    }
    return allText;
  }

  // ================= PARSER OCR =================
  function normalizeOCRText(text) {
    let t = String(text || '');
    t = t.replace(/\r\n?/g, '\n');
    t = t.replace(/[\u00A0\u2007\u202F]/g, ' ');
    t = t.replace(/\t/g, ' ');
    t = t.replace(/[ ]{2,}/g, ' ');
    t = t.split('\n').map(l => l.trim()).join('\n');
    return t;
  }

  function isHeaderLine(raw) {
    return /^(page\s*\d|bon de livraison|date\b|n°\s*(bl|expédition|client|commande|article|colis|palette)|nb\s|nombre\b|total\b|fsc|préparateur|transporteur|port\b|poids|type palette|observation|livr|fournisseur|client\b|code\b|donneur|article\b|tva|sas\b|tel\b|tél\b|email|e-mail|centre éco|avenue|rue\s|cours\s|code contremarque|code motif|code vendeur|votre réf|identification|rc\b|ape\b)/i.test(raw);
  }

  function parseBLLines(text) {
    const normalized = normalizeOCRText(text);
    const rawLines = normalized.split('\n').map(l => l.trim()).filter(l => l.length > 5);
    const results = [];
    const seen = new Set();

    for (const raw of rawLines) {
      if (isHeaderLine(raw)) continue;
      const tokens = raw.split(/\s+/).filter(Boolean);
      if (tokens.length < 4) continue;

      let barcodeIdx = -1;
      let barcode = '';
      for (let i = 0; i < tokens.length; i++) {
        if (/^\d{13,14}$/.test(tokens[i])) { barcodeIdx = i; barcode = tokens[i]; break; }
      }
      if (barcodeIdx === -1) continue;

      const trailingIdx = [];
      for (let i = tokens.length - 1; i > barcodeIdx; i--) {
        if (/^\d+([-\/]\d+)?$/.test(tokens[i])) trailingIdx.unshift(i);
        else break;
      }
      if (trailingIdx.length < 2) continue;

      const trailing = trailingIdx.map(i => tokens[i]);
      const qty = parseInt(trailing[0], 10);
      const colis = parseInt(trailing[1], 10);
      if (!qty || !colis || colis <= 0) continue;

      let ref = '';
      if (barcodeIdx > 0) {
        const refToken = tokens[barcodeIdx - 1];
        if (/^[A-Za-z0-9][A-Za-z0-9\-]{2,}$/.test(refToken)) ref = refToken;
      }
      const designationStart = barcodeIdx + 1;
      const designationEnd = trailingIdx[0];
      const designation = tokens.slice(designationStart, designationEnd).join(' ').trim();
      if (!designation || designation.length < 3) continue;

      const key = (ref || '') + '|' + barcode;
      if (seen.has(key)) continue;
      seen.add(key);

      results.push({
        ref, barcode, designation, qty,
        expectedColis: colis,
        piecesPerCarton: Math.max(1, Math.round(qty / colis))
      });
    }
    return results;
  }

  function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = () => reject(new Error('Lecture image impossible'));
      r.readAsDataURL(file);
    });
  }

  // ================= BL — MODALE VALIDATION =================
  let blValidationLines = [];
  let currentBLImageDataUrl = null;

  function ensureClearLinesButton() {
    if (el('bl-clear-lines-btn')) return;
    const actions = el('bl-validation-form').querySelector('.modal-actions');
    if (!actions) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'bl-clear-lines-btn';
    btn.className = 'secondary';
    btn.textContent = 'Vider et saisir à la main';
    btn.style.marginRight = 'auto';
    actions.insertBefore(btn, actions.firstChild);
    btn.addEventListener('click', () => {
      blValidationLines = [{ ref: '', barcode: '', designation: '', qty: '', expectedColis: 1, _id: uid() }];
      renderBLValidationLines();
    });
  }

  function ensureOCRReparseSection(ocrText, expanded) {
    const existing = el('bl-ocr-reparse-section');
    if (existing) existing.remove();
    const formEl = el('bl-validation-form');
    const actions = formEl.querySelector('.modal-actions');
    if (!actions) return;
    const hasText = ocrText && ocrText.trim().length > 0;
    if (!hasText) return;

    const section = document.createElement('details');
    section.id = 'bl-ocr-reparse-section';
    section.open = !!expanded;
    section.style.cssText = 'margin: 12px 0; padding: 8px; background: #f9fafb; border-radius: 8px;';
    section.innerHTML = `
      <summary style="cursor: pointer; font-size: 0.9rem; font-weight: 600; color: #374151;">
        📝 Texte OCR brut (${ocrText.length} caractères) — cliquer pour voir / corriger
      </summary>
      <textarea id="bl-ocr-textarea" style="width: 100%; min-height: 200px; margin-top: 8px; font-family: monospace; font-size: 0.8rem; padding: 8px; border-radius: 6px; border: 1px solid #d1d5db;">${escapeHtml(ocrText)}</textarea>
      <button type="button" id="bl-ocr-reparse-btn" class="secondary" style="margin-top: 8px; width: 100%;">🔄 Re-parser ce texte</button>
    `;
    actions.parentNode.insertBefore(section, actions);

    section.querySelector('#bl-ocr-reparse-btn').addEventListener('click', () => {
      const text = section.querySelector('#bl-ocr-textarea').value;
      const lines = parseBLLines(text);
      if (lines.length === 0) { showToast('Aucune ligne détectée dans ce texte'); return; }
      blValidationLines = lines.map(l => ({ ...l, _id: uid() }));
      renderBLValidationLines();
      showToast(lines.length + ' ligne(s) détectée(s)');
    });
  }

  function openBLValidationModal({ lines, imagePreview, ocrText }) {
    blValidationLines = lines.map(l => ({ ...l, _id: uid() }));
    if (blValidationLines.length === 0) {
      blValidationLines.push({ ref: '', barcode: '', designation: '', qty: '', expectedColis: 1, _id: uid() });
    }

    currentBLImageDataUrl = imagePreview || null;

    el('bl-supplier').value = '';
    el('bl-number').value = '';
    el('bl-date').value = new Date().toISOString().slice(0, 10);

    const formEl = el('bl-validation-form');
    let preview = el('bl-image-preview');
    if (imagePreview) {
      if (!preview) {
        preview = document.createElement('div');
        preview.id = 'bl-image-preview';
        preview.style.cssText = 'margin-bottom: 12px; text-align: center;';
        formEl.insertBefore(preview, formEl.firstChild);
      }
      preview.innerHTML = `<img src="${imagePreview}" style="max-width: 100%; max-height: 300px; border-radius: 8px;" />`;
      preview.classList.remove('hidden');
    } else if (preview) preview.classList.add('hidden');

    const aiBtn = el('bl-gemini-analyze-btn');
    if (aiBtn) aiBtn.classList.toggle('hidden', !imagePreview);

    ensureClearLinesButton();
    ensureOCRReparseSection(ocrText, (lines || []).length === 0);
    renderBLValidationLines();
    el('bl-validation-modal').classList.remove('hidden');
  }

  function renderBLValidationLines() {
    const container = el('bl-lines-container');
    container.innerHTML = blValidationLines.map((line, idx) => {
      const qty = Number(line.qty) || 0;
      const colis = Number(line.expectedColis) || 1;
      const ppc = colis > 0 ? Math.round(qty / colis) : 0;
      return `
        <div class="bl-edit-line" data-idx="${idx}">
          <div class="bl-edit-line-grid">
            <input data-field="ref" placeholder="Référence" value="${escapeHtml(line.ref || '')}" />
            <input data-field="barcode" placeholder="Code-barres" value="${escapeHtml(line.barcode || '')}" />
            <input data-field="designation" placeholder="Désignation" class="full" value="${escapeHtml(line.designation || '')}" />
            <input data-field="qty" type="number" placeholder="Qté totale (pièces)" value="${qty || ''}" />
            <input data-field="expectedColis" type="number" placeholder="Nombre de colis" value="${colis}" />
          </div>
          <div class="bl-edit-line-footer">
            <span>${ppc} pièces / carton</span>
            <button type="button" data-remove="${idx}" class="danger">Supprimer</button>
          </div>
        </div>
      `;
    }).join('');

    container.querySelectorAll('input').forEach(inp => {
      inp.addEventListener('input', () => {
        const idx = Number(inp.closest('.bl-edit-line').dataset.idx);
        blValidationLines[idx][inp.dataset.field] = inp.value;
        const line = blValidationLines[idx];
        const qty = Number(line.qty) || 0;
        const colis = Number(line.expectedColis) || 1;
        const ppc = colis > 0 ? Math.round(qty / colis) : 0;
        inp.closest('.bl-edit-line').querySelector('.bl-edit-line-footer span').textContent = ppc + ' pièces / carton';
      });
    });

    container.querySelectorAll('button[data-remove]').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.remove);
        blValidationLines.splice(idx, 1);
        if (blValidationLines.length === 0) {
          blValidationLines.push({ ref: '', barcode: '', designation: '', qty: '', expectedColis: 1, _id: uid() });
        }
        renderBLValidationLines();
      });
    });
  }

  el('bl-add-line-btn').addEventListener('click', () => {
    blValidationLines.push({ ref: '', barcode: '', designation: '', qty: '', expectedColis: 1, _id: uid() });
    renderBLValidationLines();
  });

  el('bl-validation-cancel').addEventListener('click', () => {
    blValidationLines = [];
    currentBLImageDataUrl = null;
    el('bl-validation-modal').classList.add('hidden');
  });

  // ================= BOUTON ANALYSE IA =================
  function initGeminiAnalyzeButton() {
    const btn = el('bl-gemini-analyze-btn');
    if (!btn) return;
    btn.addEventListener('click', async () => {
      if (!currentBLImageDataUrl) {
        alert("Aucune image à analyser. Importe d'abord un BL (PDF ou photo).");
        return;
      }
      const originalText = btn.textContent;
      btn.disabled = true;
      btn.textContent = '🤖 Analyse en cours…';
      try {
        const lines = await analyzeBLWithGemini(currentBLImageDataUrl, (status) => {
          btn.textContent = '🤖 ' + status;
        });
        if (lines.length === 0) {
          showToast('IA : aucune ligne détectée');
          return;
        }
        blValidationLines = lines.map(l => ({ ...l, _id: uid() }));
        renderBLValidationLines();
        showToast(lines.length + ' ligne(s) extraite(s) par IA');
      } catch (err) {
        console.error('[Gemini]', err);
        alert('Erreur IA : ' + err.message);
      } finally {
        btn.disabled = false;
        btn.textContent = originalText;
      }
    });
  }

  async function ensureProductForLine(line) {
    if (line.barcode) {
      const p = await stockStore.findProductByBarcode(line.barcode);
      if (p) return p;
    }
    if (line.ref) {
      const p = await stockStore.findProductByRef(line.ref);
      if (p) {
        if (line.barcode && !p.barcodes.includes(line.barcode)) {
          try { await stockStore.addBarcode(p.id, line.barcode); } catch (e) {}
        }
        return p;
      }
    }
    const cats = await stockStore.listCategories();
    let categoryId;
    if (cats.length === 0) {
      const cat = await stockStore.addCategory('À classer');
      categoryId = cat.id;
    } else categoryId = cats[0].id;
    return await stockStore.addProduct({
      ref: line.ref || ('BL-' + Date.now()),
      barcode: line.barcode || '',
      designation: line.designation || 'Produit sans nom',
      categoryId,
      piecesPerCarton: line.piecesPerCarton || 1
    });
  }

  el('bl-validation-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const supplier = el('bl-supplier').value.trim();
    const number = el('bl-number').value.trim();
    const date = el('bl-date').value;

    const validLines = blValidationLines.filter(l => (l.ref || '').trim() && (l.designation || '').trim());
    if (validLines.length === 0) {
      alert('Aucune ligne valide (il faut au moins une référence et une désignation).');
      return;
    }

    const lines = validLines.map(l => {
      const qty = Number(l.qty) || 0;
      const colis = Math.max(1, Number(l.expectedColis) || 1);
      const ppc = qty > 0 ? Math.max(1, Math.round(qty / colis)) : 1;
      return {
        ref: l.ref.trim(),
        barcode: (l.barcode || '').trim(),
        designation: l.designation.trim(),
        expectedColis: colis,
        piecesPerCarton: ppc
      };
    });

    try {
      for (const line of lines) {
        const product = await ensureProductForLine(line);
        line.productId = product.id;
      }
      await stockStore.createBL({ supplier, number, date, lines });
      el('bl-validation-modal').classList.add('hidden');
      blValidationLines = [];
      currentBLImageDataUrl = null;
      showToast('BL importé');
      await refreshBLScreen();
      await refreshProductsScreen();
    } catch (err) { alert('Erreur : ' + err.message); }
  });

  // ================= BL — IMPORT FICHIER =================
  el('import-bl-btn').addEventListener('click', () => el('bl-file-input').click());

  el('bl-file-input').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;

    const active = await stockStore.getActiveBL();
    if (active) {
      alert(`Un BL est déjà actif (${active.number || active.supplier || 'sans numéro'}). Clôture-le avant d'en importer un nouveau.`);
      return;
    }

    console.log('[Import] Fichier:', file.name, file.type, file.size, 'octets');

    if (file.type === 'application/pdf') {
      let text = '';
      let lines = [];
      try {
        text = await extractPDFText(file);
        lines = parseBLLines(text);
      } catch (err) { console.warn('extractPDFText:', err); }

      if (lines.length > 0) {
        const previewUrl = await renderPDFFirstPage(file).catch(() => null);
        openBLValidationModal({ lines, imagePreview: previewUrl, ocrText: '' });
        return;
      }

      try {
        showOCRProgress(true, 'OCR du PDF en cours…', 0);
        const previewUrl = await renderPDFFirstPage(file);
        const ocrText = await ocrPDF(file, (p) => {
          const base = p.total > 1 ? `Page ${p.page}/${p.total} — ` : '';
          showOCRProgress(true, base + (p.status || 'OCR…'), p.progress || 0);
        });
        showOCRProgress(false);
        const ocrLines = parseBLLines(ocrText);
        if (ocrLines.length === 0) showToast('OCR : rien détecté, essaie « Analyser avec IA »');
        openBLValidationModal({ lines: ocrLines, imagePreview: previewUrl, ocrText });
      } catch (err) {
        showOCRProgress(false);
        console.error('[Import PDF] Erreur OCR:', err);
        try {
          const previewUrl = await renderPDFFirstPage(file);
          openBLValidationModal({ lines: [], imagePreview: previewUrl, ocrText: '' });
        } catch (e2) {
          alert('Erreur : ' + err.message + '\n\nTu peux saisir le BL à la main.');
          openBLValidationModal({ lines: [], imagePreview: null, ocrText: '' });
        }
      }
    } else if (file.type.startsWith('image/')) {
      try {
        const dataUrl = await fileToDataUrl(file);
        openBLValidationModal({ lines: [], imagePreview: dataUrl, ocrText: '' });
      } catch (err) {
        alert('Erreur : ' + err.message);
        openBLValidationModal({ lines: [], imagePreview: null, ocrText: '' });
      }
    } else {
      alert('Type de fichier non supporté. Utilise un PDF ou une image.');
    }
  });

  // ================= BL — AFFICHAGE =================
  async function refreshBLScreen() {
    await refreshActiveBL();
    await refreshBLList();
  }

  async function refreshActiveBL() {
    const container = el('active-bl-container');
    const bl = await stockStore.getActiveBL();
    if (!bl) { container.innerHTML = ''; return; }

    const totalExpected = bl.lines.reduce((s, l) => s + (l.expectedColis || 0), 0);
    const totalScanned = bl.lines.reduce((s, l) => s + (l.scannedColis || 0), 0);
    const pct = totalExpected > 0 ? Math.min(100, Math.round((totalScanned / totalExpected) * 100)) : 0;

    container.innerHTML = `
      <div class="card">
        <div class="section-title">BL actif</div>
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
          <div>
            <strong>${escapeHtml(bl.supplier || 'Sans fournisseur')}</strong>
            ${bl.number ? ' — N° ' + escapeHtml(bl.number) : ''}
            <br><small>${escapeHtml(bl.date || '')}</small>
          </div>
          <span class="bl-badge open">En cours</span>
        </div>
        <div class="bl-stats">
          <div><strong>${bl.lines.length}</strong><small>lignes</small></div>
          <div><strong>${totalScanned}/${totalExpected}</strong><small>colis</small></div>
          <div><strong>${pct}%</strong><small>avancement</small></div>
        </div>
        <div class="bl-progress-wrap">
          <div class="bl-progress-bar"><div class="bl-progress-fill" style="width:${pct}%"></div></div>
        </div>
        <div class="bl-actions">
          <button id="bl-close-btn" class="danger">Clôturer le BL</button>
          <button id="bl-view-detail-btn" class="secondary">Voir le détail</button>
        </div>
      </div>
      <div id="bl-lines-display"></div>
    `;

    const linesContainer = el('bl-lines-display');
    linesContainer.innerHTML = bl.lines.map(line => {
      const scanned = line.scannedColis || 0;
      const expected = line.expectedColis || 0;
      const remaining = expected - scanned;
      const done = scanned >= expected && expected > 0;
      const pctLine = expected > 0 ? Math.min(100, Math.round((scanned / expected) * 100)) : 0;
      return `
        <div class="bl-line-card ${done ? 'done' : ''}">
          <div class="bl-line-header">
            <div>
              <div class="bl-line-title">${escapeHtml(line.designation || '—')}</div>
              <div class="bl-line-meta">
                Réf : ${escapeHtml(line.ref || '—')}
                ${line.barcode ? ' · ' + escapeHtml(line.barcode) : ''}
                · ${line.piecesPerCarton} pcs/carton
              </div>
            </div>
            <span class="bl-badge ${done ? 'closed' : 'open'}">${done ? 'Terminé' : 'En cours'}</span>
          </div>
          <div class="bl-line-counts">
            <span>${scanned} / ${expected} colis</span>
            <span>${remaining >= 0 ? remaining + ' restant(s)' : Math.abs(remaining) + ' en trop'}</span>
          </div>
          <div class="bl-progress-bar" style="margin-top:6px;">
            <div class="bl-progress-fill" style="width:${pctLine}%; background:${done ? '#16a34a' : '#1f2937'};"></div>
          </div>
        </div>
      `;
    }).join('');

    el('bl-close-btn').addEventListener('click', closeActiveBL);
    el('bl-view-detail-btn').addEventListener('click', () => openBLDetail(bl.id));
  }

  async function refreshBLList() {
    const bls = await stockStore.listBLs();
    const ul = el('bl-list');
    if (bls.length === 0) { ul.innerHTML = '<li><small>Aucun BL enregistré.</small></li>'; return; }
    ul.innerHTML = bls.map(bl => {
      const totalExpected = bl.lines.reduce((s, l) => s + (l.expectedColis || 0), 0);
      const totalScanned = bl.lines.reduce((s, l) => s + (l.scannedColis || 0), 0);
      const missing = totalExpected - totalScanned;
      let badgeHtml;
      if (bl.status === 'open') badgeHtml = '<span class="bl-badge open">En cours</span>';
      else if (missing > 0) badgeHtml = `<span class="bl-badge gap">Manque ${missing}</span>`;
      else badgeHtml = '<span class="bl-badge closed">Terminé</span>';
      return `
        <li>
          <div>
            <strong>${escapeHtml(bl.supplier || 'Sans fournisseur')}</strong>
            ${bl.number ? ' — N° ' + escapeHtml(bl.number) : ''}
            <br><small>${escapeHtml(bl.date || '')} · ${bl.lines.length} ligne(s) · ${totalScanned}/${totalExpected} colis</small>
          </div>
          <div class="row-actions">
            ${badgeHtml}
            <button data-action="view" data-id="${bl.id}">Voir</button>
          </div>
        </li>
      `;
    }).join('');
  }

  el('bl-list').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action="view"]');
    if (!btn) return;
    openBLDetail(btn.dataset.id);
  });

  async function closeActiveBL() {
    const bl = await stockStore.getActiveBL();
    if (!bl) return;
    const totalExpected = bl.lines.reduce((s, l) => s + (l.expectedColis || 0), 0);
    const totalScanned = bl.lines.reduce((s, l) => s + (l.scannedColis || 0), 0);
    const missing = totalExpected - totalScanned;
    let msg = `Clôturer le BL ${bl.number || bl.supplier || ''} ?`;
    if (missing > 0) msg += `\n\n⚠️ Il manque ${missing} colis. Tu peux quand même clôturer, l'écart sera affiché dans l'historique.`;
    else if (missing < 0) msg += `\n\n⚠️ Il y a ${Math.abs(missing)} colis en trop scannés.`;
    if (!confirm(msg)) return;
    try {
      await stockStore.closeBL(bl.id);
      showToast('BL clôturé');
      await refreshBLScreen();
    } catch (err) { alert(err.message); }
  }

  async function openBLDetail(id) {
    const bl = await stockStore.getBL(id);
    if (!bl) return;
    el('bl-detail-title').textContent = `BL ${bl.number || bl.supplier || ''}`;
    el('bl-detail-info').textContent = `${bl.supplier || 'Sans fournisseur'} — ${bl.date || ''} — ${bl.status === 'open' ? 'En cours' : 'Clôturé'}`;
    el('bl-detail-lines').innerHTML = bl.lines.map(line => {
      const scanned = line.scannedColis || 0;
      const expected = line.expectedColis || 0;
      const diff = expected - scanned;
      const status = diff === 0 ? '✓ complet' : (diff > 0 ? `-${diff} manquant(s)` : `+${-diff} en trop`);
      const cls = diff === 0 ? 'done' : (diff > 0 ? 'missing' : '');
      return `
        <div class="bl-line-card ${cls}">
          <div class="bl-line-title">${escapeHtml(line.designation || '—')}</div>
          <div class="bl-line-meta">Réf : ${escapeHtml(line.ref || '—')} · ${scanned}/${expected} colis · ${status}</div>
        </div>
      `;
    }).join('');
    el('bl-detail-modal').dataset.blId = id;
    el('bl-detail-reopen').classList.toggle('hidden', bl.status === 'open');
    el('bl-detail-modal').classList.remove('hidden');
  }

  el('bl-detail-close').addEventListener('click', () => el('bl-detail-modal').classList.add('hidden'));
  el('bl-detail-reopen').addEventListener('click', async () => {
    const id = el('bl-detail-modal').dataset.blId;
    try {
      await stockStore.reopenBL(id);
      el('bl-detail-modal').classList.add('hidden');
      showToast('BL rouvert');
      await refreshBLScreen();
    } catch (err) { alert(err.message); }
  });
  el('bl-detail-delete').addEventListener('click', async () => {
    const id = el('bl-detail-modal').dataset.blId;
    const bl = await stockStore.getBL(id);
    if (!confirm(`Supprimer définitivement le BL ${bl.number || ''} ?`)) return;
    try {
      await stockStore.deleteBL(id);
      el('bl-detail-modal').classList.add('hidden');
      showToast('BL supprimé');
      await refreshBLScreen();
    } catch (err) { alert(err.message); }
  });

  // ================= SCANNER =================
  let html5QrCode = null;
  let currentScanMode = 'entry';
  let pendingUnknownBarcode = null;
  let scanning = false;
  let inventorySession = { active: false, counts: {}, startedAt: null };

  document.querySelectorAll('.mode-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.mode-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      currentScanMode = btn.dataset.mode;
      updateScanUI();
    });
  });

  function updateScanUI() {
    const invInfo = el('inventory-info');
    if (currentScanMode === 'inventory') {
      invInfo.classList.remove('hidden');
      const btn = el('inventory-toggle');
      if (inventorySession.active) { btn.textContent = "Terminer l'inventaire"; btn.classList.add('danger'); }
      else { btn.textContent = "Démarrer l'inventaire"; btn.classList.remove('danger'); }
      refreshInventoryList();
    } else invInfo.classList.add('hidden');
  }

  el('start-scan').addEventListener('click', startCamera);
  el('stop-scan').addEventListener('click', stopCamera);

  async function startCamera() {
    if (html5QrCode) return;
    if (typeof Html5Qrcode === 'undefined') { alert("La bibliothèque de scan n'est pas chargée."); return; }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { alert("L'accès caméra n'est pas disponible dans ce contexte."); return; }
    try {
      let cameras = [];
      try { cameras = await Html5Qrcode.getCameras(); } catch (e) { console.warn('getCameras:', e); }
      let cameraArg;
      if (cameras && cameras.length > 0) {
        const back = cameras.find(c => /back|rear|environ|arrière|arriere/i.test(c.label || ''));
        const chosen = back || cameras[0];
        cameraArg = chosen.id;
        console.log('Caméra utilisée :', chosen.label || chosen.id);
      } else cameraArg = { facingMode: "environment" };
      html5QrCode = new Html5Qrcode("reader");
      await html5QrCode.start(cameraArg, { fps: 10, qrbox: { width: 250, height: 150 } }, handleBarcode, () => {});
      el('start-scan').classList.add('hidden');
      el('stop-scan').classList.remove('hidden');
    } catch (err) {
      let msg = 'inconnue';
      if (err) {
        if (typeof err === 'string') msg = err;
        else if (err.message) msg = err.message;
        else if (err.name) msg = err.name;
        else { try { msg = JSON.stringify(err); } catch (e) { msg = String(err); } }
      }
      alert('Erreur caméra : ' + msg);
      try { await html5QrCode?.clear(); } catch (e) {}
      html5QrCode = null;
    }
  }

  async function stopCamera() {
    if (!html5QrCode) return;
    try { await html5QrCode.stop(); await html5QrCode.clear(); } catch (e) {}
    html5QrCode = null;
    el('start-scan').classList.remove('hidden');
    el('stop-scan').classList.add('hidden');
  }

  window.addEventListener('beforeunload', () => { if (html5QrCode) html5QrCode.stop().catch(() => {}); });

  async function handleBarcode(code) {
    if (scanning) return;
    scanning = true;
    try { await processBarcode(code); } finally { setTimeout(() => { scanning = false; }, 800); }
  }

  function findLineForScan(bl, product, barcode) {
    if (!bl) return null;
    const exact = bl.lines.find(l => l.barcode && l.barcode === barcode);
    if (exact) return exact;
    const byProduct = bl.lines.filter(l => l.productId === product.id);
    if (byProduct.length === 0) return null;
    if (byProduct.length === 1) return byProduct[0];
    return byProduct.find(l => (l.scannedColis || 0) < l.expectedColis) || byProduct[0];
  }

  async function processBarcode(code) {
    const product = await stockStore.findProductByBarcode(code);
    if (!product) {
      pendingUnknownBarcode = code;
      el('unknown-barcode-info').textContent = `Code-barres : ${code}`;
      el('unknown-barcode-modal').classList.remove('hidden');
      return;
    }
    if (currentScanMode === 'inventory') {
      if (!inventorySession.active) { alert("Démarre l'inventaire d'abord."); return; }
      incrementInventoryCount(product);
      return;
    }
    if (currentScanMode === 'entry') {
      const bl = await stockStore.getActiveBL();
      if (bl) {
        const line = findLineForScan(bl, product, code);
        if (!line) {
          const ok = confirm(`Le produit « ${product.designation} » (${product.ref}) n'est pas dans le BL actif. Ajouter quand même (hors BL) ?`);
          if (!ok) return;
          openScanConfirm(product, null, null);
          return;
        }
        openScanConfirm(product, bl, line);
        return;
      }
    }
    openScanConfirm(product, null, null);
  }

  function openScanConfirm(product, bl, blLine) {
    const mode = currentScanMode;
    el('scan-confirm-title').textContent = mode === 'entry' ? 'Entrée' : 'Sortie';
    el('scan-confirm-product').textContent = `${product.ref} — ${product.designation}`;
    el('scan-confirm-stock').textContent = `Stock actuel : ${product.stockCartons} carton(s) · ${product.stockPieces} pièce(s)`;
    const blInfo = el('scan-confirm-bl');
    if (bl && blLine) {
      const scanned = blLine.scannedColis || 0;
      const expected = blLine.expectedColis || 0;
      const remaining = expected - scanned;
      blInfo.textContent = `BL ${bl.number || bl.supplier || ''} — Ligne : ${scanned}/${expected} colis (reste ${remaining})`;
      blInfo.classList.remove('hidden');
    } else blInfo.classList.add('hidden');
    el('scan-confirm-pieces').value = blLine ? blLine.piecesPerCarton : product.piecesPerCarton;
    el('scan-confirm-ok').textContent = mode === 'entry' ? 'Ajouter' : 'Retirer';
    el('scan-confirm-ok').dataset.mode = mode;
    el('scan-confirm-ok').dataset.productId = product.id;
    el('scan-confirm-ok').dataset.blId = bl ? bl.id : '';
    el('scan-confirm-ok').dataset.blLineId = blLine ? blLine.id : '';
    el('scan-confirm-modal').classList.remove('hidden');
  }

  el('scan-confirm-cancel').addEventListener('click', () => el('scan-confirm-modal').classList.add('hidden'));
  el('scan-confirm-ok').addEventListener('click', async () => {
    const mode = el('scan-confirm-ok').dataset.mode;
    const productId = el('scan-confirm-ok').dataset.productId;
    const blId = el('scan-confirm-ok').dataset.blId;
    const blLineId = el('scan-confirm-ok').dataset.blLineId;
    const pieces = Number(el('scan-confirm-pieces').value);
    if (isNaN(pieces) || pieces < 0) { alert('Nombre de pièces invalide'); return; }
    try {
      if (mode === 'entry') {
        const p = await stockStore.addCartons(productId, 1, pieces, '', blId || null);
        if (blId && blLineId) await stockStore.incrementBLScanned(blId, blLineId, 1);
        showToast(`+1 carton · ${pieces} pcs (${p.designation})`);
      } else {
        const p = await stockStore.removeCartons(productId, 1, pieces);
        showToast(`-1 carton · ${pieces} pcs (${p.designation})`);
      }
      el('scan-confirm-modal').classList.add('hidden');
      refreshDashboard();
      if (blId) refreshActiveBL();
    } catch (err) { alert(err.message); }
  });

  el('unknown-barcode-cancel').addEventListener('click', () => {
    el('unknown-barcode-modal').classList.add('hidden');
    pendingUnknownBarcode = null;
  });
  el('unknown-barcode-create').addEventListener('click', async () => {
    el('unknown-barcode-modal').classList.add('hidden');
    const f = el('scan-create-product-form');
    f.barcode.value = pendingUnknownBarcode;
    const cats = await stockStore.listCategories();
    if (cats.length === 0) { alert("Crée d'abord au moins une catégorie dans l'onglet Produits."); pendingUnknownBarcode = null; return; }
    el('scan-create-category').innerHTML = cats.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
    el('scan-create-product-modal').classList.remove('hidden');
  });
  el('unknown-barcode-associate').addEventListener('click', async () => {
    el('unknown-barcode-modal').classList.add('hidden');
    el('associate-barcode-code').textContent = `Code-barres à associer : ${pendingUnknownBarcode}`;
    const products = await stockStore.listProducts();
    if (products.length === 0) { alert("Aucun produit existant. Crée d'abord un produit."); pendingUnknownBarcode = null; return; }
    el('associate-barcode-product').innerHTML = products.map(p => `<option value="${p.id}">${escapeHtml(p.ref)} — ${escapeHtml(p.designation)}</option>`).join('');
    el('associate-barcode-modal').classList.remove('hidden');
  });

  el('scan-create-cancel').addEventListener('click', () => {
    el('scan-create-product-modal').classList.add('hidden');
    pendingUnknownBarcode = null;
  });
  el('scan-create-product-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const p = await stockStore.addProduct({
        ref: fd.get('ref'),
        barcode: fd.get('barcode'),
        designation: fd.get('designation'),
        categoryId: fd.get('category'),
        piecesPerCarton: fd.get('piecesPerCarton')
      });
      el('scan-create-product-modal').classList.add('hidden');
      pendingUnknownBarcode = null;
      e.target.reset();
      showToast(`Produit créé : ${p.designation}`);
      if (currentScanMode === 'inventory' && inventorySession.active) incrementInventoryCount(p);
      else if (currentScanMode !== 'inventory') {
        const bl = await stockStore.getActiveBL();
        if (currentScanMode === 'entry' && bl) {
          const line = findLineForScan(bl, p, (p.barcodes && p.barcodes[0]) || '');
          openScanConfirm(p, bl, line);
        } else openScanConfirm(p, null, null);
      }
    } catch (err) { alert(err.message); }
  });

  el('associate-barcode-cancel').addEventListener('click', () => {
    el('associate-barcode-modal').classList.add('hidden');
    pendingUnknownBarcode = null;
  });
  el('associate-barcode-ok').addEventListener('click', async () => {
    const productId = el('associate-barcode-product').value;
    try {
      const p = await stockStore.addBarcode(productId, pendingUnknownBarcode);
      el('associate-barcode-modal').classList.add('hidden');
      const code = pendingUnknownBarcode;
      pendingUnknownBarcode = null;
      showToast(`Code-barres associé à ${p.designation}`);
      if (currentScanMode === 'inventory' && inventorySession.active) incrementInventoryCount(p);
      else if (currentScanMode !== 'inventory') {
        const bl = await stockStore.getActiveBL();
        if (currentScanMode === 'entry' && bl) {
          const line = findLineForScan(bl, p, code || '');
          openScanConfirm(p, bl, line);
        } else openScanConfirm(p, null, null);
      }
    } catch (err) { alert(err.message); }
  });

  el('manual-entry').addEventListener('click', async () => {
    const products = await stockStore.listProducts();
    if (products.length === 0) { alert("Crée d'abord un produit dans l'onglet Produits."); return; }
    el('manual-entry-product').innerHTML = products.map(p => `<option value="${p.id}">${escapeHtml(p.ref)} — ${escapeHtml(p.designation)}</option>`).join('');
    const titles = { entry: 'Ajout manuel', exit: 'Sortie manuelle', inventory: 'Comptage manuel' };
    el('manual-entry-title').textContent = titles[currentScanMode] || 'Manuel';
    el('manual-entry-cartons').value = 1;
    el('manual-entry-pieces').value = products[0].piecesPerCarton;
    el('manual-entry-note').value = '';
    el('manual-entry-modal').classList.remove('hidden');
  });
  el('manual-entry-product').addEventListener('change', async () => {
    const products = await stockStore.listProducts();
    const p = products.find(x => x.id === el('manual-entry-product').value);
    if (p) el('manual-entry-pieces').value = p.piecesPerCarton;
  });
  el('manual-entry-cancel').addEventListener('click', () => el('manual-entry-modal').classList.add('hidden'));
  el('manual-entry-ok').addEventListener('click', async () => {
    const productId = el('manual-entry-product').value;
    const cartons = Number(el('manual-entry-cartons').value);
    const pieces = Number(el('manual-entry-pieces').value);
    const note = el('manual-entry-note').value.trim();
    if (isNaN(cartons) || cartons < 1 || isNaN(pieces) || pieces < 0) { alert('Valeurs invalides'); return; }
    try {
      if (currentScanMode === 'inventory') {
        if (!inventorySession.active) { alert("Démarre l'inventaire d'abord."); return; }
        if (!inventorySession.counts[productId]) inventorySession.counts[productId] = { cartons: 0, pieces: 0 };
        inventorySession.counts[productId].cartons += cartons;
        inventorySession.counts[productId].pieces += cartons * pieces;
        showToast(`+${cartons} carton(s) compté(s)`);
        refreshInventoryList();
      } else if (currentScanMode === 'entry') {
        await stockStore.addCartons(productId, cartons, pieces, note);
        showToast(`+${cartons} carton(s) ajouté(s)`);
        refreshDashboard();
      } else {
        await stockStore.removeCartons(productId, cartons, pieces, note);
        showToast(`-${cartons} carton(s) retiré(s)`);
        refreshDashboard();
      }
      el('manual-entry-modal').classList.add('hidden');
    } catch (err) { alert(err.message); }
  });

  el('inventory-toggle').addEventListener('click', () => {
    if (inventorySession.active) openInventoryResults();
    else {
      inventorySession = { active: true, counts: {}, startedAt: Date.now() };
      updateScanUI();
      showToast('Inventaire démarré');
    }
  });

  function incrementInventoryCount(product) {
    if (!inventorySession.counts[product.id]) inventorySession.counts[product.id] = { cartons: 0, pieces: 0 };
    inventorySession.counts[product.id].cartons += 1;
    inventorySession.counts[product.id].pieces += product.piecesPerCarton;
    showToast(`+1 carton ${product.designation}`);
    refreshInventoryList();
  }

  async function refreshInventoryList() {
    const products = await stockStore.listProducts();
    const productMap = Object.fromEntries(products.map(p => [p.id, p]));
    const ul = el('inventory-list');
    const entries = Object.entries(inventorySession.counts);
    if (entries.length === 0) {
      ul.innerHTML = inventorySession.active ? '<li><small>Aucun comptage pour le moment.</small></li>' : '<li><small>Aucun inventaire en cours.</small></li>';
      return;
    }
    ul.innerHTML = entries.map(([pid, c]) => {
      const p = productMap[pid];
      if (!p) return '';
      return `<li><div>${escapeHtml(p.ref)} — ${escapeHtml(p.designation)}<br><small>Compté : ${c.cartons} carton(s) · ${c.pieces} pièce(s)</small></div></li>`;
    }).join('');
  }

  async function openInventoryResults() {
    const products = await stockStore.listProducts();
    const counts = inventorySession.counts;
    const ul = el('inventory-results-list');
    const rows = products.map(p => {
      const c = counts[p.id] || { cartons: 0, pieces: 0 };
      const diffC = c.cartons - p.stockCartons;
      const diffP = c.pieces - p.stockPieces;
      return { p, c, diffC, diffP, hasDiff: diffC !== 0 || diffP !== 0 };
    }).filter(r => r.hasDiff);
    if (rows.length === 0) ul.innerHTML = '<li><small>Aucun écart détecté 🎉</small></li>';
    else {
      ul.innerHTML = rows.map(r => `
        <li>
          <div>
            <strong>${escapeHtml(r.p.ref)}</strong> — ${escapeHtml(r.p.designation)}
            <br><small>Théorique : ${r.p.stockCartons} c · ${r.p.stockPieces} p</small>
            <br><small>Compté : ${r.c.cartons} c · ${r.c.pieces} p</small>
            <br><small style="color:#b91c1c">Écart : ${r.diffC >= 0 ? '+' : ''}${r.diffC} c · ${r.diffP >= 0 ? '+' : ''}${r.diffP} p</small>
          </div>
          <div class="row-actions">
            <button data-correct="${r.p.id}" data-cartons="${r.c.cartons}" data-pieces="${r.c.pieces}">Valider</button>
          </div>
        </li>
      `).join('');
    }
    el('inventory-results-modal').classList.remove('hidden');
  }

  el('inventory-results-list').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-correct]');
    if (!btn) return;
    const productId = btn.dataset.correct;
    const cartons = Number(btn.dataset.cartons);
    const pieces = Number(btn.dataset.pieces);
    try {
      await stockStore.adjustStock(productId, cartons, pieces, 'Inventaire');
      btn.closest('li').style.opacity = '0.5';
      btn.disabled = true;
      btn.textContent = '✓';
      showToast('Stock corrigé');
      refreshDashboard();
    } catch (err) { alert(err.message); }
  });

  el('inventory-results-close').addEventListener('click', () => {
    el('inventory-results-modal').classList.add('hidden');
    inventorySession = { active: false, counts: {}, startedAt: null };
    updateScanUI();
    refreshProductsScreen();
    refreshDashboard();
  });

  // ================= INIT =================
  (async () => {
    initGeminiKeyUI();
    initGeminiAnalyzeButton();
    await refreshCategories();
    await refreshProductsScreen();
    await refreshDashboard();
    updateScanUI();
    await refreshBLScreen();
  })();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('service-worker.js').catch(() => {});
  }
});
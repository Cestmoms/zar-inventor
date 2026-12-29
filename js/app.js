document.addEventListener('DOMContentLoaded', () => {
  // Helpers
  function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => (
      { '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]
    ));
  }
  function el(id) { return document.getElementById(id); }
  function showToast(message, duration = 2200) {
    const t = el('toast');
    t.textContent = message;
    t.classList.remove('hidden');
    clearTimeout(t._timeout);
    t._timeout = setTimeout(() => t.classList.add('hidden'), duration);
  }

  // ================= NAVIGATION =================
  const tabs = document.querySelectorAll('.tabbar button');
  const screens = document.querySelectorAll('.screen');
  let currentTab = 'dashboard';

  tabs.forEach(btn => {
    btn.addEventListener('click', () => {
      if (currentTab === 'scan' && btn.dataset.tab !== 'scan') {
        stopCamera();
      }
      tabs.forEach(b => b.classList.remove('active'));
      screens.forEach(s => s.classList.remove('active'));
      btn.classList.add('active');
      el('screen-' + btn.dataset.tab).classList.add('active');
      currentTab = btn.dataset.tab;
      if (currentTab === 'dashboard') refreshDashboard();
      if (currentTab === 'produits') refreshProductsScreen();
      if (currentTab === 'historique') refreshMovements();
      if (currentTab === 'scan') updateScanUI();
    });
  });
  document.querySelector('.tabbar button').classList.add('active');

  // --- Indicateur online/offline ---
  const badge = el('online-badge');
  const setOnline = () => badge.textContent = navigator.onLine ? '● En ligne' : '● Hors ligne';
  window.addEventListener('online', setOnline);
  window.addEventListener('offline', setOnline);
  setOnline();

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
    if (others.length === 0) {
      info.textContent = 'Impossible de supprimer : aucune autre catégorie disponible.';
    }
    modal.dataset.categoryId = id;
    modal.classList.remove('hidden');
  }

  el('category-delete-cancel').addEventListener('click', () => {
    el('category-delete-modal').classList.add('hidden');
  });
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
    if (btn.dataset.action === 'edit') {
      openProductModal(id);
    } else if (btn.dataset.action === 'delete') {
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
    if (!barcodes.length) {
      ul.innerHTML = '<li><small>Aucun code-barres</small></li>';
      return;
    }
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
    const code = btn.dataset.remove;
    try {
      const p = await stockStore.removeBarcode(editingProductId, code);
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
    if (movements.length === 0) {
      ul.innerHTML = '<li><small>Aucun mouvement.</small></li>';
      return;
    }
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
      if (inventorySession.active) {
        btn.textContent = "Terminer l'inventaire";
        btn.classList.add('danger');
      } else {
        btn.textContent = "Démarrer l'inventaire";
        btn.classList.remove('danger');
      }
      refreshInventoryList();
    } else {
      invInfo.classList.add('hidden');
    }
  }

  el('start-scan').addEventListener('click', startCamera);
  el('stop-scan').addEventListener('click', stopCamera);

  async function startCamera() {
    if (html5QrCode) return;

    if (typeof Html5Qrcode === 'undefined') {
      alert("La bibliothèque de scan n'est pas chargée.\n\nVérifie que tu es bien connecté à internet et recharge la page (F5).");
      return;
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      alert("L'accès caméra n'est pas disponible dans ce contexte.\n\nIl faut :\n- être en HTTPS (ou localhost)\n- un navigateur récent (Chrome, Edge, Safari, Firefox)\n\nSur PC, n'utilise pas l'adresse 192.168.x.x mais http://localhost:3000");
      return;
    }

    try {
      let cameras = [];
      try {
        cameras = await Html5Qrcode.getCameras();
      } catch (e) {
        console.warn('getCameras a échoué :', e);
      }

      let cameraArg;
      if (cameras && cameras.length > 0) {
        const back = cameras.find(c => /back|rear|environ|arrière|arriere/i.test(c.label || ''));
        const chosen = back || cameras[0];
        cameraArg = chosen.id;
        console.log('Caméra utilisée :', chosen.label || chosen.id);
      } else {
        cameraArg = { facingMode: "environment" };
      }

      html5QrCode = new Html5Qrcode("reader");
      await html5QrCode.start(
        cameraArg,
        { fps: 10, qrbox: { width: 250, height: 150 } },
        handleBarcode,
        () => {}
      );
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
      alert(
        'Erreur caméra : ' + msg +
        "\n\nVérifie :\n" +
        "1) que tu as autorisé la caméra (icône cadenas à gauche de l'URL → Paramètres du site → Caméra → Autoriser)\n" +
        "2) qu'aucune autre app n'utilise la caméra (Teams, Zoom, etc.)\n" +
        "3) que tu ouvres bien http://localhost:3000 (pas 192.168.x.x) sur PC, ou HTTPS sur iPhone\n" +
        "4) qu'une caméra est bien branchée/allumée"
      );
      try { await html5QrCode?.clear(); } catch (e) {}
      html5QrCode = null;
    }
  }

  async function stopCamera() {
    if (!html5QrCode) return;
    try {
      await html5QrCode.stop();
      await html5QrCode.clear();
    } catch (e) {}
    html5QrCode = null;
    el('start-scan').classList.remove('hidden');
    el('stop-scan').classList.add('hidden');
  }

  window.addEventListener('beforeunload', () => {
    if (html5QrCode) html5QrCode.stop().catch(() => {});
  });

  async function handleBarcode(code) {
    if (scanning) return;
    scanning = true;
    try {
      await processBarcode(code);
    } finally {
      setTimeout(() => { scanning = false; }, 800);
    }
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
      if (!inventorySession.active) {
        alert("Démarre l'inventaire d'abord.");
        return;
      }
      incrementInventoryCount(product);
      return;
    }

    openScanConfirm(product);
  }

  function openScanConfirm(product) {
    const mode = currentScanMode;
    el('scan-confirm-title').textContent = mode === 'entry' ? 'Entrée' : 'Sortie';
    el('scan-confirm-product').textContent = `${product.ref} — ${product.designation}`;
    el('scan-confirm-stock').textContent = `Stock actuel : ${product.stockCartons} carton(s) · ${product.stockPieces} pièce(s)`;
    el('scan-confirm-pieces').value = product.piecesPerCarton;
    el('scan-confirm-ok').textContent = mode === 'entry' ? 'Ajouter' : 'Retirer';
    el('scan-confirm-ok').dataset.mode = mode;
    el('scan-confirm-ok').dataset.productId = product.id;
    el('scan-confirm-modal').classList.remove('hidden');
  }

  el('scan-confirm-cancel').addEventListener('click', () => {
    el('scan-confirm-modal').classList.add('hidden');
  });

  el('scan-confirm-ok').addEventListener('click', async () => {
    const mode = el('scan-confirm-ok').dataset.mode;
    const productId = el('scan-confirm-ok').dataset.productId;
    const pieces = Number(el('scan-confirm-pieces').value);
    if (isNaN(pieces) || pieces < 0) { alert('Nombre de pièces invalide'); return; }
    try {
      if (mode === 'entry') {
        const p = await stockStore.addCartons(productId, 1, pieces);
        showToast(`+1 carton · ${pieces} pcs (${p.designation})`);
      } else {
        const p = await stockStore.removeCartons(productId, 1, pieces);
        showToast(`-1 carton · ${pieces} pcs (${p.designation})`);
      }
      el('scan-confirm-modal').classList.add('hidden');
      refreshDashboard();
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
    if (cats.length === 0) {
      alert("Crée d'abord au moins une catégorie dans l'onglet Produits.");
      pendingUnknownBarcode = null;
      return;
    }
    el('scan-create-category').innerHTML = cats.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
    el('scan-create-product-modal').classList.remove('hidden');
  });

  el('unknown-barcode-associate').addEventListener('click', async () => {
    el('unknown-barcode-modal').classList.add('hidden');
    el('associate-barcode-code').textContent = `Code-barres à associer : ${pendingUnknownBarcode}`;
    const products = await stockStore.listProducts();
    if (products.length === 0) {
      alert("Aucun produit existant. Crée d'abord un produit.");
      pendingUnknownBarcode = null;
      return;
    }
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
      if (currentScanMode === 'inventory' && inventorySession.active) {
        incrementInventoryCount(p);
      } else if (currentScanMode !== 'inventory') {
        openScanConfirm(p);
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
      pendingUnknownBarcode = null;
      showToast(`Code-barres associé à ${p.designation}`);
      if (currentScanMode === 'inventory' && inventorySession.active) {
        incrementInventoryCount(p);
      } else if (currentScanMode !== 'inventory') {
        openScanConfirm(p);
      }
    } catch (err) { alert(err.message); }
  });

  el('manual-entry').addEventListener('click', async () => {
    const products = await stockStore.listProducts();
    if (products.length === 0) {
      alert("Crée d'abord un produit dans l'onglet Produits.");
      return;
    }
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

  el('manual-entry-cancel').addEventListener('click', () => {
    el('manual-entry-modal').classList.add('hidden');
  });

  el('manual-entry-ok').addEventListener('click', async () => {
    const productId = el('manual-entry-product').value;
    const cartons = Number(el('manual-entry-cartons').value);
    const pieces = Number(el('manual-entry-pieces').value);
    const note = el('manual-entry-note').value.trim();
    if (isNaN(cartons) || cartons < 1 || isNaN(pieces) || pieces < 0) {
      alert('Valeurs invalides');
      return;
    }
    try {
      if (currentScanMode === 'inventory') {
        if (!inventorySession.active) {
          alert("Démarre l'inventaire d'abord.");
          return;
        }
        if (!inventorySession.counts[productId]) {
          inventorySession.counts[productId] = { cartons: 0, pieces: 0 };
        }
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
    if (inventorySession.active) {
      openInventoryResults();
    } else {
      inventorySession = { active: true, counts: {}, startedAt: Date.now() };
      updateScanUI();
      showToast('Inventaire démarré');
    }
  });

  function incrementInventoryCount(product) {
    if (!inventorySession.counts[product.id]) {
      inventorySession.counts[product.id] = { cartons: 0, pieces: 0 };
    }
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
      ul.innerHTML = inventorySession.active
        ? '<li><small>Aucun comptage pour le moment.</small></li>'
        : '<li><small>Aucun inventaire en cours.</small></li>';
      return;
    }
    ul.innerHTML = entries.map(([pid, c]) => {
      const p = productMap[pid];
      if (!p) return '';
      return `<li>
        <div>${escapeHtml(p.ref)} — ${escapeHtml(p.designation)}<br><small>Compté : ${c.cartons} carton(s) · ${c.pieces} pièce(s)</small></div>
      </li>`;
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

    if (rows.length === 0) {
      ul.innerHTML = '<li><small>Aucun écart détecté 🎉</small></li>';
    } else {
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
    await refreshCategories();
    await refreshProductsScreen();
    await refreshDashboard();
    updateScanUI();
  })();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('service-worker.js').catch(() => {});
  }
});
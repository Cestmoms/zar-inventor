document.addEventListener('DOMContentLoaded', () => {
  // --- Navigation par onglets ---
  const tabs = document.querySelectorAll('.tabbar button');
  const screens = document.querySelectorAll('.screen');
  tabs.forEach(btn => {
    btn.addEventListener('click', () => {
      tabs.forEach(b => b.classList.remove('active'));
      screens.forEach(s => s.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById('screen-' + btn.dataset.tab).classList.add('active');
      if (btn.dataset.tab === 'dashboard') refreshDashboard();
      if (btn.dataset.tab === 'produits') refreshProductsScreen();
    });
  });
  document.querySelector('.tabbar button').classList.add('active');

  // --- Indicateur online/offline ---
  const badge = document.getElementById('online-badge');
  const setOnline = () => badge.textContent = navigator.onLine ? '● En ligne' : '● Hors ligne';
  window.addEventListener('online', setOnline);
  window.addEventListener('offline', setOnline);
  setOnline();

  function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => (
      { '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]
    ));
  }
  function el(id) { return document.getElementById(id); }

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
      info.textContent = 'Impossible de supprimer : aucune autre catégorie disponible pour réaffecter les produits.';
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

  // ================= INIT =================
  (async () => {
    await refreshCategories();
    await refreshProductsScreen();
    await refreshDashboard();
  })();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('service-worker.js').catch(() => {});
  }
});
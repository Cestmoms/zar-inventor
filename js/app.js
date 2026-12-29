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
      if (btn.dataset.tab === 'produits') refreshProducts();
    });
  });
  document.querySelector('.tabbar button').classList.add('active');

  // --- Indicateur online/offline ---
  const badge = document.getElementById('online-badge');
  const setOnline = () => badge.textContent = navigator.onLine ? '● En ligne' : '● Hors ligne';
  window.addEventListener('online', setOnline);
  window.addEventListener('offline', setOnline);
  setOnline();

  // --- Catégories ---
  const catSelect = document.getElementById('category-select');
  async function refreshCategories() {
    const cats = await stockStore.listCategories();
    const current = catSelect.value;
    catSelect.innerHTML = '<option value="">— Catégorie —</option>'
      + cats.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
    if (current) catSelect.value = current;
  }

  document.getElementById('add-category').addEventListener('click', async () => {
    const input = document.getElementById('new-category');
    const name = input.value.trim();
    if (!name) return;
    try {
      const cat = await stockStore.addCategory(name);
      input.value = '';
      await refreshCategories();
      catSelect.value = cat.id;
    } catch (e) {
      alert(e.message);
    }
  });

  // --- Produits ---
  const form = document.getElementById('product-form');
  const list = document.getElementById('product-list');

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
      await refreshProducts();
    } catch (err) {
      alert(err.message);
    }
  });

  async function refreshProducts() {
    const [products, cats] = await Promise.all([
      stockStore.listProducts(),
      stockStore.listCategories()
    ]);
    const catMap = Object.fromEntries(cats.map(c => [c.id, c.name]));
    list.innerHTML = products.map(p => `
      <li>
        <div>
          <strong>${escapeHtml(p.ref)}</strong> — ${escapeHtml(p.designation)}
          <br><small>${escapeHtml(catMap[p.categoryId] || '?')} · ${p.piecesPerCarton} pcs/carton${p.barcodes.length ? ' · ' + escapeHtml(p.barcodes[0]) : ''}</small>
        </div>
        <small>${p.stockCartons} carton${p.stockCartons > 1 ? 's' : ''}</small>
      </li>
    `).join('') || '<li><small>Aucun produit.</small></li>';
  }

  // --- Dashboard ---
  async function refreshDashboard() {
    const t = await stockStore.totals();
    document.getElementById('total-refs').textContent = t.refs;
    document.getElementById('total-cartons').textContent = t.cartons;
    document.getElementById('total-pieces').textContent = t.pieces;
  }

  function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => (
      { '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]
    ));
  }

  // --- Init ---
  (async () => {
    await refreshCategories();
    await refreshProducts();
    await refreshDashboard();
  })();

  // --- Enregistrement du service worker (hors ligne) ---
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('service-worker.js').catch(() => {});
  }
});
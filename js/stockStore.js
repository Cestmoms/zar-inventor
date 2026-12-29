// Couche unique d'accès aux données.
// Aujourd'hui : localStorage derrière des fonctions async.
// Demain : on remplace l'intérieur par IndexedDB ou des appels serveur,
// sans toucher aux écrans.

const stockStore = (() => {
  const KEY = 'zarinventor_db_v1';
  let db = load();

  function load() {
    try {
      const raw = localStorage.getItem(KEY);
      return raw ? JSON.parse(raw) : { categories: [], products: [], movements: [] };
    } catch (e) {
      return { categories: [], products: [], movements: [] };
    }
  }

  function save() {
    localStorage.setItem(KEY, JSON.stringify(db));
  }

  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function recordMovement(m) {
    db.movements.push({
      id: uid(),
      date: Date.now(),
      ...m
    });
  }

  // --- Catégories ---
  async function listCategories() {
    return [...db.categories];
  }

  async function addCategory(name) {
    const trimmed = name.trim();
    if (!trimmed) throw new Error('Nom vide');
    if (db.categories.find(c => c.name.toLowerCase() === trimmed.toLowerCase()))
      throw new Error('Catégorie déjà existante');
    const cat = { id: uid(), name: trimmed };
    db.categories.push(cat);
    save();
    return cat;
  }

  async function renameCategory(id, newName) {
    const trimmed = newName.trim();
    if (!trimmed) throw new Error('Nom vide');
    const cat = db.categories.find(c => c.id === id);
    if (!cat) throw new Error('Catégorie introuvable');
    if (db.categories.find(c => c.id !== id && c.name.toLowerCase() === trimmed.toLowerCase()))
      throw new Error('Catégorie déjà existante');
    cat.name = trimmed;
    save();
    return cat;
  }

  async function productsInCategory(id) {
    return db.products.filter(p => p.categoryId === id);
  }

  async function deleteCategory(id, targetCategoryId) {
    const products = db.products.filter(p => p.categoryId === id);
    if (products.length > 0) {
      if (!targetCategoryId) throw new Error('Catégorie de destination requise');
      if (targetCategoryId === id) throw new Error('Destination identique');
      if (!db.categories.find(c => c.id === targetCategoryId))
        throw new Error('Catégorie de destination introuvable');
      products.forEach(p => { p.categoryId = targetCategoryId; });
    }
    db.categories = db.categories.filter(c => c.id !== id);
    save();
  }

  // --- Produits ---
  async function listProducts() {
    return [...db.products];
  }

  async function getProduct(id) {
    return db.products.find(p => p.id === id) || null;
  }

  async function addProduct({ ref, barcode, designation, categoryId, piecesPerCarton }) {
    const p = {
      id: uid(),
      ref: ref.trim(),
      barcodes: barcode ? [barcode.trim()] : [],
      designation: designation.trim(),
      categoryId,
      piecesPerCarton: Number(piecesPerCarton),
      stockCartons: 0,
      stockPieces: 0,
      createdAt: Date.now()
    };
    db.products.push(p);
    save();
    return p;
  }

  async function updateProduct(id, { ref, designation, categoryId, piecesPerCarton }) {
    const p = db.products.find(p => p.id === id);
    if (!p) throw new Error('Produit introuvable');
    if (ref !== undefined) p.ref = ref.trim();
    if (designation !== undefined) p.designation = designation.trim();
    if (categoryId !== undefined) {
      if (!db.categories.find(c => c.id === categoryId))
        throw new Error('Catégorie introuvable');
      p.categoryId = categoryId;
    }
    if (piecesPerCarton !== undefined) p.piecesPerCarton = Number(piecesPerCarton);
    save();
    return p;
  }

  async function deleteProduct(id) {
    db.products = db.products.filter(p => p.id !== id);
    save();
  }

  async function addBarcode(productId, code) {
    const p = db.products.find(p => p.id === productId);
    if (!p) throw new Error('Produit introuvable');
    const trimmed = code.trim();
    if (!trimmed) throw new Error('Code vide');
    const owner = db.products.find(x => x.barcodes.includes(trimmed));
    if (owner && owner.id !== productId)
      throw new Error('Ce code-barres est déjà utilisé par ' + owner.designation);
    if (p.barcodes.includes(trimmed))
      throw new Error('Ce code-barres est déjà sur ce produit');
    p.barcodes.push(trimmed);
    save();
    return p;
  }

  async function removeBarcode(productId, code) {
    const p = db.products.find(p => p.id === productId);
    if (!p) throw new Error('Produit introuvable');
    p.barcodes = p.barcodes.filter(c => c !== code);
    save();
    return p;
  }

  async function findProductByBarcode(code) {
    return db.products.find(p => p.barcodes.includes(code)) || null;
  }

  // --- Mouvements de stock ---
  async function addCartons(productId, cartons, piecesPerCarton, note = '', blId = null) {
    const p = db.products.find(x => x.id === productId);
    if (!p) throw new Error('Produit introuvable');
    const c = Number(cartons);
    const pcs = Number(piecesPerCarton);
    if (isNaN(c) || c <= 0 || isNaN(pcs) || pcs < 0)
      throw new Error('Valeurs invalides');
    p.stockCartons += c;
    p.stockPieces += c * pcs;
    recordMovement({
      type: 'entry',
      productId: p.id,
      productRef: p.ref,
      productDesignation: p.designation,
      cartonsDelta: c,
      piecesDelta: c * pcs,
      blId,
      note
    });
    save();
    return p;
  }

  async function removeCartons(productId, cartons, piecesPerCarton, note = '') {
    const p = db.products.find(x => x.id === productId);
    if (!p) throw new Error('Produit introuvable');
    const c = Number(cartons);
    const pcs = Number(piecesPerCarton);
    if (isNaN(c) || c <= 0 || isNaN(pcs) || pcs < 0)
      throw new Error('Valeurs invalides');
    if (p.stockCartons < c)
      throw new Error('Stock insuffisant (' + p.stockCartons + ' carton(s) disponible(s))');
    p.stockCartons -= c;
    p.stockPieces = Math.max(0, p.stockPieces - c * pcs);
    recordMovement({
      type: 'exit',
      productId: p.id,
      productRef: p.ref,
      productDesignation: p.designation,
      cartonsDelta: -c,
      piecesDelta: -(c * pcs),
      note
    });
    save();
    return p;
  }

  async function adjustStock(productId, newCartons, newPieces, note = 'Inventaire') {
    const p = db.products.find(x => x.id === productId);
    if (!p) throw new Error('Produit introuvable');
    const c = Number(newCartons);
    const pcs = Number(newPieces);
    if (isNaN(c) || c < 0 || isNaN(pcs) || pcs < 0)
      throw new Error('Valeurs invalides');
    const oldC = p.stockCartons;
    const oldP = p.stockPieces;
    p.stockCartons = c;
    p.stockPieces = pcs;
    recordMovement({
      type: 'inventory',
      productId: p.id,
      productRef: p.ref,
      productDesignation: p.designation,
      cartonsDelta: c - oldC,
      piecesDelta: pcs - oldP,
      note
    });
    save();
    return p;
  }

  // --- Totaux ---
  async function totals() {
    return db.products.reduce(
      (acc, p) => {
        acc.refs += 1;
        acc.cartons += p.stockCartons;
        acc.pieces += p.stockPieces;
        return acc;
      },
      { refs: 0, cartons: 0, pieces: 0 }
    );
  }

  async function listMovements() {
    return [...db.movements].sort((a, b) => b.date - a.date);
  }

  return {
    listCategories, addCategory, renameCategory,
    productsInCategory, deleteCategory,
    listProducts, getProduct, addProduct, updateProduct, deleteProduct,
    addBarcode, removeBarcode, findProductByBarcode,
    addCartons, removeCartons, adjustStock,
    totals, listMovements
  };
})();
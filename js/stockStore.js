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

  // --- Produits ---
  async function listProducts() {
    return [...db.products];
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
  async function findProductByBarcode(code) {
    return db.products.find(p => p.barcodes.includes(code)) || null;
  }

  // --- Totaux ---
  async function totals() {
    return db.products.reduce(
      (acc, p) => {
        acc.refs += 1;
        acc.cartons += p.stockCartons;
        acc.pieces += p.stockPieces + p.stockCartons * p.piecesPerCarton;
        return acc;
      },
      { refs: 0, cartons: 0, pieces: 0 }
    );
  }

  // --- Mouvements (pour plus tard) ---
  async function listMovements() {
    return [...db.movements].sort((a, b) => b.date - a.date);
  }

  return {
    listCategories, addCategory,
    listProducts, addProduct, findProductByBarcode,
    totals, listMovements
  };
})();
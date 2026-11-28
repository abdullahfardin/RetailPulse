// Point of Sale (POS) & Billing Controller (Member 2: Nazrin Sultana Omi)

let catalogProducts = [];
let cart = []; // Array of { product, quantity }
let receiptModalInstance = null;
let historyModalInstance = null;
let toastInstance = null;

document.addEventListener('DOMContentLoaded', async () => {
  // 1. Verify Authentication
  const token = API.getToken();
  if (!token) {
    window.location.href = '/login.html';
    return;
  }

  // 2. Initialize Bootstrap modals & toasts
  receiptModalInstance = new bootstrap.Modal(document.getElementById('modalReceipt'));
  historyModalInstance = new bootstrap.Modal(document.getElementById('modalHistory'));
  const toastEl = document.getElementById('liveToast');
  if (toastEl) toastInstance = new bootstrap.Toast(toastEl, { delay: 3500 });

  // 3. Populate User & Shop Profiles
  loadUserProfile();

  // 4. Setup Event Listeners
  setupEventListeners();

  // 5. Initial Data Load
  await Promise.all([
    loadCategories(),
    loadCatalog()
  ]);
});

function showToast(message, isError = false) {
  const toastEl = document.getElementById('liveToast');
  const toastBody = document.getElementById('toastMessage');
  toastBody.textContent = message;
  toastEl.className = isError
    ? 'toast align-items-center text-white bg-danger border-0'
    : 'toast align-items-center text-white bg-dark border-0';
  if (toastInstance) toastInstance.show();
}

function loadUserProfile() {
  const user = API.getUser();
  const shop = API.getShop();

  if (shop && shop.name) {
    document.getElementById('navShopName').textContent = shop.name;
  }
  if (user && user.name) {
    const roleBadge = (user.role === 'cashier')
      ? ' <span class="badge bg-secondary ms-1 text-uppercase" style="font-size: 0.68rem; letter-spacing: 0.5px;">Cashier</span>'
      : ' <span class="badge bg-primary ms-1 text-uppercase" style="font-size: 0.68rem; letter-spacing: 0.5px;">Owner</span>';
    document.getElementById('navUserName').innerHTML = `${user.name}${roleBadge}`;
  }

  // Handle Logout
  document.getElementById('btnLogout').addEventListener('click', (e) => {
    e.preventDefault();
    if (confirm('Are you sure you want to sign out?')) {
      API.clearSession();
      window.location.href = '/login.html';
    }
  });
}

function setupEventListeners() {
  // Search and Category Filters
  let searchTimeout;
  document.getElementById('posSearchInput').addEventListener('input', () => {
    clearTimeout(searchTimeout);
    searchTimeout = setTimeout(renderProductGrid, 200);
  });

  document.getElementById('posCategorySelect').addEventListener('change', renderProductGrid);

  // Clear Cart Button
  document.getElementById('btnClearCart').addEventListener('click', () => {
    if (cart.length === 0) return;
    if (confirm('Are you sure you want to clear all items in the current cart?')) {
      cart = [];
      renderCart();
      showToast('Cart cleared.');
    }
  });

  // Stock changed elsewhere (AI assistant confirmed an adjustment / deletion)
  document.addEventListener('rp:inventory-changed', loadCatalog);

  // Discount input change
  document.getElementById('cartDiscountInput').addEventListener('input', updateCartSummary);

  // Checkout Button
  document.getElementById('btnCheckout').addEventListener('click', handleCheckout);

  // Sales History Modal
  document.getElementById('btnOpenHistory').addEventListener('click', openSalesHistory);
  document.getElementById('historySearchInput').addEventListener('input', filterHistoryTable);

  // Barcode / Enter key in search to quick-add if exact match
  document.getElementById('posSearchInput').addEventListener('keypress', (e) => {
    if (e.key === 'Enter') {
      const term = e.target.value.trim().toLowerCase();
      const exactMatch = catalogProducts.find(p => p.sku.toLowerCase() === term || p.name.toLowerCase() === term);
      if (exactMatch) {
        addToCart(exactMatch.id);
        e.target.value = '';
        renderProductGrid();
      }
    }
  });
}

// ================= CATALOG & GRID =================

async function loadCategories() {
  try {
    const res = await API.get('/api/products/categories');
    if (res.success && res.categories) {
      const select = document.getElementById('posCategorySelect');
      select.innerHTML = '<option value="All">All Categories</option>';
      res.categories.forEach(cat => {
        const opt = document.createElement('option');
        opt.value = cat;
        opt.textContent = cat;
        select.appendChild(opt);
      });
    }
  } catch (err) {
    console.error('Failed to load categories:', err);
  }
}

async function loadCatalog() {
  try {
    const res = await API.get('/api/products');
    if (res.success) {
      catalogProducts = res.products || [];
      syncCartWithCatalog();
      renderProductGrid();
    }
  } catch (err) {
    console.error('Failed to load catalog:', err);
    document.getElementById('posProductGrid').innerHTML = `
      <div class="col-12 text-center py-4 text-danger">
        <i class="bi bi-exclamation-triangle me-1"></i> Failed to load catalog products.
      </div>
    `;
  }
}

function renderProductGrid() {
  const container = document.getElementById('posProductGrid');
  const search = document.getElementById('posSearchInput').value.trim().toLowerCase();
  const category = document.getElementById('posCategorySelect').value;

  const filtered = catalogProducts.filter(p => {
    const matchSearch = !search || p.name.toLowerCase().includes(search) || p.sku.toLowerCase().includes(search);
    const matchCat = category === 'All' || p.category === category;
    return matchSearch && matchCat;
  });

  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="col-12 text-center py-5 text-muted">
        <i class="bi bi-search fs-2 d-block mb-2 text-muted"></i>
        No products found matching your search.
      </div>
    `;
    return;
  }

  container.innerHTML = filtered.map(p => {
    const isOutOfStock = p.stock_quantity <= 0;
    const isLowStock = !isOutOfStock && p.stock_quantity <= p.min_stock_threshold;

    let stockBadge = '';
    if (isOutOfStock) {
      stockBadge = `<span class="badge badge-stock badge-out-of-stock"><i class="bi bi-x-circle me-1"></i> Out of Stock</span>`;
    } else if (isLowStock) {
      stockBadge = `<span class="badge badge-stock badge-low-stock"><i class="bi bi-exclamation-triangle me-1"></i> Stock: ${p.stock_quantity}</span>`;
    } else {
      stockBadge = `<span class="badge badge-stock badge-in-stock"><i class="bi bi-check-circle me-1"></i> Stock: ${p.stock_quantity}</span>`;
    }

    return `
      <div class="col-sm-6 col-md-4 col-xl-3">
        <div class="pos-product-card ${isOutOfStock ? 'disabled' : ''}" onclick="${isOutOfStock ? '' : `addToCart(${p.id})`}">
          <div>
            <div class="d-flex justify-content-between align-items-start mb-2">
              <span class="badge badge-creamy font-monospace small">${escapeHtml(p.sku)}</span>
              ${stockBadge}
            </div>
            <h6 class="fw-bold text-dark mb-1 text-truncate" title="${escapeHtml(p.name)}">${escapeHtml(p.name)}</h6>
            <small class="text-muted d-block mb-2">${escapeHtml(p.category)}</small>
          </div>
          <div class="d-flex justify-content-between align-items-center pt-2 border-top mt-2">
            <span class="fs-6 fw-bold text-primary font-monospace">৳${p.selling_price.toFixed(2)}</span>
            <button class="btn btn-sm ${isOutOfStock ? 'btn-outline-secondary' : 'btn-primary'} rounded-pill px-3 py-1" ${isOutOfStock ? 'disabled' : ''}>
              <i class="bi bi-plus-lg me-1"></i> Add
            </button>
          </div>
        </div>
      </div>
    `;
  }).join('');
}

// ================= CART MANAGEMENT =================

// Keep cart lines pointing at fresh product data (stock / price) after a catalog reload
function syncCartWithCatalog() {
  if (cart.length === 0) return;
  let changed = false;
  cart = cart.reduce((kept, item) => {
    const fresh = catalogProducts.find(p => p.id === item.product.id);
    if (!fresh || fresh.stock_quantity <= 0) {
      changed = true;
      return kept;
    }
    const quantity = Math.min(item.quantity, fresh.stock_quantity);
    if (quantity !== item.quantity) changed = true;
    kept.push({ product: fresh, quantity });
    return kept;
  }, []);
  renderCart();
  if (changed) showToast('Cart updated to match current stock levels.', true);
}

function addToCart(productId) {
  const product = catalogProducts.find(p => p.id === productId);
  if (!product) return;

  if (product.stock_quantity <= 0) {
    showToast(`"${product.name}" is out of stock!`, true);
    return;
  }

  const existingIndex = cart.findIndex(item => item.product.id === productId);
  if (existingIndex > -1) {
    const currentQty = cart[existingIndex].quantity;
    if (currentQty + 1 > product.stock_quantity) {
      showToast(`Cannot add more. Only ${product.stock_quantity} units available in stock.`, true);
      return;
    }
    cart[existingIndex].quantity += 1;
  } else {
    cart.push({
      product,
      quantity: 1
    });
  }

  renderCart();
}

function updateCartQuantity(productId, delta) {
  const index = cart.findIndex(item => item.product.id === productId);
  if (index === -1) return;

  const item = cart[index];
  const newQty = item.quantity + delta;

  if (newQty <= 0) {
    cart.splice(index, 1);
  } else if (newQty > item.product.stock_quantity) {
    showToast(`Cannot exceed on-hand inventory (${item.product.stock_quantity} ${item.product.unit}).`, true);
    return;
  } else {
    item.quantity = newQty;
  }

  renderCart();
}

function removeFromCart(productId) {
  cart = cart.filter(item => item.product.id !== productId);
  renderCart();
}

function renderCart() {
  const container = document.getElementById('cartItemsList');
  const badge = document.getElementById('cartItemCountBadge');
  const btnCheckout = document.getElementById('btnCheckout');

  const totalCount = cart.reduce((sum, item) => sum + item.quantity, 0);
  badge.textContent = totalCount;

  if (cart.length === 0) {
    container.innerHTML = `
      <div class="text-center py-5 text-muted">
        <i class="bi bi-cart-x fs-1 text-muted d-block mb-2"></i>
        Your cart is empty.<br>
        <small>Click any product on the left to add items.</small>
      </div>
    `;
    btnCheckout.disabled = true;
    updateCartSummary();
    return;
  }

  btnCheckout.disabled = false;
  container.innerHTML = cart.map(item => {
    const p = item.product;
    const lineTotal = p.selling_price * item.quantity;

    return `
      <div class="cart-item-row">
        <div class="d-flex justify-content-between align-items-start mb-1">
          <div class="pe-2">
            <div class="fw-semibold text-dark small text-truncate" style="max-width: 170px;" title="${escapeHtml(p.name)}">
              ${escapeHtml(p.name)}
            </div>
            <small class="text-muted font-monospace">৳${p.selling_price.toFixed(2)} / ${p.unit}</small>
          </div>
          <div class="text-end">
            <div class="fw-bold font-monospace text-primary small">৳${lineTotal.toFixed(2)}</div>
            <button type="button" class="btn btn-link text-danger p-0 border-0" style="font-size: 0.75rem;" onclick="removeFromCart(${p.id})">
              <i class="bi bi-trash"></i>
            </button>
          </div>
        </div>

        <!-- Quantity Controls -->
        <div class="d-flex justify-content-between align-items-center mt-2">
          <small class="text-muted" style="font-size: 0.72rem;">Available: ${p.stock_quantity}</small>
          <div class="input-group input-group-sm" style="width: 105px;">
            <button class="btn btn-outline-secondary py-0 px-2 rounded-start-pill" type="button" onclick="updateCartQuantity(${p.id}, -1)">-</button>
            <input type="text" class="form-control text-center py-0 px-1 bg-white font-monospace" value="${item.quantity}" readonly>
            <button class="btn btn-outline-secondary py-0 px-2 rounded-end-pill" type="button" onclick="updateCartQuantity(${p.id}, 1)">+</button>
          </div>
        </div>
      </div>
    `;
  }).join('');

  updateCartSummary();
}

function getDiscountValue() {
  const v = parseFloat(document.getElementById('cartDiscountInput').value);
  return Number.isFinite(v) && v > 0 ? v : 0;
}

function updateCartSummary() {
  const subtotal = cart.reduce((sum, item) => sum + (item.product.selling_price * item.quantity), 0);
  const discountInput = getDiscountValue();
  const grandTotal = Math.max(0, subtotal - Math.min(discountInput, subtotal));

  document.getElementById('summarySubtotal').textContent = `৳${subtotal.toFixed(2)}`;
  document.getElementById('summaryGrandTotal').textContent = `৳${grandTotal.toFixed(2)}`;
}

// ================= CHECKOUT & TRANSACTION =================

async function handleCheckout() {
  if (cart.length === 0) {
    showToast('Cannot complete checkout: Cart is empty.', true);
    return;
  }

  const customerName = document.getElementById('cartCustomerName').value.trim() || 'Walk-in Customer';
  const discount = getDiscountValue();
  const subtotal = cart.reduce((sum, item) => sum + (item.product.selling_price * item.quantity), 0);
  if (parseFloat(document.getElementById('cartDiscountInput').value) < 0) {
    showToast('Discount cannot be negative.', true);
    return;
  }
  if (discount > subtotal) {
    showToast(`Discount (৳${discount.toFixed(2)}) cannot exceed the subtotal (৳${subtotal.toFixed(2)}).`, true);
    return;
  }
  const paymentMethod = document.querySelector('input[name="cartPaymentMethod"]:checked').value;

  const items = cart.map(item => ({
    product_id: item.product.id,
    quantity: item.quantity
  }));

  const btnCheckout = document.getElementById('btnCheckout');
  btnCheckout.disabled = true;
  btnCheckout.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span> Processing Transaction...';

  try {
    const res = await API.post('/api/sales', {
      customer_name: customerName,
      discount,
      payment_method: paymentMethod,
      items
    });

    if (res.success && res.sale) {
      showToast('Sale completed successfully! Inventory updated.', false);

      // Render Receipt
      renderReceiptModal(res.sale);

      // Reset cart
      cart = [];
      document.getElementById('cartDiscountInput').value = '0';
      document.getElementById('cartCustomerName').value = 'Walk-in Customer';
      renderCart();

      // Refresh catalog in background so updated stock levels reflect immediately
      await loadCatalog();
    } else {
      showToast(res.error || 'Failed to complete sale.', true);
    }
  } catch (err) {
    showToast(err.message || 'Transaction failed. Database rolled back safely.', true);
  } finally {
    btnCheckout.disabled = false;
    btnCheckout.disabled = cart.length === 0;
    btnCheckout.innerHTML = '<i class="bi bi-bag-check fs-5"></i> Complete Sale & Print Bill';
  }
}

function renderReceiptModal(sale) {
  const shop = API.getShop() || {};
  const user = API.getUser() || {};

  document.getElementById('rcptShopName').textContent = shop.name || 'Pulse Mart';
  document.getElementById('rcptShopAddress').textContent = shop.address || 'Dhaka, Bangladesh';
  document.getElementById('rcptShopPhone').textContent = `Tel: ${shop.phone || '+8801700000000'}`;

  document.getElementById('rcptInvoiceNumber').textContent = sale.invoice_number;
  document.getElementById('rcptDate').textContent = API.formatDateTime(sale.created_at || new Date());
  // Past receipts must show who actually rang the sale, not whoever is logged in now
  document.getElementById('rcptCashier').textContent = sale.cashier_name || user.name || 'Cashier';
  document.getElementById('rcptCustomer').textContent = sale.customer_name || 'Walk-in Customer';

  const tbody = document.getElementById('rcptItemsBody');
  tbody.innerHTML = (sale.items || []).map(it => `
    <tr>
      <td class="text-start py-1">${escapeHtml(it.product_name)}</td>
      <td class="text-center py-1 font-monospace">${it.quantity}</td>
      <td class="text-end py-1 font-monospace">৳${it.unit_price.toFixed(2)}</td>
      <td class="text-end py-1 font-monospace">৳${it.total_price.toFixed(2)}</td>
    </tr>
  `).join('');

  document.getElementById('rcptSubtotal').textContent = `৳${sale.subtotal.toFixed(2)}`;
  document.getElementById('rcptDiscount').textContent = `-৳${(sale.discount || 0).toFixed(2)}`;
  document.getElementById('rcptGrandTotal').textContent = `৳${sale.total_amount.toFixed(2)}`;
  document.getElementById('rcptPaymentMethod').textContent = sale.payment_method;

  receiptModalInstance.show();
}

// ================= SALES HISTORY =================

let allHistorySales = [];

async function openSalesHistory() {
  const tbody = document.getElementById('historyTableBody');
  tbody.innerHTML = `
    <tr>
      <td colspan="8" class="text-center py-4 text-muted">
        <div class="spinner-border spinner-border-sm text-primary me-2"></div>
        Loading transaction records from database...
      </td>
    </tr>
  `;

  historyModalInstance.show();

  try {
    const res = await API.get('/api/sales');
    if (res.success) {
      allHistorySales = res.sales || [];
      renderHistoryTable(allHistorySales);
    }
  } catch (err) {
    tbody.innerHTML = `
      <tr>
        <td colspan="8" class="text-center py-4 text-danger">
          <i class="bi bi-exclamation-circle me-1"></i> Failed to load sales history: ${escapeHtml(err.message)}
        </td>
      </tr>
    `;
  }
}

function renderHistoryTable(sales) {
  const tbody = document.getElementById('historyTableBody');

  if (sales.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="8" class="text-center py-5 text-muted">
          No transactions recorded yet. Complete a sale on the terminal to see history.
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = sales.map(s => `
    <tr>
      <td class="font-monospace fw-semibold text-primary">${escapeHtml(s.invoice_number)}</td>
      <td class="small text-muted">${API.formatDateTime(s.created_at)}</td>
      <td class="fw-semibold text-dark">${escapeHtml(s.customer_name || 'Walk-in Customer')}</td>
      <td class="small text-muted">${escapeHtml(s.cashier_name || 'Owner')}</td>
      <td class="text-center">
        <span class="badge badge-creamy">${s.total_units_sold || s.total_items || 0} units</span>
      </td>
      <td class="text-center">
        <span class="badge badge-mocha text-uppercase">${escapeHtml(s.payment_method)}</span>
      </td>
      <td class="text-end font-monospace fw-bold text-dark">৳${s.total_amount.toFixed(2)}</td>
      <td class="text-center">
        <button class="btn btn-sm btn-outline-primary rounded-pill px-3" onclick="viewPastReceipt(${s.id})">
          <i class="bi bi-receipt me-1"></i> Receipt
        </button>
      </td>
    </tr>
  `).join('');
}

function filterHistoryTable() {
  const search = document.getElementById('historySearchInput').value.trim().toLowerCase();
  const filtered = allHistorySales.filter(s =>
    String(s.invoice_number || '').toLowerCase().includes(search) ||
    String(s.customer_name || '').toLowerCase().includes(search)
  );
  renderHistoryTable(filtered);
}

async function viewPastReceipt(saleId) {
  try {
    const res = await API.get(`/api/sales/${saleId}`);
    if (res.success && res.sale) {
      historyModalInstance.hide();
      renderReceiptModal(res.sale);
    }
  } catch (err) {
    showToast('Failed to load past receipt details.', true);
  }
}

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str).replace(/[&<>'"]/g, tag => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    "'": '&#39;',
    '"': '&quot;'
  }[tag] || tag));
}

// Executive Analytics & Inventory Planning Controller (Member 3: Md Ebrahim Hossen)

let trendChartInstance = null;
let categoryChartInstance = null;
let ordersChartInstance = null;

// Chart theme: validated categorical palette (fixed order, never cycled) + ink/paper tokens
const RP_CHART = {
  ink: '#1b1830',
  inkSoft: '#4a4660',
  grid: '#eee8dc',
  surface: '#ffffff',
  revenue: '#6a4ce2',
  orders: '#00b894',
  categorical: ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'],
  fontBody: "'DM Sans', system-ui, sans-serif",
  fontMono: "'JetBrains Mono', ui-monospace, monospace"
};

const RP_TOOLTIP = {
  backgroundColor: RP_CHART.ink,
  titleFont: { family: RP_CHART.fontBody, size: 12, weight: '700' },
  bodyFont: { family: RP_CHART.fontMono, size: 11 },
  padding: 10,
  cornerRadius: 10,
  displayColors: true,
  boxPadding: 4
};
let currentTrendDays = 7;
let toastInstance = null;

document.addEventListener('DOMContentLoaded', async () => {
  // 1. Verify Authentication
  const token = API.getToken();
  if (!token) {
    window.location.href = '/login.html';
    return;
  }

  // RBAC Permission Guard (Task T-2.5 - Nazrin): Cashiers cannot access Executive Dashboard
  if (API.isCashier()) {
    alert('Access Forbidden: Executive Analytics Dashboard is reserved for store owners. Redirecting to Point of Sale.');
    window.location.href = '/sales.html';
    return;
  }

  // 2. Initialize Toasts
  const toastEl = document.getElementById('liveToast');
  if (toastEl) toastInstance = new bootstrap.Toast(toastEl, { delay: 3500 });

  // 3. Populate User & Shop Profiles
  loadUserProfile();

  // 4. Setup Event Listeners
  setupEventListeners();

  // 5. Initial Data Load
  await refreshDashboard();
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

  // Logout handler
  document.getElementById('btnLogout').addEventListener('click', (e) => {
    e.preventDefault();
    if (confirm('Are you sure you want to sign out?')) {
      API.clearSession();
      window.location.href = '/login.html';
    }
  });
}

function setupEventListeners() {
  document.getElementById('btnRefreshDashboard').addEventListener('click', () => {
    refreshDashboard();
    showToast('Analytics refreshed from database.');
  });

  document.getElementById('btnExportCsv').addEventListener('click', handleExportCsv);

  // AI assistant confirmed a stock change / deletion -> KPIs, alerts and ledger are stale
  document.addEventListener('rp:inventory-changed', refreshDashboard);
}

function setChartDays(days) {
  currentTrendDays = days;
  document.getElementById('btnDays7').classList.toggle('active', days === 7);
  document.getElementById('btnDays30').classList.toggle('active', days === 30);
  loadSalesTrend(days);
}

async function refreshDashboard() {
  await Promise.all([
    loadKPIs(),
    loadSalesTrend(currentTrendDays),
    loadCategoryChart(),
    loadTopProducts(),
    loadLowStockAlerts(),
    loadAuditLogs()
  ]);
}

// ================= 1. KPI STATS =================

async function loadKPIs() {
  try {
    const res = await API.get('/api/dashboard/stats');
    if (res.success && res.stats) {
      const s = res.stats;
      document.getElementById('kpiTodayRev').textContent = `৳${(s.today_revenue || 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}`;
      document.getElementById('kpiTodayOrders').textContent = `${s.today_orders || 0} completed orders today`;
      document.getElementById('kpiTotalUnits').textContent = (s.total_units || 0).toLocaleString();
      document.getElementById('kpiProductCount').textContent = `Across ${s.total_products || 0} active catalog items`;
      document.getElementById('kpiRetailVal').textContent = `৳${(s.retail_valuation || 0).toLocaleString()}`;
      document.getElementById('kpiProfitEst').textContent = `Potential Profit: ৳${(s.potential_profit || 0).toLocaleString()}`;
      document.getElementById('kpiAlertCount').textContent = s.total_alerts || 0;
      document.getElementById('kpiAlertDetail').textContent = `${s.low_stock_count || 0} low stock • ${s.out_of_stock_count || 0} out of stock`;
    }
  } catch (err) {
    console.error('Failed to load dashboard KPIs:', err);
  }
}

// ================= 2. SALES TREND (LINE CHART) =================

async function loadSalesTrend(days = 7) {
  try {
    const res = await API.get(`/api/dashboard/sales-trend?days=${days}`);
    if (res.success && res.trend) {
      const t = res.trend;
      renderTrendChart(t.labels, t.revenue, t.orders);

      const totalRevenue = t.revenue.reduce((sum, v) => sum + (Number(v) || 0), 0);
      const totalOrders = t.orders.reduce((sum, v) => sum + (Number(v) || 0), 0);
      document.getElementById('trendChartBadge').textContent =
        `${days} days · BDT ${totalRevenue.toLocaleString(undefined, { maximumFractionDigits: 2 })} · ${totalOrders} order${totalOrders === 1 ? '' : 's'}`;
      setTrendEmptyState(totalOrders === 0, days);
    }
  } catch (err) {
    console.error('Failed to load sales trend:', err);
    setTrendEmptyState(true, days, err.message || 'Could not load the sales trend.');
  }
}

// A flat zero line looks like a broken chart; say plainly when there is nothing to plot
function setTrendEmptyState(isEmpty, days, errorMessage = null) {
  const box = document.getElementById('trendEmptyState');
  if (!box) return;
  box.hidden = !isEmpty;
  box.classList.toggle('is-error', Boolean(errorMessage));
  document.getElementById('trendEmptyTitle').textContent = errorMessage
    ? 'Sales trend unavailable'
    : `No sales in the last ${days} days`;
  document.getElementById('trendEmptyText').textContent = errorMessage
    || 'Completed sales from the POS or the AI assistant will appear here.';
}

function renderTrendChart(labels, revenue, orders) {
  // Two single-axis charts (revenue, orders) instead of one dual-axis chart:
  // each measure keeps its own honest scale.
  if (trendChartInstance) trendChartInstance.destroy();
  if (ordersChartInstance) ordersChartInstance.destroy();

  const ctx = document.getElementById('salesTrendChart').getContext('2d');
  const gradient = ctx.createLinearGradient(0, 0, 0, 190);
  gradient.addColorStop(0, 'rgba(106, 76, 226, 0.30)');
  gradient.addColorStop(1, 'rgba(106, 76, 226, 0.02)');

  const xAxis = {
    grid: { display: false },
    border: { color: RP_CHART.ink, width: 2 },
    ticks: { font: { family: RP_CHART.fontBody, size: 11, weight: '600' }, color: RP_CHART.inkSoft, maxRotation: 0, autoSkipPadding: 12 }
  };

  trendChartInstance = new Chart(ctx, {
    type: 'line',
    data: {
      labels,
      datasets: [{
        label: 'Revenue',
        data: revenue,
        borderColor: RP_CHART.revenue,
        backgroundColor: gradient,
        fill: true,
        tension: 0.35,
        borderWidth: 2,
        pointRadius: 4,
        pointHoverRadius: 7,
        pointBackgroundColor: RP_CHART.revenue,
        pointBorderColor: RP_CHART.surface,
        pointBorderWidth: 2
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 900, easing: 'easeOutQuart' },
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: { ...RP_TOOLTIP, callbacks: { label: c => ` Revenue: ৳${Number(c.parsed.y).toFixed(2)}` } }
      },
      scales: {
        x: { ...xAxis, ticks: { ...xAxis.ticks, display: false } },
        y: {
          beginAtZero: true,
          grid: { color: RP_CHART.grid },
          border: { display: false },
          ticks: { callback: v => '৳' + v, font: { family: RP_CHART.fontMono, size: 10 }, color: RP_CHART.inkSoft, maxTicksLimit: 5 }
        }
      }
    }
  });

  const octx = document.getElementById('ordersTrendChart').getContext('2d');
  ordersChartInstance = new Chart(octx, {
    type: 'bar',
    data: {
      labels,
      datasets: [{
        label: 'Orders',
        data: orders,
        backgroundColor: RP_CHART.orders,
        hoverBackgroundColor: '#00a888',
        borderRadius: { topLeft: 4, topRight: 4 },
        borderSkipped: 'bottom',
        maxBarThickness: 22,
        categoryPercentage: 0.8
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 900, easing: 'easeOutBack', delay: ctx2 => ctx2.dataIndex * 40 },
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: { ...RP_TOOLTIP, callbacks: { label: c => ` Orders: ${c.parsed.y}` } }
      },
      scales: {
        x: xAxis,
        y: {
          beginAtZero: true,
          grid: { color: RP_CHART.grid },
          border: { display: false },
          ticks: { precision: 0, font: { family: RP_CHART.fontMono, size: 10 }, color: RP_CHART.inkSoft, maxTicksLimit: 3 }
        }
      }
    }
  });
}

// ================= 3. CATEGORY DISTRIBUTION (DOUGHNUT) =================

async function loadCategoryChart() {
  try {
    const res = await API.get('/api/dashboard/category-distribution');
    if (res.success && res.categories) {
      renderCategoryChart(res.categories);
    }
  } catch (err) {
    console.error('Failed to load categories chart:', err);
  }
}

function renderCategoryChart(categories) {
  const ctx = document.getElementById('categoryChart').getContext('2d');

  if (categoryChartInstance) {
    categoryChartInstance.destroy();
  }

  const labels = categories.map(c => c.category);
  const data = categories.map(c => c.total_units);

  // Categorical slots in fixed order; >8 categories fold into "Other"
  if (labels.length > 8) {
    const otherTotal = data.slice(7).reduce((sum, v) => sum + v, 0);
    labels.splice(7, labels.length - 7, 'Other');
    data.splice(7, data.length - 7, otherTotal);
  }
  const colors = RP_CHART.categorical.slice(0, labels.length);

  categoryChartInstance = new Chart(ctx, {
    type: 'doughnut',
    data: {
      labels,
      datasets: [{
        data,
        backgroundColor: colors,
        borderWidth: 2,
        borderColor: RP_CHART.surface,
        hoverOffset: 10,
        hoverBorderColor: RP_CHART.ink,
        hoverBorderWidth: 2
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: '62%',
      animation: { animateRotate: true, animateScale: true, duration: 1100, easing: 'easeOutBack' },
      plugins: {
        legend: {
          position: 'bottom',
          labels: {
            boxWidth: 12,
            boxHeight: 12,
            useBorderRadius: true,
            borderRadius: 3,
            color: RP_CHART.ink,
            font: { family: RP_CHART.fontBody, size: 12, weight: '600' },
            padding: 12,
            generateLabels: chart => {
              const ds = chart.data.datasets[0];
              return chart.data.labels.map((label, i) => ({
                text: `${label}  ${ds.data[i]}`,
                fillStyle: ds.backgroundColor[i],
                strokeStyle: ds.backgroundColor[i],
                fontColor: RP_CHART.ink,
                lineWidth: 0,
                hidden: !chart.getDataVisibility(i),
                index: i
              }));
            }
          }
        },
        tooltip: { ...RP_TOOLTIP, callbacks: { label: c => ` ${c.label}: ${c.parsed} units` } }
      }
    }
  });
}

// ================= 4. TOP PRODUCTS =================

async function loadTopProducts() {
  const tbody = document.getElementById('topProductsTableBody');
  try {
    const res = await API.get('/api/dashboard/top-products?limit=5');
    if (res.success) {
      const prods = res.topProducts || [];
      if (prods.length === 0) {
        tbody.innerHTML = `
          <tr>
            <td colspan="4" class="text-center py-4 text-muted">
              No sales recorded yet. Completed sales will populate this leaderboard.
            </td>
          </tr>
        `;
        return;
      }

      tbody.innerHTML = prods.map((p, idx) => `
        <tr>
          <td>
            <div class="d-flex align-items-center gap-2">
              <span class="badge ${idx === 0 ? 'badge-mocha' : 'badge-creamy'} rounded-circle" style="width: 26px; height: 26px; display: inline-flex; align-items: center; justify-content: center;">
                ${idx + 1}
              </span>
              <div>
                <div class="fw-semibold text-dark small">${escapeHtml(p.name)}</div>
                <small class="text-muted font-monospace">${escapeHtml(p.sku)}</small>
              </div>
            </div>
          </td>
          <td><span class="badge badge-creamy small">${escapeHtml(p.category)}</span></td>
          <td class="text-center fw-bold font-monospace text-primary">${p.units_sold}</td>
          <td class="text-end fw-bold font-monospace">৳${p.total_sales_amount.toFixed(2)}</td>
        </tr>
      `).join('');
    }
  } catch (err) {
    console.error('Failed to load top products:', err);
  }
}

// ================= 5. LOW STOCK ALERTS & REORDER ADVICE (FR 16) =================

async function loadLowStockAlerts() {
  const tbody = document.getElementById('alertsTableBody');
  try {
    const res = await API.get('/api/dashboard/low-stock-alerts');
    if (res.success) {
      const alerts = res.alerts || [];
      if (alerts.length === 0) {
        tbody.innerHTML = `
          <tr>
            <td colspan="5" class="text-center py-4 text-success">
              <i class="bi bi-check-circle me-1"></i> All products are currently above their minimum safety thresholds!
            </td>
          </tr>
        `;
        return;
      }

      tbody.innerHTML = alerts.map(p => {
        const isCritical = p.stock_quantity <= 0;
        const badge = isCritical
          ? `<span class="badge badge-stock badge-out-of-stock">OUT OF STOCK (0)</span>`
          : `<span class="badge badge-stock badge-low-stock">${p.stock_quantity} ${p.unit}</span>`;

        return `
          <tr>
            <td>
              <div class="fw-semibold text-dark small">${escapeHtml(p.name)}</div>
              <small class="text-muted font-monospace">${escapeHtml(p.sku)}</small>
            </td>
            <td class="text-center">${badge}</td>
            <td class="text-center small text-muted font-monospace">${p.min_stock_threshold} ${p.unit}</td>
            <td class="text-center font-monospace text-danger fw-bold">-${p.deficit}</td>
            <td class="text-end">
              <span class="badge badge-mocha font-monospace">
                +${p.suggested_reorder_qty} ${p.unit}
              </span>
              <div class="small text-muted" style="font-size: 0.72rem;">Est: ৳${p.estimated_reorder_cost.toFixed(0)}</div>
            </td>
          </tr>
        `;
      }).join('');
    }
  } catch (err) {
    console.error('Failed to load low stock alerts:', err);
  }
}

// ================= 6. AUDIT LOGS (FR 14) =================

async function loadAuditLogs() {
  const tbody = document.getElementById('auditLogsTableBody');
  try {
    const res = await API.get('/api/dashboard/audit-logs?limit=15');
    if (res.success) {
      const logs = res.logs || [];
      if (logs.length === 0) {
        tbody.innerHTML = `
          <tr>
            <td colspan="7" class="text-center py-4 text-muted">No audit movements recorded.</td>
          </tr>
        `;
        return;
      }

      tbody.innerHTML = logs.map(l => {
        let actionBadge = '';
        if (l.change_type === 'SALE') {
          actionBadge = '<span class="badge badge-stock badge-out-of-stock">SALE</span>';
        } else if (l.change_type === 'RESTOCK' || l.change_type === 'INITIAL') {
          actionBadge = '<span class="badge badge-stock badge-in-stock">RESTOCK</span>';
        } else {
          actionBadge = '<span class="badge badge-stock badge-low-stock">ADJUST</span>';
        }

        const qtyDisplay = l.quantity_change > 0 ? `+${l.quantity_change}` : `${l.quantity_change}`;
        const qtyColor = l.quantity_change > 0 ? 'text-success' : 'text-danger';

        return `
          <tr>
            <td class="text-muted font-monospace small">${API.formatDateTime(l.created_at)}</td>
            <td>
              <div class="fw-semibold text-dark">${escapeHtml(l.product_name)}</div>
              <small class="text-muted font-monospace">${escapeHtml(l.product_sku)}</small>
            </td>
            <td class="text-center">${actionBadge}</td>
            <td class="text-center font-monospace fw-bold ${qtyColor}">${qtyDisplay} ${l.unit || 'pcs'}</td>
            <td class="text-center font-monospace small text-muted">${l.previous_stock} &rarr; ${l.new_stock}</td>
            <td class="text-muted">${escapeHtml(l.reason || 'General inventory update')}</td>
            <td class="small text-muted">${escapeHtml(l.user_name || 'System')}</td>
          </tr>
        `;
      }).join('');
    }
  } catch (err) {
    console.error('Failed to load audit logs:', err);
  }
}

// ================= 7. EXPORT CSV (FR 17) =================

async function handleExportCsv() {
  const token = API.getToken();
  try {
    showToast('Generating CSV business report...');
    const response = await fetch('/api/dashboard/export-report', {
      headers: {
        'Authorization': `Bearer ${token}`
      }
    });

    if (!response.ok) throw new Error('Failed to generate export file.');

    const blob = await response.blob();
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `RetailPulse_Report_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.URL.revokeObjectURL(url);
    showToast('Report downloaded successfully!');
  } catch (err) {
    showToast('Failed to export CSV report: ' + err.message, true);
  }
}

function escapeHtml(str) {
  if (!str) return '';
  return str.replace(/[&<>'"]/g, tag => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    "'": '&#39;',
    '"': '&quot;'
  }[tag] || tag));
}

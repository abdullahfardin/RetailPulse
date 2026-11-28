// API Client with automatic JWT handling
const API = {
  getToken() {
    return localStorage.getItem('rp_token');
  },

  setToken(token) {
    localStorage.setItem('rp_token', token);
  },

  getUser() {
    try {
      const u = localStorage.getItem('rp_user');
      return u ? JSON.parse(u) : null;
    } catch (e) {
      return null;
    }
  },

  setUser(user) {
    localStorage.setItem('rp_user', JSON.stringify(user));
  },

  getShop() {
    try {
      const s = localStorage.getItem('rp_shop');
      return s ? JSON.parse(s) : null;
    } catch (e) {
      return null;
    }
  },

  /**
   * SQLite CURRENT_TIMESTAMP is UTC but has no zone marker ("2026-11-27 18:59:21").
   * `new Date()` would read it as local time and shift it by the UTC offset (6h in Dhaka).
   */
  parseDate(value) {
    if (!value) return new Date(NaN);
    if (value instanceof Date) return value;
    const s = String(value);
    if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s)) {
      return new Date(s.replace(' ', 'T') + 'Z');
    }
    return new Date(s);
  },

  formatDateTime(value) {
    const d = this.parseDate(value);
    return isNaN(d) ? '-' : d.toLocaleString();
  },

  setShop(shop) {
    localStorage.setItem('rp_shop', JSON.stringify(shop));
  },

  getRole() {
    const u = this.getUser();
    return u && u.role ? u.role.toLowerCase() : 'owner';
  },

  isOwner() {
    const role = this.getRole();
    return role === 'owner' || role === 'admin';
  },

  isCashier() {
    return this.getRole() === 'cashier';
  },

  clearSession() {
    localStorage.removeItem('rp_token');
    localStorage.removeItem('rp_user');
    localStorage.removeItem('rp_shop');
  },

  async request(endpoint, options = {}) {
    const token = this.getToken();
    const headers = {
      'Content-Type': 'application/json',
      ...options.headers
    };

    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    try {
      const response = await fetch(endpoint, {
        ...options,
        headers
      });

      // Not every response is JSON (proxies, crashes, HTML error pages)
      const raw = await response.text();
      let data = {};
      if (raw) {
        try {
          data = JSON.parse(raw);
        } catch (e) {
          data = { success: false, error: `Unexpected server response (HTTP ${response.status}).` };
        }
      }

      // Missing token (401) or expired/invalid token (403 from authenticateToken) -> back to login.
      // A 403 from role checks ("Access forbidden") must NOT log the user out.
      const sessionExpired = response.status === 401 ||
        (response.status === 403 && /invalid or expired authentication token/i.test(data.error || ''));
      if (sessionExpired && !window.location.pathname.endsWith('login.html')) {
        this.clearSession();
        window.location.href = '/login.html';
      }

      if (!response.ok) {
        throw new Error(data.error || `HTTP ${response.status}: Server request failed`);
      }

      return data;
    } catch (error) {
      console.error(`API Error on [${options.method || 'GET'} ${endpoint}]:`, error);
      throw error;
    }
  },

  get(endpoint) {
    return this.request(endpoint, { method: 'GET' });
  },

  post(endpoint, body) {
    return this.request(endpoint, {
      method: 'POST',
      body: JSON.stringify(body)
    });
  },

  put(endpoint, body) {
    return this.request(endpoint, {
      method: 'PUT',
      body: JSON.stringify(body)
    });
  },

  delete(endpoint) {
    return this.request(endpoint, { method: 'DELETE' });
  }
};

// Cashiers cannot open the owner dashboard, so don't show them a tab that only redirects
document.addEventListener('DOMContentLoaded', () => {
  if (!API.getToken() || !API.isCashier()) return;
  document.querySelectorAll('.navbar-rp a[href="/dashboard.html"]').forEach(link => {
    const item = link.closest('.nav-item') || link;
    item.hidden = true;
  });
});

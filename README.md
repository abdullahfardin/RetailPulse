# RetailPulse: Agentic AI-Powered Retail Sales, Demand Forecasting and Inventory Planning System

RetailPulse is an intelligent retail management system designed for small retail businesses (grocery shops, departmental stores, pharmacies). It streamlines daily sales operations, maintains stock levels in real time, provides demand forecasting, and supports natural-language store assistance.

---

## Capstone Project Team (Daffodil International University)

| Member | Student ID | Primary Technical Responsibility |
| :--- | :--- | :--- |
| **Abdullah Al Junaed Akond** *(Lead)* | 232-35-694 | **Authentication & Product/Inventory Management Engine (FR 7 & FR 8)** |
| **Nazrin Sultana Omi** | 232-35-691 | **Sales & Billing Transaction Engine (Point of Sale) (FR 9 & FR 10)** |
| **Md Ebrahim Hossen** | 232-35-711 | **Inventory Planning, Real-Time Dashboard & Analytics (FR 16 & FR 17)** |

---

## Implemented in this Milestone: Abdullah Al Junaed Akond (Member 1)

### 1. Compulsory Requirement: Authentication & Shop Profile Module (FR 7)
- **User Registration (`POST /api/auth/register`):**
  - Input validation (name, email format regex, password $\ge 6$ chars, shop name).
  - Duplicate email collision detection (409 Conflict).
  - Secure password hashing using `bcryptjs` (salt rounds: 10, zero hardcoded credentials).
  - Automatic creation of the tenant shop profile.
- **Login Functionality (`POST /api/auth/login`):**
  - Validates credentials using `bcrypt.compare`.
  - Generates JSON Web Token (`JWT`) carrying user & shop identity.
- **Security Middleware & Shop Isolation:**
  - `authenticateToken` middleware verifies bearer token.
  - Multi-tenant data isolation: all inventory queries strictly scoped to `shop_id`.
- **Live Demo Credentials:**
  - **Email:** `owner@retailpulse.com`
  - **Password:** `password123`
  - *(A 1-click "Quick Fill" button is integrated on the login screen for quick assessor evaluation).*

### 2. Core Functional Requirement 1: Product & Inventory Management (FR 8) - Abdullah Al Junaed Akond
- **Relational Database Schema (Neon Postgres, `db/schema.sql`):**
  - `shops`, `users`, `products`, `inventory_logs`, `sales`, `sale_items`.
- **Product REST APIs:**
  - `GET /api/products`: Retrieve all products with real-time search, category filter, and stock-status filter.
  - `GET /api/products/:id`: Retrieve single product details.
  - `POST /api/products`: Add product with validation, automatic/custom SKU check.
  - `PUT /api/products/:id`: Update existing product details.
  - `DELETE /api/products/:id`: Remove product from catalog.
  - `POST /api/products/:id/adjust-stock`: Manual restock intake or damage deduction with full audit trail in `inventory_logs`.
  - `GET /api/products/stats`: Real-time inventory metrics (total products, total stock units, cost value, retail value, low-stock count, out-of-stock count).
  - `GET /api/products/categories`: Dynamic list of unique categories.
- **Responsive User Interface:**
  - Modern dashboard layout using Bootstrap 5 and custom CSS.
  - Summary stat cards with live updates.
  - Product catalog table with colored status badges (In Stock, Low Stock, Out of Stock).
  - Modals for Product Add/Edit and Stock Restock/Deduct.
  - Interactive toast notifications and input confirmation prompts.

---

## Implemented in this Milestone: Nazrin Sultana Omi (Member 2)

### 3. Core Functional Requirement 2: Sales & Billing Transaction Engine (FR 9, FR 10, FR 14)
- **Multi-Item Point of Sale (POS) API (`POST /api/sales`):**
  - Accepts cart items, customer name, payment method (`cash`, `card`, `bkash`/`mfs`), and discount.
  - Validates stock availability for every requested line item before starting database writes.
  - Prevents negative stock / overselling.
- **ACID Database Transactions & Rollback:**
  - Uses `BEGIN TRANSACTION;` ... `COMMIT;` blocks.
  - Inserts master transaction record into `sales` table with unique invoice numbering (`INV-XXXXXX-XXX`).
  - Itemizes every product into `sale_items`.
  - Atomically decrements product inventory in `products`.
  - Records an immutable change record in `inventory_logs` with change type `'SALE'`.
  - If any error occurs or stock is insufficient, triggers `ROLLBACK;` to guarantee zero data corruption.
- **Sales History & Receipt Breakdown (`GET /api/sales`, `GET /api/sales/:id`):**
  - Retrieves store transaction history with cashier details, total items sold, and payment summary.
  - Full receipt reconstruction with itemized pricing, subtotal, and discount.
- **Point of Sale (POS) Interface (`/sales.html`):**
  - Dual-pane layout: Product catalog grid with quick-search and category chips on the left; real-time reactive Cart on the right.
  - Real-time cart calculations (subtotal, live discount deduction, grand total).
  - Quantity increment/decrement buttons with available-stock limits.
  - Printable Digital Invoice modal with store header and thermal receipt print styling (`window.print()`).
  - Sales history modal to inspect and reprint past transaction receipts.

---

## Implemented in this Milestone: Md Ebrahim Hossen (Member 3)

### 4. Core Functional Requirement 3: Inventory Planning, Real-Time Dashboard & Analytics (FR 16 & FR 17)
- **Executive Analytics & KPI Endpoints (`GET /api/dashboard/stats`):**
  - Real-time SQL aggregations for today's revenue, order counts, wholesale cost vs retail valuation, and potential profit margins.
- **Visual Charting Endpoints (`GET /api/dashboard/sales-trend`, `GET /api/dashboard/category-distribution`):**
  - Daily sales timeline (last 7 and 30 days) feeding dual-axis Chart.js line charts (Revenue in BDT + Transaction Volume).
  - Product category breakdown feeding interactive Chart.js doughnut charts.
- **Top-Selling Products Leaderboard (`GET /api/dashboard/top-products`):**
  - SQL ranking query linking `products`, `sale_items`, and `sales` to surface the top 5 highest-velocity retail items.
- **Inventory Planning & Reorder Engine (FR 16 - `GET /api/dashboard/low-stock-alerts`):**
  - Automated threshold evaluation: flags products where `stock <= min_stock_threshold`.
  - Reorder calculation: calculates shortage deficit and suggests optimal reorder batch size factoring a safety stock buffer.
- **Audit Trail Ledger (FR 14 - `GET /api/dashboard/audit-logs`):**
  - Chronological movement history of all stock additions, deductions, sales, and corrections from `inventory_logs`.
- **Business Report Export (FR 17 - `GET /api/dashboard/export-report`):**
  - Generates downloadable CSV reports containing full store inventory, pricing, and stock health.
- **Interactive Dashboard Interface (`/dashboard.html`):**
  - Responsive executive overview equipped with Chart.js visualizations, top-seller leaderboard, reorder warning table, and audit trail ledger.

---

## Getting Started

### Prerequisites
- Node.js 20 or higher, npm
- A Neon Postgres project (`npm i -g neon`, then `neon login`)

### Installation & Run
```bash
# 1. Clone repository
git clone https://github.com/abdullahfardin/RetailPulse.git
cd RetailPulse

# 2. Install dependencies
npm install

# 3. Configure environment (copy and fill in; never commit .env)
cp .env.example .env
neon env pull            # writes DATABASE_URL (pooled) and DATABASE_URL_UNPOOLED (direct)

# 4. Create tables + demo data, check the build, start
npm run db:migrate
npm run build
npm start
```
The server starts at `http://localhost:3000`. Demo login: `owner@retailpulse.com` / `password123`.

### Running Automated Verification Tests
Tests create throwaway shops and sales, so they run against a temporary Neon branch, never production:
```bash
neon branches create --name rp-test --parent production --expires-at 2030-01-01T00:00:00Z
TEST_DATABASE_URL="$(neon connection-string rp-test --pooled)" TEST_DATABASE_URL_UNPOOLED="$(neon connection-string rp-test)" npm test
```

### Deployment
The app runs on Vercel (Express zero-config, `src/server.js`). Production uses the Neon `production` branch and previews use `vercel-preview`; set `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, `JWT_SECRET`, `GEMINI_API_KEY` and `GEMINI_MODEL` in the Vercel project.

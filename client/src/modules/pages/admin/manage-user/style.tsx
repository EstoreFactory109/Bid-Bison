import styled from "styled-components";

export const AddUserWrapper = styled.div`
  .ant-upload-list-item-container .ant-tooltip {
    display: none !important;
  }
  .ant-transfer .ant-transfer-list-content-item-remove {
    color: #e5484d !important;
  }
`;

export const Wrapper = styled.div`
  /* ─────────────────────────────────────────────────────────────────
     Export icon button (search row)
  ───────────────────────────────────────────────────────────────── */
  .export-icon-btn {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 42px;
    height: 42px;
    border-radius: 8px;
    border: none;
    background: var(--color-primary);
    color: #fff;
    cursor: pointer;
    transition: opacity 0.15s ease, transform 0.15s ease;
  }
  .export-icon-btn:hover { opacity: 0.9; }
  .export-icon-btn:active { transform: translateY(1px); }
  .export-icon-btn:disabled { opacity: 0.6; cursor: not-allowed; }

  /* ─────────────────────────────────────────────────────────────────
     Filter row, "All types" / date range / SP-API / Ads-API
  ───────────────────────────────────────────────────────────────── */
  .manage-user-filter-row {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  /* Each control group (All types / date range / SP-API+Ads-API) sits on its own full-width row.
     flex-wrap so date inputs / dropdown buttons stack instead of overflowing on narrow screens. */
  .filter-row-line {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    width: 100%;
  }
  .filter-row-line > * {
    min-width: 0;
  }

  .filter-dd-wrap {
    position: relative;
    display: inline-block;
  }
  .filter-dd-wrap-flex {
    flex: 1;
    min-width: 0;
  }

  /* Glass effect — frosted, translucent, blurred backdrop */
  .filter-dd-btn,
  .filter-date-input {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 7px 12px;
    border-radius: 10px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    background: rgba(255, 255, 255, 0.06);
    backdrop-filter: blur(12px) saturate(160%);
    -webkit-backdrop-filter: blur(12px) saturate(160%);
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.18), inset 0 1px 0 rgba(255, 255, 255, 0.08);
    color: var(--color-text-secondary);
    font-size: 12.5px;
    font-weight: 500;
    white-space: nowrap;
    cursor: pointer;
    transition: border-color 0.15s ease, color 0.15s ease, background 0.15s ease, box-shadow 0.15s ease;
  }
  .filter-dd-btn:hover,
  .filter-date-input:hover {
    background: rgba(255, 255, 255, 0.10);
    border-color: rgba(255, 255, 255, 0.24);
    color: var(--color-text-primary);
  }
  .filter-dd-btn-flex {
    width: 100%;
    justify-content: space-between;
  }
  .filter-dd-caret {
    font-size: 10px;
    opacity: 0.7;
  }

  .filter-date-input {
    color: var(--color-text-primary);
    color-scheme: dark;
  }
  .filter-date-input-flex {
    flex: 1;
    min-width: 0;
  }
  .filter-date-input:focus {
    outline: none;
    border-color: var(--color-primary);
    box-shadow: 0 0 0 3px rgba(229, 72, 77, 0.18), inset 0 1px 0 rgba(255, 255, 255, 0.08);
  }

  body[data-theme="light"] & .filter-dd-btn,
  body[data-theme="light"] & .filter-date-input {
    border-color: rgba(17, 24, 39, 0.10);
    background: rgba(255, 255, 255, 0.55);
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.06), inset 0 1px 0 rgba(255, 255, 255, 0.7);
  }
  body[data-theme="light"] & .filter-dd-btn:hover,
  body[data-theme="light"] & .filter-date-input:hover {
    background: rgba(255, 255, 255, 0.78);
    border-color: rgba(17, 24, 39, 0.18);
  }
  .filter-date-sep {
    font-size: 12px;
    color: var(--color-text-muted);
  }

  .filter-clear-link {
    border: none;
    background: none;
    padding: 0;
    font-size: 12px;
    color: var(--color-primary);
    cursor: pointer;
    text-decoration: underline;
    white-space: nowrap;
  }

  .filter-showing-text {
    font-size: 12.5px;
    color: var(--color-text-muted);
  }

  /* ─────────────────────────────────────────────────────────────────
     Users by Country, donut chart card
  ───────────────────────────────────────────────────────────────── */
  .country-chart-title {
    color: var(--color-text-secondary);
    letter-spacing: 0.06em;
    text-transform: uppercase;
    font-size: 11px;
    font-weight: 700;
  }

  .country-total-badge {
    flex-shrink: 0;
    padding: 3px 10px;
    border-radius: 20px;
    border: 1px solid var(--color-border);
    background: var(--color-surface-raised);
    color: var(--color-text-secondary);
    font-size: 11.5px;
    font-weight: 600;
    white-space: nowrap;
  }

  .country-donut-wrap {
    position: relative;
    flex-shrink: 0;
    width: 260px;
    height: 260px;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .country-donut-center {
    position: absolute;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    font-size: 30px;
    font-weight: 700;
    color: var(--color-text-primary);
    pointer-events: none;
  }

  .country-legend-col {
    flex: 1;
    min-width: 0;
    min-height: 0;
    max-height: 260px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding-right: 4px;
  }
  .country-legend-col::-webkit-scrollbar {
    width: 5px;
  }
  .country-legend-col::-webkit-scrollbar-thumb {
    background: var(--color-border-strong);
    border-radius: 3px;
  }
  .country-legend-col::-webkit-scrollbar-track {
    background: transparent;
  }

  /* Shrink the donut in step with its ApexCharts "responsive" breakpoints
     (set in manage-user.tsx) so the panel actually takes up less width on
     smaller laptop/tablet screens instead of leaving dead space. */
  @media (max-width: 1200px) {
    .country-donut-wrap {
      width: 190px;
      height: 190px;
    }
    .country-donut-center {
      font-size: 22px;
    }
    .country-legend-col {
      max-height: 190px;
    }
  }
  @media (max-width: 480px) {
    .country-donut-wrap {
      width: 150px;
      height: 150px;
    }
    .country-donut-center {
      font-size: 18px;
    }
    .country-legend-col {
      max-height: 150px;
    }
  }

  /* Each country gets its own boxed row */
  .country-legend-row {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 12px;
    border-radius: 8px;
    border: 1px solid var(--color-border);
    background: var(--color-surface-raised);
  }
  .country-legend-dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    flex-shrink: 0;
  }
  .country-legend-code {
    flex: 1;
    min-width: 0;
    font-size: 14px;
    font-weight: 500;
    color: var(--color-text-secondary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .country-legend-count {
    flex-shrink: 0;
    font-size: 14px;
    font-weight: 700;
    color: var(--color-text-primary);
  }

  /* ─────────────────────────────────────────────────────────────────
     Stat pill grid (Total / Paid / Trial / Expired / Cancelled / Agency / Autopilot / ESF client)
  ───────────────────────────────────────────────────────────────── */
  .stat-pill-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 10px;
  }

  .stat-pill {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 10px 14px;
    border-radius: 10px;
    border: 1px solid var(--color-border);
    background: var(--color-surface-raised);
    cursor: pointer;
    transition: box-shadow 0.15s ease, border-color 0.15s ease, transform 0.15s ease;
    user-select: none;
  }
  .stat-pill:hover {
    transform: translateY(-1px);
  }
  .stat-pill-label {
    font-size: 12.5px;
    color: var(--color-text-secondary);
    font-weight: 500;
  }
  .stat-pill-value {
    font-size: 15px;
    font-weight: 700;
  }

  .stat-pill.total .stat-pill-value { color: var(--color-text-primary); }
  .stat-pill.total.stat-pill-active { border-color: var(--color-text-secondary); box-shadow: 0 0 0 2px var(--color-border-strong); }

  .stat-pill.active .stat-pill-value { color: #22c55e; }
  .stat-pill.active.stat-pill-active { border-color: #22c55e; box-shadow: 0 0 0 2px rgba(34, 197, 94, 0.25); }

  .stat-pill.trialing .stat-pill-value { color: #f59e0b; }
  .stat-pill.trialing.stat-pill-active { border-color: #f59e0b; box-shadow: 0 0 0 2px rgba(251, 191, 36, 0.30); }

  .stat-pill.expired .stat-pill-value { color: #9ca3af; }
  .stat-pill.expired.stat-pill-active { border-color: #9ca3af; box-shadow: 0 0 0 2px rgba(156, 163, 175, 0.30); }

  .stat-pill.canceling .stat-pill-value { color: var(--color-primary); }
  .stat-pill.canceling.stat-pill-active { border-color: var(--color-primary); box-shadow: 0 0 0 2px rgba(229, 72, 77, 0.25); }

  .stat-pill.agency .stat-pill-value { color: #6366f1; }
  .stat-pill.agency.stat-pill-active { border-color: #6366f1; box-shadow: 0 0 0 2px rgba(99, 102, 241, 0.25); }

  .stat-pill.autopilot .stat-pill-value { color: #15803d; }
  .stat-pill.autopilot.stat-pill-active { border-color: #16a34a; box-shadow: 0 0 0 2px rgba(22, 163, 74, 0.25); }

  .stat-pill.esf .stat-pill-value { color: #6d28d9; }
  .stat-pill.esf.stat-pill-active { border-color: #7c3aed; box-shadow: 0 0 0 2px rgba(124, 58, 237, 0.25); }

  body[data-theme="light"] & .filter-date-input {
    color-scheme: light;
  }

  /* ─────────────────────────────────────────────────────────────────
     Search input, theme-aware background, subtle red focus ring
  ───────────────────────────────────────────────────────────────── */
  .ant-input-affix-wrapper.manage-user-search,
  .manage-user-search.ant-input-affix-wrapper {
    display: flex;
    background: var(--color-surface-raised) !important;
    border: 1px solid var(--color-border) !important;
    border-radius: 8px !important;
    color: var(--color-text-primary) !important;
    transition: border-color 0.2s ease, box-shadow 0.2s ease;
  }
  .ant-input-affix-wrapper.manage-user-search:focus,
  .ant-input-affix-wrapper.manage-user-search.ant-input-affix-wrapper-focused {
    border-color: var(--color-primary) !important;
    box-shadow: 0 0 0 3px rgba(229, 72, 77, 0.12) !important;
  }
  .ant-input-affix-wrapper.manage-user-search input {
    background: transparent !important;
    color: var(--color-text-primary) !important;
  }
  .ant-input-affix-wrapper.manage-user-search input::placeholder {
    color: var(--color-text-muted) !important;
  }

  /* Reduce page left/right padding */
  #kt_content_container {
    padding-left: 8px !important;
    padding-right: 8px !important;
  }

  /* ─────────────────────────────────────────────────────────────────
     Page layout, card sizes to its content (table scrolls with the page)
  ───────────────────────────────────────────────────────────────── */
  .manage-user-card.card {
    display: flex;
    flex-direction: column;
  }

  .manage-user-card-body.card-body {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    padding-top: 0.75rem !important;
    padding-bottom: 0.5rem !important;
  }

  /* ─────────────────────────────────────────────────────────────────
     Main box, flex column so scroll-area expands and pagination
     sticks at the bottom
  ───────────────────────────────────────────────────────────────── */
  .manage-user-mainbox {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    position: relative;
  }

  /* ─────────────────────────────────────────────────────────────────
     Table container, no internal vertical scroll, only horizontal
     (via the Bootstrap .table-responsive class already on this div)
  ───────────────────────────────────────────────────────────────── */
  .manage-user-scroll-area {
    overflow-x: auto;
    overflow-y: visible;
    border-radius: 0.65rem;
    border: 1px solid var(--color-border);
    background: var(--color-surface);
  }

  /* The sideways scrollbar is the sticky one under the table (StickyHScroll); the box's own
     one sat at the very bottom of a long table. Touchpad / shift-wheel scrolling still works. */
  .manage-user-scroll-area {
    scrollbar-width: none;
  }
  .manage-user-scroll-area::-webkit-scrollbar {
    width: 6px;
    height: 0;
  }
  .manage-user-pagination-sticky .sticky-hscroll {
    margin-bottom: 4px;
  }
  .manage-user-pagination-sticky .sticky-hscroll::-webkit-scrollbar {
    height: 10px;
  }
  .manage-user-pagination-sticky .sticky-hscroll::-webkit-scrollbar-thumb {
    background: var(--color-border-strong);
    border-radius: 5px;
  }
  .manage-user-pagination-sticky .sticky-hscroll::-webkit-scrollbar-track {
    background: var(--color-surface-muted, transparent);
    border-radius: 5px;
  }

  /* Source / campaign in the Date column: one line, at most 230px, cut with an ellipsis. */
  .manage-user-table .source-line {
    max-width: 230px;
    margin-left: auto;
    margin-right: auto;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .manage-user-scroll-area::-webkit-scrollbar-thumb {
    background: var(--color-border-strong);
    border-radius: 3px;
  }
  .manage-user-scroll-area::-webkit-scrollbar-track {
    background: transparent;
  }

  /* ─────────────────────────────────────────────────────────────────
     Table
  ───────────────────────────────────────────────────────────────── */
  .manage-user-table {
    margin-bottom: 0 !important;
  }

  .manage-user-head-row th {
    background: var(--color-surface-raised) !important;
    color: var(--color-text-secondary) !important;
    white-space: nowrap;
    padding-top: 12px !important;
    padding-bottom: 12px !important;
    transition: color 0.2s ease, background-color 0.2s ease;
  }


  /* Tighter column padding */
  .manage-user-table th,
  .manage-user-table td {
    padding-left: 10px !important;
    padding-right: 10px !important;
  }

  /* Reports / Date — slightly closer together */
  .manage-user-table th.reports-col,
  .manage-user-table td.reports-col {
    padding-right: 4px !important;
  }
  .manage-user-table th.date-col,
  .manage-user-table td.date-col {
    padding-left: 4px !important;
  }
  .manage-user-table th.date-col {
    text-align: center;
  }

  /* Row defaults */
  .manage-user-row td {
    color: var(--color-text-primary);
    vertical-align: middle;
    white-space: nowrap;
  }
  .manage-user-row {
    transition: background-color 0.15s ease;
  }
  .manage-user-row:hover {
    background: var(--color-hover-bg) !important;
  }


  /* ─────────────────────────────────────────────────────────────────
     Sort controls
  ───────────────────────────────────────────────────────────────── */
  .sortable-col {
    cursor: pointer;
    user-select: none;
    white-space: nowrap;
  }
  .sortable-col:hover {
    color: var(--color-text-primary) !important;
  }

  /* Active sort column header */
  .sortable-col[data-active="true"] {
    color: var(--color-primary) !important;
  }

  .sort-indicator {
    margin-left: 5px;
    font-size: 11px;
    color: var(--color-text-muted);
    transition: color 0.15s ease;
  }
  .sortable-col[data-active="true"] .sort-indicator {
    color: var(--color-primary);
  }

  /* ─────────────────────────────────────────────────────────────────
     Plan status filter dropdown
  ───────────────────────────────────────────────────────────────── */
  .plan-filter-wrap {
    position: relative;
    display: inline-block;
  }

  .plan-filter-btn {
    border: none;
    background: transparent;
    color: var(--color-text-secondary);
    font-weight: 700;
    font-size: inherit;
    padding: 0;
    cursor: pointer;
    white-space: nowrap;
    line-height: inherit;
  }
  .plan-filter-btn:hover {
    color: var(--color-text-primary);
  }

  .plan-filter-dropdown {
    position: absolute;
    top: calc(100% + 8px);
    left: 0;
    min-width: 170px;
    background: var(--color-surface-raised);
    border: 1px solid var(--color-border);
    border-radius: 10px;
    padding: 6px;
    box-shadow: 0 12px 28px rgba(0, 0, 0, 0.18);
    z-index: 8;
    animation: planFilterIn 0.13s ease;
  }
  @keyframes planFilterIn {
    from {
      transform: translateY(-5px);
      opacity: 0;
    }
    to {
      transform: translateY(0);
      opacity: 1;
    }
  }

  .plan-filter-option {
    display: flex;
    width: 100%;
    border: none;
    background: transparent;
    justify-content: flex-start;
    align-items: center;
    padding: 7px 8px;
    border-radius: 7px;
    cursor: pointer;
    transition: background 0.12s ease;
  }
  .plan-filter-option:hover,
  .plan-filter-option.active {
    background: var(--color-hover-bg);
  }

  /* Connection filter button */
  .conn-filter-btn {
    display: inline-flex;
    align-items: center;
    gap: 2px;
  }
  .conn-filter-btn.conn-filter-active {
    color: #6366f1;
  }
  .conn-filter-btn.conn-filter-active .conn-filter-icon {
    opacity: 1;
    color: #6366f1;
  }
  .conn-filter-indicator {
    font-size: 10px;
    margin-left: 2px;
  }

  /* Icon-only connected/not-connected indicator (SPAPI / ADS / Card columns) */
  .conn-icon-skeleton {
    display: inline-block;
    width: 26px;
    height: 26px;
    border-radius: 50%;
    background: rgba(128, 128, 128, 0.15);
    animation: pulse 1.5s ease-in-out infinite;
  }

  /* Row Actions "…" menu (Edit / Delete) — right-aligned since it's the last column */
  .action-menu-wrap {
    position: relative;
    display: inline-block;
  }
  .action-menu-dropdown {
    left: auto;
    right: 0;
    min-width: 140px;
  }

  /* ─────────────────────────────────────────────────────────────────
     Sticky pagination bar
  ───────────────────────────────────────────────────────────────── */
  .manage-user-pagination-sticky {
    flex: 0 0 auto;
    position: sticky;
    bottom: 0;
    z-index: 5;
    padding: 8px 0 4px;
    background: linear-gradient(to top, var(--color-surface) 80%, transparent);
  }

  /* ─────────────────────────────────────────────────────────────────
     Light mode overrides, restore contrast lost by Bootstrap classes
  ───────────────────────────────────────────────────────────────── */
  body[data-theme="light"] & .manage-user-head-row th {
    color: #374151 !important;
    background: #f3f4f6 !important;
    border-bottom: 1px solid #e5e7eb !important;
  }
  body[data-theme="light"] & .manage-user-scroll-area {
    border-color: #e5e7eb;
    background: #ffffff;
  }
  body[data-theme="light"] & .manage-user-row td {
    color: #1f2937;
  }
  body[data-theme="light"] & .manage-user-row:hover {
    background: #f9fafb !important;
  }

  /*
   * Fix the # column's pseudo-elements which are hardcoded dark in
   * the global style.css (::after bg #1b1c22, ::before --bs-gray-900).
   * In light mode they must be overridden to readable light equivalents.
   */
  body[data-theme="light"] & .manage-user-mainbox .bdr-left-user::after {
    background-color: #eef0f5 !important; /* was hardcoded #1b1c22 */
  }
  body[data-theme="light"] & .manage-user-mainbox .bdr-left-user::before {
    background-color: var(--color-primary) !important; /* was --bs-gray-900 */
  }

  /* Row separator was 10px solid #15171c — fix for light mode */
  body[data-theme="light"] & .manage-user-mainbox .manage-user-table tr {
    border-bottom: 1px solid #e5e7eb !important;
    background-color: #ffffff;
  }
  body[data-theme="light"] & .plan-filter-dropdown {
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.10);
  }
  body[data-theme="light"] & .manage-user-pagination-sticky {
    background: linear-gradient(to top, #ffffff 80%, transparent);
  }

  /* ─────────────────────────────────────────────────────────────────
     Responsive, smaller screens
  ───────────────────────────────────────────────────────────────── */
  @media (max-width: 576px) {
    .manage-user-scroll-area {
      border-radius: 0.5rem;
    }
  }
`;

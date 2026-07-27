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
     Member stats chips in card header
  ───────────────────────────────────────────────────────────────── */
  .member-stats-row {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }

  .member-stat-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 13px;
    font-weight: 500;
    padding: 5px 14px 5px 10px;
    border-radius: 20px;
    letter-spacing: 0.02em;
    white-space: nowrap;
    border: 1px solid transparent;
    cursor: pointer;
    transition: transform 0.15s ease, box-shadow 0.15s ease, opacity 0.15s ease;
    user-select: none;
  }
  .member-stat-chip:hover {
    transform: translateY(-1px);
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.14);
    opacity: 0.92;
  }
  .member-stat-chip:active {
    transform: translateY(0);
    box-shadow: none;
  }

  .member-stat-chip .chip-dot {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    flex-shrink: 0;
  }

  /* Total */
  .member-stat-chip.total {
    background: var(--color-surface-raised);
    border-color: var(--color-border);
    color: var(--color-text-secondary);
  }
  .member-stat-chip.total .chip-dot { background: var(--color-text-muted); }
  .member-stat-chip.total.chip-active {
    background: var(--color-surface-raised);
    border-color: var(--color-text-secondary);
    box-shadow: 0 0 0 2px var(--color-border-strong);
  }

  /* Active */
  .member-stat-chip.active {
    background: rgba(18, 183, 106, 0.10);
    border-color: rgba(18, 183, 106, 0.25);
    color: #12b76a;
  }
  .member-stat-chip.active .chip-dot { background: #12b76a; }
  .member-stat-chip.active.chip-active {
    background: rgba(18, 183, 106, 0.18);
    border-color: #12b76a;
    box-shadow: 0 0 0 2px rgba(18, 183, 106, 0.25);
  }

  /* Trialing */
  .member-stat-chip.trialing {
    background: rgba(251, 191, 36, 0.15);
    border-color: rgba(251, 191, 36, 0.35);
    color: #f59e0b;
  }
  .member-stat-chip.trialing .chip-dot { background: #f59e0b; }
  .member-stat-chip.trialing.chip-active {
    background: rgba(251, 191, 36, 0.25);
    border-color: #f59e0b;
    box-shadow: 0 0 0 2px rgba(251, 191, 36, 0.30);
  }

  /* Agency */
  .member-stat-chip.agency {
    background: rgba(99, 102, 241, 0.10);
    border-color: rgba(99, 102, 241, 0.25);
    color: #6366f1;
  }
  .member-stat-chip.agency .chip-dot { background: #6366f1; }
  .member-stat-chip.agency.chip-active {
    background: rgba(99, 102, 241, 0.18);
    border-color: #6366f1;
    box-shadow: 0 0 0 2px rgba(99, 102, 241, 0.25);
  }

  /* Canceling */
  .member-stat-chip.canceling {
    background: rgba(229, 72, 77, 0.10);
    border-color: rgba(229, 72, 77, 0.25);
    color: var(--color-primary);
  }
  .member-stat-chip.canceling .chip-dot { background: var(--color-primary); }
  .member-stat-chip.canceling.chip-active {
    background: rgba(229, 72, 77, 0.18);
    border-color: var(--color-primary);
    box-shadow: 0 0 0 2px rgba(229, 72, 77, 0.25);
  }

  .member-stat-chip.expired {
    background: rgba(156, 163, 175, 0.12);
    border-color: rgba(156, 163, 175, 0.30);
    color: #9ca3af;
  }
  .member-stat-chip.expired .chip-dot { background: #9ca3af; }
  .member-stat-chip.expired.chip-active {
    background: rgba(156, 163, 175, 0.22);
    border-color: #9ca3af;
    box-shadow: 0 0 0 2px rgba(156, 163, 175, 0.30);
  }

  /* ─────────────────────────────────────────────────────────────────
     Search input — theme-aware background, subtle red focus ring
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
     Page layout — card fills the viewport column with flex
  ───────────────────────────────────────────────────────────────── */
  .manage-user-card.card {
    display: flex;
    flex-direction: column;
    min-height: calc(100vh - 200px);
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
     Main box — flex column so scroll-area expands and pagination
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
     Scrollable table container — the ONE scroll area on the page
  ───────────────────────────────────────────────────────────────── */
  .manage-user-scroll-area {
    flex: 1;
    min-height: 300px;
    max-height: calc(100vh - 290px);
    overflow: auto;
    border-radius: 0.65rem;
    border: 1px solid var(--color-border);
    background: var(--color-surface);
  }

  .manage-user-scroll-area::-webkit-scrollbar {
    width: 6px;
    height: 6px;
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

  /* Sticky header inside the scroll area */
  .manage-user-head-row th {
    position: sticky;
    top: 0;
    z-index: 4;
    background: var(--color-surface-raised) !important;
    color: var(--color-text-secondary) !important;
    white-space: nowrap;
    padding-top: 12px !important;
    padding-bottom: 12px !important;
    transition: color 0.2s ease, background-color 0.2s ease;
  }

  /* "#" index column — high-contrast in both themes */
  .manage-user-head-row th.index-col {
    color: var(--color-text-primary) !important;
    font-weight: 700;
  }

  /* Tighter column padding */
  .manage-user-table th,
  .manage-user-table td {
    padding-left: 10px !important;
    padding-right: 10px !important;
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
     Light mode overrides — restore contrast lost by Bootstrap classes
  ───────────────────────────────────────────────────────────────── */
  body[data-theme="light"] & .manage-user-head-row th {
    color: #374151 !important;
    background: #f3f4f6 !important;
    border-bottom: 1px solid #e5e7eb !important;
  }
  body[data-theme="light"] & .manage-user-head-row th.index-col {
    color: #111827 !important;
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
     Responsive — smaller screens
  ───────────────────────────────────────────────────────────────── */
  @media (max-width: 991px) {
    .manage-user-scroll-area {
      max-height: calc(100vh - 260px);
    }
    .manage-user-card.card {
      min-height: calc(100vh - 160px);
    }
  }
  @media (max-width: 576px) {
    .manage-user-scroll-area {
      max-height: calc(100vh - 230px);
      border-radius: 0.5rem;
    }
  }
`;

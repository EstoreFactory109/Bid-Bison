import styled from "styled-components";

export const AdListWrapper = styled.div`
  .ad-list-toolbar {
    margin-bottom: 12px;
  }

  .ant-input-affix-wrapper.ad-list-search,
  .ad-list-search.ant-input-affix-wrapper,
  .ant-input-affix-wrapper.manage-user-search.ad-list-search {
    display: flex;
    background: var(--color-surface-raised) !important;
    border: 1px solid var(--color-border) !important;
    border-radius: 8px !important;
    color: var(--color-text-primary) !important;
    transition: border-color 0.2s ease, box-shadow 0.2s ease;
  }
  .ant-input-affix-wrapper.ad-list-search:focus,
  .ant-input-affix-wrapper.ad-list-search.ant-input-affix-wrapper-focused {
    border-color: var(--color-primary) !important;
    box-shadow: 0 0 0 3px rgba(229, 72, 77, 0.12) !important;
  }
  .ant-input-affix-wrapper.ad-list-search input {
    background: transparent !important;
    color: var(--color-text-primary) !important;
  }
  .ant-input-affix-wrapper.ad-list-search input::placeholder {
    color: var(--color-text-muted) !important;
  }

  .ad-list-mainbox {
    display: flex;
    flex-direction: column;
    min-height: 0;
  }

  .ad-list-scroll-area {
    min-height: 220px;
    max-height: min(52vh, 480px);
    overflow: auto;
    border-radius: 0.65rem;
    border: 1px solid var(--color-border);
    background: var(--color-surface);
  }

  .ad-list-scroll-area::-webkit-scrollbar {
    width: 6px;
    height: 6px;
  }
  .ad-list-scroll-area::-webkit-scrollbar-thumb {
    background: var(--color-border-strong);
    border-radius: 3px;
  }
  .ad-list-scroll-area::-webkit-scrollbar-track {
    background: transparent;
  }

  .ad-list-table .ant-table {
    background: transparent;
  }

  .ad-list-table .ant-table-thead > tr > th {
    position: sticky;
    top: 0;
    z-index: 2;
    background: var(--color-surface-raised) !important;
    color: var(--color-text-secondary) !important;
    font-weight: 600;
  }

  .ad-list-table .ant-table-tbody > tr > td {
    color: var(--color-text-primary);
    border-color: var(--color-border) !important;
  }

  .ad-list-table .ant-table-tbody > tr:hover > td {
    background: var(--color-hover-bg) !important;
  }

  .ad-list-pagination-sticky {
    flex: 0 0 auto;
    padding-top: 10px;
    background: linear-gradient(to top, var(--color-surface) 80%, transparent);
  }

  body[data-theme="light"] & .ad-list-scroll-area {
    border-color: #e5e7eb;
    background: #ffffff;
  }
  body[data-theme="light"] & .ad-list-table .ant-table-thead > tr > th {
    color: #374151 !important;
    background: #f3f4f6 !important;
  }
  body[data-theme="light"] & .ad-list-table .ant-table-tbody > tr > td {
    color: #1f2937;
  }
  body[data-theme="light"] & .ad-list-pagination-sticky {
    background: linear-gradient(to top, #ffffff 80%, transparent);
  }
`;

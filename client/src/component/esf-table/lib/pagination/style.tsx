import styled from "styled-components";

const Wrapper = styled.div`
  width: 100%;

  .ant-pagination-item {
    color: var(--color-text-muted) !important;
    background-color: transparent;
    border: 1px solid transparent !important;
    &:hover {
      color: #E5484D !important;
      background-color: rgba(229, 72, 77, 0.08) !important;
      border-color: #E5484D !important;
    }
  }

  .ant-pagination-item-active {
    font-weight: 500;
    color: #fff !important;
    border-radius: 0.65rem !important;
    background-color: #E5484D !important;
    border-color: #E5484D !important;
    &:hover {
      color: #fff !important;
    }
    a {
      color: #fff !important;
    }
  }

  .ant-pagination-item-link {
    color: var(--color-text-muted) !important;
    border-color: transparent !important;
    span {
      position: relative;
      top: 0px;
    }
    &:hover {
      color: #E5484D !important;
    }
  }

  .ant-select .ant-select-selector {
    background: var(--color-surface-raised);
    border-radius: 0.65rem;
    border: 1px solid var(--color-border) !important;
    color: var(--color-text-primary) !important;
  }

  .ant-pagination-item-link span {
    top: 0px !important;
  }

  .ant-select .ant-select-arrow {
    color: var(--color-text-muted) !important;
  }

  .ant-select-single.ant-select-open .ant-select-selection-item {
    color: var(--color-text-primary);
  }

  .ant-select-dropdown {
    box-sizing: border-box;
    margin: 0;
    padding: 4px;
    color: var(--color-text-primary);
    font-size: 14px;
    list-style: none;
    font-family: Inter, Helvetica, sans-serif;
    position: absolute;
    top: -9999px;
    z-index: 1050;
    overflow: hidden;
    background-color: var(--color-surface-raised);
    border-radius: 8px;
    outline: none;
    box-shadow: 0px 0px 30px rgba(0, 0, 0, 0.15);
  }

  .ant-select-dropdown .ant-select-item-option-selected:not(.ant-select-item-option-disabled) {
    color: var(--color-text-primary);
    font-weight: 600;
    background-color: var(--color-primary-soft);
  }

  .ant-select-dropdown .ant-select-item {
    color: var(--color-text-primary);
  }
`;

export default Wrapper;

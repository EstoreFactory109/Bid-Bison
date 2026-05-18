import styled from "styled-components";

const Wrapper = styled.div`
  width: 100%;

  .ant-pagination-item {
    color: #9AA4B2 !important;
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
    color: #9AA4B2 !important;
    border-color: transparent !important;
    span {
      position: relative;
      top: -2px;
    }
    &:hover {
      color: #E5484D !important;
    }
  }

  .ant-select .ant-select-selector {
    background-color: var(--color-surface-raised) !important;
    border-radius: 0.65rem;
    border: 1px solid var(--color-border) !important;
    color: var(--color-text-primary) !important;
  }

  .ant-pagination-item-link span {
    top: 0px !important;
  }
`;

export default Wrapper;

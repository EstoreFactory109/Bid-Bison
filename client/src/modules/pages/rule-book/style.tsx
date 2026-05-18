import styled from "styled-components";

export const ViewRuleWrapper = styled.div`
  .ant-table-wrapper {
    border: 1px solid #474747 !important;
    border-radius: 9px !important;
  }
  .ant-table-wrapper .ant-table-thead > tr > th {
    background: transparent !important;
    color: #a1a1a1 !important;
    font-size: 14px !important;
  }
  .ant-table-tbody > .ant-table-row > .ant-table-cell > span {
    color: #a1a1a1 !important;
    font-size: 15px !important;
    font-weight: 400 !important;
  }
  .ant-table-wrapper .ant-table-tbody > tr > td {
    border-bottom-width: 1px;
    border-bottom-style: dashed;
    border-bottom-color: var(--bs-border-color);
  }

  .ant-table-cell {
    background: var(--color-surface) !important;
  }
`;

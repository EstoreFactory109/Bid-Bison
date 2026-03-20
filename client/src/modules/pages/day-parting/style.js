import styled from "styled-components";

export const Wrapper = styled.div``;
export const ActionLogWrapper = styled.div`
  .custom-segmented {
    background: #525456;
    padding: 4px;
    border-radius: 10px;
    box-shadow: 0px 4px 10px rgba(0, 0, 0, 0.1);
    transition: all 0.3s ease-in-out;
  }

  .custom-segmented .ant-segmented-item {
    // padding: 10px 15px;
    border-radius: 8px;
    font-weight: 600;
    transition: all 0.3s ease-in-out;
    position: relative;
    overflow: hidden;
  }

  .custom-segmented .ant-segmented-item-selected {
    background: linear-gradient(135deg, #E6332A, #E6332A) !important;
    color: white !important;
    box-shadow: 0px 2px 6px rgba(255, 126, 95, 0.5);
    // transform: scale(1.05);
  }

  .custom-segmented .ant-segmented-item:hover {
    background-color: rgba(255, 126, 95, 0.1);
    border-radius: 8px;
    transition: all 0.2s ease-in-out;
  }
`;

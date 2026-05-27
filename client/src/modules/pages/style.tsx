import styled from "styled-components";

export const PageJsWrapper = styled.div`
  svg {
    font-family: Inter, Helvetica, "sans-serif";
    width: 100%;
    height: 100%;
  }
  svg text {
    animation: stroke 2.5s infinite alternate;
    stroke-width: 2;
    stroke: #E5484D;
  }
  @keyframes stroke {
    0% {
      fill: rgba(229, 72, 77, 0);
      stroke: #E5484D;
      stroke-dashoffset: 25%;
      stroke-dasharray: 0 50%;
      stroke-width: 2;
    }
    70% {
      fill: rgba(229, 72, 77, 0);
      stroke: #E5484D;
    }
    80% {
      fill: rgba(229, 72, 77, 0);
      stroke: #E5484D;
      stroke-width: 3;
    }
    100% {
      fill: #E5484D;
      stroke: rgba(229, 72, 77, 0);
      stroke-dashoffset: -25%;
      stroke-dasharray: 50% 0;
      stroke-width: 0;
    }
  }
`;

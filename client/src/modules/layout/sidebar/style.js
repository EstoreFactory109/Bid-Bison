import styled from "styled-components";

export const SidebarWrapper = styled.div`
  .ant-menu-root.ant-menu-inline {
    border-inline-end: none !important;
  }
  .ant-menu-light {
    background: transparent !important;
  }

  //----------------------------------------------------------------------------------------

  .ant-menu-root > .ant-menu-submenu > .ant-menu-submenu-title {
    padding-left: 8px !important;
  }
  .ant-menu-root > .ant-menu-item {
    padding-left: 8px !important;
  }
  .ant-menu-root > .ant-menu-submenu > .ant-menu-sub > .ant-menu-item {
    padding-left: 35px !important;
  }
  .ant-menu-root
    > .ant-menu-submenu
    > .ant-menu-sub
    > .ant-menu-submenu
    > .ant-menu-submenu-title {
    padding-left: 35px !important;
  }
  .ant-menu-root
    > .ant-menu-submenu
    > .ant-menu-sub
    > .ant-menu-submenu
    > .ant-menu-sub
    > .ant-menu-item {
    padding-left: 47px !important;
  }
  .ant-menu .ant-menu-submenu-title .ant-menu-item-icon + span {
    margin-inline-start: 10px !important;
  }
  // .ant-menu-inline .ant-menu-item {
  //   padding-inline: 2px !important;
  // }
  .ant-menu-inline .ant-menu-submenu-title {
    padding-inline-end: 30px !important;
  }
  .ant-menu .ant-menu-submenu-arrow {
    inset-inline-end: 8px !important;
  }
  // By Umangi  ------------------------------------------------------------------------------------------------------------------------

  .ant-menu-light {
    .ant-menu-submenu-title {
      .ant-menu-title-content {
        a {
          font-size: 14px;
          color: #929292 !important;
        }
      }
    }
    .ant-menu-item {
      .ant-menu-item-icon,
      .ant-menu-title-content > a,
      .ant-menu-title-content {
        font-size: 14px;
        color: #929292 !important;
      }
    }
  }

  .ant-menu ant-menu-sub ant-menu-inline {
    padding-left: 44px !important;
  }

  // .ant-menu-item-icon {
  //   position: absolute !important;
  //   inset: 0 !important;
  //   margin: auto !important;
  //   width: fit-content !important;
  // }
  .ant-menu-light {
    background: transparent;
    border-inline-end: none !important;
    .ant-menu-item-selected {
      // background: linear-gradient(
      //   90deg,
      //   rgba(124, 84, 240, 1) 0%,
      //   rgb(154 122 248) 100%
      // );
      background: #434343;
      // box-shadow: rgb(198 198 198 / 59%) 0px 10px 20px 0px;
      // -webkit-animation-name: pulse;
      // animation-name: pulse;
      // -webkit-animation-duration: 1s;
      // animation-duration: 1s;
      // -webkit-animation-fill-mode: both;
      // animation-fill-mode: both;
      .ant-menu-title-content > a,
      .ant-menu-item-icon,
      .ant-menu-title-content > a,
      .ant-menu-title-content {
        font-size: 14px;
        color: rgb(255, 255, 255) !important;
      }
      svg {
        color: #fff !important;
      }
    }
  }
  .ant-menu-inline-collapsed {
    .ant-menu-item-selected {
      line-height: 48px !important;
      padding-inline: calc(50% - 10px - 4px) !important;
      // box-shadow: rgb(198 198 198 / 59%) 0px 10px 20px 0px;
      // -webkit-animation-name: pulse;
      // animation-name: pulse;
      // -webkit-animation-duration: 1s;
      // animation-duration: 1s;
      // -webkit-animation-fill-mode: both;
      // animation-fill-mode: both;
      .ant-menu-item-icon,
      .ant-menu-title-content > a,
      .ant-menu-title-content {
        font-size: 14px;
        color: rgb(255, 255, 255) !important;
      }
    }
  }
  .ant-menu-submenu-selected > .ant-menu-submenu-title {
    background: #252525;
    // background: linear-gradient(
    //   90deg,
    //   rgba(124, 84, 240, 1) 0%,
    //   rgb(154 122 248) 100%
    // );
    // -webkit-animation-name: pulse;
    // animation-name: pulse;
    // -webkit-animation-duration: 1s;
    // animation-duration: 1s;
    // -webkit-animation-fill-mode: both;
    // animation-fill-mode: both;
    // box-shadow: rgb(198 198 198 / 59%) 0px 10px 20px 0px;
    .ant-menu-item-icon,
    .ant-menu-title-content,
    .ant-menu-submenu-arrow {
      color: #fff !important;
    }
  }
  .ant-menu-submenu-selected {
    .ant-menu-item-selected {
      background: #434343;
      // background: linear-gradient(
      //   90deg,
      //   rgba(124, 84, 240, 1) 0%,
      //   rgb(154 122 248) 100%
      // );
      // -webkit-animation-name: pulse;
      // animation-name: pulse;
      // -webkit-animation-duration: 1s;
      // animation-duration: 1s;
      // -webkit-animation-fill-mode: both;
      // animation-fill-mode: both;
      // box-shadow: rgb(198 198 198 / 59%) 0px 10px 20px 0px;
      .ant-menu-item-icon,
      .ant-menu-title-content,
      .ant-menu-submenu-arrow {
        color: #fff !important;
      }
    }
  }

  .profile-view {
    .logout-view {
      display: none;
      position: relative;
      top: 10px;
    }
    .ant-image {
      display: block;
    }
    &:hover {
      .ant-image {
        display: none;
      }
      .logout-view {
        display: block;
      }
    }
  }
  @-webkit-keyframes pulse {
    0% {
      -webkit-transform: scale3d(1, 1, 1);
      transform: scale3d(1, 1, 1);
    }
    50% {
      -webkit-transform: scale3d(1.05, 1.05, 1.05);
      transform: scale3d(1.05, 1.05, 1.05);
    }
    100% {
      -webkit-transform: scale3d(1, 1, 1);
      transform: scale3d(1, 1, 1);
    }
  }
  @keyframes pulse {
    0% {
      -webkit-transform: scale3d(1, 1, 1);
      transform: scale3d(1, 1, 1);
    }
    50% {
      -webkit-transform: scale3d(1.05, 1.05, 1.05);
      transform: scale3d(1.05, 1.05, 1.05);
    }
    100% {
      -webkit-transform: scale3d(1, 1, 1);
      transform: scale3d(1, 1, 1);
    }
  }
  .ant-menu-light.ant-menu-inline .ant-menu-sub.ant-menu-inline {
    background: transparent !important;
  }
  .ant-menu-light .ant-menu-item-selected .ant-menu-item-icon i {
    color: #fff !important;
  }
  .ant-menu
    .ant-menu-submenu-selected
    .ant-menu-submenu-title
    .ant-menu-item-icon
    > i {
    color: #fff !important;
  }
  .ant-menu-submenu-selected
    > .ant-menu-submenu-title
    > .ant-menu-title-content
    a {
    color: #fff !important;
  }
  .ant-menu-submenu .ant-menu-submenu-title {
    color: #929292 !important;
  }

  //----------------------------------------------------------------------------------------

  //  .ant-menu-item-selected {
  //     background-color: #434343 !important;
  //     color: #fff !important;
  //     animation: pulsate-bck 0.5s ease-in-out 1 both;
  //     box-shadow: 0 0 40px #0000007d;
  //   }
  //   .ant-menu-item-selected .ant-menu-item-icon i {
  //     color: #fff !important;
  //   }
  //   .ant-menu .ant-menu-item {
  //     transition: border-color 0.1s, background 0.1s, color 0.1s,
  //       padding 0.1s cubic-bezier(0.645, 0.045, 0.355, 1);
  //   }
  //   z .ant-menu-item-icon i {
  //     color: #e6332a !important;
  //   }
  //   .ant-menu-submenu-selected .ant-menu-submenu-title .ant-menu-item-icon i {
  //     color: #fff !important;
  //   }
  //   .ant-menu-submenu-selected .ant-menu-submenu-title {
  //     background-color: #0f1013 !important;
  //   }
  //   .ant-menu-sub {
  //     background: transparent !important;
  //   }
  //   .ant-menu-title-content {
  //     color: #fff !important;
  //     opacity: 0.7 !important;
  //   }
  //   .ant-menu-item-selected .ant-menu-title-content {
  //     opacity: 1 !important;
  //   }
  //   .ant-menu .ant-menu-submenu-arrow {
  //     color: #fff !important;
  //   }
  //   .ant-menu-light:not(.ant-menu-horizontal)
  //     .ant-menu-item:not(.ant-menu-item-selected):active {
  //     background-color: #5c5c5c !important;
  //   }
  //   .ant-menu-light:not(.ant-menu-horizontal)
  //     .ant-menu-item:not(.ant-menu-item-selected):hover {
  //     background-color: #5c5c5c40 !important;
  //   }
  //   .ant-menu-light:not(.ant-menu-horizontal) .ant-menu-submenu-title:active,
  //   .ant-menu-light
  //     > .ant-menu:not(.ant-menu-horizontal)
  //     .ant-menu-submenu-title:active {
  //     background-color: #5c5c5c40;
  //   }
  //   .pulsate-bck {
  //     -webkit-animation: pulsate-bck 0.5s ease-in-out infinite both;
  //     animation: pulsate-bck 0.5s ease-in-out infinite both;
  //   }
  //   @keyframes pulsate-bck {
  //     0% {
  //       -webkit-transform: scale(1);
  //       transform: scale(1);
  //     }
  //     50% {
  //       -webkit-transform: scale(0.9);
  //       transform: scale(0.9);
  //     }
  //     100% {
  //       -webkit-transform: scale(1);
  //       transform: scale(1);
  //     }
  //   }

  //   .fadeInLeftSidebar {
  //     animation-duration: 0.5s;
  //     animation-fill-mode: both;
  //     animation-name: fadeInLeftSidebar;
  //   }

  //   @keyframes fadeInLeftSidebar {
  //     0% {
  //       opacity: 0;
  //       transform: translateX(-200px);
  //     }
  //     100% {
  //       opacity: 1;
  //     }
  //   }
  //   .sm-new-drawer {
  //     border-radius: 0px 25px 25px 0px !important;
  //     box-shadow: 0px 0px 11px -2px red !important;
  //   }
  //   .ant-menu-light.ant-menu-root.ant-menu-inline {
  //     border-inline-end: none;
  //   }

  //   .ant-menu-inline .ant-menu-item {
  //     height: 45px;
  //   }
`;

import styled from "styled-components";

export const SidebarWrapper = styled.div`
  .ant-menu-root.ant-menu-inline {
    border-inline-end: none !important;
  }
  .ant-menu-light {
    background: transparent !important;
  }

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
  .ant-menu-inline .ant-menu-submenu-title {
    padding-inline-end: 30px !important;
  }
  .ant-menu .ant-menu-submenu-arrow {
    inset-inline-end: 8px !important;
  }

  .ant-menu-light {
    .ant-menu-submenu-title {
      .ant-menu-title-content {
        a {
          font-size: 14px;
          color: var(--color-sidebar-text) !important;
        }
      }
    }
    .ant-menu-item {
      .ant-menu-item-icon,
      .ant-menu-title-content > a,
      .ant-menu-title-content {
        font-size: 14px;
        color: var(--color-sidebar-text) !important;
      }
    }
  }

  .ant-menu ant-menu-sub ant-menu-inline {
    padding-left: 44px !important;
  }

  .ant-menu-light {
    background: transparent;
    border-inline-end: none !important;
    .ant-menu-item-selected {
      background: var(--color-sidebar-active);
      border-left: 3px solid var(--color-primary) !important;
      border-radius: 0 6px 6px 0;
      .ant-menu-title-content > a,
      .ant-menu-item-icon,
      .ant-menu-title-content > a,
      .ant-menu-title-content {
        font-size: 14px;
        color: var(--color-sidebar-active-text) !important;
      }
      svg {
        color: var(--color-sidebar-active-text) !important;
      }
    }
  }
  .ant-menu-inline-collapsed {
    .ant-menu-item-selected {
      line-height: 48px !important;
      padding-inline: calc(50% - 10px - 4px) !important;
      .ant-menu-item-icon,
      .ant-menu-title-content > a,
      .ant-menu-title-content {
        font-size: 14px;
        color: var(--color-sidebar-active-text) !important;
      }
    }
  }
  .ant-menu-submenu-selected > .ant-menu-submenu-title {
    background: var(--color-sidebar-sub-active);
    .ant-menu-item-icon,
    .ant-menu-title-content,
    .ant-menu-submenu-arrow {
      color: var(--color-sidebar-active-text) !important;
    }
  }
  .ant-menu-submenu-selected {
    .ant-menu-item-selected {
      background: var(--color-sidebar-active);
      border-left: 3px solid var(--color-primary) !important;
      border-radius: 0 6px 6px 0;
      .ant-menu-item-icon,
      .ant-menu-title-content,
      .ant-menu-submenu-arrow {
        color: var(--color-sidebar-active-text) !important;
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

  body[data-theme="dark"] & {
    .sidebar-sign-out {
      background: var(--color-surface-muted) !important;
      border: 1px solid var(--color-border-strong);
      color: var(--color-text-primary) !important;
      transition: border-color 0.16s ease, color 0.16s ease;
    }

    .sidebar-sign-out:hover,
    .sidebar-sign-out:focus {
      background: var(--color-surface-muted) !important;
      border-color: var(--color-primary);
      color: var(--color-text-primary) !important;
    }
  }

  @-webkit-keyframes pulse {
    0%   { -webkit-transform: scale3d(1, 1, 1); transform: scale3d(1, 1, 1); }
    50%  { -webkit-transform: scale3d(1.05, 1.05, 1.05); transform: scale3d(1.05, 1.05, 1.05); }
    100% { -webkit-transform: scale3d(1, 1, 1); transform: scale3d(1, 1, 1); }
  }
  @keyframes pulse {
    0%   { -webkit-transform: scale3d(1, 1, 1); transform: scale3d(1, 1, 1); }
    50%  { -webkit-transform: scale3d(1.05, 1.05, 1.05); transform: scale3d(1.05, 1.05, 1.05); }
    100% { -webkit-transform: scale3d(1, 1, 1); transform: scale3d(1, 1, 1); }
  }

  .ant-menu-light.ant-menu-inline .ant-menu-sub.ant-menu-inline {
    background: transparent !important;
  }
  .ant-menu-light .ant-menu-item-selected .ant-menu-item-icon i {
    color: var(--color-sidebar-active-text) !important;
  }
  .ant-menu
    .ant-menu-submenu-selected
    .ant-menu-submenu-title
    .ant-menu-item-icon
    > i {
    color: var(--color-sidebar-active-text) !important;
  }
  .ant-menu-submenu-selected
    > .ant-menu-submenu-title
    > .ant-menu-title-content
    a {
    color: var(--color-sidebar-active-text) !important;
  }
  .ant-menu-submenu .ant-menu-submenu-title {
    color: var(--color-sidebar-text) !important;
  }

  .ant-menu-light:not(.ant-menu-horizontal) .ant-menu-item:not(.ant-menu-item-selected):hover,
  .ant-menu-light:not(.ant-menu-horizontal) .ant-menu-submenu-title:not(.ant-menu-item-selected):hover {
    background: var(--color-sidebar-hover) !important;
  }

  /* Book a Call — always red text + icon, regardless of selected state */
  .ant-menu-light .book-a-call-menu-item .ant-menu-title-content > a,
  .ant-menu-light .book-a-call-menu-item .ant-menu-title-content,
  .ant-menu-light .book-a-call-menu-item .ant-menu-item-icon,
  .ant-menu-light .book-a-call-menu-item .ant-menu-item-icon i,
  .ant-menu-light .book-a-call-menu-item.ant-menu-item-selected .ant-menu-title-content > a,
  .ant-menu-light .book-a-call-menu-item.ant-menu-item-selected .ant-menu-title-content {
    color: #E5484D !important;
    font-weight: 600;
  }
  .ant-menu-light .book-a-call-menu-item.ant-menu-item-selected {
    background: transparent !important;
    border-left: none !important;
  }
`;

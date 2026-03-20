import { Dropdown, Menu, Popover, theme } from "antd";
import React, { useContext } from "react";
import getSidebarPayload from "./lib";
import { SidebarWrapper } from "./style";
import { useLocation, useNavigate } from "react-router-dom";
import { GlobalContext } from "../../../commonContext";
import { PhotoUrl } from "../../../config";
const { useToken } = theme;
const Sidebar = (props) => {
  const { sidebarToggle, setSidebarToggle } = props;
  const contextValue = useContext(GlobalContext);
  const location = useLocation();
  const navigate = useNavigate();
  const {
    token: { colorBgContainer },
  } = theme.useToken();
  const token = useToken();
  const contentStyle = {
    backgroundColor: token.colorBgElevated,
    borderRadius: token.borderRadiusLG,
    boxShadow: token.boxShadowSecondary,
    minWidth: "150px",
  };
  const payload = getSidebarPayload();
  const getUerTypeMenus = (menuItems, userType) => {
    if (userType != 2) {
      return menuItems.filter((item) => item.key !== "/user-accounts");
    }
    return menuItems;
  };
  const getMenuItems = () =>
    contextValue?.data?.user_type == 1
      ? payload.admin
      : [...getUerTypeMenus(payload.users, contextValue?.data?.user_type)];
  const selectedMenu = () => {
    const selectedPathName =
      location?.pathname === "/callbacksp" ||
      location?.pathname === "/callbackads" ||
      location?.pathname === "/subscription-plan"
        ? "/setting"
        : location?.pathname || "/";
    console.log(selectedPathName, "-selectedPathName");
    return selectedPathName || "/";
    // return selectedSidebarMenu(location?.pathname);
  };
  return (
    <SidebarWrapper>
      <div
        id="kt_aside"
        className={`aside pb-9 fadeInLeftSidebar ${
          sidebarToggle ? "drawer sm-new-drawer " : ""
        } `}
        data-kt-drawer="true"
        data-kt-drawer-name="aside"
        // data-kt-drawer-activate="{default: true, lg: false}"
        data-kt-drawer-overlay="true"
        data-kt-drawer-width="{default:'200px', '300px': '250px'}"
        data-kt-drawer-direction="start"
        data-kt-drawer-toggle="#kt_aside_toggle"
        style={{
          backgroundColor: "#0F1014",
          borderRight: "1px solid #1f212a",
        }}
      >
        <div
          className="aside-logo flex-column-auto px-9 mb-9 py-5 text-center justify-content-center d-block mx-6"
          id="kt_aside_logo"
          style={{
            background: "rgb(15 16 20)",
            borderRadius: " 0px 0px 30px 30px",
            border: "1px solid #43434363",
            boxShadow: "0 0 40px #000",
          }}
        >
          <span>
            <img
              alt="Logo"
              src="/assets/media/bidbison_logo.png"
              className="logo jello-horizontal"
              style={{ width: "146px" }}
            />
            {/* <img alt="Logo" src="assets/media/esf-logo22_white_1.png" class="h-35px logo theme-dark-show" /> */}
          </span>
        </div>

        <div
          className="aside-menu flex-column-fluid px-3 mb-9"
          id="kt_aside_menu"
          style={{ overflowY: "auto", height: "calc(100vh - 260px)" }}
        >
          <div
            // className="w-100 hover-scroll-overlay-y d-flex"
            className="w-100 d-flex"
            id="kt_aside_menu_wrapper"
            data-kt-scroll="true"
            data-kt-scroll-activate="{default: false, lg: true}"
            data-kt-scroll-height="auto"
            data-kt-scroll-dependencies="#kt_aside_logo, #kt_aside_footer"
            data-kt-scroll-wrappers="#kt_aside, #kt_aside_menu, #kt_aside_menu_wrapper"
            data-kt-scroll-offset={100}
            style={{ overflowY: "auto" }}
          >
            <div
              className="menu menu-column menu-rounded menu-sub-indention menu-active-bg fw-semibold"
              id="#kt_aside_menu"
              data-kt-menu="true"
            >
              {/* <div className="menu-item mb-2 mt-10">
                <div className="menu-heading text-uppercase fs-7 fw-bold"></div>
                <div className="app-sidebar-separator separator" />
              </div> */}

              <Menu
                selectedKeys={selectedMenu()}
                mode="inline"
                items={getMenuItems()}
                onClick={() => {
                  setSidebarToggle(false);
                }}
              />
            </div>
          </div>
        </div>

        <div
          className="aside-footer flex-column-auto px-4 "
          id="kt_aside_footer"
        >
          <Dropdown
            trigger={["click"]}
            placement="bottom"
            dropdownRender={() => (
              <div style={contentStyle}>
                <div>
                  {/* <div className="separator border-gray-200" /> */}
                  <div
                    style={{
                      minHeight: "230px",
                      minWidth: "150px",
                      // border: "1px solid #fff",
                      borderRadius: "10px",
                      overflow: "auto",
                      // background: "#fff",
                      boxShadow: "0px 0px 30px rgba(0, 0, 0, 0.3)",
                    }}
                  >
                    <div
                      className="menu menu-sub menu-sub-dropdown menu-column menu-rounded menu-gray-800 menu-state-bg menu-state-color fw-semibold py-4 fs-6 w-275px"
                      data-kt-menu="true"
                      style={{ display: "block" }}
                    >
                      <div className="menu-item px-1">
                        <div className="menu-content d-flex align-items-center px-3">
                          <div className="symbol symbol-circle symbol-50px">
                            {contextValue?.data?.user_type == 1 ? (
                              <div className="symbol symbol-30px symbol-circle me-1">
                                <img
                                  src="/assets/media/blank.png"
                                  className
                                  alt
                                />
                              </div>
                            ) : JSON.parse(contextValue?.data?.user_data)
                                ?.photo ? (
                              <img
                                src={`${PhotoUrl}${
                                  JSON.parse(contextValue?.data?.user_data)
                                    ?.photo
                                }`}
                                alt="Profile"
                              />
                            ) : (
                              <div className="symbol symbol-40px symbol-circle me-1">
                                <img
                                  src="/assets/media/blank.png"
                                  className
                                  alt
                                />
                              </div>
                            )}
                          </div>

                          <div className="ms-2">
                            <span className="fw-bold text-gray-800 fs-5">
                              {JSON.parse(contextValue?.data?.user_data)?.name}
                            </span>

                            <Popover
                              content={
                                <div
                                  style={{
                                    height: "max-content",
                                    maxWidth: "400px",
                                  }}
                                >
                                  {
                                    JSON.parse(contextValue?.data?.user_data)
                                      ?.email
                                  }
                                </div>
                              }
                              getPopupContainer={(triggerNode) =>
                                triggerNode.parentNode
                              }
                              placement="bottomLeft"
                            >
                              <div
                                className="mb-1 fw-semibold text-gray-500 fs-6 popoverActionIconSingleLine"
                                style={{ minWidth: "100px", maxWidth: "200px" }}
                              >
                                {
                                  JSON.parse(contextValue?.data?.user_data)
                                    ?.email
                                }
                              </div>
                            </Popover>
                          </div>
                        </div>
                      </div>
                      <div className="separator my-2" />
                      <div
                        className="menu-item px-5 my-1"
                        onClick={() => {
                          navigate("/setting");
                        }}
                      >
                        <span className="menu-link px-5">My Profile</span>
                      </div>
                      <div className="separator my-2" />
                      <div
                        className="menu-item px-5 my-1"
                        onClick={() => {
                          navigate("/callbacksp");
                        }}
                      >
                        <span className="menu-link px-5">Account Settings</span>
                      </div>
                      <div className="separator my-2" />
                      <div className="menu-item px-5">
                        <span
                          onClick={() => {
                            localStorage.clear();
                            navigate("/sign-in", { replace: "true" });
                          }}
                          className="menu-link px-5 bg-gray-300 text-gray-900 justify-content-center bg-hover-gray-500"
                        >
                          Sign Out
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}
          >
            <div className="d-flex flex-stack cursor-pointer">
              <div className="d-flex align-items-center">
                <div className="symbol symbol-circle symbol-50px">
                  {contextValue?.data?.user_type == 1 ||
                  contextValue?.data?.user_type == 4 ? (
                    <div className="symbol symbol-50px symbol-circle me-3">
                      <img src="/assets/media/blank.png" className alt />
                    </div>
                  ) : JSON.parse(contextValue?.data?.user_data)?.photo ? (
                    <img
                      src={`${PhotoUrl}${
                        JSON.parse(contextValue?.data?.user_data)?.photo
                      }`}
                      alt="Profile"
                    />
                  ) : (
                    <div className="symbol symbol-40px symbol-circle me-2">
                      <img src="/assets/media/blank.png" className alt />
                    </div>
                  )}
                </div>

                <div className="ms-2">
                  <span className="fw-bold text-gray-800 fs-5">
                    {JSON.parse(contextValue?.data?.user_data)?.name}
                  </span>

                  <span className="fw-semibold text-gray-500 d-block fs-7">
                    {JSON.parse(contextValue?.data?.user_data)?.email}
                  </span>
                </div>
              </div>

              <div className="ms-1">
                <div
                  className="btn btn-sm btn-icon btn-active-color-primary position-relative me-n2"
                  data-kt-menu-trigger="{default: 'click', lg: 'hover'}"
                  data-kt-menu-overflow="true"
                  data-kt-menu-placement="top-end"
                >
                  <i className="ki-outline ki-setting-2 fs-1 text-white" />
                </div>
              </div>
            </div>
          </Dropdown>
        </div>
      </div>
    </SidebarWrapper>
  );
};

export default Sidebar;

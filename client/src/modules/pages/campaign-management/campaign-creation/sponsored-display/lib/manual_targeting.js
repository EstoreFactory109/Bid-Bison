import React, { useState } from "react";
import { Collapse, Popover, Select, Switch } from "antd";

const SDManualTargeting = (props) => {
  const {
    targeting_list,
    selected_targeting_list,
    set_selected_targeting_list,
    all_common_hide_show,
    set_all_common_hide_show,
  } = props;

  const onChange = (key) => {
    console.log(key);
  };

  const genExtra = (d) => {
    return (
      <span
        className="btn btn-light bg-white btn-sm btn-icon"
        onClick={() => {
          const updatedList = selected_targeting_list.filter((item) => item.id !== d.id);
          set_selected_targeting_list(updatedList);
        }}
      >
        <i className="ki-outline ki-trash fs-3 text-danger" />
      </span>
    );
  };

  const CollapseSection = ({ d }) => (
    <div className="rounded p-2 mb-3">
      <div className="d-flex align-items-center">
        <h5 className="">{d?.item_name}</h5>
      </div>
      <div className="card-toolbar mt-2">
        <ul className="nav nav-tabs nav-line-tabs nav-stretch fs-6 border-0 nav-line-tabs-2x">
          <li
            className="nav-item cursor-pointer "
            onClick={() => {
              set_all_common_hide_show({
                ...all_common_hide_show,
                target_type: "categories",
              });
            }}
          >
            <span
              className={`nav-link fw-bold text-gray-800 ${all_common_hide_show?.target_type === "categories"
                ? "active"
                : ""
                }`}
            >
              Categories
            </span>
          </li>
          <li
            className="nav-item cursor-pointer "
            onClick={() => {
              set_all_common_hide_show({
                ...all_common_hide_show,
                target_type: "individual_product",
              });
            }}
          >
            <span
              className={`nav-link fw-bold text-gray-800 ${all_common_hide_show?.target_type === "individual_product"
                ? "active"
                : ""
                }`}
            >
              Individual Product
            </span>
          </li>
        </ul>
      </div>
      <div className="card-body p-0">
        <div className="tab-content" id="myTabContent">
          <div
            className={`tab-pane fade ${all_common_hide_show?.target_type === "categories"
              ? "show active"
              : ""
              }`}
          >
            <div className="card-header card-header-stretch">
              <div className="card-toolbar py-3">
                <ul className="nav nav-tabs nav-line-tabs nav-stretch fs-6 border-0 nav-line-tabs-2x">
                  <li
                    className="nav-item cursor-pointer "
                    onClick={() => {
                      set_all_common_hide_show({
                        ...all_common_hide_show,
                        categories_type: "suggested",
                      });
                    }}
                  >
                    <span
                      className={`nav-link fw-bold text-gray-800 ${all_common_hide_show?.categories_type === "suggested"
                        ? "active"
                        : ""
                        }`}
                    >
                      Suggested
                    </span>
                  </li>
                  <li
                    className="nav-item cursor-pointer "
                    onClick={() => {
                      set_all_common_hide_show({
                        ...all_common_hide_show,
                        categories_type: "browse",
                      });
                    }}
                  >
                    <span
                      className={`nav-link fw-bold text-gray-800 ${all_common_hide_show?.categories_type === "browse"
                        ? "active"
                        : ""
                        }`}
                    >
                      Browse
                    </span>
                  </li>
                </ul>
              </div>
            </div>

            <div className="card-body py-0">
              <div className="tab-content" id="myTabContent">
                <div
                  className={`tab-pane fade ${all_common_hide_show?.categories_type === "suggested"
                    ? "show active"
                    : ""
                    }`}
                >
                  <div className="mt-2 p-2">
                    <div className="d-flex align-items-center">
                      <div className="me-2">
                        <span className="text-dark fs-6">Bid</span>
                      </div>
                      <input
                        className="bg-transparent"
                        style={{ borderWidth: 0, outline: 'none' }}
                        placeholder="Per click (CPC)"

                      />
                    </div>
                    <div className="separator separator-dashed border-gray-300 mt-2 mb-2" />
                    <div className="d-flex align-items-center justify-content-between">
                      <span className="text-dark fs-6">1 suggestion</span>
                      <span style={{ color: 'blue' }} className="fs-6" onClick={() => { }}>Add all</span>
                    </div>
                    <div className="separator separator-dashed border-gray-300 mt-2 mb-2" />
                    <div className="d-flex align-items-center justify-content-between">
                      <span className="text-dark fs-6 fw-bold">Dynamic Segments</span>
                    </div>
                    <div className="d-flex flex-column mt-2">
                      <div className="d-flex align-items-center justify-content-between">
                        <span className="text-gray-800 fs-7">{d?.item_name}</span>
                        <span style={{ color: 'blue' }} className="fs-7" onClick={() => { }}>Add</span>
                      </div>
                      <span className="text-dark fs-6 fw-semibold">Similar to advertise product</span>
                    </div>
                    <div className="separator separator-dashed border-gray-300 mt-2 mb-2" />
                    <div className="d-flex align-items-center justify-content-between">
                      <span className="text-dark fs-6 fw-bold">Product Categories</span>
                    </div>
                    <div className="d-flex justify-content-center mt-3">
                      <span className="text-dark fs-6 fw-semibold text-center">We couldn't find any releted categories. Try searching for categories.</span>
                    </div>
                  </div>
                </div>
                <div
                  className={`tab-pane fade ${all_common_hide_show?.categories_type === "browse"
                    ? "show active"
                    : ""
                    }`}
                >
                  <div className="mt-2 p-2">
                    <div className="d-flex justify-content-center">
                      <span className="fs-5 fw-bold">No data available</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <div
            className={`tab-pane fade ${all_common_hide_show?.target_type === "individual_product"
              ? "show active"
              : ""
              }`}
          >
            <div className="card-header card-header-stretch">
              <div className="card-toolbar py-3">
                <ul className="nav nav-tabs nav-line-tabs nav-stretch fs-6 border-0 nav-line-tabs-2x">
                  <li
                    className="nav-item cursor-pointer "
                    onClick={() => {
                      set_all_common_hide_show({
                        ...all_common_hide_show,
                        individual_product_type: "suggested",
                      });
                    }}
                  >
                    <span
                      className={`nav-link fw-bold text-gray-800 ${all_common_hide_show?.individual_product_type === "suggested"
                        ? "active"
                        : ""
                        }`}
                    >
                      Suggested
                    </span>
                  </li>
                  <li
                    className="nav-item cursor-pointer "
                    onClick={() => {
                      set_all_common_hide_show({
                        ...all_common_hide_show,
                        individual_product_type: "search",
                      });
                    }}
                  >
                    <span
                      className={`nav-link fw-bold text-gray-800 ${all_common_hide_show?.individual_product_type === "search"
                        ? "active"
                        : ""
                        }`}
                    >
                      Search
                    </span>
                  </li>
                  <li
                    className="nav-item cursor-pointer "
                    onClick={() => {
                      set_all_common_hide_show({
                        ...all_common_hide_show,
                        individual_product_type: "enter_list",
                      });
                    }}
                  >
                    <span
                      className={`nav-link fw-bold text-gray-800 ${all_common_hide_show?.individual_product_type === "enter_list"
                        ? "active"
                        : ""
                        }`}
                    >
                      Enter List
                    </span>
                  </li>
                </ul>
              </div>
            </div>
            <div className="card-body">
              <div className="tab-content" id="myTabContent">
                <div
                  className={`tab-pane fade  ${all_common_hide_show?.individual_product_type === "suggested"
                    ? "show active"
                    : ""
                    }`}
                >
                  <div className="d-flex align-items-center">
                    <div className="me-2">
                      <span className="text-dark fs-6">Bid</span>
                    </div>
                    <input
                      className="bg-transparent"
                      style={{ borderWidth: 0, outline: 'none' }}
                      placeholder="Per click (CPC)"

                    />
                  </div>
                  <div className="separator separator-dashed border-gray-300 mt-2 mb-2" />
                </div>
                <div
                  className={`tab-pane fade  ${all_common_hide_show?.individual_product_type === "search"
                    ? "show active"
                    : ""
                    }`}
                >
                  <div className="mt-0">
                    <div className="position-relative mr-4">
                      <i className="ki-outline ki-magnifier text-gray-800 fs-2 position-absolute top-50 translate-middle-y ms-4" />
                      <input
                        type="text"
                        data-kt-table-widget-4="search"
                        className="form-control text-dark fs-7 ps-12 all-search"
                        name="all_search"
                        placeholder="Search by product name or ASIN"
                      />
                    </div>
                    <p className="mb-0 mt-3 fs-7 text-primary">
                      Search for target you want to exclude.
                    </p>
                  </div>
                  <div
                    className="mt-5"
                    style={{ height: "318px", overflow: "scroll" }}
                  >
                    {targeting_list?.map((d, i) => {
                      const isProductAdded = selected_targeting_list?.filter(
                        (f) => f?.id === d?.id
                      );
                      return (
                        <div className="rounded bg-light p-2 mb-3">
                          <div className="d-flex align-items-center justify-content-between">
                            <div className="d-flex flex-column me-2 fs-7">
                              <div className="d-flex">
                                <Popover
                                  content={
                                    <div
                                      style={{
                                        height: "max-content",
                                        maxWidth: "400px",
                                      }}
                                    >
                                      {d?.item_name}
                                    </div>
                                  }
                                  placement="bottom"
                                >
                                  <span className="text-gray-800 mb-1 popoverActionIconSingleLine fw-bolder fs-7">
                                    {d?.item_name}
                                  </span>
                                </Popover>
                              </div>
                              <span className="text-gray-700 fs-8">
                                {d?.description}
                              </span>
                            </div>
                            <div>
                              {isProductAdded?.length == 0 && (
                                <span
                                  className="btn btn-light bg-white btn-sm btn-icon"
                                  onClick={() => {
                                    set_selected_targeting_list([
                                      ...selected_targeting_list,
                                      { ...d, state: "ENABLED" },
                                    ]);
                                  }}
                                >
                                  <i className="ki-outline ki-plus fs-3 text-danger" />
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
                <div
                  className={`tab-pane fade  ${all_common_hide_show?.individual_product_type === "enter_list"
                    ? "show active"
                    : ""
                    }`}
                >
                  <div className>
                    <textarea
                      className="form-control  fs-7"
                      name
                      id
                      cols={30}
                      rows={10}
                      placeholder="Enter ASINs seprated by comma, space or new line."
                      defaultValue={""}
                    />
                    <div className="mt-3 text-end">
                      <button className="btn btn-dark fs-7">Add</button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )

  return (
    <>
      <div
        className="flex-column current"
        data-kt-stepper-element="content"
        style={{ minHeight: 500 }}
      >
        <div className="row gy-5 g-xl-5">
          <div className="col-xxl-12">
            <div className="alert alert-dismissible bg-light-success border border-success border-dashed d-flex flex-column flex-sm-row w-100 p-5 mb-10">
              <i className="ki-duotone ki-message-text-2 fs-2hx text-success me-4 mb-5 mb-sm-0"><span className="path1" /><span className="path2" /><span className="path3" /></i>
              <div className="d-flex flex-column pe-0 pe-sm-10">
                <h5 className="mb-1">Audiences and contextual targeting, together</h5>
                <span>Choose combinations of audiences and contextual targeting to expand your reach.</span>
              </div>
              <button type="button" className="position-absolute position-sm-relative m-2 m-sm-0 top-0 end-0 btn btn-icon ms-sm-auto" data-bs-dismiss="alert">
                <i className="ki-outline ki-cross fs-1 text-success" />
              </button>
            </div>
          </div>
        </div>

        <div className="row gy-5 g-xl-5">
          <div className="col-xxl-6">
            <div className="card min-h-450px">
              <div className="card-header card-header-stretch">
                <div className="card-title m-0">
                  <h3 className="fw-bold m-0">Targeting</h3>
                </div>
              </div>
              <div className="card-body">
                <div className="tab-content" id="myTabContent">
                  <div
                    className={`tab-pane fade show active`}
                  >
                    <div className="mt-0">
                      <div className="position-relative mr-4">
                        <i className="ki-outline ki-magnifier text-gray-800 fs-2 position-absolute top-50 translate-middle-y ms-4" />
                        <input
                          type="text"
                          data-kt-table-widget-4="search"
                          className="form-control text-dark fs-7 ps-12 all-search"
                          name="all_search"
                          placeholder="Search by target name"
                        />
                      </div>
                      <p className="mb-0 mt-3 fs-7 text-primary">
                        Search for target you want to exclude.
                      </p>
                    </div>
                    <div
                      className="mt-5"
                      style={{ height: "318px", overflow: "scroll" }}
                    >
                      {targeting_list?.map((d, i) => {
                        const isProductAdded = selected_targeting_list?.filter(
                          (f) => f?.id === d?.id
                        );
                        return (
                          <div className="d-flex flex-column">
                            <div className="rounded bg-light p-2 mb-3">
                              <div className="d-flex justify-content-between align-items-center">
                                <div className="d-flex flex-column me-2 fs-7">
                                  <div className="d-flex">
                                    <Popover
                                      content={
                                        <div
                                          style={{
                                            height: "max-content",
                                            maxWidth: "400px",
                                          }}
                                        >
                                          {d?.item_name}
                                        </div>
                                      }
                                      placement="bottom"
                                    >
                                      <span className="text-primary mb-1 popoverActionIconSingleLine fw-bolder fs-5">
                                        {d?.item_name}
                                      </span>
                                    </Popover>
                                  </div>
                                  <span className="text-gray-700 fs-7">
                                    {d?.description}
                                  </span>
                                </div>
                                <div>
                                  {isProductAdded?.length == 0 && (
                                    <span
                                      className="btn btn-light bg-white btn-sm btn-icon"
                                      onClick={() => {
                                        set_selected_targeting_list([
                                          ...selected_targeting_list,
                                          {
                                            ...d,
                                            state: "ENABLED",
                                            key: d?.id,
                                            label: d?.item_name,
                                            extra: genExtra(d),
                                            children: <CollapseSection d={d} />,
                                          },
                                        ]);
                                      }}
                                    >
                                      <i className="ki-outline ki-plus fs-3 text-danger" />
                                    </span>
                                  )}
                                </div>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="col-xxl-6">
            <div className="card min-h-450px">
              <div className="card-header ">
                <div className="card-title m-0">
                  <h3 className="fw-bold m-0">
                    {selected_targeting_list?.length} Targets added
                  </h3>
                </div>
                <div className="card-toolbar">
                  <span className="btn fs-7 btn-light-primary fw-bold btn-sm">
                    Remove All
                  </span>
                </div>
              </div>
              {selected_targeting_list.length !== 0 && (
                <div className="card-body">
                  <div
                    className="mt-0"
                    style={{ height: "403px", overflow: "scroll" }}
                  >
                    <Collapse
                      defaultActiveKey={[]}
                      onChange={onChange}
                      items={selected_targeting_list.map((item) => ({
                        key: item.id,
                        label: item.label,
                        extra: item.extra,
                        children: item.children,
                      })
                    )}
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </>
  );
};

export default SDManualTargeting;

import { Input, Select } from "antd";
import React, { useState } from "react";
import { MakeApiCall } from "../../../../../apis/make-api-call";
import { DisplayNotification } from "../../../../../config";

const AddKeyword = (props) => {
  const {
    enable_page,
    set_enable_page,
    selectedKeyword,
    setSelectedKeyword,
    selectedCampaign,
    setSelectedCampaign,
    selectedAdGroupList,
    setSelectedAdGroupList,
    setSearchTermList,
  } = props;
  const [updated_search_term, set_updated_search_term] =
    useState(selectedKeyword);
  const [loading, setLoading] = useState(false);
  const [search_term_data, set_search_term_data] = useState([
    {
      search_term_id: null,
      keyword_text: "",
      other_data: [],
    },
  ]);
  const addNewRow = () => {
    const newCriteria = {
      search_term_id: null,
      keyword_text: "",
      other_data: [],
    };

    // Update the state with the modified array
    set_search_term_data([...search_term_data, newCriteria]);
  };

  const removeRow = (index) => {
    const updatedValue = [...search_term_data];
    updatedValue.splice(index, 1);
    set_search_term_data(updatedValue);
  };

  const SaveSearchTermAsKeyword = async (finalJson) => {
    const response = await MakeApiCall(
      `keyword-targeting/create-keywords`,
      `post`,
      finalJson,
      true
    );
    if (response?.status) {
      setLoading(false);
      set_enable_page(1);
      setSelectedCampaign([]);
      setSelectedKeyword([]);
      setSelectedAdGroupList([]);
      setSearchTermList([]);
      DisplayNotification("success", "Success", response?.message);
    } else {
      setLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  };
  console.log(search_term_data, "search_term_data");
  return (
    <>
      <div className="row">
        <div className="col-xxl-12">
          <div
            className="card card-xxl-stretch mb-5 mb-xl-8"
            style={{ background: "transparent" }}
          >
            <div className="card-header border-0">
              <div className="d-flex flex-stack flex-wrap gap-4 p-2">
                <div className="position-relative me-2">
                  <h3 class="card-title align-items-start flex-column">
                    <span class="card-label fw-bold fs-3 mb-1">
                      Add Search Term as Keyword
                    </span>
                  </h3>
                </div>
              </div>
              <div className="card-toolbar"></div>
            </div>

            <div
              className="card-body py-2"
              style={{ background: "transparent" }}
            >
              <div className="row mb-5">
                <div className="col-12 position-relative">
                  {search_term_data?.map((sd, index) => {
                    const listOfAdGroup = sd?.campaign_ids
                      ?.flatMap((d) =>
                        selectedAdGroupList
                          ?.filter((f) => f?.campaign_id == d)
                          ?.map((m) => m?.ad_group_list)
                      )
                      ?.flat();
                    return (
                      <div className="">
                        <div
                          className="row my-3 position-relative"
                          style={{
                            border: "1px solid #7d7d7d59",
                            borderRadius: "9px",
                            padding: "20px 15px",
                            background: "#fff",
                          }}
                        >
                          <div
                            style={{
                              background: "#6b6b6b2e",
                              top: "0px",
                              left: "0px",
                              width: "40px",
                              clipPath: "polygon(100% 0, 0 0, 0 100%)",
                              height: "40px",
                              borderRadius: "8px 0px 0px 0px",
                            }}
                            className="position-absolute"
                          >
                            <div
                              style={{
                                position: "absolute",
                                left: "7px",
                                top: "6px",
                              }}
                              className="fw-bold"
                            >
                              {index + 1}
                            </div>
                          </div>
                          <div className="col-4 col-xxl-3 my-1">
                            <Select
                              options={selectedKeyword
                                .filter(
                                  (item) =>
                                    !search_term_data.some(
                                      (searchTerm) =>
                                        searchTerm?.search_term_id ===
                                        item?.selected_id
                                    )
                                )
                                ?.map((d) => {
                                  return {
                                    label: d?.keyword,
                                    value: d?.selected_id,
                                  };
                                })}
                              onChange={(e, all_data) => {
                                const newSearchTermData = search_term_data.map(
                                  (d, i) => {
                                    if (i === index) {
                                      return {
                                        ...d,
                                        search_term_id: e,
                                        keyword_text: all_data?.label,
                                      };
                                    }
                                    return d;
                                  }
                                );
                                set_search_term_data(newSearchTermData);
                              }}
                              size="large"
                              style={{ width: "100%" }}
                              placeholder="Select Search Term"
                              value={
                                search_term_data?.[index]?.keyword_text || null
                              }
                              disabled={search_term_data?.[index]?.keyword_text}
                            />
                          </div>
                          <div className="col-4 col-xxl-2  my-1">
                            <Select
                              options={selectedAdGroupList?.map((d) => {
                                return {
                                  label: d?.campaign_name,
                                  value: d?.campaign_id,
                                };
                              })}
                              onChange={(e, all_data) => {
                                const newSearchTermData = search_term_data.map(
                                  (d, i) => {
                                    if (i === index) {
                                      const updated_other_data =
                                        d?.other_data?.filter((item) =>
                                          e?.includes(item?.campaign_id)
                                        );
                                      return {
                                        ...d,
                                        campaign_ids: e,
                                        other_data: updated_other_data,
                                      };
                                    }
                                    return d;
                                  }
                                );
                                set_search_term_data(newSearchTermData);
                              }}
                              value={search_term_data?.[index]?.campaign_ids}
                              mode="multiple"
                              maxTagCount="responsive"
                              size="large"
                              style={{ width: "100%" }}
                              placeholder="Select Campaign"
                            />
                          </div>
                          <div className="col-4 col-xxl-2  my-1">
                            <Select
                              options={listOfAdGroup?.map((d) => {
                                return {
                                  label: d?.name,
                                  value: d?.ad_group_id,
                                  ...d,
                                };
                              })}
                              onChange={(e, all_data) => {
                                const newSearchTermData = search_term_data.map(
                                  (d, i) => {
                                    if (i === index) {
                                      return {
                                        ...d,
                                        other_data: e?.map((sa) => {
                                          return {
                                            ad_group_id: sa,
                                            campaign_id: all_data?.filter(
                                              (f) => f?.ad_group_id == sa
                                            )?.[0]?.campaign_id,
                                            match_type:
                                              d?.other_data?.[0]?.match_type,
                                            bid: d?.other_data?.[0]?.bid,
                                            keyword_text: d?.keyword_text,
                                          };
                                        }),
                                      };
                                    }
                                    return d;
                                  }
                                );
                                set_search_term_data(newSearchTermData);
                              }}
                              value={search_term_data?.[index]?.other_data?.map(
                                (d) => {
                                  return d?.ad_group_id;
                                }
                              )}
                              mode="multiple"
                              maxTagCount="responsive"
                              size="large"
                              placeholder="Select Ad Group"
                              className="me-2"
                              style={{ width: "100%" }}
                            />
                          </div>
                          <div className="col-4 col-xxl-2  my-1 d-flex align-items-center">
                            <Select
                              options={[
                                { label: "Exact", value: "EXACT" },
                                { label: "Phrase", value: "PHRASE" },
                                { label: "Broad", value: "BROAD" },
                              ]}
                              onChange={(e, all_data) => {
                                const newSearchTermData = search_term_data.map(
                                  (d, i) => {
                                    if (i === index) {
                                      return {
                                        ...d,
                                        other_data: d?.other_data?.map((sa) => {
                                          return {
                                            ...sa,
                                            match_type: e,
                                            state: "ENABLED",
                                          };
                                        }),
                                      };
                                    }
                                    return d;
                                  }
                                );
                                set_search_term_data(newSearchTermData);
                              }}
                              value={
                                search_term_data?.[index]?.other_data?.[0]
                                  ?.match_type
                              }
                              size="large"
                              placeholder="Select type"
                              className="me-2"
                              style={{ width: "100%" }}
                            />
                          </div>
                          <div className="col-4 col-xxl-2  my-1 d-flex align-items-center">
                            <Input
                              placeholder="Enter Keyword Bid"
                              prefix="$"
                              size="large"
                              value={
                                search_term_data?.[index]?.other_data?.[0]?.bid
                              }
                              onChange={(e) => {
                                const newSearchTermData = search_term_data.map(
                                  (d, i) => {
                                    if (i === index) {
                                      return {
                                        ...d,
                                        other_data: d?.other_data?.map((sa) => {
                                          return {
                                            ...sa,
                                            bid: e.target.value,
                                          };
                                        }),
                                      };
                                    }
                                    return d;
                                  }
                                );
                                set_search_term_data(newSearchTermData);
                              }}
                            />
                          </div>
                          <div className="col-1 col-xxl-1  my-1 px-0 d-flex align-items-center justify-content-around">
                            <button
                              class="btn btn-icon btn-bg-light btn-active-color-primary btn-sm"
                              onClick={() => {
                                if (
                                  selectedKeyword?.length >
                                  search_term_data?.length
                                ) {
                                  addNewRow();
                                }
                              }}
                            >
                              <i class="ki-outline ki-plus fs-2 text-danger"></i>
                            </button>
                            <button
                              class="btn btn-icon btn-bg-light btn-active-color-primary btn-sm"
                              onClick={() => {
                                if (search_term_data?.length > 1) {
                                  removeRow(index);
                                }
                              }}
                            >
                              <i class="ki-outline ki-trash fs-2 text-danger"></i>
                            </button>
                          </div>
                        </div>
                        <div className="separator separator-dashed my-6" />
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="row">
        <div className="col-12 d-flex justify-content-between">
          <div className="position-relative">
            <button
              onClick={() => {
                set_enable_page(2);
              }}
              className="btn btn-dark btn-sm"
            >
              <i className="ki-outline ki-arrow-left fs-2 pe-0 me-1" />
              <span className="fs-5">Back</span>
            </button>
          </div>{" "}
          <div className="position-relative">
            <button
              onClick={() => {
                // console.clear();
                const requestData = search_term_data.flatMap(
                  (d) => d.other_data
                );
                const finalJson = {
                  marketplace_id: "ATVPDKIKX0DER",
                  advertising_type: "SP",
                  keywords: requestData,
                };
                SaveSearchTermAsKeyword(finalJson);
              }}
              disabled={loading}
              className="btn btn-primary btn-sm"
            >
              <span className="fs-5">Save As Keyword</span>
            </button>
          </div>
        </div>
      </div>
    </>
  );
};

export default AddKeyword;

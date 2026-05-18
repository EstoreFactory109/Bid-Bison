import React, { useState } from "react";
import { DisplayNotification } from "../../../../../../config";
import { Input, Radio, Select, Switch, Dropdown, theme, Checkbox } from "antd";
import { AdGroupWrapper } from "./style";

const STVAdgroup = (props) => {

    const { all_data,
        set_all_data,
    } = props;

    const [adgroup_input, set_adgroup_input] = useState("");

    return (
        <AdGroupWrapper>
            <div
                className="flex-column current"
                data-kt-stepper-element="content"
                style={{ minHeight: 500 }}
            >
                <div className="row gy-5 g-xl-5">
                    <div className="col-xl-12">
                        <div className="card card-flush h-lg-100 mb-5 mb-xl-5">
                            <div className="card-header border-0 cursor-pointer">
                                <div className="card-title m-0">
                                    <h3 className="fw-bold m-0">Ad Group Name</h3>
                                </div>

                                <div className="card-toolbar"></div>
                            </div>

                            <div className="card-body border-top border-top-dashed pb-2 pt-6">
                                <div className="row mb-0 ">
                                    <label className="col-lg-4 col-form-label required fw-semibold fs-6">
                                        Ad Group Name
                                    </label>

                                    <div className="col-lg-7 fv-row">
                                        <Input
                                            placeholder="Enter Ad Group Name"
                                            size="large"
                                            style={{ width: "300px" }}
                                            value={adgroup_input}
                                            disabled={all_data?.ad_group?.length > 0}
                                            onPressEnter={(e) => {
                                                if (e.target.value) {
                                                    const isExistAdgoup = all_data?.ad_group?.filter(
                                                        (f) => f === e.target.value
                                                    );
                                                    console.log(isExistAdgoup, "-isExistAdgoup");
                                                    if (all_data?.ad_group?.length > 0) {
                                                        DisplayNotification(
                                                            "info",
                                                            "Info",
                                                            "Ad group already exist"
                                                        );
                                                    } else {
                                                        const newData = [
                                                            ...all_data?.ad_group,
                                                            e.target.value,
                                                        ];
                                                        set_all_data({
                                                            ...all_data,
                                                            ad_group: newData,
                                                        });
                                                        setTimeout(() => {
                                                            set_adgroup_input("");
                                                        }, 600);
                                                    }
                                                } else {
                                                    DisplayNotification(
                                                        "error",
                                                        "Error",
                                                        "Please add ad group"
                                                    );
                                                }
                                            }}
                                            onBlur={(e) => {
                                                if (e.target.value) {
                                                    const isExistAdgoup = all_data?.ad_group?.filter(
                                                        (f) => f === e.target.value
                                                    );

                                                    if (all_data?.ad_group?.length > 0) {
                                                        DisplayNotification(
                                                            "info",
                                                            "Info",
                                                            "Ad group already exist"
                                                        );
                                                    } else {
                                                        const newData = [
                                                            ...all_data?.ad_group,
                                                            e.target.value,
                                                        ];
                                                        set_all_data({
                                                            ...all_data,
                                                            ad_group: newData,
                                                        });
                                                        setTimeout(() => {
                                                            set_adgroup_input("");
                                                        }, 600);
                                                    }
                                                } else {
                                                    DisplayNotification(
                                                        "error",
                                                        "Error",
                                                        "Please add ad group"
                                                    );
                                                }
                                            }}
                                            onChange={(e) => {
                                                set_adgroup_input(e.target.value);
                                            }}
                                        />
                                    </div>
                                    <div className="col-lg-1 fv-row">
                                        <span className="btn btn-icon btn-primary btn-outline w-40px h-40px position-relative border-0 cursor-pointer">
                                            <i className="ki-outline ki-plus fs-2" />
                                        </span>
                                    </div>
                                </div>
                                {all_data?.ad_group?.length > 0 && (
                                    <>
                                        <div className="separator border-gray-200 my-5" />
                                        <div className="row">
                                            <label className="col-form-label fw-bold fs-5">
                                                Ad Group List
                                            </label>
                                        </div>
                                        <div className="row">
                                            <div className="d-flex flex-wrap">
                                                {all_data?.ad_group?.map((d, i) => {
                                                    return (
                                                        <div>
                                                            <span
                                                                className="d-flex align-items-center my-1 mx-1"
                                                                style={{
                                                                    border: "1px solid #adc6ff",
                                                                    color: "#035091",
                                                                    padding: "1px 8px",
                                                                    borderRadius: "5px",
                                                                    background: "#f0f5ff",
                                                                }}
                                                            >
                                                                <span className="me-2"> {d}</span>
                                                                <i
                                                                    className="ki-outline ki-cross-square text-danger fs-4 cursor-pointer"
                                                                    style={{ marginTop: "1px" }}
                                                                    onClick={() => {
                                                                        const removeAdGroup =
                                                                            all_data?.ad_group?.filter(
                                                                                (f, index) => index !== i
                                                                            );

                                                                        set_all_data({
                                                                            ...all_data,
                                                                            ad_group: removeAdGroup,
                                                                        });
                                                                    }}
                                                                />
                                                            </span>
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        </div>
                                    </>
                                )}
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </AdGroupWrapper>
    );
}
export default STVAdgroup;
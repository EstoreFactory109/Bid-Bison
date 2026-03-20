import React, { useState } from "react";
import { Select } from "antd";

const SDAdFormat = (props) => {

    const { all_data, set_all_data } = props;

    return (
        <>
            <div className="row gy-5 g-xl-5">
                <div className="col-xl-12">
                    <div className="card card-flush h-lg-100 mb-5 mb-xl-5">
                        <div className="card-header border-0 cursor-pointer">
                            <div className="card-title m-0">
                                <h3 className="fw-bold m-0">Ad Format</h3>
                            </div>

                            <div className="card-toolbar"></div>
                        </div>

                        <div className="card-body border-top border-top-dashed pb-2 pt-6">
                            <div className="row justify-content-around gy-5 g-xl-5">
                                <div className="col-md-4">
                                    <input
                                        type="radio"
                                        className="btn-check"
                                        name="radio_buttons_2s"
                                        defaultValue="image"
                                        // defaultChecked="checked"
                                        id="kt_radio_buttons_2_option_1a"
                                        checked={all_data?.format_image_video === 'image'}
                                        onChange={(event) => {
                                            set_all_data({ ...all_data, format_image_video: event.target.value })
                                        }}
                                    />
                                    <label
                                        className="btn btn-outline btn-outline-dashed btn-active-light-primary p-7 d-flex align-items-start mb-5 min-h-250px justify-content-center"
                                        htmlFor="kt_radio_buttons_2_option_1a"
                                    >
                                        <div>
                                            <h6 className="mb-4">Image</h6>
                                            <img
                                                src="/assets/media/product-amz.png"
                                                className="w-100 h-100px border border-gray-300 border-2"
                                                alt
                                            />
                                            <p className="mb-0 mt-4 fs-5">
                                                Promote your product with optional image.
                                            </p>
                                        </div>
                                    </label>
                                </div>
                                <div className="col-md-4">
                                    <input
                                        type="radio"
                                        className="btn-check"
                                        name="radio_buttons_2s"
                                        defaultValue="video"
                                        id="kt_radio_buttons_2_option_2a"
                                        checked={all_data?.format_image_video === 'video'}
                                        onChange={(event) => {
                                            set_all_data({ ...all_data, format_image_video: event.target.value })
                                        }}
                                    />
                                    <label
                                        className="btn btn-outline btn-outline-dashed btn-active-light-primary p-7 d-flex align-items-start mb-5 min-h-250px justify-content-center"
                                        htmlFor="kt_radio_buttons_2_option_2a"
                                    >
                                        <div>
                                            <h6 className="mb-4">Video</h6>
                                            <img
                                                src="/assets/media/product-amz.png"
                                                className="w-100 h-100px border border-gray-300 border-2"
                                                alt
                                            />
                                            <p className="mb-0 mt-4 fs-5">
                                                Feature a single product with an autoplaying video
                                            </p>
                                        </div>
                                    </label>
                                    {all_data?.format_image_video === 'video' &&
                                        <p className="mb-0 mt-4 fs-5">
                                            Consider changing your optimization strategy to "Reach". Advertisers who used video ad format and optimized for reach saw that 70% of viewable impressions resulted in videos watched to completion. (Amazon internal data, 2023)
                                        </p>
                                    }
                                </div>
                            </div>
                            <div className="row gy-5 g-xl-5">
                                <div className="col-md-12">
                                    <div className="row g-5 align-items-center">
                                        <div className="col-md-12">
                                            <h5 className="mb-0">Landing Page</h5>
                                        </div>
                                        <div className="col-md-12">
                                            <div className="d-flex gap-4 flex-column">
                                                <label className="d-flex flex-stack mb-0 cursor-pointer">
                                                    <span className="d-flex align-items-center me-2">
                                                        <span className="form-check form-check-custom form-check-solid">
                                                            <input
                                                                className="form-check-input"
                                                                type="radio"
                                                                name="targeting"
                                                                defaultValue="Advertis Products"
                                                                // defaultChecked
                                                                checked={all_data?.landing_page_option === 'Advertis Products'}
                                                                onChange={(event) => {
                                                                    set_all_data({ ...all_data, landing_page_option: event.target.value })
                                                                }}
                                                            />
                                                        </span>
                                                        <span className="d-flex flex-column ms-5">
                                                            <span className="fw-bold fs-6">
                                                                Advertis
                                                                Products to drive to
                                                                products details
                                                                page
                                                            </span>
                                                        </span>
                                                    </span>
                                                </label>
                                                <div className="row g-5 align-items-center mt-0">
                                                    <div className="col-md-12 mt-1">
                                                        <div
                                                            className="manualDiv"
                                                            style={{ display: "block" }}
                                                        >
                                                            <p className="mb-0" />
                                                        </div>
                                                        <div
                                                            className="automaticDiv"
                                                            style={{ display: "none" }}
                                                        >
                                                            <div className="row">
                                                                <div className="col-md-4">
                                                                    <label
                                                                        className="mb-1 fs-6 fw-bolder"
                                                                        htmlFor
                                                                    >
                                                                        Select a Store
                                                                    </label>
                                                                    <select name className="form-select fs-7" id>
                                                                        <option value>Test Store</option>
                                                                    </select>
                                                                </div>
                                                                <div className="col-md-4">
                                                                    <label
                                                                        className="mb-1 fs-6 fw-bolder"
                                                                        htmlFor
                                                                    >
                                                                        Select a Page
                                                                    </label>
                                                                    <select name className="form-select fs-7" id>
                                                                        <option value>Home</option>
                                                                    </select>
                                                                </div>
                                                            </div>
                                                        </div>
                                                    </div>
                                                </div>
                                                <label className="d-flex flex-stack mb-0 cursor-pointer">
                                                    <span className="d-flex align-items-center me-2">
                                                        <span className="form-check form-check-custom form-check-solid">
                                                            <input
                                                                className="form-check-input"
                                                                type="radio"
                                                                name="targeting"
                                                                defaultValue="Amazon Stores"
                                                                checked={all_data?.landing_page_option === 'Amazon Stores'}
                                                                onChange={(event) => {
                                                                    set_all_data({ ...all_data, landing_page_option: event.target.value })
                                                                }}
                                                            />
                                                        </span>
                                                        <span className="d-flex flex-column ms-5">
                                                            <span className="fw-bold fs-6">
                                                                Amazon
                                                                Stores (Including
                                                                Subpages)
                                                            </span>
                                                        </span>
                                                    </span>
                                                </label>

                                                {all_data?.landing_page_option === 'Amazon Stores' &&
                                                    <div className="d-flex justify-content-between w-25">
                                                        <div className="flex-column">
                                                            <h5>Choose a store</h5>
                                                            <Select
                                                                style={{ width: "130px" }}
                                                                options={[
                                                                    { label: "Your Store(1)", value: "YOUR_STORE" },
                                                                    { label: "Night Owl", value: "NIGHT_OWL" },
                                                                ]}
                                                                value={all_data?.choose_store}
                                                                onChange={(e) => {
                                                                    set_all_data({ ...all_data, choose_store: e });
                                                                }}
                                                                size="large"
                                                            />
                                                        </div>
                                                        <div className="flex-column">
                                                            <h5>Choose Page</h5>
                                                            <div>
                                                                <Select
                                                                    style={{ width: "180px" }}
                                                                    className="ml-2"
                                                                    options={[
                                                                        { label: "Night Owl Page (1)", value: "NIGHT_OWL_PAGE" },
                                                                        { label: "Home", value: "HOME" },
                                                                    ]}
                                                                    value={all_data?.choose_page}
                                                                    onChange={(e) => {
                                                                        set_all_data({ ...all_data, choose_page: e });
                                                                    }}
                                                                    size="large"
                                                                />
                                                            </div>
                                                        </div>
                                                    </div>
                                                }
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </>
    );
};

export default SDAdFormat;

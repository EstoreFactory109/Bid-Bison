import { all } from "axios";
import React from "react";

const STVAddSettings = (props) => {
  const { all_data, set_all_data } = props;
  return (
    <div
      className="flex-column current"
      data-kt-stepper-element="content"
      style={{ minHeight: 500 }}
    >
      <div className="row gy-5 g-xl-5">
        <div>
          <div className="col-xl-12">
            <div className="card card-flush h-lg-100 mb-5 mb-xl-5">
              <div className="card-header border-0 cursor-pointer">
                <div className="card-title m-0">
                  <h3 className="fw-bold m-0">Ad Settings</h3>
                </div>
                <div className="card-toolbar"></div>
              </div>
              <div className="card-body border-top border-top-dashed pb-2 pt-6">
                <div className="row mb-0 ">
                  <label className="col-lg-4 col-form-label required fw-semibold fs-6">
                    Ad Name
                  </label>
                  <div className="col-lg-8 fv-row">
                    <input
                      type="text"
                      className="form-control fs-7"
                      placeholder="Enter Ad Name"
                      value={all_data?.advertise_name}
                      onChange={(e) => {
                        set_all_data({
                          ...all_data,
                          advertise_name: e.target.value,
                        });
                      }}
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>
          <div className="col-xl-12">
            <div className="card card-flush h-lg-100 mb-5 mb-xl-5">
              <div className="card-header border-0 cursor-pointer">
                <div className="card-title m-0">
                  <h3 className="fw-bold m-0">Video</h3>
                </div>
                <div className="card-toolbar"></div>
              </div>
              <div className="card-body border-top border-top-dashed pb-2 pt-6">
                <div className=" row g-5 gx-8">
                  <div className="col-md-5 cus-acc">
                    <div>
                      <div className="form-group row">
                        <div className="col-lg-12">
                          <div
                            className="dropzone dropzone-queue mb-2"
                            id="kt_dropzonejs_example_2"
                          >
                            <div className="dropzone-panel mb-lg-0 mb-2">
                              <a className="dropzone-select btn btn-sm btn-primary me-2 ps-7">
                                Upload Video{" "}
                                <i className="ki-outline ki-arrow-up fs-2" />
                              </a>
                              <a className="dropzone-upload btn btn-sm btn-light-primary me-2">
                                Upload All
                              </a>
                              <a className="dropzone-remove-all btn btn-sm btn-light-primary">
                                Remove All
                              </a>
                            </div>
                            <div className="dropzone-items wm-200px">
                              <div
                                className="dropzone-item"
                                style={{ display: "none" }}
                              >
                                <div className="dropzone-file">
                                  <div
                                    className="dropzone-filename"
                                    title="some_image_file_name.jpg"
                                  >
                                    <span data-dz-name>
                                      some_image_file_name.jpg
                                    </span>
                                    <strong>
                                      (<span data-dz-size>340kb</span>)
                                    </strong>
                                  </div>
                                  <div
                                    className="dropzone-error"
                                    data-dz-errormessage
                                  />
                                </div>
                                <div className="dropzone-progress">
                                  <div className="progress">
                                    <div
                                      className="progress-bar bg-primary"
                                      role="progressbar"
                                      aria-valuemin={0}
                                      aria-valuemax={100}
                                      aria-valuenow={0}
                                      data-dz-uploadprogress
                                    ></div>
                                  </div>
                                </div>
                                <div className="dropzone-toolbar">
                                  <span className="dropzone-start">
                                    <i className="bi bi-play-fill fs-3" />
                                  </span>
                                  <span
                                    className="dropzone-cancel"
                                    data-dz-remove
                                    style={{ display: "none" }}
                                  >
                                    <i className="bi bi-x fs-3" />
                                  </span>
                                  <span
                                    className="dropzone-delete"
                                    data-dz-remove
                                  >
                                    <i className="bi bi-x fs-1" />
                                  </span>
                                </div>
                              </div>
                            </div>
                          </div>
                          <span className="form-text text-muted">
                            Max file size is 1MB and max number of files is 5.
                          </span>
                        </div>
                      </div>
                    </div>
                    <div className=" mt-10">
                      <h4>Video Specs</h4>
                      <div className=" mt-3">
                        <p className="mb-2">
                          <b>Aspect ratio:</b> 16:9
                        </p>
                        <p className="mb-2">
                          <b>Dimensions:</b> 1920x1080 (Minimum fram size)
                        </p>
                        <p className="mb-2">
                          <b>File Size:</b> 500mb or smaller
                        </p>
                        <p className="mb-2">
                          <b>File format:</b> H.264, HEVC(H.265), MPEG-2, MPEG-4
                        </p>
                        <p className="mb-2">
                          <b>Length:</b> 15 or 30 sec
                        </p>
                        <p className="mb-2">
                          <b>Frame rate:</b> 23.976, 23.98, 24.0, 25.0, 29.97
                          (recommended), 29.98, 30.0, 48.0, 50.0, 59.94, 60.0 or
                          120fps
                        </p>
                        <p className="mb-2">
                          <b>Frame rate:</b> Constant
                        </p>
                        <p className="mb-2">
                          <b>Bitrate:</b> 4 Mbps or higher (15 mbps recommended)
                        </p>
                        <p className="mb-2">
                          <b>Video stream:</b> 1 only
                        </p>
                      </div>
                    </div>
                  </div>
                  <div className="col-md-6 mx-auto">
                    <div className="position-relative ">
                      <div className="d-flex w-100 align-items-center flex-stack fw-bold">
                        <div className="text-muted fs-7">
                          Ad Preview: <b className="text-dark">Sponsored TV</b>
                        </div>
                        <div className="form-check form-switch form-check-custom form-check-solid me-0">
                          <label
                            className="form-check-label text-gray-900 me-3"
                            htmlFor="flexSwitch20x30"
                          >
                            Un-mute sound
                          </label>
                          <input
                            className="form-check-input h-20px w-30px"
                            type="checkbox"
                            defaultValue
                            defaultChecked
                            id="flexSwitch20x30"
                          />
                        </div>
                      </div>
                    </div>
                    <div className="mt-8">
                      <img
                        src="https://www.yannickpaget.com/Composer/movieandstage/Video/files/fitmyvideoAssets/dummy.jpg"
                        className="w-100 rounded"
                        alt=""
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default STVAddSettings;

import React from "react";

/**
 * Step rail for the Sponsored Brands wizard.
 *
 * Only step 4 differs between the two landing-page branches — "Add Products" when the ad
 * builds its own landing page, "Manual Targeting" otherwise. Step 5 ("Create an Ad") is
 * common to both: every SB campaign needs an ad, because the ad is what carries the brand,
 * headline, logo and products. It used to be omitted from the rail in the new-landing-page
 * branch, which left the required brand/headline fields unreachable.
 */
export const getSbSteps = (all_data) => [
  { key: "step1", label: "Create Campaign" },
  { key: "step2", label: "Add Ad Group" },
  { key: "step3", label: "Ad Format" },
  {
    key: "step4",
    label:
      all_data?.landing_page_option === "new_landing_page"
        ? "Add Products"
        : "Manual Targeting",
  },
  { key: "step5", label: "Create an Ad" },
];

const SBSteps = (props) => {
  const { selectedStep, setSelectedStep, all_data } = props;
  const steps = getSbSteps(all_data);

  return (
    <div
      className="d-flex flex-row-auto flex-column w-100 w-lg-250px border border-dashed border-gray-200 p-8 me-10 rounded"
      style={{ position: "sticky", top: 100 }}
    >
      <div className="mb-10">
        <h3>Campaign Creation</h3>
      </div>

      <div className="stepper-nav flex-cente ">
        {steps.map((step, index) => (
          <div
            key={step.key}
            className={`stepper-item me-5 ${
              selectedStep === step.key ? "current" : ""
            }`}
            data-kt-stepper-element="nav"
            // Clickable so a validation message that names a step can actually be acted
            // on — previously the only way forward was the Continue button.
            style={{ cursor: "pointer" }}
            onClick={() => setSelectedStep(step.key)}
          >
            <div className="stepper-wrapper d-flex align-items-center">
              <div className="stepper-icon w-40px h-40px">
                <i className="stepper-check fas fa-check" />
                <span className="stepper-number">{index + 1}</span>
              </div>

              <div className="stepper-label">
                <h3 className="stepper-title">Step {index + 1}</h3>
                <div className="stepper-desc">{step.label}</div>
              </div>
            </div>

            {index < steps.length - 1 && <div className="stepper-line h-40px" />}
          </div>
        ))}
      </div>
    </div>
  );
};

export default SBSteps;

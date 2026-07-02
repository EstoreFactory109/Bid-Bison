import React from 'react';

const STEPS = [
  { label: 'Marketplace' },
  { label: 'Permissions' },
  { label: 'Seller' },
  { label: 'Ads Account' },
  { label: 'Ad Profiles' },
  { label: 'Complete' },
];

interface Props {
  current: number;
}

export default function ProgressStepper({ current }: Props) {
  return (
    <div className="onb-stepper">
      {STEPS.map((s, i) => {
        const num = i + 1;
        const isCompleted = num < current;
        const isActive = num === current;
        return (
          <React.Fragment key={num}>
            <div className={`onb-step${isActive ? ' active' : ''}${isCompleted ? ' completed' : ''}`}>
              <div className={`onb-step-circle${isActive ? ' active' : ''}${isCompleted ? ' completed' : ''}`}>
                {isCompleted
                  ? <i className="ki-outline ki-check" style={{ fontSize: 13 }} />
                  : num}
              </div>
              <div className="onb-step-label">{s.label}</div>
            </div>
            {i < STEPS.length - 1 && (
              <div className="onb-step-connector">
                <div className={`onb-step-connector-fill${isCompleted ? ' filled' : ''}`} />
              </div>
            )}
          </React.Fragment>
        );
      })}
    </div>
  );
}

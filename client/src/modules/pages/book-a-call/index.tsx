import React from "react";
import BookACall from "../setting/lib/book-a-call";

const BookACallPage = () => {
  return (
    <div id="kt_content_container" className="container-fluid">
      <div className="row">
        <div className="col-12">
          <div className="card card-xxl-stretch mb-5 mb-xl-8">
            <div className="card-header border-0 pt-5">
              <h3 className="card-title align-items-start flex-column">
                <span className="card-label fw-bold fs-3 mb-1">Book a Call</span>
                <span className="text-muted fw-semibold fs-7">Schedule a 30-minute support session with our team</span>
              </h3>
            </div>
            <div className="card-body py-3">
              <BookACall />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default BookACallPage;
